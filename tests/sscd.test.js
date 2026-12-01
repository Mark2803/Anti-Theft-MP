// Проверочный режим нейросети SSCD (01.12.2026): модуль сети, скачивание модели, сводка «алгоритм × нейросеть».
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { toTensorData, normalize, cosine, ensureModel, loadSscd } from '../src/common/sscd.js';
import { imageIdFrom, runSscdCheck } from '../src/ozon/check-sscd.js';
import { imageHashes } from '../src/common/similarity.js';
import { normalizeSettings } from '../src/ozon/settings.js';

const FIXTURE = new URL('./fixtures/tiny-embed.onnx', import.meta.url).pathname;

test('нейросеть: подготовка картинки и косинус', () => {
  const t = toTensorData(new Uint8Array([255, 0, 0]), 1);
  assert.ok(Math.abs(t[0] - (1 - 0.485) / 0.229) < 1e-5);
  const a = normalize([3, 4]); const b = normalize([3, 4]); const c = normalize([-4, 3]);
  assert.ok(Math.abs(cosine(a, b) - 1) < 1e-6);
  assert.ok(Math.abs(cosine(a, c)) < 1e-6);
});

test('нейросеть: модель скачивается один раз и проверяется по размеру', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sscd-'));
  const data = readFileSync(FIXTURE);
  let calls = 0;
  const fetchImpl = async () => { calls++; return new Response(data); };
  const model = { file: 'm.onnx', url: 'https://example/m.onnx', bytes: data.length };
  const f = await ensureModel(dir, { model, fetchImpl });
  await ensureModel(dir, { model, fetchImpl });
  assert.equal(calls, 1);
  assert.deepEqual(readFileSync(f), data);
  await assert.rejects(ensureModel(dir, { model: { ...model, file: 'bad.onnx', bytes: data.length + 5 }, fetchImpl }), /не полностью/);
  assert.equal(existsSync(path.join(dir, 'bad.onnx.part')), false);
});

test('нейросеть: настоящий запуск onnxruntime на маленькой модели', async (t) => {
  try { await import('onnxruntime-node'); } catch { t.skip('onnxruntime-node не установлена'); return; }
  const net = await loadSscd({ modelFile: FIXTURE });
  assert.equal(net.size, 288);
  const red = new Uint8Array(288 * 288 * 3); for (let i = 0; i < red.length; i += 3) red[i] = 255;
  const e1 = await net.embed(red); const e2 = await net.embed(red);
  assert.equal(e1.length, 3);
  assert.ok(Math.abs(cosine(e1, e2) - 1) < 1e-5);
});

test('проверка нейросети: image_id из ссылки Марка и настройки', () => {
  const link = 'https://www.ozon.ru/search-by-image?image_id=9732a20180edbb7ea0069a291efb00c9x9732a201c4e4a173ab2dd3b62a5f7f20';
  assert.equal(imageIdFrom(link), '9732a20180edbb7ea0069a291efb00c9x9732a201c4e4a173ab2dd3b62a5f7f20');
  assert.equal(imageIdFrom('https://www.ozon.ru/'), '');
  const s = normalizeSettings({ v: 7, sscdCheck: true, checkLinks: `${link}\nhttps://www.ozon.ru/product/1/\n${link}` });
  assert.equal(s.sscdCheck, true);
  assert.deepEqual(s.checkLinks, [link]);
  assert.equal(normalizeSettings({}).sscdCheck, false);
});

test('проверка нейросети: сводка и расхождения, свои SKU не сверяются', async () => {
  // «Картинка» — одно число: по нему строятся и пиксели для алгоритма, и отпечаток для сети.
  const px = (v) => {
    const g = (w, h) => Array.from({ length: w * h }, (_, i) => (v === 9 ? (i * 37) % 255 : (i * v * 13 + v * 50) % 255));
    return { g32: g(32, 32), g32m: g(32, 32), g32c: g(32, 32), g9: g(9, 8), rgb4: Array.from({ length: 48 }, (_, i) => (i * v * 7) % 255) };
  };
  const val = (url) => Number(url.match(/(\d+)\.jpg/)[1]);
  const client = {
    async imageBytes(url) { return Buffer.from(String(val(url))); },
    async imagePixels(b) { return px(Number(String(b))); },
    async imageRgb(b) { return Number(String(b)); },
    async imageFeed(id, pages, opts) {
      assert.equal(id, 'aaxbb');
      const items = [
        { sku: '111', title: 'своя', images: ['https://x/1.jpg'], page: 1, rank: 1 },
        { sku: '201', title: 'копия', images: ['https://x/1.jpg'], page: 1, rank: 2 },
        { sku: '202', title: 'только сеть', images: ['https://x/2.jpg'], page: 2, rank: 13 },
        { sku: '203', title: 'чужое', images: ['https://x/9.jpg'], page: 3, rank: 25, path: '/product/x-203/' },
      ];
      await opts.onPage(items, 1);
      return items;
    },
  };
  // Сеть: 1 и 2 — одно направление (копия), 9 — перпендикулярно.
  const net = { size: 4, async embed(v) { return normalize(v === 9 ? [0, 1] : [1, 0.05 * v]); } };
  const allMine = [{ url: 'https://x/1.jpg', h: imageHashes(px(1)), sku: '111' }];
  const lines = [];
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sscd-'));
  const csvFile = path.join(dir, 'c.csv');
  const res = await runSscdCheck({ client, net, links: ['https://www.ozon.ru/search-by-image?image_id=aaxbb', 'плохая'], allMine, mine: new Set(['111']), log: (m) => lines.push(m), csvFile });
  assert.equal(res.rows, 3, 'своя карточка 111 не сверяется');
  assert.equal(res.algo.copy, 1);
  assert.equal(res.net.copy, 2);
  assert.equal(res.onlyNet, 1);
  assert.ok(lines.some((l) => l.includes('202') && l.includes('нейросеть')));
  assert.ok(lines.some((l) => /нет image_id/.test(l)));
  const csv = readFileSync(csvFile, 'utf8');
  assert.ok(csv.includes('https://www.ozon.ru/product/x-203/'));
  assert.match(res.note, /нейросеть — копий 2/);
});
