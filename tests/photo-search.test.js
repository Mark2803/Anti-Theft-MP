// Поиск по фото через запрос сайта (ошибка 01.12.2026 «opts is not defined»: робот на ПК падал в окошко
// и не искал по фото вовсе). Проверяем сам метод на подставной странице — без браузера.
import test from 'node:test';
import assert from 'node:assert/strict';
import { OzonClient } from '../src/ozon/client.js';

const tiles = (from, n) => ({ widgetStates: { 'tileGridDesktop-1': JSON.stringify({ items: Array.from({ length: n }, (_, k) => ({ action: { link: `/product/t-${from + k}/` }, mainState: [{ text: 't' }], tileImage: { items: [{ image: { link: `https://ir.ozone.ru/s3/x/${from + k}.jpg` } }] } })) }) } });

test('поиск по фото: глубокая выдача по 12, стоп после страниц подряд без похожих', async () => {
  const asked = [];
  const fake = {
    pages: 0, log() {}, async pace() {}, async toJpeg(b) { return b; }, imageFeed: OzonClient.prototype.imageFeed,
    page: { async evaluate() { return { status: 200, text: '{"imageId":"aaxbb"}' }; } },
    async pageJson(p) { asked.push(p); const n = Number((p.match(/page=(\d+)/) || [0, 1])[1]); return n <= 30 ? tiles(1000000 + n * 100, 12) : { widgetStates: {} }; },
  };
  const seenPages = [];
  const out = await OzonClient.prototype.photoSearchApi.call(fake, Buffer.from('x'), 40, { onPage: async (items, n) => { seenPages.push(n); return n <= 3; }, stopAfter: 6 });
  assert.equal(asked[0], '/search-by-image?image_id=aaxbb');
  assert.equal(out.length, 9 * 12, 'похожее на 1–3 страницах, ещё 6 пустых — и стоп');
  assert.deepEqual(seenPages, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const all = await OzonClient.prototype.photoSearchApi.call(fake, Buffer.from('x'), 40);
  assert.equal(all.length, 30 * 12, 'без отсева — до конца выдачи');
});
