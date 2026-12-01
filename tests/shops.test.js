// Проверка магазинов с копиями (ошибка, найденная 01.12.2026): робот находил 25 магазинов и только
// 19 копий. Магазины с непроверенными находками целиком не проверялись, а в больших магазинах
// копии лежат глубоко в каталоге и с другой обложкой. Теперь — поиск внутри магазина по словам.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { imageHashes } from '../src/common/similarity.js';
import { newSuspect, applyRecheck, sellersSummary } from '../src/common/lifecycle.js';
import { sellerIdFrom } from '../src/ozon/parse.js';
import { normalizeSettings } from '../src/ozon/settings.js';
import { main } from '../src/ozon/scan.js';

const sample = (f, w, h, crop = 0) => Array.from({ length: w * h }, (_, i) => {
  const u = crop + ((i % w) + 0.5) / w * (1 - 2 * crop); const v = crop + (Math.floor(i / w) + 0.5) / h * (1 - 2 * crop);
  return Math.max(0, Math.min(255, Math.round(f(u, v)[0])));
});
const pixels = (f) => {
  const rgb4 = [];
  for (let i = 0; i < 16; i++) rgb4.push(...f(((i % 4) + 0.5) / 4, (Math.floor(i / 4) + 0.5) / 4)[1]);
  return { g32: sample(f, 32, 32), g32m: sample(f, 32, 32, 0.05), g32c: sample(f, 32, 32, 0.1), g9: sample(f, 9, 8), rgb4 };
};
const px = (g, c = [g, g, g]) => [g, c];
const ours = (u, v) => {
  const bag = u > 0.15 && u < 0.5 && v > 0.2 && v < 0.85;
  const text = u > 0.58 && u < 0.92 && v > 0.15 && v < 0.75 && Math.floor(v * 18) % 3 === 0;
  const g = bag ? 190 - 60 * v : text ? 230 : 40 + 25 * Math.sin(u * 9) * Math.cos(v * 7);
  return px(g, bag ? [200, 160, 90] : [g, g * 0.8, g * 0.6]);
};
const other = (u, v) => {
  const bag = u > 0.45 && u < 0.85 && v > 0.15 && v < 0.9;
  const text = u > 0.08 && u < 0.4 && v > 0.3 && v < 0.9 && Math.floor(v * 11) % 2 === 0;
  const g = bag ? 120 + 70 * u : text ? 220 : 35 + 20 * Math.cos(u * 5 + v * 3);
  return px(g, bag ? [90, 120, 60] : [g, g * 0.8, g * 0.6]);
};
const pot = (u, v) => px(u < 0.5 ? 240 : 30 + 200 * v, [200, 50, 50]);
const withLogo = (f) => (u, v) => (u > 0.72 && v > 0.82 ? px(250, [250, 250, 250]) : f(u, v));

const IMG = (n) => `https://ir.ozone.ru/s3/multimedia-1/${n}.jpg`;
const PIC = { [IMG('ours')]: ours, [IMG('other')]: other, [IMG('pot')]: pot, [IMG('ours-logo')]: withLogo(ours) };
const SHOP = 'vor-tea-4429084';

const productJson = (title, images, seller = SHOP) => ({ widgetStates: {
  'webGallery-1': JSON.stringify({ images: images.map((src) => ({ src })) }),
  'webProductHeading-1': JSON.stringify({ title }),
  'webCurrentSeller-1': JSON.stringify({ name: 'Вор', link: `/seller/${seller}/` }),
} });
const tiles = (items) => ({ widgetStates: {
  'tileGridDesktop-1': JSON.stringify({ items: items.map(([sku, title, img]) => ({ action: { link: `/product/tovar-${sku}/` }, mainState: [{ text: title }], tileImage: { items: [{ image: { link: img } }] } })) }),
} });

function fakeWorld() {
  const products = {
    1000001: productJson('Смола шу пуэра Чайный Мастер, 50 г', [IMG('ours')], 'chaynyy-master-ozon'),
    2000001: productJson('Смола шу пуэра, 50 г', [IMG('ours-logo')]),
    // Копия с СВОЕЙ обложкой: наше фото только вторым слайдом, название не похоже на наше.
    2000002: productJson('Бодрящий напиток для энергии, 3,5 г', [IMG('other'), IMG('ours-logo')]),
    3000001: productJson('Кастрюля эмалированная 3 л', [IMG('pot')]),
  };
  const pages = {
    // Каталог большого магазина: первые страницы — посторонние товары.
    [`/seller/${SHOP}/`]: tiles([['3000001', 'Кастрюля эмалированная 3 л', IMG('pot')]]),
    // Поиск внутри магазина по слову «смола» находит копию.
    [`/search/?text=${encodeURIComponent('смола')}&seller=4429084`]: tiles([['2000002', 'Бодрящий напиток для энергии, 3,5 г', IMG('other')]]),
  };
  const opened = []; const asked = [];
  const client = {
    pages: 0, images: 0,
    async start() {}, async close() {},
    async pageJson(p) { asked.push(p); this.pages++; return pages[p] || { widgetStates: {} }; },
    async productPages(sku) { opened.push(String(sku)); this.pages++; return { pages: [products[sku] || { notFound: true }], path: `/product/tovar-${sku}/` }; },
    async imageBytes(url) { this.images++; if (!PIC[url]) throw new Error('нет фото'); return url; },
    async imagePixels(url) { return pixels(PIC[url]); },
    async thumbJpeg(b) { return b; },
    async photoSearch() { return []; },
  };
  return { client, opened, asked };
}

function memoryRepo(data) {
  return {
    data,
    async bundle() { return JSON.parse(JSON.stringify(data)); },
    async saveOriginals(o) { Object.assign(data.originals, o); },
    async recheck(sku, check, minPhoto) { data.suspects[sku] = applyRecheck(data.suspects[sku], check, { minPhoto }); return data.suspects[sku]; },
    async addSuspect(s) { data.suspects[s.sku] ||= s; },
    async saveSeen(s) { Object.assign(data.seen, s); },
    async saveSeller(slug, patch) { data.sellers[slug] = { ...(data.sellers[slug] || {}), ...patch }; },
    async addRun() {}, async progress() {},
  };
}

test('номер продавца для поиска внутри магазина: из адреса или со страницы магазина', () => {
  assert.equal(sellerIdFrom('flagmanskiy-magazin-chaynogo-pomestya-4429084'), '4429084');
  assert.equal(sellerIdFrom('tea-doctor-flagship-store', { widgetStates: { 'x-1': '{"link":"/modal/shop-in-shop-info?seller_id=4355553"}' } }), '4355553');
  assert.equal(sellerIdFrom('li38', { widgetStates: {} }), '');
});

test('магазины: «не копии» не считаются, магазин с непроверенной находкой проверяется целиком один раз', () => {
  const now = new Date('2026-12-01T03:00:00Z');
  const mk = (sku, slug, status) => ({ ...newSuspect({ sku, now, source: 'по фото', match: { photo: 90, text: 0 }, product: { title: 't', seller: slug, sellerUrl: `https://www.ozon.ru/seller/${slug}/`, images: [] }, original: { sku: '1' } }), status });
  const list = sellersSummary([mk('1', 'a-1', 'new'), mk('2', 'b-2', 'dismissed'), mk('3', 'c-3', 'confirmed')], { 'd-4': { name: 'D' } }, now);
  const by = Object.fromEntries(list.map((x) => [x.slug, x]));
  assert.equal(by['a-1'].suspect, true); assert.equal(by['a-1'].due, true); assert.equal(by['a-1'].shown, true);
  assert.equal(by['b-2'].shown, false); assert.equal(by['b-2'].due, false); // только «не копия»
  assert.equal(by['d-4'].shown, false); // запись без находок
  assert.equal(by['c-3'].thief, true);
  assert.equal(list.filter((x) => x.shown).length, 2);
  // Проверен целиком — «под подозрением» больше не проверяется каждый прогон.
  const again = sellersSummary([mk('1', 'a-1', 'new')], { 'a-1': { lastScan: '2026-12-01' } }, now);
  assert.equal(again[0].due, false);
});

test('настройки: слова для поиска внутри магазина', () => {
  const s = normalizeSettings({});
  assert.deepEqual(s.shopQueries, ['смола', 'ча гао', 'чайная паста', 'габа']);
  assert.equal(s.shopSearchPages, 5);
  assert.equal(normalizeSettings({ v: 2, maxPagesPerRun: 400 }).maxPagesPerRun, 700, 'старый предел 400 обрывал прогон');
  assert.equal(normalizeSettings({ v: 2, maxPagesPerRun: 900 }).maxPagesPerRun, 900);
  assert.equal(normalizeSettings({ v: 3, maxPagesPerRun: 300 }).maxPagesPerRun, 300);
  assert.deepEqual(normalizeSettings({ shopQueries: 'габа\nсмола габа' }).shopQueries, ['габа', 'смола габа']);
});

test('прогон: магазин с непроверенной находкой проверяется, копия с чужой обложкой находится поиском внутри магазина', async () => {
  const now = new Date();
  const old = newSuspect({ sku: '2000001', now, source: 'по фото', match: { photo: 95, text: 0 }, product: { title: 'Смола шу пуэра, 50 г', seller: 'Вор', sellerUrl: `https://www.ozon.ru/seller/${SHOP}/`, images: [IMG('ours-logo')] }, original: { sku: '1000001' } });
  const data = {
    settings: { mySkus: ['1000001'], mySellers: ['chaynyy-master-ozon'], photoSearch: false, similarBlocks: false, aiJudge: false, shopQueries: ['смола', 'габа'] },
    originals: {}, suspects: { 2000001: old }, seen: {}, sellers: {},
  };
  const repo = memoryRepo(data);
  const w = fakeWorld();
  const dir = mkdtempSync(path.join(tmpdir(), 'antivor-'));
  const r = await main({ repo, makeClient: () => w.client, lockFile: path.join(dir, 'lock'), logFile: path.join(dir, 'log.txt'), where: 'тест' });
  assert.ok(!r.error, r.error);
  assert.ok(w.asked.includes(`/seller/${SHOP}/`), 'каталог магазина просмотрен');
  assert.ok(w.asked.includes(`/search/?text=${encodeURIComponent('смола')}&seller=4429084`), 'поиск внутри магазина');
  assert.ok(data.suspects['2000002'], 'копия со своей обложкой найдена');
  assert.match(data.suspects['2000002'].source, /магазин \(поиск\)/);
  assert.ok(!w.opened.includes('3000001'), 'посторонний товар магазина не открывался');
  assert.ok(data.sellers[SHOP]?.lastScan, 'магазин отмечен проверенным');
});

test('предел страниц: прогон не обрывается ошибкой, а аккуратно останавливается с пометкой', async () => {
  const now = new Date();
  const old = newSuspect({ sku: '2000001', now, source: 'по фото', match: { photo: 95, text: 0 }, product: { title: 'Смола', seller: 'Вор', sellerUrl: `https://www.ozon.ru/seller/${SHOP}/`, images: [IMG('ours-logo')] }, original: { sku: '1000001' } });
  const data = {
    settings: { mySkus: ['1000001'], mySellers: ['chaynyy-master-ozon'], photoSearch: false, similarBlocks: false, aiJudge: false, maxPagesPerRun: 10, v: 3 },
    originals: {}, suspects: { 2000001: old }, seen: {}, sellers: {},
  };
  const w = fakeWorld();
  // Бесконечный каталог магазина: на каждой странице новые товары.
  const pageJson = w.client.pageJson.bind(w.client);
  let k = 0;
  w.client.pageJson = async (p) => (p.startsWith(`/seller/${SHOP}/`)
    ? (w.client.pages++, tiles(Array.from({ length: 8 }, () => [String(4000000 + k++), 'Кастрюля', IMG('pot')])))
    : pageJson(p));
  const dir = mkdtempSync(path.join(tmpdir(), 'antivor-'));
  let run;
  const repo = { ...memoryRepo(data), async addRun(r) { run = r; } };
  const r = await main({ repo, makeClient: () => w.client, lockFile: path.join(dir, 'lock'), logFile: path.join(dir, 'log.txt'), where: 'тест' });
  assert.ok(!r.error, r.error);
  assert.ok(w.client.pages <= 10, `страниц ${w.client.pages}: ${w.asked.join(' ')}`);
  assert.ok(run.notes.some((n) => /предела страниц/.test(n)));
});

test('спорное фото принимается, только если сходится ещё что-то (проверено на реальных данных 01.12.2026)', async () => {
  const { topicSupport } = await import('../src/common/learn.js');
  // «чай смола габа, шу пуэр смола» — настоящая копия-переделка: название 31 %, похоже 1–2 фото.
  assert.equal(topicSupport({ title: 31, text: 0, nMatch: 1 }), true);
  // Чай с бергамотом из moschaytorg: название 7 %, «похожи» 2 фото — чужой товар.
  assert.equal(topicSupport({ title: 7, text: 0, nMatch: 2 }), false);
  assert.equal(topicSupport({ title: 0, text: 0, nMatch: 1 }), false); // мята
  assert.equal(topicSupport({ title: 0, text: 55, nMatch: 1 }), true); // описание списано
  assert.equal(topicSupport({ title: 10, text: 0, nMatch: 5 }), true); // много одинаковых фото
});

test('магазин только со спорными непроверенными находками не попадает в список и не проверяется', () => {
  const now = new Date('2026-12-01T03:00:00Z');
  const mk = (sku, how) => ({ ...newSuspect({ sku, now, source: 'по фото', match: { photo: 45, text: 0, how }, product: { title: 't', seller: 'Мосчайторг', sellerUrl: 'https://www.ozon.ru/seller/moschaytorg/', images: [] }, original: { sku: '1' } }) });
  const [m] = sellersSummary([mk('1', 'спорное фото — проверьте глазами'), mk('2', 'спорное фото — проверьте глазами')], {}, now);
  assert.equal(m.shown, false); assert.equal(m.due, false); assert.equal(m.disputed, 2);
  const [m2] = sellersSummary([mk('1', 'спорное фото — проверьте глазами'), mk('3', 'фото совпадает уверенно')], {}, now);
  assert.equal(m2.shown, true); assert.equal(m2.due, true);
});

test('прогон: мусорная спорная находка убирается роботом (на ней он не учится), известные нарушители добавляются', async () => {
  const { learnModel, examples } = await import('../src/common/learn.js');
  const now = new Date();
  const junk = newSuspect({ sku: '3000001', now, source: 'по фото', match: { photo: 45, text: 0, how: 'спорное фото — проверьте глазами', pair: { mine: IMG('ours'), theirs: IMG('pot'), th: { p: '0' } } }, product: { title: 'Кастрюля эмалированная 3 л', seller: 'Посуда', sellerUrl: 'https://www.ozon.ru/seller/posuda/', images: [IMG('pot')] }, original: { sku: '1000001' } });
  const data = {
    settings: { v: 4, mySkus: ['1000001'], mySellers: ['chaynyy-master-ozon'], photoSearch: false, similarBlocks: false, aiJudge: false, knownSkus: '2000002 9999999' },
    originals: {}, suspects: { 3000001: junk }, seen: {}, sellers: {},
  };
  let run;
  const repo = { ...memoryRepo(data), async addRun(r) { run = r; } };
  const w = fakeWorld();
  const dir = mkdtempSync(path.join(tmpdir(), 'antivor-'));
  const r = await main({ repo, makeClient: () => w.client, lockFile: path.join(dir, 'lock'), logFile: path.join(dir, 'log.txt'), where: 'тест' });
  assert.ok(!r.error, r.error);
  assert.equal(data.suspects['3000001'].status, 'dismissed');
  assert.equal(data.suspects['3000001'].autoDismissed, true);
  assert.match(data.suspects['3000001'].history.at(-1).text, /Робот убрал/);
  assert.equal(learnModel(data.suspects).marks, 0, 'отметки робота — не ваши, на них не учимся');
  assert.equal(examples(data.suspects).negatives.length, 0);
  // Известный нарушитель 2000002 (копия 2-го слайда) — добавлен из списка; 9999999 не открылся.
  assert.ok(data.suspects['2000002']);
  assert.match(data.suspects['2000002'].source, /ваш список/);
  assert.ok(run.notes.some((n) => /Известные нарушители \(2\): робот сам нашёл 0, добавлено из списка 2/.test(n)), run.notes.join(' | '));
});

// Связка «робот + ИИ» (Марк, 01.12.2026): робот листает выдачу поиска по фото, ИИ-агент по плиткам
// говорит «копия / не уверен / не копия», робот открывает копии и заносит SKU и магазин; свои SKU — никогда.
test('прогон с ИИ-агентом: копию с чужой обложкой находит агент, мусор не открывается, свои SKU не попадают', async () => {
  const data = {
    settings: { mySkus: ['1000001'], mySellers: ['chaynyy-master-ozon'], photoSearch: true, photoPerSku: 1, photoExtraPerRun: 0, similarBlocks: false, aiJudge: true, shopQueries: [] },
    originals: {}, suspects: {}, seen: {}, sellers: {}, ai: { provider: 'deepseek', key: 'sk-test-0000000000', model: 'deepseek-flash' },
  };
  let run;
  const repo = { ...memoryRepo(data), async addRun(r) { run = r; } };
  const w = fakeWorld();
  const feed = [
    { sku: '1000001', title: 'Смола шу пуэра Чайный Мастер', images: [IMG('ours')], path: '/product/tovar-1000001/' },
    { sku: '2000001', title: 'Смола шу пуэра, 50 г', images: [IMG('ours-logo')], path: '/product/tovar-2000001/' },
    { sku: '2000002', title: 'Бодрящий напиток', images: [IMG('other')], path: '/product/tovar-2000002/' },
    { sku: '3000001', title: 'Кастрюля', images: [IMG('pot')], path: '/product/tovar-3000001/' },
  ];
  w.client.photoSearch = async (bytes, url, pages, opts) => { const items = feed.map((x, i) => ({ ...x, rank: i + 1, page: 1 })); await opts.onPage(items, 1); return items; };
  const seenTiles = []; let gotKey = '';
  const makeAgent = async ({ ai }) => {
    gotKey = ai.key;
    const agent = async (mine, thumbs) => { seenTiles.push(...thumbs); return thumbs.map((t) => (t === IMG('other') ? 'copy' : 'no')); };
    agent.stats = () => ({ calls: 1, inTok: 1000, outTok: 50, usd: null, model: 'deepseek-flash' });
    agent.model = 'DeepSeek, deepseek-flash';
    return agent;
  };
  const dir = mkdtempSync(path.join(tmpdir(), 'antivor-'));
  const r = await main({ repo, makeClient: () => w.client, makeAgent, makeJudge: async () => null, lockFile: path.join(dir, 'lock'), logFile: path.join(dir, 'log.txt'), where: 'тест' });
  assert.ok(!r.error, r.error);
  assert.equal(gotKey, data.ai.key, 'ключ выбранного ИИ — с сервера');
  assert.ok(!seenTiles.includes(IMG('ours')), 'свою карточку агенту не показываем');
  assert.ok(!data.suspects['1000001'], 'свой SKU в базу не попал');
  // Обложка 2000002 чужая (алгоритм по плитке молчит) — открыл её робот по слову агента, а наше фото нашлось 2-м слайдом.
  assert.ok(w.opened.includes('2000002') && data.suspects['2000002'], 'копию с чужой обложкой открыли по слову агента');
  assert.equal(data.suspects['2000002'].seller, 'Вор');
  assert.ok(data.suspects['2000001'], 'уверенная копия по алгоритму тоже в базе');
  assert.ok(!w.opened.includes('3000001'), 'кастрюлю («не копия» по агенту) не открывали');
  assert.ok(run.notes.some((n) => /ИИ-агент/.test(n) && /токенов/.test(n)), 'в итогах — расход ИИ');
});

test('товары своего магазина (даже не из поля «Свои SKU») не идут ни ИИ, ни в счёт копий, ни в базу', async () => {
  const data = {
    settings: { mySkus: ['1000001'], mySellers: ['chaynyy-master-ozon'], photoSearch: true, photoPerSku: 1, photoExtraPerRun: 0, similarBlocks: false, aiJudge: true, shopQueries: [] },
    originals: {}, suspects: {}, seen: {}, sellers: {}, ai: { provider: 'deepseek', key: 'sk-test-0000000000', model: 'deepseek-flash' },
  };
  const repo = { ...memoryRepo(data), async addRun() {} };
  const w = fakeWorld();
  const pageJson = w.client.pageJson.bind(w.client);
  w.client.pageJson = async (p) => (p === '/seller/chaynyy-master-ozon/' ? tiles([['1000002', 'Смола ГАБА Чайный Мастер 50 г', IMG('ours')]]) : pageJson(p));
  const feed = [
    { sku: '1000002', title: 'Смола ГАБА Чайный Мастер 50 г', images: [IMG('ours')], path: '/product/tovar-1000002/' },
    { sku: '3000001', title: 'Кастрюля', images: [IMG('pot')], path: '/product/tovar-3000001/' },
  ];
  w.client.photoSearch = async (bytes, url, pages, opts) => { const items = feed.map((x, i) => ({ ...x, rank: i + 1, page: 1 })); await opts.onPage(items, 1); return items; };
  const seenTiles = [];
  const makeAgent = async () => {
    const agent = async (mine, thumbs) => { seenTiles.push(...thumbs); return thumbs.map(() => 'no'); };
    agent.stats = () => ({ calls: 1, inTok: 1, outTok: 1, usd: null, model: 'x' }); agent.model = 'x';
    return agent;
  };
  const dir = mkdtempSync(path.join(tmpdir(), 'antivor-'));
  const r = await main({ repo, makeClient: () => w.client, makeAgent, makeJudge: async () => null, lockFile: path.join(dir, 'lock'), logFile: path.join(dir, 'log.txt'), where: 'тест' });
  assert.ok(!r.error, r.error);
  assert.deepEqual(seenTiles, [IMG('pot')], 'агенту показана только чужая плитка');
  assert.ok(!w.opened.includes('1000002') && !data.suspects['1000002'], 'свой товар не открыт и не в базе');
  const log = readFileSync(path.join(dir, 'log.txt'), 'utf8');
  assert.match(log, /своих пропущено 1/);
  assert.match(log, /Свой магазин «chaynyy-master-ozon»: товаров 1/);
});

test('нейросеть по ссылке Марка: каждая плитка — в журнал, похожие открываются и записываются в список с SKU и магазином', async () => {
  const data = {
    settings: { mySkus: ['1000001'], mySellers: ['chaynyy-master-ozon'], photoSearch: false, similarBlocks: false, aiProvider: 'none', shopQueries: [], sscdCheck: true, checkLinks: ['https://www.ozon.ru/search-by-image?image_id=aaxbb'] },
    originals: {}, suspects: {}, seen: {}, sellers: {},
  };
  const repo = { ...memoryRepo(data), async addRun() {} };
  const w = fakeWorld();
  // Копия с чужой обложкой (2000002): алгоритм по обложке молчит, нейросеть говорит «копия».
  const feed = [
    { sku: '1000001', title: 'своя', images: [IMG('ours')], path: '/product/tovar-1000001/' },
    { sku: '2000001', title: 'Смола шу пуэра, 50 г', images: [IMG('ours-logo')], path: '/product/tovar-2000001/' },
    { sku: '2000002', title: 'Бодрящий напиток', images: [IMG('other')], path: '/product/tovar-2000002/' },
    { sku: '3000001', title: 'Кастрюля', images: [IMG('pot')], path: '/product/tovar-3000001/' },
  ];
  w.client.imageFeed = async (id, pages, opts) => { assert.equal(id, 'aaxbb'); assert.equal(pages, 3); const items = feed.map((x, i) => ({ ...x, rank: i + 1, page: 1 })); await opts?.onPage?.(items, 1); return items; };
  w.client.imageRgb = async (url) => url;
  const loadNet = async () => ({ size: 4, async embed(url) { return /pot/.test(url) ? [0, 1] : [1, 0]; } });
  const dir = mkdtempSync(path.join(tmpdir(), 'antivor-'));
  const r = await main({ repo, makeClient: () => w.client, loadNet, lockFile: path.join(dir, 'lock'), logFile: path.join(dir, 'log.txt'), where: 'тест' });
  assert.ok(!r.error, r.error);
  const log = readFileSync(path.join(dir, 'log.txt'), 'utf8');
  assert.match(log, /2000002: нейросеть 100 % → копия/);
  assert.match(log, /стр\. 1: товаров 4, похожих 2, своих пропущено 1/);
  assert.ok(data.suspects['2000001'] && data.suspects['2000002'], 'обе копии записаны в список');
  assert.equal(data.suspects['2000002'].seller, 'Вор');
  assert.match(data.suspects['2000002'].how, /нейросеть|фото/);
  assert.ok(!data.suspects['1000001'] && !data.suspects['3000001']);
  assert.ok(!w.opened.includes('3000001'), 'непохожую не открывали');
});
