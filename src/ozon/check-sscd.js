// Проверочный режим (решение Марка 01.12.2026): на выдачах поиска по фото по ссылкам Марка сравнить
// нынешнюю сверку фото (алгоритм) и нейросеть SSCD. Находки робота НЕ меняются — только цифры в журнал
// и таблица в файл рядом с журналом (sscd-check-ДАТА.csv).
import { writeFileSync } from 'node:fs';
import { imageHashes, bestImageMatch } from '../common/similarity.js';
import { cosine, SSCD_COPY } from '../common/sscd.js';
import { BlockedError } from './client.js';

// image_id из ссылки вида https://www.ozon.ru/search-by-image?image_id=…
export function imageIdFrom(link) {
  const m = String(link || '').match(/image_id=([A-Za-z0-9]+)/);
  return m ? m[1] : '';
}

const NAMES = { copy: 'копия', maybe: 'спорное', no: 'нет' };
const band = (c) => (c >= SSCD_COPY ? 'copy' : c >= 0.6 ? 'maybe' : 'no');
const pct = (c) => `${Math.round(c * 100)}`;

// client — OzonClient (imageFeed, imageBytes, imagePixels, imageRgb); net — loadSscd(); allMine — свои фото
// с отпечатками ({ url, h, sku }); mine — свои SKU (в сравнение не идут).
export async function runSscdCheck({ client, net, links, allMine, mine, pages = 40, stopAfter = 6, log = () => {}, progress = async () => {}, csvFile = '', onRow = null }) {
  // Отпечатки нейросети для своих фото.
  const own = [];
  for (const [i, m] of allMine.entries()) {
    await progress(`Нейросеть: свои фото ${i + 1} из ${allMine.length}`);
    try { own.push({ ...m, e: await net.embed(await client.imageRgb(await client.imageBytes(m.url), net.size)) }); } catch (e) { if (e instanceof BlockedError) throw e; }
  }
  log(`Нейросеть: своих фото с отпечатком ${own.length} из ${allMine.length}`);
  if (!own.length) throw new Error('не прочиталось ни одно своё фото');

  const rows = [];
  for (const [k, link] of links.entries()) {
    const id = imageIdFrom(link);
    if (!id) { log(`  ссылка ${k + 1}: нет image_id — пропускаю (${String(link).slice(0, 80)})`); continue; }
    await progress(`Нейросеть: выдача по ссылке ${k + 1} из ${links.length}`);
    // Страница за страницей: плитки страницы сразу сверяются, похожие сразу открываются. Листание
    // останавливается после stopAfter страниц подряд без единой копии/спорной (дальше у Ozon — чужие товары).
    log(`  ссылка ${k + 1}: открываю https://www.ozon.ru/search-by-image?image_id=${id} (страницы — тот же адрес с &page=2, 3…)`);
    log(`  ссылка ${k + 1}: листаю выдачу и сверяю каждую страницу (до ${pages} стр., стоп после ${stopAfter} стр. подряд без похожих)`);
    let n = 0; let skipped = 0;
    const checkTile = async (x) => {
      if (mine.has(x.sku) || !x.images?.[0]) { skipped++; return false; }
      n++;
      const url = x.images[0];
      let bytes;
      try { bytes = await client.imageBytes(url); } catch (e) { if (e instanceof BlockedError) throw e; return false; }
      const m = bestImageMatch(allMine, [{ url, h: imageHashes(await client.imagePixels(bytes)) }]);
      const e = await net.embed(await client.imageRgb(bytes, net.size));
      let best = { c: -1, sku: '' };
      for (const o of own) { const c = cosine(o.e, e); if (c > best.c) best = { c, sku: o.sku, url: o.url }; }
      const r = {
        link: k + 1, page: x.page || 0, rank: x.rank || 0, sku: x.sku, title: x.title || '',
        href: x.path ? `https://www.ozon.ru${x.path}` : `https://www.ozon.ru/product/${x.sku}/`,
        algo: m?.verdict || 'no', algoPct: m?.percent ?? 0, algoMine: m?.mine ? allMine.find((a) => a.url === m.mine)?.sku || '' : '',
        cos: best.c, net: band(best.c), netMine: best.sku, item: x,
      };
      rows.push(r);
      const hit = r.net !== 'no' || r.algo !== 'no';
      if (hit) log(`    ${r.sku}: нейросеть ${pct(r.cos)} % → ${NAMES[r.net]}; алгоритм ${NAMES[r.algo]} ${r.algoPct} %  «${r.title.slice(0, 40)}»`);
      if (onRow) await onRow(r);
      return hit;
    };
    const items = await client.imageFeed(id, pages, {
      stopAfter,
      onPage: async (more, p) => {
        await progress(`Нейросеть: выдача, стр. ${p}`);
        let hits = 0; let own0 = skipped;
        for (const x of more) if (await checkTile(x)) hits++;
        log(`    стр. ${p}: товаров ${more.length}, похожих ${hits}${skipped > own0 ? `, своих пропущено ${skipped - own0}` : ''}${hits ? '' : ' — чужие товары'}`);
        return hits > 0;
      },
    }) || [];
    log(`  ссылка ${k + 1}: просмотрено ${items.length}, сверено ${n}, своих и без фото пропущено ${skipped}`);
  }
  return summarize(rows, { log, csvFile });
}

// Сводка: счётчики, таблица «алгоритм × нейросеть», расхождения.
export function summarize(rows, { log = () => {}, csvFile = '' } = {}) {
  const count = (f) => rows.filter(f).length;
  const algo = { copy: count((r) => r.algo === 'copy'), maybe: count((r) => r.algo === 'maybe') };
  const net = { copy: count((r) => r.net === 'copy'), maybe: count((r) => r.net === 'maybe') };
  const bins = [[0.9, 2], [0.75, 0.9], [0.6, 0.75], [0.5, 0.6], [-1, 0.5]].map(([a, b]) => count((r) => r.cos >= a && r.cos < b));
  log('=== Проверка нейросети: итог ===');
  log(`Сверено товаров (без своих SKU): ${rows.length}`);
  log(`Алгоритм: копий ${algo.copy}, спорных ${algo.maybe}`);
  log(`Нейросеть: копий (≥ ${pct(SSCD_COPY)} %) ${net.copy}, спорных (60–${pct(SSCD_COPY)} %) ${net.maybe}`);
  log(`Нейросеть по ступеням: ≥ 90 % — ${bins[0]}, 75–90 % — ${bins[1]}, 60–75 % — ${bins[2]}, 50–60 % — ${bins[3]}, < 50 % — ${bins[4]}`);
  const table = {};
  for (const a of ['copy', 'maybe', 'no']) {
    table[a] = Object.fromEntries(['copy', 'maybe', 'no'].map((b) => [b, count((r) => r.algo === a && r.net === b)]));
    log(`  алгоритм «${NAMES[a]}»: нейросеть копия ${table[a].copy}, спорное ${table[a].maybe}, нет ${table[a].no}`);
  }
  const line = (r) => `  ${r.sku}  нейросеть ${pct(r.cos)} % (моё ${r.netMine}), алгоритм ${NAMES[r.algo]} ${r.algoPct} %, стр. ${r.page}  «${r.title.slice(0, 50)}»  ${r.href}`;
  const onlyNet = rows.filter((r) => r.net === 'copy' && r.algo === 'no').sort((a, b) => b.cos - a.cos);
  const onlyAlgo = rows.filter((r) => r.algo === 'copy' && r.net === 'no').sort((a, b) => a.cos - b.cos);
  log(`Нейросеть «копия», алгоритм «нет»: ${onlyNet.length}${onlyNet.length > 30 ? ' (первые 30)' : ''}`);
  onlyNet.slice(0, 30).forEach((r) => log(line(r)));
  log(`Алгоритм «копия», нейросеть «нет»: ${onlyAlgo.length}${onlyAlgo.length > 30 ? ' (первые 30)' : ''}`);
  onlyAlgo.slice(0, 30).forEach((r) => log(line(r)));
  if (csvFile && rows.length) {
    const esc = (v) => `"${String(v).replace(/"/g, '""')}"`;
    const head = ['ссылка', 'страница', 'место', 'sku', 'название', 'адрес', 'алгоритм', 'алгоритм %', 'моё (алгоритм)', 'нейросеть %', 'нейросеть', 'моё (нейросеть)'];
    const body = rows.map((r) => [r.link, r.page, r.rank, r.sku, r.title, r.href, NAMES[r.algo], r.algoPct, r.algoMine, pct(r.cos), NAMES[r.net], r.netMine].map(esc).join(';'));
    try { writeFileSync(csvFile, `﻿${head.join(';')}\n${body.join('\n')}\n`); log(`Таблица со всеми товарами: ${csvFile}`); } catch (e) { log(`  таблицу не записал: ${e.message}`); }
  }
  const note = `Проверка нейросети: сверено ${rows.length}; алгоритм — копий ${algo.copy}, спорных ${algo.maybe}; нейросеть — копий ${net.copy}, спорных ${net.maybe}; только нейросеть: ${onlyNet.length}, только алгоритм: ${onlyAlgo.length}`;
  return { list: rows, rows: rows.length, algo, net, bins, table, onlyNet: onlyNet.length, onlyAlgo: onlyAlgo.length, note };
}
