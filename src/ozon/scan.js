// Прогон робота по Ozon.
//  На сервере:      node src/ozon/scan.js          (данные — файлы data/ozon/)
//  На компьютере:   node pc/scan-pc.js             (данные — на сервере через API, видимый Chrome)
//
// Порядок:
//  1. свои карточки-оригиналы: фото, отпечатки фото, описание, блок «Похожие товары»;
//  2. перепроверка уже найденных копий (удалены или всё ещё висят);
//  3. поиск новых кандидатов: «Похожие товары», поиск по фото, выдача по запросам;
//  4. быстрый отсев по фото из выдачи, подробная проверка подозрительных карточек.
import { appendFileSync, writeFileSync, mkdirSync, unlinkSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mskDate, daysBetween } from '../common/env.js';
import { imageHashes, bestImageMatch, textSimilarity, titleSimilarity } from '../common/similarity.js';
import { newSuspect, needsRecheck, sellersSummary, sellerSlug } from '../common/lifecycle.js';
import { groupOriginals, parseGroups, photoPlan, baseTitle } from '../common/groups.js';
import { makeAiJudge, makeTileAgent } from '../common/ai-judge.js';
import { PROVIDERS } from '../common/ai-providers.js';
import { examples, learnedVerdict, learnModel, applyModel, topicSupport } from '../common/learn.js';
import { compareImages } from '../common/similarity.js';
import { extractProducts, extractProduct, sellerIdFrom } from './parse.js';
import { normalizeSettings, pagesForDay, isMySeller } from './settings.js';
import { OzonClient, BlockedError } from './client.js';
import { DIR, FILES, scanRunning } from './files.js';
import { APP_VERSION } from '../common/version.js';
import { localRepo } from './repo.js';
import { loadSscd } from '../common/sscd.js';
import { runSscdCheck } from './check-sscd.js';

// Метка товаров, найденных поиском внутри магазина с копиями (их открываем всегда).
export const SHOP_SEARCH = 'магазин (поиск)';
export const KNOWN = 'ваш список нарушителей';
const RULES_V = 5; // версия правил «спорного» (5 — с цветом и подтверждением названием/описанием/фото, 01.12.2026)
const SEEN_V = 3;               // версия правил отсева; при смене все кандидаты проверяются заново
const SUSPECT_SHOPS_PER_RUN = 6; // магазинов «под подозрением» (впервые) за прогон — чтобы хватило страниц на поиск по фото
const AUTO_SHOPS_PER_RUN = 5;    // магазинов с новой уверенной копией — целиком в том же прогоне

// repo — откуда данные (localRepo / remoteRepo); clientOptions — настройки браузера;
// lockFile/logFile — свои файлы на этом компьютере; where — подпись в журнале.
export async function main({ repo = localRepo(), clientOptions = {}, lockFile = FILES.lock, logFile = FILES.log, where = 'сервер', aiKey = process.env.ANTHROPIC_API_KEY || '', makeClient = (o) => new OzonClient(o), makeAgent = makeTileAgent, makeJudge = makeAiJudge, modelDir = '', loadNet = loadSscd } = {}) {
  mkdirSync(path.dirname(lockFile), { recursive: true });
  if (scanRunning(lockFile)) { console.log('Прогон уже идёт — второй не запускаю.'); return { error: 'уже идёт' }; }
  writeFileSync(lockFile, String(process.pid));
  const ownLog = logFile !== FILES.log; // на компьютере — свой файл журнала, на сервере журнал пишет localRepo
  if (ownLog) writeFileSync(logFile, '');

  let buf = '';
  let lastSent = 0;
  let firstSend = true;
  const log = (msg) => {
    const line = `${new Date().toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })}  ${msg}`;
    console.log(line);
    buf += `${line}\n`;
    if (ownLog) { try { appendFileSync(logFile, `${line}\n`); } catch { /* нет папки */ } }
  };

  const startedAt = new Date().toISOString();
  const stats = { pages: 0, images: 0, candidates: 0, detailed: 0, found: 0, rechecked: 0, removed: 0, returned: 0, ai: 0, learnedSkip: 0, learnedCopy: 0 };
  const notes = [];
  let error = '';
  let client = null;
  let step = '';
  let beat = null;
  // Этап (1–4) и примерная оценка, сколько страниц Ozon откроет прогон, — для «осталось ≈ N мин».
  let stage = { n: 0, of: 5, name: 'Подготовка', done: 0, total: 0 };
  let est = 0;
  const setStage = (n, name, total) => { stage = { n, of: 5, name, done: 0, total }; };
  // Состояние прогона и журнал — в хранилище (на сервер) не чаще раза в 5 секунд.
  const progress = async (s, force = false) => {
    step = s ?? step;
    if (!force && Date.now() - lastSent < 5000) return;
    lastSent = Date.now();
    const text = buf; buf = '';
    try {
      await repo.progress({ running: true, pid: process.pid, startedAt, step, pages: client?.pages || 0, est, stage, where }, text, firstSend);
      firstSend = false;
    } catch (e) { buf = text + buf; console.error(`(состояние не отправлено: ${e.message})`); }
  };

  try {
    log(`Запуск (${where}, версия ${APP_VERSION})`);
    await progress('Загружаю настройки', true);
    // «Пульс» раз в минуту: сервер считает прогон законченным, если 3 минуты нет вестей. Раньше долгий шаг без
    // записей (листание выдачи для проверки нейросети) выглядел на странице как «прогон завершён», хотя робот работал.
    beat = setInterval(() => { progress(undefined, true).catch(() => {}); }, 60_000);
    beat.unref?.();
    const data = await repo.bundle();
    const settings = normalizeSettings(data.settings);
    const originals = data.originals || {};
    const suspects = data.suspects || {};
    const seen = data.seen || {};
    const sellersData = data.sellers || {};
    const { top: topP, deep: deepP } = pagesForDay(settings, new Date());
    const rechecks = Object.values(suspects).filter((x) => needsRecheck(x, new Date())).length;
    est = settings.mySkus.length * (settings.similarBlocks ? 3 : 1) + rechecks
      + (settings.photoSearch ? (settings.mySkus.length + settings.photoExtraPerRun) * settings.photoResultPages : 0)
      + (settings.searchByQueries ? settings.queries.length * (topP.length + deepP.length) : 0) + 30;

    client = makeClient({
      delayMinSec: settings.delayMinSec, delayMaxSec: settings.delayMaxSec, maxPages: settings.maxPagesPerRun,
      blockPauseMin: Number(process.env.BLOCK_PAUSE_MIN || 40), proxy: process.env.OZON_PROXY || '', log,
      debugDir: path.join(path.dirname(logFile), 'debug'), chromePath: process.env.CHROME_PATH || '',
      onWait: (s) => progress(s, true),
      ...clientOptions,
    });
    await progress('Открываю Ozon', true);
    log('Открываю Ozon в браузере…');
    await client.start();
    // Сколько страниц ещё можно открыть. Раньше при пределе прогон обрывался с ошибкой и терял
    // всё, что не успел; теперь робот останавливается аккуратно, остаток — в следующий прогон.
    const left = () => settings.maxPagesPerRun - (client.pages || 0);
    let budgetNote = false;
    const outOfPages = (what) => {
      if (left() > 3) return false;
      if (!budgetNote) { budgetNote = true; notes.push(`Не хватило предела страниц (${settings.maxPagesPerRun}) — ${what} продолжу в следующий прогон`); log(`! Предел страниц почти исчерпан — ${what} продолжу в следующий прогон`); }
      return true;
    };

    // --- 1. Оригиналы ---
    const similarPool = new Map();
    const mine = new Set(settings.mySkus);
    const mySlugs = []; // свой магазин — узнаём по своим карточкам, его товары копиями не считаются
    // Отпечаток фото годится из прошлого прогона, только если в нём есть картинки 32×32 и цвет (новая сверка).
    const fullHash = (h) => h && h.g && h.gm && h.gc && h.c;
    setStage(1, 'Свои карточки', settings.mySkus.length);
    for (const [k, sku] of settings.mySkus.entries()) {
      stage.done = k;
      await progress(`Свои карточки: ${sku}`);
      const { pages } = await client.productPages(sku, 0);
      const p = extractProduct(pages, sku);
      if (!p.exists) { notes.push(`Свою карточку ${sku} не удалось прочитать`); log(`! Своя карточка ${sku} не прочиталась`); continue; }
      const old = originals[sku] || { images: [] };
      const known = new Map((old.images || []).map((i) => [i.url, i.h]));
      const images = [];
      for (const url of p.images.slice(0, 15)) {
        let h = known.get(url);
        if (!fullHash(h)) { try { h = imageHashes(await client.imagePixels(await client.imageBytes(url))); } catch (e) { log(`  фото не прочиталось: ${e.message}`); h = null; } }
        if (h) images.push({ url, h });
      }
      originals[sku] = { sku, title: p.title, description: p.description || old.description || '', images: images.length ? images : old.images, updatedAt: startedAt };
      log(`Своя карточка ${sku}: ${images.length} фото, «${p.title.slice(0, 60)}»${p.seller ? `, магазин «${p.seller}»` : ''}${p.foreignDropped ? ` (отброшено чужих фото со страницы: ${p.foreignDropped})` : ''}`);
      if (p.sellerSlug && !mySlugs.includes(p.sellerSlug.toLowerCase())) { mySlugs.push(p.sellerSlug.toLowerCase()); log(`Свой магазин на Ozon: ${p.sellerUrl}`); }
      // Рекомендации Ozon в своей карточке — только источник кандидатов (в отпечатки не попадают).
      if (settings.similarBlocks && settings.recParts) {
        try {
          for (const x of await client.recommendations(sku, settings.recParts)) if (!mine.has(x.sku) && !similarPool.has(x.sku)) similarPool.set(x.sku, x);
        } catch (e) { if (e instanceof BlockedError) throw e; log(`  рекомендации ${sku}: ${e.message}`); }
      }
    }
    const fresh = Object.fromEntries(Object.entries(originals).filter(([k]) => settings.mySkus.includes(k)));
    const origList = Object.values(fresh).filter((o) => o.images?.length);
    if (!origList.length) throw new Error('Не прочиталась ни одна своя карточка — сравнивать не с чем');
    // Группы: товары, которые отличаются только весом, — одна группа, ищем по фото одного из них.
    const groups = groupOriginals(origList, parseGroups(settings.groups));
    for (const g of groups) for (const sku of g.skus) if (fresh[sku]) fresh[sku].group = g.rep;
    await repo.saveOriginals(fresh);
    log(`Групп своих товаров: ${groups.length} (из ${origList.length} карточек)${groups.filter((g) => g.skus.length > 1).map((g) => `; «${g.title.slice(0, 40)}»: ${g.skus.join(', ')}`).join('')}`);
    const allMine = origList.flatMap((o) => o.images.map((i) => ({ ...i, sku: o.sku })));

    // Все товары своего магазина — в сравнение не идут (ни ИИ, ни алгоритм, ни база). Раньше свои карточки,
    // которых нет в поле «Свои SKU», попадали в счёт «копий» выдачи и отсекались только при открытии карточки.
    for (const sku of Object.keys(originals)) mine.add(sku);
    const ownSlugs = [...new Set([...mySlugs, ...settings.mySellers.filter((x) => /^[a-z0-9-]+$/.test(x)).map((x) => x.toLowerCase())])];
    for (const slug of ownSlugs) {
      const before = mine.size;
      try {
        for (let n = 1; n <= 20; n++) {
          if (outOfPages('список своего магазина')) break;
          await progress(`Свой магазин: страница ${n}`);
          const j = await client.pageJson(`/seller/${slug}/${n > 1 ? `?page=${n}` : ''}`);
          const found = j.notFound ? [] : extractProducts(j);
          let fresh = 0;
          for (const x of found) if (!mine.has(x.sku)) { mine.add(x.sku); fresh++; }
          if (!found.length || !fresh) break;
        }
      } catch (e) { if (e instanceof BlockedError) throw e; log(`  свой магазин ${slug}: ${e.message}`); }
      log(`Свой магазин «${slug}»: товаров ${mine.size - before} — в сравнение и базу не идут`);
    }


    // Лучшее совпадение карточки с каждым своим оригиналом: сначала по вердикту сверки, затем по проценту.
    const RANK = { copy: 2, maybe: 1, no: 0 };
    const judge = (product, hashed) => {
      let best = null;
      for (const o of origList) {
        const m = bestImageMatch(o.images, hashed);
        const photo = m?.percent ?? 0;
        const verdict = m?.verdict || 'no';
        const text = product.description ? textSimilarity(o.description, product.description) : 0;
        const key = RANK[verdict] * 1000 + Math.max(photo, text);
        if (!best || key > best.key) best = { original: o, photo, text, verdict, key, m, pair: m ? { mine: m.mine, theirs: m.theirs } : null };
      }
      return best;
    };
    const hashCache = new Map(); // одно и то же фото плитки не скачиваем дважды (выдача → отсев)
    const hashAll = async (urls, limit) => {
      const out = [];
      for (const url of urls.slice(0, limit)) {
        try {
          if (!hashCache.has(url)) hashCache.set(url, imageHashes(await client.imagePixels(await client.imageBytes(url))));
          out.push({ url, h: hashCache.get(url) });
        } catch { /* битое фото */ }
      }
      return out;
    };

    // ИИ-помощник для спорных пар (если есть ключ). Без ключа — робот работает только алгоритмом.
    // Какой ИИ: выбран в настройках («ИИ для проверки»), ключ — с сервера (поле ключа у каждого ИИ).
    // Старый способ — ключ Claude в config.json компьютера или ANTHROPIC_API_KEY.
    let aiCfg = settings.aiProvider === 'none' ? null : (data.ai?.key ? data.ai : null);
    if (!aiCfg && settings.aiProvider === 'anthropic' && aiKey) aiCfg = { provider: 'anthropic', key: aiKey, model: settings.aiModels.anthropic };
    if (settings.aiProvider !== 'none' && !aiCfg) log(`ИИ выбран (${PROVIDERS[settings.aiProvider]?.name}), но ключ не введён — работаю алгоритмом`);
    const ai = aiCfg ? await makeJudge({ ai: aiCfg, maxCalls: settings.aiMaxPerRun, log }) : null;
    if (ai) log(`ИИ-проверка спорных пар включена (${PROVIDERS[aiCfg.provider].name}, ${ai.model}, не больше ${settings.aiMaxPerRun} обращений)`);
    // ИИ-агент по выдаче поиска по фото: одна страница выдачи (до 12 плиток) — один запрос.
    const agent = aiCfg && settings.photoSearch ? await makeAgent({ ai: aiCfg, maxCalls: settings.maxPagesPerRun, log }) : null;
    if (agent) log(`ИИ-агент смотрит выдачу поиска по фото (${agent.model}, страница — один запрос)`);
    const askAi = async (pair) => {
      if (!ai || !pair?.mine || !pair?.theirs) return null;
      try {
        const [a, b] = await Promise.all([client.imageBytes(pair.mine), client.imageBytes(pair.theirs)]);
        return await ai(await client.thumbJpeg(a), await client.thumbJpeg(b), `${pair.mine}|${pair.theirs}`);
      } catch (e) { if (e instanceof BlockedError) throw e; return null; }
    };

    // --- 2. Перепроверка найденных ---
    const now = new Date();
    // Спорные, найденные по старым правилам, перепроверяются сразу (даже если найдены сегодня).
    const oldDisputed = (x) => x.status === 'new' && /спорное/i.test(x.how || '') && x.rulesV !== RULES_V && !x.archived;
    const toRecheck = Object.values(suspects).filter((x) => needsRecheck(x, now) || oldDisputed(x));
    setStage(2, 'Перепроверка найденных копий', toRecheck.length);
    let falseCleared = 0;
    for (const [k, s] of toRecheck.entries()) {
      stage.done = k;
      await progress(`Перепроверка: ${s.sku}`);
      let check;
      try {
        const known = String(s.url || '').replace(/^https:\/\/www\.ozon\.ru/, '');
        const { pages } = await client.productPages(s.sku, 0, /\/product\/[^/]*-\d+\/?$/.test(known) ? known : '');
        const p = pages[0]?.notFound ? { exists: false } : extractProduct(pages, s.sku);
        check = { exists: p.exists, rulesV: RULES_V };
        if (p.exists) {
          const o = fresh[s.originalSku] || originals[s.originalSku];
          const hashed = await hashAll(p.images, 10);
          if (o?.images?.length && hashed.length) {
            const m = bestImageMatch(o.images, hashed);
            check.photoPercent = m?.percent ?? 0;
            check.verdict = m?.verdict || 'no';
            // Старая находка, где «моё» фото было чужим (его больше нет в своей карточке), и сейчас не копия.
            if (s.status === 'new' && s.pair?.mine && !o.images.some((i) => i.url === s.pair.mine) && check.verdict !== 'copy') check.falseMatch = true;
            // Спорная находка, которую новые правила не пропустили бы (цвет другой или ничего, кроме узора, не сходится).
            else if (s.status === 'new' && /спорное/i.test(s.how || '') && !/копия/.test(s.how || '') && check.verdict !== 'copy') {
              const nMatch = hashed.filter((x) => o.images.some((i) => i.h && compareImages(i.h, x.h).verdict !== 'no')).length;
              const title = titleSimilarity(baseTitle(o.title), baseTitle(p.title));
              if (check.verdict === 'no') { check.falseMatch = true; check.falseReason = 'спорное фото — по новой сверке (с цветом) не похоже'; }
              else if (!topicSupport({ title, text: s.textPercent || 0, nMatch }, settings.minText)) { check.falseMatch = true; check.falseReason = `спорное фото, а название (${title} %), описание и остальные фото не похожи — чужой товар`; }
            }
          }
        }
      } catch (e) {
        if (e instanceof BlockedError) throw e;
        check = { error: e.message };
      }
      const next = await repo.recheck(s.sku, check, settings.minPhoto);
      stats.rechecked++;
      if (check.falseMatch && next?.status === 'dismissed') { falseCleared++; log(`  ложная находка убрана: ${s.sku}`); }
      else if (s.state !== 'removed' && next?.state === 'removed') { stats.removed++; log(`✔ Удалена: ${s.sku}`); }
      if (s.state === 'removed' && next?.state === 'active') { stats.returned++; log(`! Вернулась в продажу: ${s.sku}`); }
    }
    if (falseCleared) { notes.push(`Робот сам убрал ложных находок: ${falseCleared} (в «Не копии», с причиной в истории)`); log(`Ложных находок убрано: ${falseCleared}`); }

    // --- 3. Кандидаты ---
    const cands = new Map();
    const done = new Set(); // уже проверенные в этом прогоне
    const add = (x, source, extra = {}) => {
      // seen.deleted — Марк удалил карточку из списка: больше не предлагаем.
      if (mine.has(x.sku) || suspects[x.sku] || done.has(x.sku) || seen[x.sku]?.deleted) return;
      const c = cands.get(x.sku) || { sku: x.sku, title: x.title, images: x.images, path: x.path || '', sources: new Set(), rank: 999, photoK: 99 };
      if (!c.images.length && x.images.length) c.images = x.images;
      if (!c.path && x.path) c.path = x.path;
      c.sources.add(source);
      if (extra.rank) c.rank = Math.min(c.rank, extra.rank);
      if (extra.photoK !== undefined) c.photoK = Math.min(c.photoK, extra.photoK);
      // Решение ИИ-агента по плитке: copy сильнее unsure сильнее no.
      if (extra.agent) { const R = { no: 1, unsure: 2, copy: 3 }; if (!c.agent || R[extra.agent] > R[c.agent]) c.agent = extra.agent; }
      cands.set(x.sku, c);
    };
    // Магазин целиком (до shopMaxPages страниц) + поиск ВНУТРИ магазина по словам нашей тематики
    // (shopQueries: «смола», «ча гао»…). Поиск внутри магазина важен: у больших магазинов
    // («Все для дома» и т. п.) первые страницы — посторонние товары, а копии лежат глубже.
    // Ответ — сколько товаров нашли.
    const scanShop = async (slug, name, addTo) => {
      let count = 0;
      const got = new Set();
      let first = null;
      for (let n = 1; n <= settings.shopMaxPages; n++) {
        if (outOfPages('проверку магазинов')) return count;
        await progress(`Магазин «${name}», страница ${n}`);
        const j = await client.pageJson(`/seller/${slug}/${n > 1 ? `?page=${n}` : ''}`);
        if (n === 1) first = j;
        const found = j.notFound ? [] : extractProducts(j);
        if (n === 1 && !found.length) log(`  магазин ${slug}: товаров на странице не нашёл (виджеты: ${Object.keys(j.widgetStates || {}).slice(0, 12).join(', ') || 'нет'})`);
        let fresh = 0;
        for (const x of found) { if (!got.has(x.sku)) { got.add(x.sku); count++; fresh++; } addTo(x, `магазин «${name}»`); }
        if (found.length < 5 || !fresh) break;
      }
      const id = sellerIdFrom(slug, first);
      if (!id) { log(`  магазин ${slug}: не нашёл номер продавца — поиск внутри магазина пропускаю`); return count; }
      let hits = 0;
      for (const q of settings.shopQueries) {
        for (let n = 1; n <= settings.shopSearchPages; n++) {
          if (outOfPages('проверку магазинов')) return count;
          await progress(`Магазин «${name}»: поиск «${q}»${n > 1 ? `, страница ${n}` : ''}`);
          const j = await client.pageJson(`/search/?text=${encodeURIComponent(q)}&seller=${id}${n > 1 ? `&page=${n}` : ''}`);
          const found = j.notFound ? [] : extractProducts(j);
          let fresh = 0;
          for (const x of found) { if (!got.has(x.sku)) { got.add(x.sku); count++; fresh++; hits++; } addTo(x, `${SHOP_SEARCH} «${name}»`); }
          if (!found.length || !fresh) break; // Ozon отдаёт ~8 товаров на страницу — идём, пока есть новые
        }
      }
      if (hits) log(`  магазин «${name}»: поиск внутри магазина добавил ${hits} товаров`);
      return count;
    };
    // --- 4. Отсев и подробная проверка (определено заранее: находки поиска по фото проверяются сразу после каждого фото) ---
    const today = mskDate(now);
    const origTitles = origList.map((o) => baseTitle(o.title));
    let seenNew = {};
    const markSeen = (c) => { seenNew[c.sku] = { img: c.images[0] || '', at: today, v: SEEN_V }; };
    const flushSeen = async () => { if (Object.keys(seenNew).length) { await repo.saveSeen(seenNew); seenNew = {}; } };
    const newShops = new Map();
    const foundNow = new Map(); // SKU → откуда найден в этом прогоне
    // магазины находок этого прогона → проверить целиком в этом же прогоне (newShops, строка выше)
    const learnedEx = examples(suspects); // отметки Марка «копия / не копия» — робот на них учится
    const model = learnModel(suspects);   // выученные пороги и веса признаков пары (только по самой паре фото)
    if (model.marks) log(`Обучение: отметок по спорным ${model.marks}${model.floor !== null ? `, нижний порог ${model.floor} %` : ''}${model.ceiling !== null ? `, верхний ${model.ceiling} %` : ''}${model.weights ? `, формула угадывает ${model.accuracy} %` : ''}`);

    // Одна карточка-кандидат: быстрый отсев по фото из выдачи, при подозрении — карточка целиком.
    const checkCandidate = async (c) => {
      done.add(c.sku);
      const fromPhoto = c.sources.has('по фото');
      const fromShop = [...c.sources].some((x) => x.startsWith('магазин'));
      // Нашёлся поиском по нашим словам внутри магазина с копиями — открываем всегда.
      const fromShopSearch = [...c.sources].some((x) => x.startsWith(SHOP_SEARCH));
      const fromQuery = [...c.sources].some((x) => x.startsWith('запрос'));
      const tile = await hashAll(c.images, 6);
      const quick = tile.length ? bestImageMatch(allMine, tile) : null;
      const titleSim = Math.max(0, ...origTitles.map((t) => titleSimilarity(t, baseTitle(c.title))));
      const fromKnown = c.sources.has(KNOWN);
      // ИИ-агент сказал по плитке «не копия», а пришла она только из поиска по фото и алгоритм не уверен —
      // не открываем (это краситель для свечей, чужой чай со своим фото и т. п.).
      const agentNo = c.agent === 'no' && fromPhoto && c.sources.size === 1 && !(quick && quick.verdict === 'copy');
      if (agentNo) { stats.agentNo = (stats.agentNo || 0) + 1; markSeen(c); return null; }
      const open = fromKnown || c.agent === 'copy' || c.agent === 'unsure' || (quick && quick.verdict !== 'no')
        // По 2-му, 3-му… фото: обложка в выдаче может быть своя у вора — верх выдачи смотрим целиком.
        || (fromPhoto && c.photoK > 0 && c.rank <= settings.photoDeepTop)
        // Магазин вора: товары нашей тематики открываем целиком — вор мог взять не обложку.
        // Плитка выдачи несёт ~6 фото карточки — по ним видно и копию 3-го слайда. Открываем, если
        // фото плитки похожи хоть немного или их слишком мало, чтобы судить.
        || (fromShopSearch && (c.images.length < 3 || (quick && quick.corr !== null && quick.corr >= 0.6)))
        || (fromShop && titleSim >= 30)
        // По запросам — только похожие названия (возможна копия описания).
        || (fromQuery && titleSim >= 50);
      if (!open) { markSeen(c); return null; }

      stats.detailed++;
      const { pages, path: realPath } = await client.productPages(c.sku, 1, c.path);
      if (pages[0]?.notFound) { markSeen(c); return null; }
      const p = extractProduct(pages, c.sku);
      p.link = realPath;
      if (!p.exists || isMySeller(settings, p, mySlugs)) { markSeen(c); return null; }
      const hashed = await hashAll(p.images, 12);
      const v = judge(p, hashed);
      if (!v) { markSeen(c); return null; }
      // Прошлые отметки Марка: такое же «их» фото уже было «не копией» или подтверждённой копией.
      const theirH = hashed.find((x) => x.url === v.pair?.theirs)?.h;
      const learned = v.verdict !== 'no' ? learnedVerdict(theirH, v.pair?.mine, learnedEx) : null;
      if (learned?.kind === 'not' && v.text < settings.minText) {
        log(`  ${c.sku}: такое же фото вы отметили «не копия» (SKU ${learned.sku}) — пропускаю`);
        stats.learnedSkip++; markSeen(c); return null;
      }
      // Признаки пары — для обучения на отметках Марка (хранятся в находке).
      const theirsH = hashed.map((x) => x.h);
      const nMatch = theirsH.filter((h) => v.original.images.some((i) => i.h && compareImages(i.h, h).verdict !== 'no')).length;
      const features = { corr: v.m?.corr ?? null, color: v.m?.color ?? null, p: v.m?.p ?? null, nMatch, title: titleSimilarity(baseTitle(v.original.title), baseTitle(p.title)), text: v.text };
      let how = '';
      if (learned?.kind === 'copy') { how = `то же фото, что у подтверждённой копии ${learned.sku}`; stats.learnedCopy++; } else
      if (v.verdict === 'copy') how = 'фото совпадает уверенно';
      else if (c.sscd !== undefined && c.agent === 'copy') { how = `нейросеть: копия (${Math.round(c.sscd * 100)} %) — проверьте глазами`; stats.sscdFound = (stats.sscdFound || 0) + 1; }
      else if (c.agent === 'copy') { how = 'ИИ-агент по выдаче поиска по фото: копия'; stats.agentCopy = (stats.agentCopy || 0) + 1; }
      else if (c.agent === 'unsure') { how = 'спорное фото — ИИ-агент не уверен — проверьте глазами'; stats.agentUnsure = (stats.agentUnsure || 0) + 1; }
      else if (v.verdict === 'maybe') {
        const a = await askAi(v.pair);
        if (a) {
          stats.ai = (stats.ai || 0) + 1;
          if (a.copy && a.confidence >= 60) how = `спорное фото, ИИ: копия (${a.confidence} %)`;
          else log(`  ${c.sku}: спорное фото, ИИ: не копия (${a.confidence} %)`);
        } else {
          // Решение Марка 01.12.2026: без ИИ ВСЕ спорные находки — к нему на «Проверку глазами»
          // (бесплатно). Раньше спорные ниже minPhoto отбрасывались — терялись переделанные слайды.
          // Выученное по его отметкам (только по самой паре фото) может убрать явно «не копию»
          // или пометить «скорее копия».
          if (!topicSupport(features, settings.minText)) {
            log(`  ${c.sku}: спорное фото ${v.photo} %, но название (${features.title} %), описание и остальные фото не похожи — пропускаю`);
            stats.maybeSkipped = (stats.maybeSkipped || 0) + 1; markSeen(c); return null;
          }
          const m = applyModel(model, { photoPercent: v.photo, features, pair: v.pair });
          if (m?.skip && v.text < settings.minText) {
            log(`  ${c.sku}: спорное фото ${v.photo} % — ${m.skip}, пропускаю`);
            stats.learnedSkip++; markSeen(c); return null;
          }
          how = m?.boost ? `спорное фото — ${m.boost} — проверьте глазами` : 'спорное фото — проверьте глазами';
        }
      }
      if (!how && v.text >= settings.minText) how = 'совпадает описание';
      if (!how && v.verdict === 'maybe') stats.maybeSkipped = (stats.maybeSkipped || 0) + 1;
      // Из списка «Известные нарушители» — добавляем всегда (вы уже видели копию сами), с честной пометкой.
      if (!how && fromKnown) how = v.verdict === 'no' ? 'из вашего списка нарушителей — фото робот не узнал, проверьте' : 'из вашего списка нарушителей — спорное фото';
      if (!how) { markSeen(c); return null; }
      const s = newSuspect({ sku: c.sku, now, source: [...c.sources].join(', '), match: { photo: v.photo, text: v.text, pair: v.pair ? { ...v.pair, th: theirH } : null, how, features, rulesV: RULES_V }, product: p, original: v.original });
      await repo.addSuspect(s);
      foundNow.set(c.sku, s.source);
      stats.found++;
      log(`★ Найдена копия ${c.sku} (оригинал ${v.original.sku}): фото ${v.photo} %, текст ${v.text} %, ${how}, продавец «${p.seller}»`);
      const slug = sellerSlug(p.sellerUrl);
      const sure = v.verdict === 'copy' || how.startsWith('спорное фото, ИИ') || how.startsWith('ИИ-агент') || learned?.kind === 'copy';
      // Магазин найденной копии — проверить целиком в этом же прогоне (уверенные — первыми).
      // Только уверенные копии: спорная находка магазин целиком не открывает (магазин — после вашей отметки «Копия»).
      if (sure && slug && !mySlugs.includes(slug) && !newShops.has(slug)) newShops.set(slug, { name: p.seller || slug, sure });
      return s;
    };

    const runList = async (list, title) => {
      setStage(5, title, list.length);
      for (const [i, c] of list.entries()) {
        if (outOfPages('проверку кандидатов')) break;
        stage.done = i;
        await progress(`${title}: ${i + 1} из ${list.length}`);
        await checkCandidate(c);
        if (i % 10 === 9) await flushSeen();
      }
      await flushSeen();
    };
    const notSeen = (c) => {
      // v: SEEN_V — проверено текущими правилами (3 — с 01.12.2026: товары магазинов с копиями открываются
      // шире); старые отметки проверяем заново (это дёшево:
      // сначала только фото из выдачи, карточка открывается лишь при подозрении).
      const s = seen[c.sku];
      return !(s && s.v === SEEN_V && s.img === (c.images[0] || '') && daysBetween(s.at, today) < 30);
    };
    // Нейросеть по ссылкам Марка (01.12.2026): выдача по ссылке → каждая плитка сверяется с его фото алгоритмом
    // и нейросетью SSCD (журнал по каждой плитке) → похожие сразу открываются как обычные кандидаты:
    // карточка, SKU, магазин, запись в список. Свои товары пропускаются.
    if (settings.sscdCheck && !settings.checkLinks.length) { log('! Проверка нейросети включена, но ссылок нет — вставьте их в «Ссылки для проверки» и сохраните настройки'); notes.push('Проверка нейросети: нет ссылок'); }
    else if (!settings.sscdCheck) log(`Проверка нейросети выключена${settings.checkLinks.length ? ` (ссылок ${settings.checkLinks.length}, галочка не стоит)` : ''}`);
    if (settings.sscdCheck && settings.checkLinks.length) {
      setStage(3, 'Нейросеть: выдача по вашей ссылке', settings.checkLinks.length);
      log(`Проверка нейросети: ссылок ${settings.checkLinks.length}, до ${settings.checkPages} стр. каждая`);
      try {
        const dir = modelDir || path.join(path.dirname(logFile), 'models');
        const net = await loadNet({ dir, log });
        let already = 0; const found0 = stats.found;
        const res = await runSscdCheck({
          client, net, links: settings.checkLinks, allMine, mine, pages: settings.checkPages, stopAfter: settings.photoStopEmpty, log, progress,
          csvFile: path.join(path.dirname(logFile), `sscd-check-${mskDate(new Date())}.csv`),
          // Похожая плитка — сразу открыть карточку и записать в список (★ в журнале).
          onRow: async (r) => {
            if (r.net !== 'copy' && r.algo === 'no') return;
            if (suspects[r.sku]) { already++; log(`      ${r.sku}: уже в вашем списке находок`); return; }
            add(r.item, 'по фото', { rank: r.rank || 1, photoK: 0, agent: r.net === 'copy' ? 'copy' : undefined });
            const c = cands.get(r.sku);
            if (!c || done.has(c.sku)) return;
            c.sscd = r.cos;
            if (outOfPages('проверку находок нейросети')) return;
            const before = stats.found;
            await checkCandidate(c);
            if (stats.found === before) log(`      ${r.sku}: карточку открыл — не записываю (свой магазин, удалена или не похожа целиком)`);
            await flushSeen();
          },
        });
        log(`Нейросеть: записано новых копий ${stats.found - found0}, уже были в списке ${already}`);
        notes.push(res.note);
        stats.sscd = { rows: res.rows, algo: res.algo, net: res.net, onlyNet: res.onlyNet, onlyAlgo: res.onlyAlgo };
      } catch (e) {
        if (e instanceof BlockedError) throw e;
        notes.push(`Проверка нейросети не удалась: ${e.message}`);
        log(`! Проверка нейросети не удалась: ${e.message}`);
      }
      await progress(undefined, true);
    }

    // Главный способ — поиск по фото. По одной группе своих товаров: обложка — каждый прогон,
    // остальные фото — по очереди (photoExtraPerRun за прогон).
    const photoJobs = settings.photoSearch ? photoPlan(groups, settings, now) : [];
    setStage(3, 'Поиск похожих по фото', photoJobs.length);
    let photoOk = true;
    for (const [k, job] of photoJobs.entries()) {
      if (!photoOk) break;
      stage.done = k;
      const label = `${job.group.rep}${job.group.skus.length > 1 ? ` (группа из ${job.group.skus.length})` : ''}, ${job.k ? `фото ${job.k + 1}` : 'обложка'}`;
      await progress(`Поиск по фото: ${label}`);
      try {
        const mineBytes = await client.imageBytes(job.img.url);
        const mineH = imageHashes(await client.imagePixels(mineBytes));
        const mineJ = agent ? await client.thumbJpeg(mineBytes, 256) : null;
        const verdicts = new Map(); // SKU → решение агента
        let pageCopies = 0; let pageMaybe = 0;
        // Каждая страница выдачи: свои SKU — мимо; плитку сверяем с искомым фото алгоритмом,
        // а если есть ключ — агент смотрит все плитки страницы разом. Страница «похожая», если есть
        // хоть одна копия/спорная — по ней решаем, листать ли дальше.
        const onPage = async (items, n) => {
          const own = items.filter((x) => mine.has(x.sku)).length;
          const theirs = items.filter((x) => !mine.has(x.sku) && x.images?.length);
          let hit = false;
          const algo = []; const thumbs = [];
          for (const x of theirs) {
            // Обложка плитки скачивается один раз: отпечаток для алгоритма и уменьшенная копия для агента.
            let v = 'no'; let th = '';
            try {
              const b = await client.imageBytes(x.images[0]);
              if (!hashCache.has(x.images[0])) hashCache.set(x.images[0], imageHashes(await client.imagePixels(b)));
              v = compareImages(mineH, hashCache.get(x.images[0])).verdict;
              if (agent) th = await client.thumbJpeg(b, 200);
            } catch (e) { if (e instanceof BlockedError) throw e; }
            algo.push(v); thumbs.push(th);
            if (v !== 'no') hit = true;
          }
          if (agent && theirs.length) {
            const ok = theirs.filter((_, k) => thumbs[k]);
            const res = await agent(mineJ, thumbs.filter(Boolean));
            if (res) {
              hit = false;
              ok.forEach((x, k) => { verdicts.set(x.sku, res[k]); if (res[k] !== 'no') hit = true; });
              const cnt = (v) => res.filter((x) => x === v).length;
              log(`    стр. ${n}: чужих плиток ${theirs.length}${own ? ` (своих пропущено ${own})` : ''}, ИИ — копий ${cnt('copy')}, не уверен ${cnt('unsure')}, нет ${cnt('no')}; алгоритм — копий ${algo.filter((x) => x === 'copy').length}, спорных ${algo.filter((x) => x === 'maybe').length}`);
              theirs.forEach((x, k) => { if (algo[k] === 'copy') hit = true; });
            }
          }
          if (!agent) log(`    стр. ${n}: чужих плиток ${theirs.length}${own ? ` (своих пропущено ${own})` : ''}, алгоритм — копий ${algo.filter((x) => x === 'copy').length}, спорных ${algo.filter((x) => x === 'maybe').length}`);
          theirs.forEach((x, k) => { if (algo[k] === 'copy' || verdicts.get(x.sku) === 'copy') pageCopies++; else if (algo[k] === 'maybe' || verdicts.get(x.sku) === 'unsure') pageMaybe++; });
          return hit;
        };
        const found = await client.photoSearch(mineBytes, job.img.url, settings.photoResultPages, { onPage, stopAfter: settings.photoStopEmpty });
        if (!found) { photoOk = false; notes.push('Поиск по фото Ozon не сработал — подробности в журнале'); log('! Поиск по фото не сработал — подробности выше, остальные способы продолжаю'); break; }
        found.forEach((x) => add(x, 'по фото', { rank: x.rank, photoK: job.k, agent: verdicts.get(x.sku) }));
        log(`Поиск по фото (${label}): ${found.length} товаров, страниц ${found.at(-1)?.page || 0}; похоже на копию по плитке: ${pageCopies}, спорных: ${pageMaybe}${agent ? ' (решал ИИ-агент)' : ''}`);
        // Сразу проверяем находки этого фото (раньше — только после всех фото, и часами в списке был 0).
        const now4 = [...new Set(found.map((x) => x.sku))].map((sku) => cands.get(sku)).filter((c) => c && !done.has(c.sku) && notSeen(c)).sort((a, b) => a.rank - b.rank);
        if (now4.length) { await runList(now4, `Проверка находок по фото (${label})`); setStage(3, 'Поиск похожих по фото', photoJobs.length); stage.done = k; }
      } catch (e) {
        if (e instanceof BlockedError) throw e;
        photoOk = false; notes.push(`Поиск по фото: ${e.message}`); log(`! Поиск по фото: ${e.message}`);
      }
    }

    // Порядок (01.12.2026): сначала поиск по фото (главный способ, находки проверяются сразу), потом магазины.
    // Магазины нарушителей, «на контроле» и «под подозрением» (идея Марка 28.11 и 30.11.2026, исправлено 01.12.2026):
    // копии продаёт небольшое число магазинов. Нарушитель и «на контроле» — целиком раз в неделю;
    // магазин, где пока есть только непроверенные находки, — один раз (не больше SUSPECT_SHOPS_PER_RUN за прогон).
    const allShops = sellersSummary(Object.values(suspects), sellersData, now).filter((x) => x.due && !mySlugs.includes(x.slug));
    const shops = [...allShops.filter((x) => x.thief || x.watch), ...allShops.filter((x) => !x.thief && !x.watch).slice(0, SUSPECT_SHOPS_PER_RUN)];
    setStage(4, 'Магазины нарушителей', shops.length);
    est += shops.length * 3;
    const scannedShops = new Set();
    for (const [k, shop] of shops.entries()) {
      stage.done = k;
      const count = await scanShop(shop.slug, shop.name, add);
      scannedShops.add(shop.slug);
      log(`Магазин ${shop.thief ? 'нарушителя' : shop.watch ? 'на контроле' : 'под подозрением'} «${shop.name}»: товаров ${count}`);
      await repo.saveSeller(shop.slug, { name: shop.name, lastScan: mskDate(now), scanned: count, rescan: false });
    }

    for (const x of similarPool.values()) add(x, 'похожие');
    if (settings.similarBlocks) log(`Рекомендации Ozon в своих карточках («Похожие», «Аналоги», лента): ${similarPool.size} товаров`);
    setStage(4, 'Поиск по запросам', settings.searchByQueries ? settings.queries.length : 0);

    const { top, deep, dayIndex } = pagesForDay(settings, now);
    if (settings.searchByQueries) log(`Выдача: страницы ${top.join(', ')}${deep.length ? ` + глубокая порция ${deep[0]}–${deep.at(-1)} (день ${dayIndex + 1} из ${settings.cycleDays})` : ''}`);
    for (const [k, q] of (settings.searchByQueries ? settings.queries : []).entries()) {
      stage.done = k;
      for (const n of [...top, ...deep]) {
        await progress(`Запрос «${q}», страница ${n}`);
        const j = await client.pageJson(`/search/?text=${encodeURIComponent(q)}&page=${n}`);
        const found = j.notFound ? [] : extractProducts(j);
        found.forEach((x) => add(x, `запрос «${q}»`));
        if (found.length < 5) break; // выдача кончилась
      }
    }

    // Сначала самые многообещающие: из поиска по фото (по месту в выдаче), потом магазины, потом остальное.
    const order = (c) => (c.sources.has('по фото') ? c.rank : 500) + ([...c.sources].some((x) => x.startsWith('магазин')) ? 0 : 100);
    const todo = [...cands.values()].filter(notSeen).sort((a, b) => order(a) - order(b));
    stats.candidates = todo.length;
    est = (client?.pages || 0) + Math.ceil(todo.length * 0.35) * 2 + 2;
    log(`Кандидатов: ${cands.size}, новых для проверки: ${todo.length}`);
    await runList(todo, 'Подробная проверка кандидатов');

    // «Известные нарушители» (настройка): мерка полноты — сколько из них робот нашёл САМ (по фото,
    // в магазинах, в «Похожих»). Не найденные сам — открываем напрямую: их магазины тоже проверятся.
    if (settings.knownSkus.length) {
      const self = settings.knownSkus.filter((sku) => (suspects[sku] && !String(suspects[sku].source || '').includes(KNOWN)) || foundNow.has(sku));
      const left = settings.knownSkus.filter((sku) => !suspects[sku] && !foundNow.has(sku) && !mine.has(sku) && !seen[sku]?.deleted);
      await runList(left.map((sku) => ({ sku, title: '', images: [], path: '', sources: new Set([KNOWN]), rank: 999, photoK: 99 })), 'Известные нарушители');
      const t = `Известные нарушители (${settings.knownSkus.length}): робот сам нашёл ${self.length}, добавлено из списка ${left.length}`;
      notes.push(t); log(t);
    }

    // Нашли уверенную копию → сразу весь магазин этого продавца (и потом раз в неделю).
    if (settings.autoShopScan) {
      const known = Object.fromEntries(sellersSummary(Object.values(suspects), sellersData, now).map((x) => [x.slug, x]));
      const queue = [...newShops.entries()].sort((a, b) => Number(Boolean(b[1].sure)) - Number(Boolean(a[1].sure))).map(([slug, x]) => [slug, x.name, x.sure]).filter(([slug]) => !scannedShops.has(slug) && known[slug]?.status !== 'ok'
        && !(known[slug]?.lastScan && daysBetween(known[slug].lastScan, today) < 7)).slice(0, AUTO_SHOPS_PER_RUN);
      for (const [slug, name, sure] of queue) {
        if (outOfPages('проверку магазинов')) break;
        const more = new Map();
        const count = await scanShop(slug, name, (x, source) => {
          if (mine.has(x.sku) || suspects[x.sku] || done.has(x.sku) || seen[x.sku]?.deleted) return;
          if (!more.has(x.sku)) more.set(x.sku, { sku: x.sku, title: x.title, images: x.images, path: x.path || '', sources: new Set([source]), rank: 999, photoK: 99 });
        });
        scannedShops.add(slug);
        const status = sellersData[slug]?.status;
        // На контроль (раз в неделю) — только магазин с уверенной копией; остальные — «под подозрением».
        await repo.saveSeller(slug, { name, lastScan: today, scanned: count, rescan: false, ...(status || !sure ? {} : { status: 'watch' }) });
        log(`Магазин «${name}» ${sure ? 'взят на контроль' : 'проверен целиком'}: товаров ${count}, проверяю их`);
        if (sure) notes.push(`Магазин «${name}» взят на контроль`);
        await runList([...more.values()].filter(notSeen), `Магазин «${name}»`);
      }
    }
    if (stats.maybeSkipped) {
      const t = `Спорных фото (похоже, но не уверенно) отброшено: ${stats.maybeSkipped}${ai ? '' : ' — с ключом ИИ робот проверил бы их'}`;
      notes.push(t); log(t);
    }
    if (stats.learnedSkip || stats.learnedCopy) log(`По вашим прошлым отметкам: пропущено «не копий» ${stats.learnedSkip}, узнано копий ${stats.learnedCopy}`);
    if (ai) { const a = ai.stats(); log(`ИИ: обращений ${a.calls}, токенов ${a.inTok} + ${a.outTok}`); }
    if (agent) {
      const a = agent.stats();
      const t = `ИИ-агент: страниц выдачи ${a.calls}, копий ${stats.agentCopy || 0}, спорных ${stats.agentUnsure || 0}, отсеял ${stats.agentNo || 0}; токенов ${a.inTok} + ${a.outTok}${a.usd !== null && a.usd !== undefined ? ` ≈ $${a.usd.toFixed(3)}` : ''} (${a.model})`;
      log(t); notes.push(t);
    }
  } catch (e) {
    error = e.message;
    log(`ОШИБКА: ${e.message}`);
    if (!(e instanceof BlockedError) && !e.fatal) console.error(e);
  } finally {
    clearInterval(beat);
    stats.pages = client?.pages || 0; stats.images = client?.images || 0;
    await client?.close();
    log(`Готово: страниц ${stats.pages}, фото ${stats.images}, новых копий ${stats.found}, перепроверено ${stats.rechecked}, удалено ${stats.removed}.`);
    const run = { startedAt, finishedAt: new Date().toISOString(), where, version: APP_VERSION, ...stats, notes, error };
    try {
      await repo.addRun(run);
      const text = buf; buf = '';
      await repo.progress({ running: false }, text, firstSend);
    } catch (e) { console.error(`Итог прогона не отправлен: ${e.message}`); }
    if (existsSync(lockFile)) unlinkSync(lockFile);
  }
  return { error, stats };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  mkdirSync(DIR, { recursive: true });
  main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
}
