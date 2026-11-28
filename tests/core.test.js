// Автотесты без сети: отпечатки фото, сравнение текстов, разбор JSON Ozon, статусы.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pHash, dHash, hamming, compareHashes, textSimilarity, titleSimilarity, imageHashes } from '../src/common/similarity.js';
import { extractProducts, extractProduct, fullImage, looksBlocked, nextPage } from '../src/ozon/parse.js';
import { normalizeSettings, pagesForDay, isMySeller } from '../src/ozon/settings.js';
import { newSuspect, applyUserEdit, applyRecheck, needsRecheck, summarize, complaintText } from '../src/common/lifecycle.js';
import { suspectsCsv } from '../src/common/csv.js';

// Синтетические «картинки» в оттенках серого.
const img = (fn, w = 32, h = 32) => Array.from({ length: w * h }, (_, i) => fn(i % w, Math.floor(i / w)));
const scene = (x, y) => 128 + 90 * Math.sin(x / 4) * Math.cos(y / 5) + (x > 20 && y < 10 ? 60 : 0);
const pix = (f) => ({ g32: img(f), g32c: img((x, y) => f(3 + x * 0.8, 3 + y * 0.8)), g9: img((x, y) => f(x * 3.5, y * 4), 9, 8) });

test('одинаковые картинки — расстояние 0, совпадение 100 %', () => {
  const a = imageHashes(pix(scene));
  assert.equal(hamming(a.p, a.p), 0);
  assert.equal(compareHashes(a, a).percent, 100);
});

test('копия с изменённой яркостью и шумом остаётся похожей', () => {
  const a = imageHashes(pix(scene));
  const b = imageHashes(pix((x, y) => Math.min(255, scene(x, y) * 0.9 + 15 + ((x * 7 + y * 13) % 5))));
  assert.ok(compareHashes(a, b).percent >= 75, `совпадение ${compareHashes(a, b).percent}`);
});

test('совсем другая картинка — низкое совпадение', () => {
  const a = imageHashes(pix(scene));
  const b = imageHashes(pix((x, y) => 128 + 100 * Math.cos(x / 2 + y / 1.3) * Math.sin(y / 3)));
  assert.ok(compareHashes(a, b).percent < 50, `совпадение ${compareHashes(a, b).percent}`);
});

test('pHash и dHash проверяют размер', () => {
  assert.throws(() => pHash([1, 2, 3]));
  assert.throws(() => dHash([1]));
  assert.equal(pHash(img(scene)).length, 16);
});

test('текст: копия с мелкими правками — высокое совпадение, другой текст — низкое', () => {
  const mine = 'Смола шу пуэра Ча Гао — концентрат выдержанного пуэра из Юньнани. Один кусочек растворяется в горячей воде за минуту и даёт насыщенный бодрящий чай с нотами чернослива и древесины. Подходит для офиса и поездок.';
  const copy = mine.replace('Юньнани', 'провинции Юньнань').replace('Подходит для офиса и поездок.', 'Удобно брать в поездки!');
  const other = 'Зелёный чай Би Ло Чунь собран весной, листья скручены в спирали, вкус свежий и цветочный, заваривать при 80 градусах три минуты.';
  assert.ok(textSimilarity(mine, copy) >= 50, `копия ${textSimilarity(mine, copy)}`);
  assert.ok(textSimilarity(mine, other) < 10, `другой ${textSimilarity(mine, other)}`);
  assert.equal(textSimilarity('коротко', 'коротко'), 0);
  assert.ok(titleSimilarity('Смола ГАБА Ча Гао, 8 г', 'смола габа ча гао 8 г') >= 90);
});

// Похоже на ответ Ozon: виджеты — строки с JSON.
const searchJson = {
  widgetStates: {
    'searchResultsV2-123-default-1': JSON.stringify({
      items: [
        { action: { link: '/product/smola-gaba-cha-gao-5130458333/?advert=1' }, tileImage: { items: [{ image: { link: 'https://ir.ozone.ru/s3/multimedia-1-a/wc250/7000000001.jpg' } }] },
          mainState: [{ atom: { textAtom: { text: '1 086 ₽' } } }, { atom: { textAtom: { text: 'Смола ГАБА Ча Гао, чайная паста, 12 г' } } }] },
        { action: { link: '/product/kopiya-smoly-987654321/' }, tileImage: { items: [{ image: { link: 'https://ir.ozone.ru/s3/multimedia-1-b/wc250/7000000002.jpg' } }, { image: { link: 'https://ir.ozone.ru/s3/multimedia-1-b/wc250/7000000003.jpg' } }] },
          mainState: [{ atom: { textAtom: { text: 'Смола габа копия' } } }] },
      ],
    }),
    'bad-widget': '{не json',
  },
  nextPage: '/search/?text=x&page=2',
};

test('разбор выдачи: SKU, фото в полном размере, название', () => {
  const p = extractProducts(searchJson);
  assert.equal(p.length, 2);
  assert.equal(p[0].sku, '5130458333');
  assert.equal(p[0].title, 'Смола ГАБА Ча Гао, чайная паста, 12 г');
  assert.deepEqual(p[1].images, ['https://ir.ozone.ru/s3/multimedia-1-b/7000000002.jpg', 'https://ir.ozone.ru/s3/multimedia-1-b/7000000003.jpg']);
  assert.equal(nextPage(searchJson), '/search/?text=x&page=2');
  assert.equal(fullImage('https://ir.ozone.ru/s3/m/wc1000/1.jpg?x=1'), 'https://ir.ozone.ru/s3/m/1.jpg');
});

test('разбор карточки: фото галереи, продавец, описание', () => {
  const page1 = { widgetStates: {
    'webGallery-3311629-default-1': JSON.stringify({ images: [{ src: 'https://ir.ozone.ru/s3/multimedia-x/1.jpg' }, { src: 'https://ir.ozone.ru/s3/multimedia-x/2.jpg' }] }),
    'webProductHeading-3385933-default-1': JSON.stringify({ title: 'Смола габа копия, 10 г' }),
    'webCurrentSeller-4029-default-1': JSON.stringify({ name: 'Все для Дома Флагман', link: 'https://www.ozon.ru/seller/vse-dlya-doma-flagman-12345/' }),
  } };
  const page2 = { widgetStates: { 'webDescription-2983286-pdpPage2column-2': JSON.stringify({ richAnnotation: 'Смола ГАБА — концентрат <b>габа</b> улуна', characteristics: [] }) } };
  const p = extractProduct([page1, page2], 987654321);
  assert.equal(p.exists, true);
  assert.equal(p.title, 'Смола габа копия, 10 г');
  assert.equal(p.seller, 'Все для Дома Флагман');
  assert.equal(p.sellerSlug, 'vse-dlya-doma-flagman-12345');
  assert.equal(p.images.length, 2);
  assert.match(p.description, /концентрат\s+габа\s+улуна/);
  assert.equal(extractProduct([{ widgetStates: {} }], 1).exists, false);
});

test('признаки блокировки', () => {
  assert.equal(looksBlocked(403, '{}'), true);
  assert.equal(looksBlocked(200, '<html><title>Доступ ограничен</title>'), true);
  assert.equal(looksBlocked(200, '{"widgetStates":{}}'), false);
});

test('настройки: проверка и ротация страниц по дням', () => {
  const s = normalizeSettings({ mySkus: '5130458333\nabc\n5130458333', topPages: 3, deepPagesPerDay: 4, cycleDays: 5, delayMinSec: 20, delayMaxSec: 5 });
  assert.deepEqual(s.mySkus, ['5130458333']);
  assert.equal(s.delayMaxSec, 20);
  const days = Array.from({ length: 6 }, (_, i) => pagesForDay(s, new Date(Date.UTC(2026, 10, 27 + i, 12))));
  assert.deepEqual(days[0].top, [1, 2, 3]);
  const starts = days.map((d) => d.deep[0]);
  assert.deepEqual([...starts.slice(0, 5)].sort((a, b) => a - b), [4, 8, 12, 16, 20]);
  assert.equal(starts[5], starts[0], 'через 5 дней круг начинается заново');
  assert.ok(isMySeller(s, { sellerSlug: 'chaynyy-master-ozon-777' }));
  assert.ok(!isMySeller(s, { sellerSlug: 'vse-dlya-doma', seller: 'Все для дома' }));
});

test('жизнь копии: найдена → жалоба → висит → удалена → вернулась', () => {
  const d = (s) => new Date(`${s}T09:00:00Z`);
  let s = newSuspect({ sku: '987654321', now: d('2026-12-01'), source: 'похожие', match: { photo: 91, text: 55 }, product: { title: 'Копия', seller: 'Флагман', images: [{ url: 'u' }] }, original: { sku: '5130458333', title: 'Оригинал' } });
  assert.equal(s.status, 'new');
  s = applyUserEdit(s, { complaintDate: '2026-12-02', ticket: '8841' }, d('2026-12-02'));
  assert.equal(s.status, 'complained');
  assert.throws(() => applyUserEdit(s, { status: 'ура' }));
  assert.throws(() => applyUserEdit(s, { complaintDate: '02.12.2026' }));
  assert.equal(needsRecheck(s, d('2026-12-02')), true);
  s = applyRecheck(s, { exists: true, photoPercent: 90 }, { now: d('2026-12-05') });
  assert.equal(s.state, 'active');
  let sum = summarize([s], d('2026-12-12'));
  assert.equal(sum.complainedActive, 1); assert.equal(sum.overdue, 1);
  s = applyRecheck(s, { exists: false }, { now: d('2026-12-12') });
  assert.equal(s.state, 'removed'); assert.equal(s.removedAt, '2026-12-12');
  assert.equal(needsRecheck(s, d('2026-12-14')), false);
  assert.equal(needsRecheck(s, d('2026-12-19')), true);
  sum = summarize([s], d('2026-12-12'));
  assert.equal(sum.removed, 1); assert.equal(sum.removedToday, 1);
  s = applyRecheck(s, { exists: true, photoPercent: 92 }, { now: d('2026-12-19') });
  assert.equal(s.state, 'active');
  assert.match(s.history.at(-1).text, /снова в продаже/);
  // Фото заменили — тоже считается «убрали».
  s = applyRecheck(s, { exists: true, photoPercent: 20 }, { now: d('2026-12-20') });
  assert.equal(s.state, 'removed');
  // Ошибка проверки статус не меняет.
  const e = applyRecheck(s, { error: 'сеть' }, { now: d('2026-12-21') });
  assert.equal(e.state, 'removed'); assert.equal(e.lastCheckError, 'сеть');
  assert.match(complaintText(s), /SKU оригинала: 5130458333[\s\S]*SKU копии: 987654321/);
  const csv = suspectsCsv([s], d('2026-12-21'));
  assert.ok(csv.startsWith('﻿SKU копии;'));
  assert.match(csv, /987654321;https:\/\/www\.ozon\.ru\/product\/987654321\/;Копия;Флагман;5130458333/);
});

test('журнал проверок склеивается, удалённая копия через 30 дней уходит в архив', () => {
  const d = (s) => new Date(`${s}T09:00:00Z`);
  let s = newSuspect({ sku: '111', now: d('2026-12-01'), source: 'похожие', match: { photo: 90, text: 0 }, product: { title: 'К' }, original: { sku: '5130458333' } });
  s = applyUserEdit(s, { complaintDate: '2026-12-01' }, d('2026-12-01'));
  for (const day of ['2026-12-02', '2026-12-03', '2026-12-04']) s = applyRecheck(s, { exists: true, photoPercent: 90 }, { now: d(day) });
  const hanging = s.history.filter((h) => h.kind === 'still-active');
  assert.equal(hanging.length, 1);
  assert.equal(hanging[0].count, 3);
  assert.match(hanging[0].text, /всё ещё висит после жалобы от 01\.12\.2026 \(проверок: 3, последняя 04\.12\.2026\)/);
  s = applyRecheck(s, { exists: false }, { now: d('2026-12-05') });
  s = applyRecheck(s, { exists: false }, { now: d('2026-12-12') });
  assert.equal(s.archived, '');
  s = applyRecheck(s, { exists: false }, { now: d('2027-01-05') });
  assert.equal(s.archived, '2027-01-05');
  assert.equal(needsRecheck(s, d('2027-02-01')), false);
  assert.equal(summarize([s], d('2027-01-06')).archived, 1);
  assert.equal(summarize([s], d('2027-01-06')).removed, 0);
  // Вручную вернули из архива — робот снова проверяет.
  s = applyUserEdit(s, { archived: false }, d('2027-01-10'));
  assert.equal(s.archived, '');
  assert.equal(needsRecheck(s, d('2027-01-20')), true);
  s = applyUserEdit(s, { archived: true }, d('2027-01-21'));
  assert.equal(s.archived, '2027-01-21');
});

test('магазины нарушителей: сводка, нарушитель после подтверждения, повторная проверка раз в неделю', async () => {
  const { sellersSummary, sellerSlug } = await import('../src/common/lifecycle.js');
  assert.equal(sellerSlug('https://www.ozon.ru/seller/vor-3-12345/?x=1'), 'vor-3-12345');
  const d = new Date('2026-12-10T09:00:00Z');
  const sus = [
    { sku: '1', seller: 'Вор', sellerUrl: 'https://www.ozon.ru/seller/vor/', status: 'new', state: 'active' },
    { sku: '2', seller: 'Вор', sellerUrl: 'https://www.ozon.ru/seller/vor/', status: 'confirmed', state: 'active' },
    { sku: '3', seller: 'Чистый', sellerUrl: 'https://www.ozon.ru/seller/clean/', status: 'new', state: 'active' },
    { sku: '4', seller: 'Отмечен', sellerUrl: 'https://www.ozon.ru/seller/okshop/', status: 'confirmed', state: 'active' },
  ];
  let list = sellersSummary(sus, { okshop: { status: 'ok' } }, d);
  const by = Object.fromEntries(list.map((x) => [x.slug, x]));
  assert.equal(by.vor.thief, true); assert.equal(by.vor.due, true); assert.equal(by.vor.toCheck, 1);
  assert.equal(by.clean.thief, false);
  assert.equal(by.okshop.thief, false, '«не нарушитель» от Марка важнее');
  list = sellersSummary(sus, { vor: { lastScan: '2026-12-08' } }, d);
  assert.equal(list.find((x) => x.slug === 'vor').due, false, 'проверен 2 дня назад');
  list = sellersSummary(sus, { vor: { lastScan: '2026-12-01' } }, d);
  assert.equal(list.find((x) => x.slug === 'vor').due, true, 'прошла неделя');
  list = sellersSummary(sus, { vor: { lastScan: '2026-12-09', rescan: true }, manual: { status: 'thief', name: 'Ручной' } }, d);
  assert.equal(list.find((x) => x.slug === 'vor').due, true, 'Марк попросил проверить заново');
  assert.equal(list.find((x) => x.slug === 'manual').thief, true);
});

test('ссылка на карточку из выдачи и признак страницы карточки', async () => {
  const { isProductPage } = await import('../src/ozon/parse.js');
  const p = extractProducts({ widgetStates: { 'searchResultsV2-1': JSON.stringify({ items: [{ action: { link: '/product/smola-gaba-5130458333/?at=abc' } }] }) } });
  assert.equal(p[0].path, '/product/smola-gaba-5130458333/');
  assert.equal(isProductPage({ widgetStates: { 'searchResultsV2-1': '{}' } }), false);
  assert.equal(isProductPage({ widgetStates: { 'webGallery-1': '{}' } }), true);
});
