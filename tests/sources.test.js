// Исходники для жалоб ВБ: отпечатки, подбор, PSD, EXIF, PNG, выбор Марка.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import {
  packVec, unpackVec, topSources, exifInfo, psdInfo, psdComposite, psdImage, encodePng,
  mergeMatches, chooseSource, pickSource, baseName, SOURCE_EXT, SKIP_EXT,
} from '../src/common/sources.js';

const unit = (arr) => { const s = Math.sqrt(arr.reduce((a, x) => a + x * x, 0)); return Float32Array.from(arr, (x) => x / s); };

test('отпечаток: сжатие в int8 почти не меняет сходство', () => {
  const v = unit(Array.from({ length: 512 }, (_, i) => Math.sin(i * 1.7) + (i % 7) / 10));
  const u = unpackVec(packVec(v));
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * u[i];
  assert.ok(s > 0.999, `косинус ${s}`);
  assert.ok(JSON.stringify(packVec(v)).length < 800);
});

test('подбор: три самых похожих, по убыванию', () => {
  const base = unit(Array.from({ length: 16 }, (_, i) => i + 1));
  const near = unit(Array.from({ length: 16 }, (_, i) => i + 1.3));
  const far = unit(Array.from({ length: 16 }, (_, i) => (i % 2 ? 1 : -1)));
  const mid = unit(Array.from({ length: 16 }, (_, i) => (i < 8 ? i + 1 : 0)));
  const entries = [
    { rel: 'далёкий.jpg', v: far }, { rel: 'Чай\\обложка.psd', v: near, date: '2025-03-01 10:00', kind: 'psd' },
    { rel: 'средний.png', v: mid }, { rel: 'сам.jpg', v: base }, { rel: 'битый.jpg', v: null },
  ];
  const top = topSources(base, entries);
  assert.deepEqual(top.map((t) => t.rel), ['сам.jpg', 'Чай\\обложка.psd', 'средний.png']);
  assert.equal(top[0].score, 100);
  assert.equal(top[1].date, '2025-03-01 10:00');
  assert.equal(baseName(top[1].rel), 'обложка.psd');
});

// TIFF (big-endian) с маркой, моделью и датой съёмки в Exif-разделе.
function tiff() {
  const parts = [];
  const ascii = (s) => Buffer.from(`${s}\0`, 'latin1');
  const make = ascii('Canon'); const model = ascii('Canon EOS R6'); const date = ascii('2024:05:17 14:32:10');
  // IFD0 с 8: 3 записи (Make, Model, ExifIFD) → 2 + 36 + 4 = 42 → данные с 50
  const ifd0 = 8; const data0 = ifd0 + 2 + 3 * 12 + 4;
  const exifIfd = data0 + make.length + model.length;
  const exifData = exifIfd + 2 + 12 + 4;
  const b = Buffer.alloc(exifData + date.length);
  b.write('MM', 0, 'latin1'); b.writeUInt16BE(42, 2); b.writeUInt32BE(ifd0, 4);
  b.writeUInt16BE(3, ifd0);
  const ent = (o, tag, type, count, val) => { b.writeUInt16BE(tag, o); b.writeUInt16BE(type, o + 2); b.writeUInt32BE(count, o + 4); b.writeUInt32BE(val, o + 8); };
  ent(ifd0 + 2, 0x010f, 2, make.length, data0);
  ent(ifd0 + 14, 0x0110, 2, model.length, data0 + make.length);
  ent(ifd0 + 26, 0x8769, 4, 1, exifIfd);
  make.copy(b, data0); model.copy(b, data0 + make.length);
  b.writeUInt16BE(1, exifIfd);
  ent(exifIfd + 2, 0x9003, 2, date.length, exifData);
  date.copy(b, exifData);
  parts.push(b);
  return b;
}

test('EXIF из JPEG: дата съёмки и камера', () => {
  const t = tiff();
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0, 0]), Buffer.from('Exif\0\0', 'latin1'), t]);
  app1.writeUInt16BE(app1.length - 2, 2);
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from([0xff, 0xe0, 0, 4, 0, 0]), app1, Buffer.from([0xff, 0xda, 0, 2, 0xff, 0xd9])]);
  assert.deepEqual(exifInfo(jpg), { date: '2024-05-17 14:32', camera: 'Canon EOS R6' });
  assert.deepEqual(exifInfo(Buffer.from('не картинка')), {});
});

// PSD RGB 8 бит: w×h, сведённая картинка raw или PackBits, ресурсы XMP и миниатюра.
function psd({ w = 4, h = 2, rle = false, blank = false, version = 1 } = {}) {
  const chans = 3;
  const px = (c, x, y) => (blank ? 255 : c === 0 ? (x < w / 2 ? 255 : 0) : c === 1 ? y * 100 : 50);
  const head = Buffer.alloc(26);
  head.write('8BPS', 0, 'latin1'); head.writeUInt16BE(version, 4); head.writeUInt16BE(chans, 12);
  head.writeUInt32BE(h, 14); head.writeUInt32BE(w, 18); head.writeUInt16BE(8, 22); head.writeUInt16BE(3, 24);
  const res = (id, data) => {
    const r = Buffer.alloc(12); r.write('8BIM', 0, 'latin1'); r.writeUInt16BE(id, 4); r[6] = 0; r[7] = 0; r.writeUInt32BE(data.length, 8);
    return Buffer.concat([r, data, data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
  };
  const thumb = Buffer.concat([Buffer.alloc(28), Buffer.from([0xff, 0xd8, 0xff, 0xd9])]);
  const resources = Buffer.concat([res(1060, Buffer.from('<x:xmpmeta xmp:CreateDate="2023-11-02T09:15:00+03:00"/>')), res(1036, thumb)]);
  const len = (n, big = false) => { const b = Buffer.alloc(big ? 8 : 4); if (big) b.writeBigUInt64BE(BigInt(n)); else b.writeUInt32BE(n); return b; };
  let image;
  if (!rle) {
    const raw = Buffer.alloc(chans * w * h);
    for (let c = 0; c < chans; c++) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw[c * w * h + y * w + x] = px(c, x, y);
    image = Buffer.concat([Buffer.from([0, 0]), raw]);
  } else {
    const rows = []; const counts = [];
    for (let c = 0; c < chans; c++) for (let y = 0; y < h; y++) {
      // строка: «повтор» первой половины + «как есть» второй
      const half = w / 2;
      const a = px(c, 0, y); const lit = Array.from({ length: w - half }, (_, i) => px(c, half + i, y));
      const r = Buffer.from([256 - (half - 1), a, lit.length - 1, ...lit]);
      rows.push(r); counts.push(r.length);
    }
    const cw = version === 2 ? 4 : 2;
    const table = Buffer.alloc(counts.length * cw);
    counts.forEach((n, i) => (cw === 4 ? table.writeUInt32BE(n, i * 4) : table.writeUInt16BE(n, i * 2)));
    image = Buffer.concat([Buffer.from([0, 1]), table, ...rows]);
  }
  return Buffer.concat([head, len(0), len(resources.length), resources, len(0, version === 2), image]);
}

test('PSD: сведённая картинка (raw и PackBits, PSB), дата из XMP, миниатюра', () => {
  for (const opt of [{}, { rle: true }, { rle: true, version: 2 }]) {
    const b = psd(opt);
    const info = psdInfo(b);
    assert.equal(info.w, 4); assert.equal(info.h, 2); assert.equal(info.date, '2023-11-02 09:15');
    assert.ok(info.thumb && info.thumb[0] === 0xff);
    const c = psdComposite(b, info);
    assert.deepEqual([c.w, c.h], [4, 2]);
    assert.deepEqual([...c.rgb.subarray(0, 3)], [255, 0, 50]); // (0,0)
    assert.deepEqual([...c.rgb.subarray(3 * 6, 3 * 7)], [0, 100, 50]); // (2,1)
    // уменьшение: 2×1 — среднее по половинам
    const s = psdComposite(b, info, 2);
    assert.deepEqual([s.w, s.h], [2, 1]);
    assert.deepEqual([...s.rgb.subarray(0, 3)], [255, 50, 50]);
  }
  // Без «Максимальной совместимости» сведённая картинка белая → берём миниатюру.
  const img = psdImage(psd({ blank: true }));
  assert.equal(img.from, 'thumb');
  assert.equal(psdImage(psd()).from, 'composite');
  assert.equal(psdInfo(Buffer.from('GIF89a...........................')), null);
});

test('PNG без библиотек: правильная подпись и пиксели', () => {
  const rgb = Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30]);
  const png = encodePng(2, 2, rgb);
  assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
  assert.equal(png.readUInt32BE(16), 2);
  const idat = png.indexOf('IDAT');
  const raw = inflateSync(png.subarray(idat + 4, idat + 4 + png.readUInt32BE(idat - 4)));
  assert.deepEqual([...raw], [0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 10, 20, 30]);
});

test('форматы: что читаем и что просим экспортировать', () => {
  for (const f of ['a.jpg', 'b.JPEG', 'c.png', 'd.webp', 'e.psd', 'f.psb']) assert.ok(SOURCE_EXT.test(f), f);
  for (const f of ['a.ai', 'b.cdr', 'c.tif', 'd.CR2', 'e.fig']) { assert.ok(!SOURCE_EXT.test(f), f); assert.ok(SKIP_EXT.test(f), f); }
});

test('подборы: робот не перетирает выбор Марка, порог 60 %', () => {
  const top = [{ rel: 'a.jpg', score: 82 }, { rel: 'b.psd', score: 70 }, { rel: 'c.png', score: 40 }];
  let st = mergeMatches({}, { wb1: { theirs: 'u1', top }, wb2: { theirs: 'u2', top: [{ rel: 'x.jpg', score: 45 }] } }, 'T1');
  assert.equal(pickSource(st.wb1).rel, 'a.jpg');
  assert.equal(pickSource(st.wb1).confirmed, false);
  assert.equal(pickSource(st.wb2), null); // ниже 60 % — сам не подставляет
  st = chooseSource(st, 'wb1', { rel: 'b.psd' });
  assert.deepEqual(pickSource(st.wb1), { rel: 'b.psd', score: 70, date: '', camera: '', kind: '', mtime: 0, confirmed: true, manual: false });
  st = chooseSource(st, 'wb2', { rel: 'Папка\\свой.jpg' });
  assert.equal(pickSource(st.wb2).manual, true);
  // Новый прогон подбора: выбор Марка остаётся.
  st = mergeMatches(st, { wb1: { theirs: 'u1', top: [{ rel: 'a.jpg', score: 90 }] } }, 'T2');
  assert.equal(pickSource(st.wb1).rel, 'b.psd');
  st = chooseSource(st, 'wb1', { none: true });
  assert.equal(pickSource(st.wb1), null);
  st = chooseSource(st, 'wb1', {}); // вернуть подбор робота
  assert.equal(pickSource(st.wb1).rel, 'a.jpg');
  st = chooseSource(st, 'wb1', { confirm: true });
  assert.equal(pickSource(st.wb1).confirmed, true);
  assert.throws(() => chooseSource(st, 'wb9', { confirm: true }), /не подбирали/);
});

test('папка товара и элементы из «Исходников»: по готовому макету, по названию, самые похожие первыми', async () => {
  const { teaFolders, teaFolderFor, teaElements, packVec } = await import('../src/common/sources.js');
  const files = {
    'Карточки товара\\Ай Тиа\\Смола ГАБА\\Карточки\\Смола Габы Титул 10.png': { date: '2025-07-18' },
    'Карточки товара\\Ай Тиа\\Смола ГАБА\\Исходники\\Китай.png': { date: '2025-07-01', e: packVec([0, 1]) },
    'Карточки товара\\Ай Тиа\\Смола ГАБА\\Исходники\\Smola GABA 1.png': { date: '2025-07-02', e: packVec([1, 0]) },
    'Карточки товара\\Ай Тиа\\Смола ГАБА\\Исходники\\битый.png': { err: 'не открылась' },
    'Карточки товара\\Ай Тиа\\Шу пуэр\\Исходники\\a.png': { date: '2024-01-01' },
  };
  const folders = teaFolders(Object.keys(files));
  assert.deepEqual(folders.map((f) => f.name).sort(), ['Смола ГАБА', 'Шу пуэр']);
  const byMaket = teaFolderFor(folders, { sourceRel: 'Карточки товара\\Ай Тиа\\Смола ГАБА\\Карточки\\Смола Габы Титул 10.png' });
  assert.equal(byMaket.name, 'Смола ГАБА'); assert.equal(byMaket.how, 'папка макета');
  assert.equal(teaFolderFor(folders, { titles: ['Чай смола габы прессованная, 10 порций'] }).name, 'Смола ГАБА');
  assert.equal(teaFolderFor(folders, { titles: ['Пуэр шу 100 г'] }).name, 'Шу пуэр');
  assert.equal(teaFolderFor(folders, { titles: ['Пуэр выдержанный'] }), null);
  // По дате создания; с отпечатком фото продавца — самый похожий первым; битые файлы не берём.
  assert.deepEqual(teaElements(files, byMaket).map((e) => e.rel.split('\\').pop()), ['Китай.png', 'Smola GABA 1.png']);
  assert.deepEqual(teaElements(files, byMaket, { vec: [1, 0] }).map((e) => e.rel.split('\\').pop()), ['Smola GABA 1.png', 'Китай.png']);
});

test('элементы: без файлов другой карточки и новее макета (Марк: «3, 4, 8 — от Габы лом»)', async () => {
  const { teaFolders, teaFolderFor, teaElements, teaIcons } = await import('../src/common/sources.js');
  const P = 'Карточки товара\\Ай Тиа\\Смола ГАБА\\';
  const jul = Date.parse('2026-07-08T10:00:00Z'); const aug = Date.parse('2026-08-28T15:00:00Z');
  const files = {
    [`${P}Исходники\\Элементы\\Китай.png`]: { mtime: jul },
    [`${P}Исходники\\Элементы\\Smola GABA 1.png`]: { mtime: jul },
    [`${P}Исходники\\лом.png`]: { mtime: jul },             // имя другой карточки («Смола Габы лом»), даже если старый
    [`${P}Исходники\\Скидка.png`]: { mtime: jul },          // «Смола Габы Титул Скидка»
    [`${P}Исходники\\20260828_153408.jpg`]: { mtime: aug + 1e6, date: '2026-08-28T15:34:08' }, // снят после макета
    [`${P}Карточки\\Смола Габы Титул 10.png`]: { mtime: Date.parse('2026-07-18T12:00:00Z') },
    [`${P}Карточки\\Смола Габы лом.png`]: { mtime: aug },
    [`${P}Карточки\\Смола Габы Титул Скидка.png`]: { mtime: aug },
  };
  const maket = { rel: `${P}Карточки\\Смола Габы Титул 10.png` };
  const f = teaFolderFor(teaFolders(Object.keys(files)), { sourceRel: maket.rel });
  assert.deepEqual(teaElements(files, f, { maket }).map((e) => e.rel.split('\\').pop()), ['Китай.png', 'Smola GABA 1.png']);
  // Макет «лом»: «лом.png» и фото 28.08 — его, «Скидка» — нет.
  const lom = { rel: `${P}Карточки\\Смола Габы лом.png` };
  assert.deepEqual(teaElements(files, f, { maket: lom }).map((e) => e.rel.split('\\').pop()).sort(), ['20260828_153408.jpg', 'Smola GABA 1.png', 'Китай.png', 'лом.png'].sort());
  // Плашки новее макета не берём.
  assert.deepEqual(teaIcons([{ rel: 'a', mtime: jul }, { rel: 'b', mtime: aug }], { mtime: Date.parse('2026-07-18T12:00:00Z') }).map((x) => x.rel), ['a']);
});
