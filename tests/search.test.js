// Автотесты нового поиска (30.11.2026): точная сверка фото, группы своих товаров, план поиска по фото,
// чужие фото на странице своей карточки, ложные находки старой версии, магазины «на контроле».
import test from 'node:test';
import assert from 'node:assert/strict';
import { imageHashes, compareImages, bestImageMatch, correlation } from '../src/common/similarity.js';
import { baseTitle, parseGroups, groupOriginals, photoPlan } from '../src/common/groups.js';
import { extractProduct } from '../src/ozon/parse.js';
import { normalizeSettings } from '../src/ozon/settings.js';
import { newSuspect, applyRecheck, sellersSummary } from '../src/common/lifecycle.js';

// «Картинка» — функция яркости и цвета от (u, v) в 0…1. Робот получает от браузера то же самое:
// 32×32 серое целиком, без 5 % и без 10 % краёв, 9×8, и цвета сетки 4×4.
const sample = (f, w, h, crop = 0) => Array.from({ length: w * h }, (_, i) => {
  const u = crop + ((i % w) + 0.5) / w * (1 - 2 * crop); const v = crop + (Math.floor(i / w) + 0.5) / h * (1 - 2 * crop);
  return Math.max(0, Math.min(255, Math.round(f(u, v)[0])));
});
const pixels = (f) => {
  const rgb4 = [];
  for (let i = 0; i < 16; i++) {
    const u = ((i % 4) + 0.5) / 4; const v = (Math.floor(i / 4) + 0.5) / 4; const c = f(u, v)[1];
    rgb4.push(...c);
  }
  return { g32: sample(f, 32, 32), g32m: sample(f, 32, 32, 0.05), g32c: sample(f, 32, 32, 0.1), g9: sample(f, 9, 8), rgb4 };
};
const H = (f) => imageHashes(pixels(f));
const px = (gray, color = [gray, gray, gray]) => [gray, color];

// Наша обложка: тёмный фон, светлый пакет чая слева, «надписи» справа.
const ours = (u, v) => {
  const bag = u > 0.15 && u < 0.5 && v > 0.2 && v < 0.85;
  const text = u > 0.58 && u < 0.92 && v > 0.15 && v < 0.75 && Math.floor(v * 18) % 3 === 0;
  const g = bag ? 190 - 60 * v : text ? 230 : 40 + 25 * Math.sin(u * 9) * Math.cos(v * 7);
  return px(g, bag ? [200, 160, 90] : [g, g * 0.8, g * 0.6]);
};
// Чужая обложка той же «стилистики»: тёмный фон, пакет справа, другие надписи.
const other = (u, v) => {
  const bag = u > 0.45 && u < 0.85 && v > 0.15 && v < 0.9;
  const text = u > 0.08 && u < 0.4 && v > 0.3 && v < 0.9 && Math.floor(v * 11) % 2 === 0;
  const g = bag ? 120 + 70 * u : text ? 220 : 35 + 20 * Math.cos(u * 5 + v * 3);
  return px(g, bag ? [90, 120, 60] : [g, g * 0.8, g * 0.6]);
};
const withLogo = (f) => (u, v) => (u > 0.72 && v > 0.82 ? px(250, [250, 250, 250]) : f(u, v));
const cropped = (f, k) => (u, v) => f(k + u * (1 - 2 * k), k + v * (1 - 2 * k));
const framed = (f, k) => (u, v) => {
  const x = (u - k) / (1 - 2 * k); const y = (v - k) / (1 - 2 * k);
  return x < 0 || x > 1 || y < 0 || y > 1 ? px(235, [235, 235, 235]) : f(x, y);
};
const mirrored = (f) => (u, v) => f(1 - u, v);
const brighter = (f) => (u, v) => { const [g, c] = f(u, v); return [Math.min(255, g * 1.12 + 6), c.map((x) => Math.min(255, x * 1.12 + 6))]; };

test('сверка фото: копии с логотипом, обрезкой, рамкой, зеркалом, яркостью узнаются', () => {
  const a = H(ours);
  for (const [name, f] of [['та же', ours], ['ярче', brighter(ours)], ['обрезка 7 %', cropped(ours, 0.07)], ['рамка', framed(ours, 0.05)], ['зеркало', mirrored(ours)], ['логотип вора', withLogo(ours)]]) {
    const c = compareImages(a, H(f));
    assert.notEqual(c.verdict, 'no', `${name}: ${JSON.stringify(c)}`);
    assert.ok(c.percent >= 60, `${name}: ${c.percent} %`);
  }
  assert.equal(compareImages(a, H(ours)).verdict, 'copy');
  assert.equal(compareImages(a, H(brighter(ours))).verdict, 'copy');
});

test('сверка фото: другой товар в той же стилистике — не копия (раньше давал «60–70 %»)', () => {
  const c = compareImages(H(ours), H(other));
  assert.equal(c.verdict, 'no', JSON.stringify(c));
  assert.ok(c.percent < 50);
});

test('сверка фото: два разных товара на белом фоне не «похожи» из-за фона', () => {
  const white = (shape) => (u, v) => (shape(u, v) ? px(60 + 120 * Math.abs(Math.sin(u * 13 + v * 5)), [120, 60, 40]) : px(255, [255, 255, 255]));
  const a = H(white((u, v) => (u - 0.5) ** 2 + (v - 0.5) ** 2 < 0.06));
  const b = H(white((u, v) => u > 0.3 && u < 0.7 && v > 0.1 && v < 0.9));
  assert.equal(compareImages(a, b).verdict, 'no', JSON.stringify(compareImages(a, b)));
});

test('сверка фото: лучшая пара — по вердикту, старые отпечатки без картинки сравниваются строже', () => {
  const m = bestImageMatch([{ url: 'mine1', h: H(other) }, { url: 'mine2', h: H(ours) }], [{ url: 'their', h: H(withLogo(ours)) }]);
  assert.equal(m.mine, 'mine2');
  const old = (h) => ({ p: h.p, pc: h.pc, d: h.d });
  assert.equal(compareImages(old(H(ours)), old(H(ours))).verdict, 'copy');
  assert.equal(compareImages(old(H(ours)), old(H(other))).verdict, 'no');
  assert.equal(correlation([1, 2, 3], [2, 4, 6]), 1);
});

test('группы своих товаров: одинаковые фото и название без веса — одна группа', () => {
  assert.equal(baseTitle('Чай листовой черный «Ассам». Вес: 125 гр'), 'чай листовой черный ассам');
  assert.deepEqual(parseGroups('5001307208, 5001307209\n123\n5124860396 5124860397 5124860398'), [['5001307208', '5001307209'], ['5124860396', '5124860397', '5124860398']]);
  const img = (url, f) => ({ url, h: H(f) });
  const o = [
    { sku: '1', title: 'Чай Ассам, 50 г', images: [img('a1', ours), img('a2', other)] },
    { sku: '2', title: 'Чай Ассам, 125 г', images: [img('b1', brighter(ours)), img('b2', other), img('b3', withLogo(other))] },
    { sku: '3', title: 'Смола габа, 12 г', images: [img('c1', other)] },
    { sku: '4', title: 'Смола пуэра, 12 г', images: [img('d1', mirrored(other))] },
  ];
  const g = groupOriginals(o);
  const assam = g.find((x) => x.skus.includes('1'));
  assert.deepEqual(assam.skus.sort(), ['1', '2']);
  assert.equal(assam.rep, '2', 'ищем по карточке, где больше фото');
  assert.equal(assam.images.length, 2, 'одинаковые фото группы не дублируются');
  assert.equal(g.length, 3, 'другое название — другая группа, даже при похожем фото');
  const manual = groupOriginals(o, [['3', '4']]);
  assert.equal(manual.length, 2);
});

test('план поиска по фото: обложка каждой группы — всегда, остальные фото — по кругу', () => {
  const groups = [
    { rep: 'A', skus: ['A'], images: [1, 2, 3, 4].map((n) => ({ url: `A${n}` })) },
    { rep: 'B', skus: ['B'], images: [1, 2].map((n) => ({ url: `B${n}` })) },
  ];
  const day = (n) => new Date(Date.UTC(2026, 10, 30 + n, 12));
  const seen = new Set();
  for (let n = 0; n < 4; n++) {
    const plan = photoPlan(groups, { photoPerSku: 4, photoExtraPerRun: 2 }, day(n));
    assert.deepEqual(plan.slice(0, 2).map((x) => x.img.url), ['A1', 'B1']);
    assert.equal(plan.length, 4);
    plan.slice(2).forEach((x) => seen.add(x.img.url));
  }
  assert.deepEqual([...seen].sort(), ['A2', 'A3', 'A4', 'B2'], 'за несколько дней проверены все фото');
  assert.equal(photoPlan(groups, { photoPerSku: 4, photoExtraPerRun: 0 }).length, 2);
});

test('своя карточка: фото из блока «Похожие» на её странице не попадают в отпечатки', () => {
  const page1 = { widgetStates: {
    'webGallery-1': JSON.stringify({ images: [{ src: 'https://ir.ozone.ru/s3/multimedia-x/1.jpg' }, { src: 'https://ir.ozone.ru/s3/multimedia-x/2.jpg' }, { src: 'https://ir.ozone.ru/s3/multimedia-y/99.jpg' }],
      // ссылка на свой же вариант с другим весом и теми же фото — не «чужое»
      variants: [{ link: '/product/chay-125-g-5001307209/', image: 'https://ir.ozone.ru/s3/multimedia-x/1.jpg' }] }),
    'webProductHeading-1': JSON.stringify({ title: 'Чай Ассам, 50 г' }),
  } };
  const page2 = { widgetStates: {
    'skuGrid-3': JSON.stringify({ items: [{ action: { link: '/product/chuzhoy-chay-555555555/' }, tileImage: { items: [{ image: { link: 'https://ir.ozone.ru/s3/multimedia-y/wc250/99.jpg' } }] } }] }),
  } };
  const p = extractProduct([page1, page2], '5001307208');
  assert.deepEqual(p.images, ['https://ir.ozone.ru/s3/multimedia-x/1.jpg', 'https://ir.ozone.ru/s3/multimedia-x/2.jpg']);
  assert.equal(p.foreignDropped, 1);
});

test('ложная находка старой версии убирается в «Не копия», решения Марка не трогаются', () => {
  const now = new Date('2026-12-01T09:00:00Z');
  const s = newSuspect({ sku: '5844313000', now: new Date('2026-11-28T09:00:00Z'), source: 'похожие', match: { photo: 100, text: 0 }, product: { title: 'Чай Ассам' }, original: { sku: '5001307208' } });
  const out = applyRecheck(s, { exists: true, photoPercent: 20, verdict: 'no', falseMatch: true }, { now });
  assert.equal(out.status, 'dismissed');
  assert.match(out.history.at(-1).text, /Ложная находка/);
  const confirmed = applyRecheck({ ...s, status: 'confirmed' }, { exists: true, photoPercent: 90, verdict: 'copy', falseMatch: true }, { now });
  assert.equal(confirmed.status, 'confirmed');
  assert.equal(confirmed.state, 'active');
  const changed = applyRecheck({ ...s, status: 'complained' }, { exists: true, photoPercent: 20, verdict: 'no' }, { now });
  assert.equal(changed.state, 'removed', 'фото заменили');
  const copy = newSuspect({ sku: '1', source: 'по фото', match: { photo: 92, text: 0, how: 'спорное фото, ИИ: копия (90 %)' }, product: {}, original: { sku: '2' } });
  assert.equal(copy.how, 'спорное фото, ИИ: копия (90 %)');
  assert.match(copy.history[0].text, /ИИ: копия/);
});

test('магазин «на контроле»: робот сам нашёл копию — магазин перепроверяется раз в неделю', () => {
  const d = new Date('2026-12-10T09:00:00Z');
  const sus = [{ sku: '1', seller: 'Вор', sellerUrl: 'https://www.ozon.ru/seller/vor/', status: 'new', state: 'active' }];
  let x = sellersSummary(sus, { vor: { status: 'watch', lastScan: '2026-12-09' } }, d)[0];
  assert.equal(x.watch, true); assert.equal(x.thief, false); assert.equal(x.due, false);
  x = sellersSummary(sus, { vor: { status: 'watch', lastScan: '2026-12-02' } }, d)[0];
  assert.equal(x.due, true);
  x = sellersSummary(sus, { vor: { status: 'ok', lastScan: '2026-12-02' } }, d)[0];
  assert.equal(x.due, false, '«Не нарушитель» — не проверяем');
});

test('настройки v2: только поиск по фото, новая шкала порога, новые поля', () => {
  const old = normalizeSettings({ mySkus: ['5001307208'], searchByQueries: true, minPhoto: 85, photoPerSku: 3 });
  assert.equal(old.searchByQueries, false);
  assert.equal(old.minPhoto, 60);
  assert.equal(old.photoPerSku, 6);
  assert.equal(old.v, 7);
  assert.equal(old.photoResultPages, 40, 'выдача по фото листается глубоко');
  const again = normalizeSettings({ ...old, searchByQueries: true, minPhoto: 70 });
  assert.equal(again.searchByQueries, true, 'после перехода Марк может снова включить запросы');
  assert.equal(again.minPhoto, 70);
  assert.equal(again.autoShopScan, true);
  assert.equal(again.aiProvider, 'deepseek', 'ИИ по умолчанию — DeepSeek (работает из России; без ключа ИИ нет)');
  assert.equal(normalizeSettings({ ...again, aiProvider: 'none' }).aiJudge, false);
  assert.equal(normalizeSettings({ aiProvider: 'gemini', aiModels: { gemini: 'gemini-x' } }).aiModels.gemini, 'gemini-x');
  assert.deepEqual(normalizeSettings({ v: 2, groups: '5001307208, 5001307209\n1' }).groups, ['5001307208 5001307209']);
});

test('действия над несколькими карточками: копия, не копия, жалоба, архив, удалить', async () => {
  const { applyBulk } = await import('../src/common/lifecycle.js');
  const now = new Date('2026-12-01T09:00:00Z');
  const mk = (sku, status, extra = {}) => ({ ...newSuspect({ sku, now, source: 'по фото', match: { photo: 90, text: 0 }, product: {}, original: { sku: '1' } }), status, ...extra });
  const all = { 11111: mk('11111', 'new'), 22222: mk('22222', 'new'), 33333: mk('33333', 'complained', { complaintDate: '2026-11-20' }), 44444: mk('44444', 'confirmed') };
  let r = applyBulk(all, ['11111', '33333', '99999'], 'confirm', now);
  assert.deepEqual(r.changed, ['11111']);
  assert.equal(all['33333'].status, 'complained', 'поданную жалобу не понижаем');
  applyBulk(all, ['22222'], 'dismiss', now);
  assert.equal(all['22222'].status, 'dismissed');
  applyBulk(all, ['44444'], 'complained', now);
  assert.equal(all['44444'].status, 'complained');
  assert.equal(all['44444'].complaintDate, '2026-12-01');
  applyBulk(all, ['11111'], 'archive', now);
  assert.ok(all['11111'].archived);
  r = applyBulk(all, ['22222', '11111'], 'delete', now);
  assert.deepEqual(r.deleted, ['22222', '11111']);
  assert.deepEqual(Object.keys(all).sort(), ['33333', '44444']);
  assert.throws(() => applyBulk(all, ['33333'], 'взломать', now));
});

test('робот учится на отметках Марка: «не копия» больше не предлагается, фото копии узнаётся', async () => {
  const { examples, learnedVerdict, decisionStats } = await import('../src/common/learn.js');
  const hOurs = H(ours); const hOther = H(other);
  const suspects = {
    1: { sku: '1', status: 'dismissed', state: 'active', how: 'спорное фото — проверьте глазами', pair: { mine: 'm1', theirs: 't1', th: hOther } },
    2: { sku: '2', status: 'complained', state: 'active', how: 'фото совпадает уверенно', pair: { mine: 'm2', theirs: 't2', th: H(withLogo(ours)) } },
    3: { sku: '3', status: 'new', state: 'active', how: 'фото совпадает уверенно', pair: { mine: 'm2', theirs: 't3' } },
  };
  const ex = examples(suspects);
  assert.equal(ex.negatives.length, 1); assert.equal(ex.positives.length, 1);
  assert.deepEqual(learnedVerdict(H(brighter(other)), 'm1', ex), { kind: 'not', sku: '1' });
  assert.equal(learnedVerdict(H(brighter(other)), 'm9', ex), null, '«не копия» — только для той же пары с моим фото');
  assert.deepEqual(learnedVerdict(H(withLogo(ours)), 'm5', ex), { kind: 'copy', sku: '2' });
  assert.equal(learnedVerdict(hOurs, 'm1', null), null);
  const st = decisionStats(suspects);
  assert.deepEqual(st.find((x) => x.how === 'фото совпадает уверенно'), { how: 'фото совпадает уверенно', yes: 1, no: 0, open: 1 });
});

test('самообучение на спорных: пороги и веса только по самой паре фото, магазин не влияет', async () => {
  const { learnModel, applyModel, modelSummary } = await import('../src/common/learn.js');
  const mk = (sku, pct, status, f, seller = 'https://www.ozon.ru/seller/big-shop-1/') => ({ sku, photoPercent: pct, status, state: 'active', how: 'спорное фото — проверьте глазами', sellerUrl: seller, pair: { mine: `m${sku % 3}` }, features: f });
  // Копии: много похожих фото и похожее название; «не копии»: одно похожее фото, название другое.
  const S = {};
  [[1, 70], [2, 72], [3, 75], [4, 68]].forEach(([k, p]) => { S[k] = mk(k, p, 'confirmed', { corr: 0.5 + p / 200, color: 20, p: 14, nMatch: 4, title: 80, text: 10 }); });
  [[5, 45], [6, 48], [7, 50], [8, 46], [9, 52]].forEach(([k, p]) => { S[k] = mk(k, p, 'dismissed', { corr: 0.5 + p / 200, color: 35, p: 20, nMatch: 1, title: 10, text: 0 }); });
  const model = learnModel(S);
  assert.equal(model.marks, 9);
  assert.equal(model.floor, 52, 'спорные до 52 % всегда «не копия»');
  assert.equal(model.ceiling, 68);
  assert.ok(model.weights && model.accuracy >= 80);
  assert.ok(applyModel(model, { photoPercent: 47, features: { corr: 0.73, color: 35, p: 20, nMatch: 1, title: 5, text: 0 } }).skip);
  assert.ok(applyModel(model, { photoPercent: 60, features: { corr: 0.8, color: 20, p: 14, nMatch: 5, title: 85, text: 10 } }).boost);
  // Магазин не влияет: «не копии» того же большого магазина не мешают узнать копию оттуда.
  assert.ok(!JSON.stringify(model).includes('big-shop'));
  assert.ok(modelSummary(model).some((t) => /Нижний порог: спорные до 52/.test(t)));
  // Мало отметок — ничего не решаем.
  assert.equal(applyModel(learnModel({ 1: S[1], 5: S[5] }), { photoPercent: 40 }), null);
});
