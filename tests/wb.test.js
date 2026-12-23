// Автотесты робота Wildberries (02.12.2026): настройки, разбор выдачи поиска по фото, адреса фото,
// план своих фото и прогон целиком на подставном браузере и подставной нейросети.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WbClient, BlockedError } from '../src/wb/client.js';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeWb, isMineWb, DEFAULT_WB } from '../src/wb/settings.js';
import { collectResults, nmsFromUrl, basketGuess, basketCandidates, basketFromSrc, imageUrl, otherPhoto, wbPhotoPlan, wbKey } from '../src/wb/parse.js';
import { normalizeSettings } from '../src/ozon/settings.js';
import { needsRecheck, complaintText, sellersSummary } from '../src/common/lifecycle.js';
import { main } from '../src/wb/scan.js';

test('настройки ВБ: по умолчанию, проверка чисел, сохраняются вместе с настройками Ozon', () => {
  const d = normalizeWb();
  assert.equal(d.copyPercent, 75);
  assert.equal(d.wholeImage, true);
  const w = normalizeWb({ copyPercent: 10, photosPerRun: 9999, myNms: '123456, abc 2400430112', mySellers: 'BORMAN FI\n250207323' });
  assert.equal(w.copyPercent, 50);
  assert.equal(w.photosPerRun, 200);
  assert.deepEqual(w.myNms, ['123456', '2400430112']);
  const s = normalizeSettings({ mySkus: ['5001307208'], wb: { photoDir: 'C:\\Фото', copyPercent: 80 } });
  assert.equal(s.wb.photoDir, 'C:\\Фото');
  assert.equal(s.wb.copyPercent, 80);
  assert.deepEqual(normalizeSettings({}).wb, DEFAULT_WB);
  assert.ok(isMineWb(w, { nm: '2400430112' }));
  assert.ok(isMineWb(w, { nm: '1', supplier: 'borman fi' }));
  assert.ok(isMineWb(w, { nm: '1', supplierId: '250207323' }));
  assert.ok(!isMineWb(w, { nm: '1', supplier: 'heng.shop', supplierId: '250142404' }));
});

test('выдача поиска по фото: порядок по запросам, данные товара, фото из плиток', () => {
  const u1 = 'https://www.wildberries.ru/__internal/u-card/cards/v4/list?appType=1&nm=2400430112;2219577545;2015571886';
  const u2 = 'https://www.wildberries.ru/__internal/u-card/cards/v4/list?appType=1&nm=2244646107';
  assert.deepEqual(nmsFromUrl(u1), ['2400430112', '2219577545', '2015571886']);
  const items = collectResults([
    { nms: nmsFromUrl(u1), products: [
      { id: 2015571886, name: 'Смола ГАБА Чайная паста, Габа чай', supplier: 'heng.shop', supplierId: 250142404, pics: 7 },
      { id: 2400430112, name: 'Смола ГАБА', supplier: 'BORMAN FI', supplierId: 250207323, pics: 12 },
      { id: 2219577545, name: 'Смола ГАБА', supplier: 'Huiwei-1', supplierId: 250219525, pics: 7 },
    ] },
    { nms: nmsFromUrl(u2), products: [{ id: 2244646107, name: 'x', supplier: 'cool tee', supplierId: 250141721, pics: 7 }] },
  ], [['2015571886', 'https://basket-50.wbbasket.ru/vol20155/part2015571/2015571886/images/c516x688/1.webp?picsUpdate=0']]);
  assert.deepEqual(items.map((x) => x.nm), ['2400430112', '2219577545', '2015571886', '2244646107']);
  assert.equal(items[2].supplier, 'heng.shop');
  assert.equal(items[2].supplierId, '250142404');
  assert.equal(items[2].rank, 3);
  assert.equal(items[2].image, 'https://basket-50.wbbasket.ru/vol20155/part2015571/2015571886/images/c516x688/1.webp');
  assert.equal(items[0].image, '');
});

test('адреса фото ВБ: корзины по адресам, которые видели на сайте 02.12.2026', () => {
  const seen = { 32: 1, 411: 3, 1061: 6, 1150: 8, 2014: 13, 2233: 15, 2664: 17, 3906: 22, 5413: 28, 7706: 36, 8813: 39, 9461: 40, 9940: 41, 10995: 42, 13331: 45, 15226: 48, 16038: 49, 17012: 50, 17981: 51, 18413: 52, 19021: 53, 19708: 54, 20499: 55, 21160: 56, 22068: 57, 23203: 58, 24013: 59 };
  for (const [v, b] of Object.entries(seen)) assert.equal(basketGuess(Number(v)), b, `vol ${v}`);
  assert.deepEqual(basketCandidates(2664, 2), [17, 18, 16, 19, 15]);
  assert.equal(imageUrl(266463266, 17), 'https://basket-17.wbbasket.ru/vol2664/part266463/266463266/images/c516x688/1.webp');
  assert.deepEqual(basketFromSrc('https://basket-53.wbcontent.net/vol19021/part1902190/1902190515/images/c516x688/1.webp?x=0'), [19021, 53]);
  assert.equal(otherPhoto('https://basket-17.wbbasket.ru/vol2664/part266463/266463266/images/c516x688/1.webp', 3), 'https://basket-17.wbbasket.ru/vol2664/part266463/266463266/images/c516x688/3.webp');
});

test('свои фото: порция за прогон идёт по кругу', () => {
  const photos = Array.from({ length: 10 }, (_, i) => i);
  const a = wbPhotoPlan(photos, 4, new Date('2026-12-02T10:00:00Z'));
  const b = wbPhotoPlan(photos, 4, new Date('2026-12-03T10:00:00Z'));
  assert.equal(a.length, 4);
  assert.notDeepEqual(a, b);
  assert.deepEqual(wbPhotoPlan([1, 2], 4), [1, 2]);
});

test('находка ВБ: Ozon её не перепроверяет, в магазины Ozon не попадает, текст жалобы — про ВБ', () => {
  const s = { sku: 'wb2015571886', mp: 'wb', nm: '2015571886', url: 'https://www.wildberries.ru/catalog/2015571886/detail.aspx', status: 'new', state: 'active', lastCheckAt: '2026-11-01', seller: 'heng.shop', sellerId: '250142404', sellerUrl: 'https://www.wildberries.ru/seller/250142404', originalSku: '5001307208', originalTitle: 'Смола ГАБА', photoPercent: 91 };
  assert.equal(needsRecheck(s, new Date('2026-12-02T10:00:00Z')), false);
  assert.equal(sellersSummary([s]).length, 0);
  const t = complaintText(s);
  assert.match(t, /Wildberries: 2015571886/);
  assert.match(t, /heng\.shop \(250142404\)/);
  assert.doesNotMatch(t, /SKU копии/);
});

// --- Прогон целиком: подставной браузер и нейросеть ---
// «Фото» — байты-строки; нейросеть превращает имя фото в вектор: одинаковые имена — сходство 1, разные — 0.
const ids = new Map();
const vec = (name) => { if (!ids.has(name)) ids.set(name, ids.size); const v = new Float32Array(16); v[ids.get(name)] = 1; return v; };
function fakeNet() {
  return { size: 4, embed: async (rgb) => {
    const name = Buffer.from(rgb).toString();
    // «Половинка»: сходство с нашей обложкой 0,7 (между 60 и 75 %).
    if (name === 'half') { const v = vec('cover').map((x) => x * 0.7); v[15] = Math.sqrt(1 - 0.49); return v; }
    return vec(name);
  } };
}
function fakeRepo(data) {
  const out = { suspects: [], seen: {}, runs: [], log: '' };
  return { out, bundle: async () => data, addSuspect: async (s) => { out.suspects.push(s); }, saveSeen: async (s) => Object.assign(out.seen, s),
    addRun: async (r) => out.runs.push(r), progress: async (_p, text) => { out.log += text || ''; }, saveOriginals: async () => {} };
}

test('прогон ВБ: загружает свои фото с диска, сверяет выдачу нейросетью, пишет копии в общий список', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'wb-'));
  const photos = path.join(dir, 'photos');
  (await import('node:fs')).mkdirSync(photos);
  writeFileSync(path.join(photos, 'cover.jpg'), 'cover'.padEnd(2000, ' '));
  writeFileSync(path.join(photos, 'slide2.png'), 'slide2'.padEnd(2000, ' '));
  writeFileSync(path.join(photos, 'readme.txt'), 'не фото');
  const uploaded = [];
  // Обложка товара 333 — «половинка» (60–75 %), а 3-е фото его карточки — наша обложка.
  const pics = { 'https://b/111/1.webp': 'cover', 'https://b/222/1.webp': 'чужое', 'https://b/333/images/c516x688/1.webp': 'half', 'https://b/333/images/c516x688/2.webp': 'чужое2', 'https://b/333/images/c516x688/3.webp': 'cover', 'https://b/444/1.webp': 'slide2', 'https://b/555/1.webp': 'cover' };
  const client = {
    pages: 0, images: 0,
    start: async () => {}, close: async () => {},
    imageRgb: async (bytes) => new Uint8Array(Buffer.from(String(bytes).trim())),
    imageBytes: async (url) => { if (!pics[url]) throw new Error('404'); return Buffer.from(pics[url]); },
    photoUrl: async (nm) => `https://b/${nm}/1.webp`,
    photoSearch: async (file, opts) => {
      uploaded.push([path.basename(file), opts.wholeImage]);
      client.pages++;
      return { id: 'X', url: 'https://www.wildberries.ru/search/image/X', items: [
        { nm: '111', title: 'Смола ГАБА', supplier: 'heng.shop', supplierId: '250142404', pics: 7, rank: 1, image: 'https://b/111/1.webp' },
        { nm: '222', title: 'Другой чай', supplier: 'X', supplierId: '1', pics: 1, rank: 2, image: 'https://b/222/1.webp' },
        { nm: '333', title: 'Смола', supplier: 'Y', supplierId: '2', pics: 5, rank: 3, image: 'https://b/333/images/c516x688/1.webp' },
        { nm: '444', title: 'Слайд', supplier: 'Z', supplierId: '3', pics: 1, rank: 4, image: '' },
        { nm: '555', title: 'Своё', supplier: 'Чайный Мастер', supplierId: '9', pics: 1, rank: 5, image: 'https://b/555/1.webp' },
      ] };
    },
  };
  const data = { settings: { mySkus: ['5001307208'], wb: { photoDir: photos, mySellers: ['Чайный Мастер'] } }, originals: {}, suspects: {}, seen: { wb999: { deleted: true } } };
  const repo = fakeRepo(data);
  const res = await main({ repo, lockFile: path.join(dir, 'wb.lock'), logFile: path.join(dir, 'wb.log'), cacheDir: path.join(dir, 'cache'), modelDir: dir, makeClient: () => client, loadNet: async () => fakeNet() });
  assert.equal(res.error, '');
  assert.deepEqual(uploaded, [['cover.jpg', true], ['slide2.png', true]]);
  const got = Object.fromEntries(repo.out.suspects.map((s) => [s.nm, s]));
  assert.deepEqual(Object.keys(got).sort(), ['111', '333', '444']);
  assert.equal(got['111'].sku, wbKey('111'));
  assert.equal(got['111'].mp, 'wb');
  assert.equal(got['111'].status, 'new');
  assert.equal(got['111'].url, 'https://www.wildberries.ru/catalog/111/detail.aspx');
  assert.equal(got['111'].seller, 'heng.shop');
  assert.equal(got['111'].sellerUrl, 'https://www.wildberries.ru/seller/250142404');
  assert.equal(got['111'].photoPercent, 100);
  assert.equal(got['111'].originalSku, 'cover.jpg');
  assert.match(got['333'].source, /3-е фото/);
  assert.equal(got['444'].pair.theirs, 'https://b/444/1.webp');
  assert.ok(repo.out.seen.wb222, 'не-копия запомнена, чтобы не скачивать снова');
  assert.equal(repo.out.runs[0].found, 3);
  // Итог для страницы (02.12.2026): товаров в выдаче, своих, уже в списке — как у Ozon.
  assert.equal(repo.out.runs[0].results, 10);
  assert.equal(repo.out.runs[0].mine, 1);
  assert.equal(repo.out.runs[0].already, 0);
  assert.ok(!existsSync(path.join(dir, 'wb.lock')));
  assert.match(readFileSync(path.join(dir, 'wb.log'), 'utf8'), /Копия на ВБ: артикул 111/);
});

test('прогон ВБ: без своих фото и без карточек Ozon — понятная ошибка', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'wb-'));
  const repo = fakeRepo({ settings: { mySkus: ['5001307208'] }, originals: {}, suspects: {}, seen: {} });
  const client = { pages: 0, images: 0, start: async () => {}, close: async () => {} };
  const res = await main({ repo, lockFile: path.join(dir, 'wb.lock'), logFile: path.join(dir, 'wb.log'), cacheDir: path.join(dir, 'c'), modelDir: dir, makeClient: () => client, loadNet: async () => fakeNet() });
  assert.match(res.error, /нет своих фото/);
});

// 04.12.2026, Марк: «некоторые продавцы ставят обложку свою, а все остальные фото, инфографики мои».
test('прогон ВБ: обложка чужая, а фото внутри карточки — ваше: находка с пометкой, какое фото совпало', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'wb-'));
  const photos = path.join(dir, 'photos');
  (await import('node:fs')).mkdirSync(photos);
  writeFileSync(path.join(photos, 'cover.jpg'), 'cover'.padEnd(2000, ' '));
  writeFileSync(path.join(photos, 'info.jpg'), 'info'.padEnd(2000, ' '));
  const img = (nm, k) => `https://b/${nm}/images/c516x688/${k}.webp`;
  const pics = {
    // 601: своя обложка, 3-е фото — наша инфографика → копия по 3-му фото.
    [img(601, 1)]: 'их-обложка-601', [img(601, 2)]: 'их-2', [img(601, 3)]: 'info',
    // 602: своя обложка, внутри ничего нашего → не копия, запомнена с deep.
    [img(602, 1)]: 'их-обложка-602', [img(602, 2)]: 'их-602-2',
    // 603: далеко в выдаче (место 3 > innerTop 2) → внутренние фото не смотрим, хотя там наше.
    [img(603, 1)]: 'их-обложка-603', [img(603, 2)]: 'info',
    // 604: в памяти с прошлого прогона (обложка не копия, внутри не смотрели) → обложку не качаем, смотрим внутрь.
    [img(604, 2)]: 'cover',
  };
  const downloaded = [];
  const client = {
    pages: 0, images: 0, start: async () => {}, close: async () => {},
    imageRgb: async (bytes) => new Uint8Array(Buffer.from(String(bytes).trim())),
    imageBytes: async (url) => { downloaded.push(url); if (!pics[url]) throw new Error('404'); return Buffer.from(pics[url]); },
    photoUrl: async () => '',
    photoSearch: async () => ({ id: 'X', url: 'u', items: [
      { nm: '601', title: 'Смола', supplier: 'A', supplierId: '1', pics: 6, rank: 1, image: img(601, 1) },
      { nm: '602', title: 'Чай', supplier: 'B', supplierId: '2', pics: 2, rank: 2, image: img(602, 1) },
      { nm: '603', title: 'Чай', supplier: 'C', supplierId: '3', pics: 2, rank: 3, image: img(603, 1) },
      { nm: '604', title: 'Чай', supplier: 'D', supplierId: '4', pics: 3, rank: 1, image: img(604, 1) },
    ] }),
  };
  const data = {
    settings: { mySkus: [], wb: { photoDir: photos, photosPerRun: 1, innerTop: 2, innerPhotos: 5 } },
    originals: {}, suspects: {}, seen: { wb604: { img: img(604, 1), at: '2026-12-03', v: 1, cos: 10 } },
  };
  const repo = fakeRepo(data);
  const res = await main({ repo, lockFile: path.join(dir, 'l'), logFile: path.join(dir, 'log'), cacheDir: path.join(dir, 'c'), modelDir: dir, makeClient: () => client, loadNet: async () => fakeNet(), now: new Date('2026-12-04T10:00:00Z') });
  assert.equal(res.error, '');
  const got = Object.fromEntries(repo.out.suspects.map((s) => [s.nm, s]));
  assert.deepEqual(Object.keys(got).sort(), ['601', '604']);
  assert.equal(got['601'].theirPhoto, 3);
  assert.equal(got['601'].pair.theirs, img(601, 3));
  assert.equal(got['601'].image, img(601, 1), 'в карточке находки — их обложка');
  assert.equal(got['601'].originalSku, 'info.jpg');
  assert.match(got['601'].source, /3-е фото/);
  assert.match(got['601'].how, /обложка у них своя/);
  assert.equal(got['604'].theirPhoto, 2);
  assert.ok(!downloaded.includes(img(601, 4)), 'после совпадения дальше не качаем');
  assert.ok(!downloaded.includes(img(603, 2)), 'товар ниже innerTop — только обложка');
  assert.ok(!downloaded.includes(img(604, 1)), 'обложку из памяти не качаем снова');
  assert.equal(repo.out.seen.wb602.deep, 1);
  assert.ok(!repo.out.seen.wb603.deep);
  assert.equal(repo.out.runs[0].innerFound, 2);
  assert.equal(repo.out.runs[0].inner, 4); // 601: 2,3; 602: 2; 604: 2
});

test('прогон ВБ: предел фото внутри карточек за прогон и выключатель', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'wb-'));
  const photos = path.join(dir, 'photos');
  (await import('node:fs')).mkdirSync(photos);
  writeFileSync(path.join(photos, 'cover.jpg'), 'cover'.padEnd(2000, ' '));
  const img = (nm, k) => `https://b/${nm}/images/c516x688/${k}.webp`;
  const run = async (wb) => {
    const downloaded = [];
    const client = {
      pages: 0, images: 0, start: async () => {}, close: async () => {},
      imageRgb: async (bytes) => new Uint8Array(Buffer.from(String(bytes).trim())),
      imageBytes: async (url) => { downloaded.push(url); return Buffer.from(url.endsWith('/1.webp') ? `x${url}` : 'чужое'); },
      photoUrl: async () => '',
      photoSearch: async () => ({ id: 'X', url: 'u', items: [1, 2, 3].map((n) => ({ nm: `70${n}`, title: '', supplier: '', supplierId: '', pics: 4, rank: n, image: img(`70${n}`, 1) })) }),
    };
    const repo = fakeRepo({ settings: { mySkus: [], wb: { photoDir: photos, ...wb } }, originals: {}, suspects: {}, seen: {} });
    await main({ repo, lockFile: path.join(dir, 'l'), logFile: path.join(dir, 'log'), cacheDir: path.join(dir, 'c'), modelDir: dir, makeClient: () => client, loadNet: async () => fakeNet() });
    return { downloaded: downloaded.filter((u) => !u.endsWith('/1.webp')), run: repo.out.runs[0] };
  };
  const a = await run({ innerPhotos: 3, innerMaxPerRun: 7 });
  assert.equal(a.downloaded.length, 6, 'две карточки по 3 фото, третья не влезла в предел 7');
  assert.match(a.run.notes.join('\n'), /предел 7 фото/);
  const b = await run({ morePhotos: false });
  assert.equal(b.downloaded.length, 0);
});

// 23.12.2026: поле для фото не появилось — страница обновляется, то же фото пробуется ещё раз.
function uploadClient(results) {
  const c = new WbClient({ log: () => {} });
  const seen = { tries: 0, reloads: 0, shots: [] };
  c.page = { goto: async () => { seen.reloads++; } };
  c.tryAttach = async () => results[seen.tries++];
  c.waitReady = async () => true;
  c.saveDebug = async (name) => { seen.shots.push(name); };
  return { c, seen };
}
test('ВБ: нет поля для фото — обновить страницу и повторить один раз', async () => {
  const ok = uploadClient([true]);
  await ok.c.attachPhoto('a.png');
  assert.deepEqual(ok.seen, { tries: 1, reloads: 0, shots: [] });
  const second = uploadClient([false, true]);
  await second.c.attachPhoto('a.png');
  assert.deepEqual(second.seen, { tries: 2, reloads: 1, shots: ['wb-photo-upload-1'] });
  const never = uploadClient([false, false]);
  await assert.rejects(never.c.attachPhoto('a.png'), (e) => !(e instanceof BlockedError) && /нет поля для загрузки фото/.test(e.message));
  assert.deepEqual(never.seen, { tries: 2, reloads: 1, shots: ['wb-photo-upload-1', 'wb-photo-upload-2'] });
  const blocked = uploadClient([false]);
  blocked.c.waitReady = async () => false;
  await assert.rejects(blocked.c.attachPhoto('a.png'), BlockedError);
});
