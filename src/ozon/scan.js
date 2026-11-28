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
import { newSuspect, needsRecheck } from '../common/lifecycle.js';
import { extractProducts, extractProduct } from './parse.js';
import { normalizeSettings, pagesForDay, isMySeller } from './settings.js';
import { OzonClient, BlockedError } from './client.js';
import { DIR, FILES, scanRunning } from './files.js';
import { localRepo } from './repo.js';

// repo — откуда данные (localRepo / remoteRepo); clientOptions — настройки браузера;
// lockFile/logFile — свои файлы на этом компьютере; where — подпись в журнале.
export async function main({ repo = localRepo(), clientOptions = {}, lockFile = FILES.lock, logFile = FILES.log, where = 'сервер' } = {}) {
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
  const stats = { pages: 0, images: 0, candidates: 0, detailed: 0, found: 0, rechecked: 0, removed: 0, returned: 0 };
  const notes = [];
  let error = '';
  let client = null;
  let step = '';
  // Этап (1–4) и примерная оценка, сколько страниц Ozon откроет прогон, — для «осталось ≈ N мин».
  let stage = { n: 0, of: 4, name: 'Подготовка', done: 0, total: 0 };
  let est = 0;
  const setStage = (n, name, total) => { stage = { n, of: 4, name, done: 0, total }; };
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
    log(`Запуск (${where})`);
    await progress('Загружаю настройки', true);
    const data = await repo.bundle();
    const settings = normalizeSettings(data.settings);
    const originals = data.originals || {};
    const suspects = data.suspects || {};
    const seen = data.seen || {};
    const { top: topP, deep: deepP } = pagesForDay(settings, new Date());
    const rechecks = Object.values(suspects).filter((x) => needsRecheck(x, new Date())).length;
    est = settings.mySkus.length * (settings.similarBlocks ? 3 : 1) + rechecks
      + (settings.photoSearch ? settings.mySkus.length * 2 : 0) + settings.queries.length * (topP.length + deepP.length) + 30;

    client = new OzonClient({
      delayMinSec: settings.delayMinSec, delayMaxSec: settings.delayMaxSec, maxPages: settings.maxPagesPerRun,
      blockPauseMin: Number(process.env.BLOCK_PAUSE_MIN || 40), proxy: process.env.OZON_PROXY || '', log,
      debugDir: path.join(path.dirname(logFile), 'debug'), chromePath: process.env.CHROME_PATH || '',
      onWait: (s) => progress(s, true),
      ...clientOptions,
    });
    await progress('Открываю Ozon', true);
    log('Открываю Ozon в браузере…');
    await client.start();

    // --- 1. Оригиналы ---
    const similarPool = new Map();
    const mine = new Set(settings.mySkus);
    setStage(1, 'Свои карточки', settings.mySkus.length);
    for (const [k, sku] of settings.mySkus.entries()) {
      stage.done = k;
      await progress(`Свои карточки: ${sku}`);
      const pages = await client.pageWithNext(`/product/${sku}/`, settings.similarBlocks ? 2 : 0);
      const p = extractProduct(pages, sku);
      if (!p.exists) { notes.push(`Свою карточку ${sku} не удалось прочитать`); log(`! Своя карточка ${sku} не прочиталась`); continue; }
      const old = originals[sku] || { images: [] };
      const known = new Map((old.images || []).map((i) => [i.url, i.h]));
      const images = [];
      for (const url of p.images.slice(0, 15)) {
        let h = known.get(url);
        if (!h) { try { h = imageHashes(await client.imagePixels(await client.imageBytes(url))); } catch (e) { log(`  фото не прочиталось: ${e.message}`); } }
        if (h) images.push({ url, h });
      }
      originals[sku] = { sku, title: p.title, description: p.description || old.description || '', images: images.length ? images : old.images, updatedAt: startedAt };
      log(`Своя карточка ${sku}: ${images.length} фото, «${p.title.slice(0, 60)}»`);
      if (settings.similarBlocks) {
        for (const j of pages) for (const x of extractProducts(j)) if (!mine.has(x.sku) && !similarPool.has(x.sku)) similarPool.set(x.sku, x);
      }
    }
    const fresh = Object.fromEntries(Object.entries(originals).filter(([k]) => settings.mySkus.includes(k)));
    await repo.saveOriginals(fresh);
    const origList = Object.values(fresh).filter((o) => o.images?.length);
    if (!origList.length) throw new Error('Не прочиталась ни одна своя карточка — сравнивать не с чем');
    const allMine = origList.flatMap((o) => o.images.map((i) => ({ ...i, sku: o.sku })));

    const judge = (product, hashed) => {
      let best = null;
      for (const o of origList) {
        const m = bestImageMatch(o.images, hashed);
        const photo = m?.percent ?? 0;
        const text = product.description ? textSimilarity(o.description, product.description) : 0;
        const score = Math.max(photo, text);
        if (!best || score > best.score) best = { original: o, photo, text, score, pair: m ? { mine: m.mine, theirs: m.theirs } : null };
      }
      return best;
    };
    const hashAll = async (urls, limit) => {
      const out = [];
      for (const url of urls.slice(0, limit)) {
        try { out.push({ url, h: imageHashes(await client.imagePixels(await client.imageBytes(url))) }); } catch { /* битое фото */ }
      }
      return out;
    };

    // --- 2. Перепроверка найденных ---
    const now = new Date();
    const toRecheck = Object.values(suspects).filter((x) => needsRecheck(x, now));
    setStage(2, 'Перепроверка найденных копий', toRecheck.length);
    for (const [k, s] of toRecheck.entries()) {
      stage.done = k;
      await progress(`Перепроверка: ${s.sku}`);
      let check;
      try {
        const pages = await client.pageWithNext(`/product/${s.sku}/`, 0);
        const p = pages[0]?.notFound ? { exists: false } : extractProduct(pages, s.sku);
        check = { exists: p.exists };
        if (p.exists) {
          const o = originals[s.originalSku];
          const hashed = await hashAll(p.images, 10);
          if (o?.images?.length && hashed.length) check.photoPercent = bestImageMatch(o.images, hashed)?.percent ?? 0;
        }
      } catch (e) {
        if (e instanceof BlockedError) throw e;
        check = { error: e.message };
      }
      const next = await repo.recheck(s.sku, check, settings.minPhoto);
      stats.rechecked++;
      if (s.state !== 'removed' && next?.state === 'removed') { stats.removed++; log(`✔ Удалена: ${s.sku}`); }
      if (s.state === 'removed' && next?.state === 'active') { stats.returned++; log(`! Вернулась в продажу: ${s.sku}`); }
    }

    // --- 3. Кандидаты ---
    const cands = new Map();
    const add = (x, source) => {
      if (mine.has(x.sku) || suspects[x.sku]) return;
      const c = cands.get(x.sku) || { sku: x.sku, title: x.title, images: x.images, sources: new Set() };
      if (!c.images.length && x.images.length) c.images = x.images;
      c.sources.add(source);
      cands.set(x.sku, c);
    };
    setStage(3, 'Поиск кандидатов', settings.queries.length);
    for (const x of similarPool.values()) add(x, 'похожие');
    log(`«Похожие товары» на своих карточках: ${similarPool.size}`);

    if (settings.photoSearch) {
      let photoOk = true;
      for (const o of origList) {
        for (const img of o.images.slice(0, 2)) {
          if (!photoOk) break;
          await progress(`Поиск по фото: ${o.sku}`);
          try {
            const j = await client.photoSearch(await client.imageBytes(img.url));
            if (!j) { photoOk = false; notes.push('Поиск по фото Ozon не сработал — пропущен'); log('! Поиск по фото не сработал, пропускаю этот способ'); break; }
            const found = extractProducts(j);
            found.forEach((x) => add(x, 'по фото'));
            log(`Поиск по фото (${o.sku}): ${found.length} товаров`);
          } catch (e) {
            if (e instanceof BlockedError) throw e;
            photoOk = false; notes.push(`Поиск по фото: ${e.message}`); log(`! Поиск по фото: ${e.message}`);
          }
        }
      }
    }

    const { top, deep, dayIndex } = pagesForDay(settings, now);
    log(`Выдача: страницы ${top.join(', ')}${deep.length ? ` + глубокая порция ${deep[0]}–${deep.at(-1)} (день ${dayIndex + 1} из ${settings.cycleDays})` : ''}`);
    for (const [k, q] of settings.queries.entries()) {
      stage.done = k;
      for (const n of [...top, ...deep]) {
        await progress(`Запрос «${q}», страница ${n}`);
        const j = await client.pageJson(`/search/?text=${encodeURIComponent(q)}&page=${n}`);
        const found = j.notFound ? [] : extractProducts(j);
        found.forEach((x) => add(x, `запрос «${q}»`));
        if (found.length < 5) break; // выдача кончилась
      }
    }

    // --- 4. Отсев и подробная проверка ---
    const today = mskDate(now);
    const todo = [...cands.values()].filter((c) => {
      const s = seen[c.sku];
      return !(s && s.img === (c.images[0] || '') && daysBetween(s.at, today) < 30);
    });
    stats.candidates = todo.length;
    setStage(4, 'Подробная проверка кандидатов', todo.length);
    est = (client?.pages || 0) + Math.ceil(todo.length * 0.35) * 2 + 2;
    log(`Кандидатов: ${cands.size}, новых для проверки: ${todo.length}`);
    const origTitles = origList.map((o) => o.title);
    let seenNew = {};
    const markSeen = (c) => { seenNew[c.sku] = { img: c.images[0] || '', at: today }; };
    const flushSeen = async () => { if (Object.keys(seenNew).length) { await repo.saveSeen(seenNew); seenNew = {}; } };

    for (const [i, c] of todo.entries()) {
      stage.done = i;
      await progress(`Проверка ${i + 1} из ${todo.length}`);
      const strongSource = c.sources.has('похожие') || c.sources.has('по фото');
      const tile = await hashAll(c.images, 4);
      const quick = tile.length ? bestImageMatch(allMine, tile)?.percent ?? 0 : 0;
      const titleSim = Math.max(0, ...origTitles.map((t) => titleSimilarity(t, c.title)));
      if (quick < settings.minPhoto - 15 && titleSim < 50 && !(strongSource && quick >= settings.minPhoto - 30)) { markSeen(c); continue; }

      stats.detailed++;
      const pages = await client.pageWithNext(`/product/${c.sku}/`, 1);
      if (pages[0]?.notFound) { markSeen(c); continue; }
      const p = extractProduct(pages, c.sku);
      if (!p.exists || isMySeller(settings, p)) { markSeen(c); continue; }
      const hashed = await hashAll(p.images, 12);
      const v = judge(p, hashed);
      if (v && (v.photo >= settings.minPhoto || v.text >= settings.minText)) {
        const s = newSuspect({ sku: c.sku, now, source: [...c.sources].join(', '), match: { photo: v.photo, text: v.text, pair: v.pair }, product: p, original: v.original });
        await repo.addSuspect(s);
        stats.found++;
        log(`★ Найдена копия ${c.sku} (оригинал ${v.original.sku}): фото ${v.photo} %, текст ${v.text} %, продавец «${p.seller}»`);
      } else markSeen(c);
      if (i % 10 === 9) await flushSeen();
    }
    await flushSeen();
  } catch (e) {
    error = e.message;
    log(`ОШИБКА: ${e.message}`);
    if (!(e instanceof BlockedError) && !e.fatal) console.error(e);
  } finally {
    stats.pages = client?.pages || 0; stats.images = client?.images || 0;
    await client?.close();
    log(`Готово: страниц ${stats.pages}, фото ${stats.images}, новых копий ${stats.found}, перепроверено ${stats.rechecked}, удалено ${stats.removed}.`);
    const run = { startedAt, finishedAt: new Date().toISOString(), where, ...stats, notes, error };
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
