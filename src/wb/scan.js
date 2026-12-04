// Прогон робота по Wildberries — поиск копий ВАШИХ фото через «поиск по фото» ВБ (решение Марка 02.12.2026:
// «сначала ищем по фотографии и вообще делаем акцент на поиск по фотографии»).
//  На компьютере: node pc/scan-wb-pc.js (видимое окно Chrome, отдельный профиль робота ВБ).
//
// Порядок:
//  1. свои фото: из папки на компьютере (настройка «Папка с фото») или фото своих карточек Ozon,
//     скачанные в папку на компьютере (ВБ принимает только файл, адрес картинки не принимает);
//  2. отпечатки нейросети SSCD для своих фото (та же сеть и тот же порог 75 %, что у Ozon);
//  3. для каждого фото этого прогона: загрузка файла в поиск по фото ВБ (рамка — на всё фото),
//     данные ~250 товаров выдачи (артикул, название, продавец);
//  4. обложка каждого чужого товара → нейросеть → сходство с вашими фото; ≥ 75 % — запись в общий список
//     «Проверить» (статус «Новая», метка ВБ, артикул и продавец);
//  5. обложка не копия — фото внутри карточки (2-е … wb.innerPhotos+1-е): у первых wb.innerTop товаров выдачи
//     и у всех с обложкой 60–75 %, не больше wb.innerMaxPerRun фото за прогон (04.12.2026: вор ставит свою обложку,
//     а слайды и инфографику оставляет ваши). В находке theirPhoto — какое фото их карточки совпало.
import { appendFileSync, writeFileSync, mkdirSync, unlinkSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { mskDate, daysBetween } from '../common/env.js';
import { newSuspect } from '../common/lifecycle.js';
import { groupOriginals, parseGroups, photoPlan } from '../common/groups.js';
import { loadSscd, cosine } from '../common/sscd.js';
import { APP_VERSION } from '../common/version.js';
import { normalizeSettings } from '../ozon/settings.js';
import { BlockedError } from '../ozon/client.js';
import { scanRunning } from '../ozon/files.js';
import { isMineWb } from './settings.js';
import { WbClient } from './client.js';
import { productUrl, sellerUrl, wbKey, otherPhoto, PHOTO_EXT, wbPhotoPlan } from './parse.js';

const SEEN_V = 1; // версия правил отсева ВБ в памяти «уже проверено»

// Свои фото: [{ file, label, origSku, origTitle, mineUrl }] и план на этот прогон.
export async function ownPhotos({ wb, settings, originals, client, cacheDir, log, now = new Date() }) {
  if (wb.photoDir) {
    let files = [];
    try {
      const walk = (dir, depth) => {
        for (const f of readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, f.name);
          if (f.isDirectory() && depth < 1) walk(full, depth + 1);
          else if (f.isFile() && PHOTO_EXT.test(f.name)) files.push(full);
        }
      };
      walk(wb.photoDir, 0);
    } catch (e) { throw new Error(`папка с фото «${wb.photoDir}» не открылась: ${e.message}`); }
    files = files.sort((a, b) => a.localeCompare(b, 'ru')).filter((f) => { try { return statSync(f).size > 1000; } catch { return false; } });
    if (!files.length) throw new Error(`в папке «${wb.photoDir}» нет фото (jpg, png, webp)`);
    const all = files.map((f) => ({ file: f, label: path.basename(f), origSku: path.basename(f), origTitle: path.relative(wb.photoDir, f), mineUrl: '' }));
    log(`Свои фото: папка «${wb.photoDir}», фото ${all.length}`);
    return { all, plan: wbPhotoPlan(all, wb.photosPerRun, now) };
  }
  // Фото своих карточек Ozon (их отпечатки робот Ozon уже собрал): по одной группе товаров, без повторов.
  const list = Object.values(originals || {}).filter((o) => settings.mySkus.includes(o.sku) && o.images?.length);
  if (!list.length) throw new Error('нет своих фото: укажите папку с фото во вкладке «Wildberries» или сначала запустите робота Ozon (он прочитает ваши карточки)');
  const groups = groupOriginals(list, parseGroups(settings.groups));
  const toItem = (g, img, k) => ({ url: img.url, label: `${g.rep}, ${k ? `фото ${k + 1}` : 'обложка'}`, origSku: img.sku || g.rep, origTitle: g.title, mineUrl: img.url });
  const all = groups.flatMap((g) => g.images.slice(0, settings.photoPerSku).map((img, k) => toItem(g, img, k)));
  const plan = photoPlan(groups, { photoPerSku: settings.photoPerSku, photoExtraPerRun: Math.max(0, wb.photosPerRun - groups.length) }, now)
    .map((j) => all.find((x) => x.url === j.img.url)).filter(Boolean);
  log(`Свои фото: карточки Ozon (${groups.length} групп товаров), фото ${all.length}; файлы — в папке ${cacheDir}`);
  // ВБ принимает только файл с компьютера — скачиваем фото в папку (один раз) в JPEG.
  mkdirSync(cacheDir, { recursive: true });
  for (const x of all) {
    x.file = path.join(cacheDir, `${x.url.replace(/^.*\//, '').replace(/\.\w+$/, '')}.jpg`);
    if (existsSync(x.file)) continue;
    try { writeFileSync(x.file, await client.toJpeg(await client.imageBytes(x.url))); } catch (e) { if (e instanceof BlockedError) throw e; log(`  своё фото не скачалось (${x.label}): ${e.message}`); x.file = ''; }
  }
  return { all: all.filter((x) => x.file), plan: plan.filter((x) => x.file) };
}

export async function main({ repo, clientOptions = {}, lockFile, logFile, where = 'компьютер (Wildberries)', otherLock = '', cacheDir, modelDir, makeClient = (o) => new WbClient(o), loadNet = loadSscd, now = new Date() }) {
  mkdirSync(path.dirname(lockFile), { recursive: true });
  if (scanRunning(lockFile)) { console.log('Прогон ВБ уже идёт — второй не запускаю.'); return { error: 'уже идёт' }; }
  if (otherLock && scanRunning(otherLock)) { console.log('Идёт прогон Ozon — ВБ запущу после него.'); return { error: 'идёт прогон Ozon' }; }
  writeFileSync(lockFile, String(process.pid));
  writeFileSync(logFile, '');

  let buf = '';
  let lastSent = 0;
  let firstSend = true;
  const log = (msg) => {
    const line = `${new Date().toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })}  ${msg}`;
    console.log(line);
    buf += `${line}\n`;
    try { appendFileSync(logFile, `${line}\n`); } catch { /* нет папки */ }
  };
  const startedAt = new Date().toISOString();
  const stats = { inner: 0, innerFound: 0, pages: 0, images: 0, candidates: 0, detailed: 0, found: 0, rechecked: 0, removed: 0, photos: 0, own: 0, cached: 0, already: 0, results: 0, mine: 0 };
  const notes = [];
  let error = '';
  let client = null;
  let step = '';
  let stage = { n: 0, of: 3, name: 'Подготовка', done: 0, total: 0 };
  let est = 0;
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
  const beat = setInterval(() => { progress(undefined, true).catch(() => {}); }, 60_000);
  beat.unref?.();

  try {
    log(`Запуск поиска по фото Wildberries (${where}, версия ${APP_VERSION})`);
    await progress('Загружаю настройки', true);
    const data = await repo.bundle();
    const settings = normalizeSettings(data.settings);
    const wb = settings.wb;
    if (!wb.photoSearch) { log('Поиск по фото Wildberries выключен в настройках — ничего не делаю'); return { error: '', stats }; }
    const suspects = data.suspects || {};
    const seen = data.seen || {};
    const copy = wb.copyPercent / 100;

    // Нейросеть — до браузера: если её нет, искать бессмысленно (без сверки в список попало бы всё подряд).
    await progress('Загружаю нейросеть', true);
    const net = await loadNet({ dir: modelDir, log });
    log(`Нейросеть SSCD готова: копия — от ${wb.copyPercent} % сходства`);

    client = makeClient({
      delayMinSec: settings.delayMinSec, delayMaxSec: settings.delayMaxSec, maxPages: settings.maxPagesPerRun,
      log, debugDir: path.join(path.dirname(logFile), 'debug'), onWait: (s) => progress(s, true), ...clientOptions,
    });
    await progress('Открываю Wildberries', true);
    log('Открываю Wildberries в браузере…');
    await client.start();

    // --- 1. Свои фото ---
    stage = { n: 1, of: 3, name: 'Свои фото', done: 0, total: 0 };
    await progress('Свои фото', true);
    const { all, plan } = await ownPhotos({ wb, settings, originals: data.originals, client, cacheDir, log, now });
    est = plan.length * 3 + 5;
    // --- 2. Отпечатки нейросети своих фото (сравниваем находки со ВСЕМИ своими фото) ---
    stage = { n: 2, of: 3, name: 'Нейросеть: свои фото', done: 0, total: all.length };
    const own = [];
    for (const [i, x] of all.entries()) {
      stage.done = i;
      await progress(`Нейросеть: свои фото ${i + 1} из ${all.length}`);
      try { own.push({ ...x, e: await net.embed(await client.imageRgb(readFileSync(x.file), net.size)) }); } catch (e) { log(`  своё фото не прочиталось (${x.label}): ${e.message}`); }
    }
    stats.own = own.length;
    if (!own.length) throw new Error('не прочиталось ни одно своё фото');
    log(`Своих фото с отпечатком: ${own.length}; в этот прогон ищу по ${plan.length}: ${plan.map((x) => x.label).join('; ')}`);

    const best = (e) => { let b = { c: -1, o: null }; for (const o of own) { const c = cosine(o.e, e); if (c > b.c) b = { c, o }; } return b; };
    const embedUrl = async (url) => net.embed(await client.imageRgb(await client.imageBytes(url), net.size));
    const today = mskDate(now);
    let seenNew = {};
    const flushSeen = async () => { if (Object.keys(seenNew).length) { await repo.saveSeen(seenNew); seenNew = {}; } };
    const checked = new Set(); // артикулы, уже сверенные в этом прогоне
    let budgetNoted = false;

    // --- 3. Поиск по фото ---
    stage = { n: 3, of: 3, name: 'Поиск по фото Wildberries', done: 0, total: plan.length };
    for (const [k, job] of plan.entries()) {
      stage.done = k;
      if (client.pages >= settings.maxPagesPerRun - 2) { notes.push(`Не хватило предела страниц (${settings.maxPagesPerRun}) — остальные фото в следующий прогон`); break; }
      await progress(`Поиск по фото ВБ: ${job.label}`, true);
      let res;
      try { res = await client.photoSearch(job.file, { wholeImage: wb.wholeImage }); } catch (e) {
        if (e instanceof BlockedError) throw e;
        log(`! Поиск по фото (${job.label}) не удался: ${e.message}`);
        notes.push(`Поиск по фото ВБ (${job.label}): ${e.message}`);
        continue;
      }
      stats.photos++;
      const items = res.items.slice(0, wb.maxResults);
      stats.results += items.length;
      log(`Поиск по фото (${job.label}): товаров в выдаче ${res.items.length} — ${res.url}`);
      let mineN = 0; let already = 0; let skipped = 0; let found = 0;
      const later = []; // обложка не копия — кандидаты на сверку фото внутри карточки
      // Копия найдена: в общий список. b.k — какое фото ИХ карточки совпало (1 — обложка).
      const addFound = async (x, key, b, cover) => {
        const pct = Math.round(b.c * 100);
        const inner = b.k > 1;
        const how = inner
          ? `нейросеть: ваше фото — ${b.k}-е фото чужой карточки ВБ (${pct} %), обложка у них своя — проверьте глазами`
          : `нейросеть: ваше фото у чужой карточки ВБ (${pct} %) — проверьте глазами`;
        const s = newSuspect({
          sku: key, now, source: `ВБ по фото (${job.label})${inner ? `, совпало ${b.k}-е фото их карточки` : ''}`,
          match: { photo: pct, text: 0, pair: { mine: b.o.mineUrl, theirs: b.url }, how },
          product: { title: x.title, seller: x.supplier, sellerUrl: sellerUrl(x.supplierId), images: [{ url: cover }] },
          original: { sku: b.o.origSku, title: b.o.origTitle },
        });
        Object.assign(s, { mp: 'wb', nm: x.nm, url: productUrl(x.nm), sellerId: x.supplierId, mineFile: b.o.mineUrl ? '' : b.o.label, theirPhoto: b.k });
        await repo.addSuspect(s);
        suspects[key] = s;
        stats.found++; found++;
        if (inner) stats.innerFound++;
        log(`★ Копия на ВБ: артикул ${x.nm} (место ${x.rank}), ${pct} %${inner ? ` по ${b.k}-му фото карточки (обложка не совпала)` : ''}, продавец «${x.supplier}» (${x.supplierId}), «${x.title.slice(0, 60)}» — моё: ${b.o.label}`);
      };
      const remember = async (key, cover, c, deep = 0) => {
        seenNew[key] = { img: cover, at: today, v: SEEN_V, cos: Math.round(c * 100), ...(deep ? { deep } : {}) };
        if (Object.keys(seenNew).length >= 20) await flushSeen();
      };
      // Сверять ли фото внутри карточки (кроме бюджета прогона): обложка похожа наполовину или товар в верху выдачи.
      const wantInner = (x, c) => wb.morePhotos && x.pics > 1 && (c >= 0.6 || x.rank <= wb.innerTop);

      // Проход 1: обложки.
      for (const [i, x] of items.entries()) {
        if (i % 10 === 0) await progress(`Поиск по фото ВБ: ${job.label} — сверяю обложки ${i + 1} из ${items.length}`);
        const key = wbKey(x.nm);
        if (checked.has(x.nm)) continue;
        checked.add(x.nm);
        if (isMineWb(wb, x)) { mineN++; stats.mine++; continue; }
        if (suspects[key]) { already++; stats.already++; continue; }
        if (seen[key]?.deleted) { skipped++; continue; }
        stats.candidates++;
        let cover = x.image;
        try { if (!cover) cover = await client.photoUrl(x.nm, 1); } catch (e) { if (e instanceof BlockedError) throw e; }
        if (!cover) { log(`    ${x.nm}: не нашёл адрес фото — пропускаю`); continue; }
        // Уже сверяли раньше то же самое фото и это была не копия — не скачиваем снова (30 дней).
        // Фото внутри карточки тогда не сверялись (старый прогон) — обложку не качаем, а внутренние фото сверим.
        const s0 = seen[key];
        if (s0 && s0.v === SEEN_V && s0.img === cover && daysBetween(s0.at, today) < 30) {
          const c0 = (s0.cos || 0) / 100;
          if (s0.deep || c0 >= 0.6 || !wantInner(x, c0)) { stats.cached++; continue; }
          later.push({ x, key, cover, b: { c: c0, o: null, url: cover, k: 1 } });
          continue;
        }
        let b;
        try { b = { ...best(await embedUrl(cover)), url: cover, k: 1 }; } catch (e) { if (e instanceof BlockedError) throw e; continue; }
        stats.detailed++;
        if (b.c >= copy) { await addFound(x, key, b, cover); continue; }
        if (wantInner(x, b.c)) later.push({ x, key, cover, b });
        else await remember(key, cover, b.c);
      }

      // Проход 2: фото внутри карточки (2-е, 3-е, …) — вор мог поставить свою обложку, а слайды и инфографику оставить ваши.
      // Сначала товары с обложкой, похожей наполовину, потом — по месту в выдаче.
      later.sort((a, z) => (z.b.c >= 0.6) - (a.b.c >= 0.6) || a.x.rank - z.x.rank);
      let inner = 0;
      for (const [i, it] of later.entries()) {
        const { x, key, cover } = it;
        let b = it.b;
        const last = Math.min(x.pics, 1 + wb.innerPhotos);
        if (stats.inner + (last - 1) > wb.innerMaxPerRun) {
          if (!budgetNoted) { budgetNoted = true; notes.push(`Фото внутри карточек: достигнут предел ${wb.innerMaxPerRun} фото за прогон — остальные карточки сверены только по обложке`); }
          await remember(key, cover, b.c);
          continue;
        }
        if (i % 5 === 0) await progress(`Поиск по фото ВБ: ${job.label} — фото внутри карточек ${i + 1} из ${later.length}`);
        let n = 0;
        for (let p = 2; p <= last && b.c < copy; p++) {
          try {
            const u = otherPhoto(cover, p);
            const m = best(await embedUrl(u));
            n++;
            if (m.c > b.c || !b.o) b = { ...m, url: u, k: p };
          } catch (e) { if (e instanceof BlockedError) throw e; }
        }
        stats.inner += n; inner++;
        if (b.c >= copy && b.o) await addFound(x, key, b, cover);
        else await remember(key, cover, it.b.c, Math.max(1, n));
      }
      await flushSeen();
      log(`  итог по фото: новых копий ${found}; уже в списке ${already}; своих ${mineN}; сверено нейросетью ${items.length - mineN - already - skipped}${inner ? `, у ${inner} сверены и фото внутри карточки` : ''}`);
    }
    notes.push(`Wildberries: поисков по фото ${stats.photos}, сверено товаров ${stats.detailed}${stats.cached ? ` (+${stats.cached} проверены раньше)` : ''}, фото внутри карточек ${stats.inner}, новых копий ${stats.found}${stats.innerFound ? ` (из них ${stats.innerFound} — не по обложке)` : ''}`);
  } catch (e) {
    error = e.message;
    log(`ОШИБКА: ${e.message}`);
    if (!(e instanceof BlockedError)) console.error(e);
  } finally {
    clearInterval(beat);
    stats.pages = client?.pages || 0; stats.images = client?.images || 0;
    await client?.close();
    log(`Готово (Wildberries): поисков по фото ${stats.photos}, фото скачано ${stats.images}, новых копий ${stats.found}.`);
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
