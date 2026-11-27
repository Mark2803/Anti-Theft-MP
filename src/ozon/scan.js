// Ежедневный прогон робота по Ozon. Запуск: node src/ozon/scan.js
// (по расписанию — служба anti-theft-ozon.timer, вручную — кнопка в «Антиворе»).
//
// Порядок:
//  1. свои карточки-оригиналы: фото, отпечатки фото, описание, блок «Похожие товары»;
//  2. перепроверка уже найденных копий (удалены или всё ещё висят);
//  3. поиск новых кандидатов: «Похожие товары», поиск по фото, выдача по запросам;
//  4. быстрый отсев по фото из выдачи, подробная проверка подозрительных карточек.
import { appendFileSync, writeFileSync, mkdirSync, unlinkSync, existsSync } from 'node:fs';
import path from 'node:path';
import { mskDate, daysBetween } from '../common/env.js';
import { DIR, FILES, scanRunning } from './files.js';
import { update, readJson } from '../common/store.js';
import { imageHashes, bestImageMatch, textSimilarity, titleSimilarity } from '../common/similarity.js';
import { newSuspect, applyRecheck, needsRecheck } from '../common/lifecycle.js';
import { extractProducts, extractProduct } from './parse.js';
import { normalizeSettings, pagesForDay, isMySeller } from './settings.js';
import { OzonClient, BlockedError } from './client.js';

function log(msg) {
  const line = `${new Date().toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })}  ${msg}`;
  console.log(line);
  try { appendFileSync(FILES.log, `${line}\n`); } catch { /* папки ещё нет */ }
}

export async function main() {
  mkdirSync(DIR, { recursive: true });
  if (scanRunning()) { console.log('Прогон уже идёт — второй не запускаю.'); return; }
  writeFileSync(FILES.lock, String(process.pid));
  writeFileSync(FILES.log, '');
  const startedAt = new Date().toISOString();
  const stats = { pages: 0, images: 0, candidates: 0, detailed: 0, found: 0, rechecked: 0, removed: 0, returned: 0 };
  const notes = [];
  let error = '';
  const settings = normalizeSettings(await readJson(FILES.settings, {}));
  const client = new OzonClient({
    delayMinSec: settings.delayMinSec, delayMaxSec: settings.delayMaxSec, maxPages: settings.maxPagesPerRun,
    blockPauseMin: Number(process.env.BLOCK_PAUSE_MIN || 40), proxy: process.env.OZON_PROXY || '', log,
    debugDir: path.join(DIR, 'debug'),
  });
  const progress = (step) => writeFileSync(FILES.run, JSON.stringify({ running: true, pid: process.pid, startedAt, step, pages: client.pages }));

  try {
    progress('Открываю Ozon');
    log('Открываю Ozon в браузере…');
    await client.start();

    // --- 1. Оригиналы ---
    const originals = await readJson(FILES.originals, {});
    const similarPool = new Map(); // sku → {title, images}
    const mine = new Set(settings.mySkus);
    for (const sku of settings.mySkus) {
      progress(`Свои карточки: ${sku}`);
      const pages = await client.pageWithNext(`/product/${sku}/`, settings.similarBlocks ? 2 : 0);
      const p = extractProduct(pages, sku);
      if (!p.exists) { notes.push(`Свою карточку ${sku} не удалось прочитать`); log(`! Своя карточка ${sku} не прочиталась`); continue; }
      const old = originals[sku] || { images: [] };
      const known = new Map(old.images.map((i) => [i.url, i.h]));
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
    await update(FILES.originals, {}, () => originals);
    const origList = Object.values(originals).filter((o) => settings.mySkus.includes(o.sku) && o.images?.length);
    if (!origList.length) throw new Error('Не прочиталась ни одна своя карточка — сравнивать не с чем');
    const allMine = origList.flatMap((o) => o.images.map((i) => ({ ...i, sku: o.sku })));

    // Сравнить карточку со всеми оригиналами: лучший оригинал по фото и по тексту.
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
        try { out.push({ url, h: imageHashes(await client.imagePixels(await client.imageBytes(url))) }); } catch { /* пропускаем битое фото */ }
      }
      return out;
    };

    // --- 2. Перепроверка найденных ---
    const suspects = await readJson(FILES.suspects, {});
    const now = new Date();
    for (const s of Object.values(suspects).filter((x) => needsRecheck(x, now))) {
      progress(`Перепроверка: ${s.sku}`);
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
      const before = s.state;
      const next = await update(FILES.suspects, {}, (all) => {
        if (all[s.sku]) all[s.sku] = applyRecheck(all[s.sku], check, { minPhoto: settings.minPhoto });
      });
      stats.rechecked++;
      const st = next[s.sku]?.state;
      if (before !== 'removed' && st === 'removed') { stats.removed++; log(`✔ Удалена: ${s.sku}`); }
      if (before === 'removed' && st === 'active') { stats.returned++; log(`! Вернулась в продажу: ${s.sku}`); }
    }

    // --- 3. Кандидаты ---
    const cands = new Map(); // sku → {title, images, sources:Set}
    const add = (x, source) => {
      if (mine.has(x.sku) || suspects[x.sku]) return;
      const c = cands.get(x.sku) || { sku: x.sku, title: x.title, images: x.images, sources: new Set() };
      if (!c.images.length && x.images.length) c.images = x.images;
      c.sources.add(source);
      cands.set(x.sku, c);
    };
    for (const x of similarPool.values()) add(x, 'похожие');
    log(`«Похожие товары» на своих карточках: ${similarPool.size}`);

    if (settings.photoSearch) {
      let photoOk = true;
      for (const o of origList) {
        for (const img of o.images.slice(0, 2)) {
          if (!photoOk) break;
          progress(`Поиск по фото: ${o.sku}`);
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
    for (const q of settings.queries) {
      for (const n of [...top, ...deep]) {
        progress(`Запрос «${q}», страница ${n}`);
        const j = await client.pageJson(`/search/?text=${encodeURIComponent(q)}&page=${n}`);
        const found = j.notFound ? [] : extractProducts(j);
        found.forEach((x) => add(x, `запрос «${q}»`));
        if (found.length < 5) break; // выдача кончилась
      }
    }

    // --- 4. Отсев и подробная проверка ---
    const seen = await readJson(FILES.seen, {});
    const today = mskDate(now);
    const todo = [...cands.values()].filter((c) => {
      const s = seen[c.sku];
      return !(s && s.img === (c.images[0] || '') && daysBetween(s.at, today) < 30);
    });
    stats.candidates = todo.length;
    log(`Кандидатов: ${cands.size}, новых для проверки: ${todo.length}`);
    const origTitles = origList.map((o) => o.title);
    const markSeen = (c) => { seen[c.sku] = { img: c.images[0] || '', at: today }; };

    for (const [i, c] of todo.entries()) {
      progress(`Проверка ${i + 1} из ${todo.length}`);
      // Быстрый отсев по фото из плитки (без открытия карточки).
      const strongSource = c.sources.has('похожие') || c.sources.has('по фото');
      const tile = await hashAll(c.images, 4);
      const quick = tile.length ? bestImageMatch(allMine, tile)?.percent ?? 0 : 0;
      const titleSim = Math.max(0, ...origTitles.map((t) => titleSimilarity(t, c.title)));
      if (quick < settings.minPhoto - 15 && titleSim < 50 && !(strongSource && quick >= settings.minPhoto - 30)) { markSeen(c); continue; }

      // Подробно: все фото и описание карточки.
      stats.detailed++;
      const pages = await client.pageWithNext(`/product/${c.sku}/`, 1);
      if (pages[0]?.notFound) { markSeen(c); continue; }
      const p = extractProduct(pages, c.sku);
      if (!p.exists || isMySeller(settings, p)) { markSeen(c); continue; }
      const hashed = await hashAll(p.images, 12);
      const v = judge(p, hashed);
      if (v && (v.photo >= settings.minPhoto || v.text >= settings.minText)) {
        const src = [...c.sources].join(', ');
        const s = newSuspect({ sku: c.sku, now, source: src, match: { photo: v.photo, text: v.text, pair: v.pair }, product: p, original: v.original });
        await update(FILES.suspects, {}, (all) => { if (!all[c.sku]) all[c.sku] = s; });
        stats.found++;
        log(`★ Найдена копия ${c.sku} (оригинал ${v.original.sku}): фото ${v.photo} %, текст ${v.text} %, продавец «${p.seller}»`);
      } else markSeen(c);
      if (i % 10 === 0) await update(FILES.seen, {}, () => seen);
    }
    await update(FILES.seen, {}, () => seen);
  } catch (e) {
    error = e.message;
    log(`ОШИБКА: ${e.message}`);
    if (!(e instanceof BlockedError)) console.error(e);
  } finally {
    stats.pages = client.pages; stats.images = client.images;
    await client.close();
    const run = { startedAt, finishedAt: new Date().toISOString(), ...stats, notes, error };
    await update(FILES.runs, [], (runs) => [run, ...runs].slice(0, 90));
    writeFileSync(FILES.run, JSON.stringify({ running: false }));
    if (existsSync(FILES.lock)) unlinkSync(FILES.lock);
    log(`Готово: страниц ${stats.pages}, фото ${stats.images}, новых копий ${stats.found}, перепроверено ${stats.rechecked}, удалено ${stats.removed}.`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
}
