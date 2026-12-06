// Исходники для жалоб ВБ (04.12.2026, просьба Марка: «робот сам анализирует папку с исходниками и подбирает
// нужный файл под каждую жалобу»). Чистые функции без библиотек:
//   • отпечаток нейросети SSCD в компактном виде (packVec / unpackVec) и подбор 3 самых похожих исходников (topSources);
//   • PSD/PSB: готовая «сведённая» картинка внутри файла (есть, если файл сохранён с «Максимальной совместимостью»),
//     иначе — маленькая миниатюра из файла (psdImage);
//   • дата съёмки и камера из EXIF (JPEG, PSD) и дата создания из XMP (Photoshop) — exifInfo / psdInfo;
//   • PNG без библиотек (encodePng) — превью PSD для просмотра и «Доказательств»;
//   • хранилище подборов на сервере (mergeMatches, chooseSource, pickSource).
// Экспорт из Figma (решение Марка 04.12.2026): макеты выгружаются в JPG/PNG в ту же папку — робот берёт их оттуда.
import { deflateSync, crc32 } from 'node:zlib';

export const SOURCES_DEFAULT_DIR = 'G:\\Мой диск\\Чайный Мастер\\Фирменый стиль';
// Какие файлы читаем. AI, CDR, RAW, TIFF, Figma — нет (нужен экспорт в JPG/PNG).
export const SOURCE_EXT = /\.(jpe?g|png|webp|gif|bmp|psd|psb)$/i;
export const SKIP_EXT = /\.(ai|eps|cdr|tiff?|cr2|cr3|nef|arw|dng|raf|orf|rw2|fig|svg|pdf|heic)$/i;
// Ниже этого сходства исходник не подставляется сам (Марк выбирает вручную).
export const SOURCE_MIN = 60;

// --- Отпечаток: 512 чисел → int8 + множитель (≈ 700 знаков вместо 2,7 тыс.) ---
export function packVec(v) {
  let m = 0;
  for (const x of v) m = Math.max(m, Math.abs(x));
  const k = m > 0 ? 127 / m : 0;
  const q = Int8Array.from(v, (x) => Math.round(x * k));
  return { s: m, q: Buffer.from(q.buffer, q.byteOffset, q.byteLength).toString('base64') };
}
export function unpackVec(p) {
  const b = Buffer.from(p.q, 'base64');
  const q = new Int8Array(b.buffer, b.byteOffset, b.byteLength);
  const out = Float32Array.from(q, (x) => (x * p.s) / 127);
  let s = 0;
  for (const x of out) s += x * x;
  const k = s > 0 ? 1 / Math.sqrt(s) : 0;
  for (let i = 0; i < out.length; i++) out[i] *= k;
  return out;
}
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

// Самые похожие исходники. entries — [{ rel, v: Float32Array, date, camera, kind, mtime }]; ответ — проценты 0…100.
export function topSources(vec, entries, { top = 3 } = {}) {
  const best = [];
  for (const e of entries) {
    if (!e.v || e.v.length !== vec.length) continue;
    const score = Math.round(Math.max(0, dot(vec, e.v)) * 100);
    if (best.length < top || score > best[best.length - 1].score) {
      best.push({ rel: e.rel, score, date: e.date || '', camera: e.camera || '', kind: e.kind || '', mtime: e.mtime || 0 });
      best.sort((a, b) => b.score - a.score || a.rel.localeCompare(b.rel, 'ru'));
      if (best.length > top) best.pop();
    }
  }
  return best;
}

// --- EXIF (TIFF внутри JPEG / PSD) ---
const exifDate = (s) => {
  const m = String(s || '').match(/^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2})/);
  return m && m[1] !== '0000' ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}` : '';
};
export function tiffInfo(buf) {
  try {
    const le = buf.toString('latin1', 0, 2) === 'II';
    if (!le && buf.toString('latin1', 0, 2) !== 'MM') return {};
    const u16 = (o) => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
    const u32 = (o) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
    const ascii = (o) => {
      const n = u32(o + 4);
      const at = n <= 4 ? o + 8 : u32(o + 8);
      return buf.toString('latin1', at, Math.min(buf.length, at + n)).replace(/\0.*$/s, '').trim();
    };
    const out = {};
    const ifd = (off, depth) => {
      if (!off || off + 2 > buf.length || depth > 1) return;
      const n = u16(off);
      for (let i = 0; i < n; i++) {
        const o = off + 2 + i * 12;
        if (o + 12 > buf.length) break;
        const tag = u16(o);
        if (tag === 0x010f) out.make = ascii(o);
        else if (tag === 0x0110) out.model = ascii(o);
        else if (tag === 0x0132) out.dateTime = ascii(o);
        else if (tag === 0x9003) out.original = ascii(o);
        else if (tag === 0x8769) ifd(u32(o + 8), depth + 1);
      }
    };
    ifd(u32(4), 0);
    const camera = [out.make, out.model].filter(Boolean).join(' ').replace(/^(\S+) \1 /i, '$1 ').trim();
    return { date: exifDate(out.original) || exifDate(out.dateTime), camera };
  } catch { return {}; }
}

// Дата съёмки и камера из JPEG (блок APP1 «Exif»).
export function exifInfo(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return {};
  let o = 2;
  while (o + 4 <= buf.length && buf[o] === 0xff) {
    const marker = buf[o + 1];
    if (marker === 0xda || marker === 0xd9) break;
    const len = buf.readUInt16BE(o + 2);
    if (marker === 0xe1 && buf.toString('latin1', o + 4, o + 10) === 'Exif\0\0') return tiffInfo(buf.subarray(o + 10, o + 2 + len));
    o += 2 + len;
  }
  return {};
}

const xmpDate = (text) => {
  const m = text.match(/(?:xmp:CreateDate|photoshop:DateCreated|exif:DateTimeOriginal)(?:="|>)(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2}))?/);
  return m ? `${m[1]}${m[2] ? ` ${m[2]}:${m[3]}` : ''}` : '';
};

// --- PSD / PSB ---
// Разбор заголовка и разделов. Ответ — { w, h, channels, depth, mode, psb, exif, date, camera, thumb, imageAt } или null.
export function psdInfo(buf) {
  if (!buf || buf.length < 30 || buf.toString('latin1', 0, 4) !== '8BPS') return null;
  const version = buf.readUInt16BE(4);
  if (version !== 1 && version !== 2) return null;
  const psb = version === 2;
  const info = { psb, channels: buf.readUInt16BE(12), h: buf.readUInt32BE(14), w: buf.readUInt32BE(18), depth: buf.readUInt16BE(22), mode: buf.readUInt16BE(24), thumb: null, date: '', camera: '' };
  let o = 26;
  o += 4 + buf.readUInt32BE(o); // цветовая палитра
  const resLen = buf.readUInt32BE(o);
  const resEnd = o + 4 + resLen;
  let r = o + 4;
  while (r + 12 <= resEnd && buf.toString('latin1', r, r + 4) === '8BIM') {
    const id = buf.readUInt16BE(r + 4);
    const nameLen = buf[r + 6];
    let d = r + 6 + nameLen + 1;
    if ((nameLen + 1) % 2) d++;
    const size = buf.readUInt32BE(d);
    const data = buf.subarray(d + 4, Math.min(resEnd, d + 4 + size));
    if (id === 1036 || (id === 1033 && !info.thumb)) {
      // Миниатюра JPEG (~160 точек) после 28 байт описания. 1033 — старый формат (BGR), годится только как запасной.
      if (data.length > 28 && data[28] === 0xff && data[29] === 0xd8) info.thumb = data.subarray(28);
    } else if (id === 1058) {
      Object.assign(info, Object.fromEntries(Object.entries(tiffInfo(data)).filter(([, v]) => v)));
    } else if (id === 1060 && !info.date) {
      info.date = xmpDate(data.toString('utf8'));
    }
    r = d + 4 + size + (size % 2);
  }
  o = resEnd;
  const layers = psb ? Number(buf.readBigUInt64BE(o)) : buf.readUInt32BE(o);
  info.imageAt = o + (psb ? 8 : 4) + layers;
  return info;
}

// «Сведённая» картинка PSD, уменьшенная так, чтобы большая сторона была не больше maxSide. Ответ — { w, h, rgb } или null
// (сжатие, режим или глубина не поддерживаются, файл обрезан, картинка пустая — PSD без «Максимальной совместимости»).
export function psdComposite(buf, info = psdInfo(buf), maxSide = 768) {
  if (!info || !info.imageAt || info.imageAt + 2 > buf.length) return null;
  const { w, h, depth, mode, psb } = info;
  if (![8, 16].includes(depth) || ![1, 3, 4].includes(mode) || !w || !h) return null;
  const need = mode === 3 ? 3 : mode === 4 ? 4 : 1;
  if (info.channels < need) return null;
  const comp = buf.readUInt16BE(info.imageAt);
  if (comp !== 0 && comp !== 1) return null;
  const bps = depth / 8;
  const rowBytes = w * bps;
  const k = Math.min(1, maxSide / Math.max(w, h));
  const tw = Math.max(1, Math.round(w * k));
  const th = Math.max(1, Math.round(h * k));
  const colOf = new Uint32Array(w);
  for (let x = 0; x < w; x++) colOf[x] = Math.min(tw - 1, Math.floor((x * tw) / w));
  const sums = Array.from({ length: need }, () => new Float64Array(tw * th));
  const counts = new Float64Array(tw * th);
  const row = Buffer.alloc(rowBytes);
  let p = info.imageAt + 2;
  let lens = null;
  if (comp === 1) {
    const cw = psb ? 4 : 2;
    const total = info.channels * h;
    if (p + total * cw > buf.length) return null;
    lens = new Uint32Array(total);
    for (let i = 0; i < total; i++) lens[i] = psb ? buf.readUInt32BE(p + i * 4) : buf.readUInt16BE(p + i * 2);
    p += total * cw;
  }
  try {
    for (let c = 0; c < need; c++) {
      for (let y = 0; y < h; y++) {
        if (comp === 0) {
          if (p + rowBytes > buf.length) return null;
          buf.copy(row, 0, p, p + rowBytes);
          p += rowBytes;
        } else {
          // PackBits
          const end = p + lens[c * h + y];
          if (end > buf.length) return null;
          let q = 0;
          while (p < end && q < rowBytes) {
            const n = buf.readInt8(p++);
            if (n >= 0) { buf.copy(row, q, p, p + n + 1); q += n + 1; p += n + 1; } else if (n !== -128) { row.fill(buf[p], q, q + 1 - n); q += 1 - n; p++; }
          }
          p = end;
        }
        const ty = Math.min(th - 1, Math.floor((y * th) / h));
        const base = ty * tw;
        const s = sums[c];
        for (let x = 0; x < w; x++) {
          s[base + colOf[x]] += row[x * bps];
          if (c === 0) counts[base + colOf[x]]++;
        }
      }
    }
  } catch { return null; }
  const rgb = new Uint8Array(tw * th * 3);
  let min = 255; let max = 0;
  for (let i = 0; i < tw * th; i++) {
    const n = counts[i] || 1;
    let r; let g; let b;
    if (mode === 3) { r = sums[0][i] / n; g = sums[1][i] / n; b = sums[2][i] / n; } else if (mode === 1) { r = g = b = sums[0][i] / n; } else {
      // CMYK в PSD хранится «наоборот»: 255 — нет краски.
      const kk = sums[3][i] / n / 255;
      r = (sums[0][i] / n) * kk; g = (sums[1][i] / n) * kk; b = (sums[2][i] / n) * kk;
    }
    rgb[i * 3] = r; rgb[i * 3 + 1] = g; rgb[i * 3 + 2] = b;
    const l = (r + g + b) / 3;
    if (l < min) min = l;
    if (l > max) max = l;
  }
  if (max - min < 3) return null; // пустая (белая) картинка — файл без «Максимальной совместимости»
  return { w: tw, h: th, rgb };
}

// Картинка из PSD для просмотра и нейросети: { png, w, h, from: 'composite' | 'thumb' } или null.
export function psdImage(buf, maxSide = 768) {
  const info = psdInfo(buf);
  if (!info) return null;
  const c = psdComposite(buf, info, maxSide);
  if (c) return { png: encodePng(c.w, c.h, c.rgb), w: c.w, h: c.h, from: 'composite', info };
  if (info.thumb) return { jpeg: Buffer.from(info.thumb), from: 'thumb', info };
  return { from: '', info };
}

// --- PNG (RGB, 8 бит) ---
export function encodePng(w, h, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// --- Подборы на сервере: data/ozon/wb-sources.json → { [sku]: { theirs, top, chosen, manual, confirmed, at } } ---
// Новый подбор робота не трогает то, что Марк подтвердил или выбрал сам.
export function mergeMatches(store, matches, at = new Date().toISOString()) {
  const out = { ...(store || {}) };
  for (const [sku, m] of Object.entries(matches || {})) {
    const cur = out[sku] || {};
    const top = (m.top || []).slice(0, 3).map((t) => ({ rel: String(t.rel || ''), score: Number(t.score) || 0, date: t.date || '', camera: t.camera || '', kind: t.kind || '', mtime: Number(t.mtime) || 0 })).filter((t) => t.rel);
    out[sku] = { ...cur, theirs: m.theirs || cur.theirs || '', top, at };
    if (!cur.confirmed) delete out[sku].chosen;
  }
  return out;
}

// Выбор Марка: rel — файл из тройки или свой путь (manual), none — «без исходника», confirm — подтвердить подбор робота.
export function chooseSource(store, sku, { rel, none, confirm } = {}) {
  const cur = store?.[sku];
  if (!cur && !rel && !none) throw Object.assign(new Error('Для этой находки исходник ещё не подбирали'), { status: 404 });
  const rec = { ...(cur || { top: [] }) };
  if (none) Object.assign(rec, { chosen: '', confirmed: true });
  else if (rel) Object.assign(rec, { chosen: String(rel), confirmed: true, manual: !(rec.top || []).some((t) => t.rel === rel) });
  else if (confirm) {
    const t = pickSource(rec);
    if (!t) throw Object.assign(new Error('Нечего подтверждать: робот не нашёл похожий исходник'), { status: 400 });
    Object.assign(rec, { chosen: t.rel, confirmed: true });
  } else { delete rec.chosen; rec.confirmed = false; delete rec.manual; }
  return { ...store, [sku]: rec };
}

// Какой исходник идёт в жалобу: подтверждённый Марком, иначе лучший из тройки, если сходство ≥ min. Ответ — запись или null.
export function pickSource(rec, min = SOURCE_MIN) {
  if (!rec) return null;
  if (rec.confirmed) {
    if (!rec.chosen) return null;
    return { ...((rec.top || []).find((t) => t.rel === rec.chosen) || { rel: rec.chosen, score: 0 }), confirmed: true, manual: Boolean(rec.manual) };
  }
  const t = (rec.top || [])[0];
  return t && t.score >= min ? { ...t, confirmed: false } : null;
}

// Имя файла из относительного пути (и для Windows, и для Linux).
export const baseName = (rel) => String(rel || '').split(/[\\/]/).pop();

// --- Элементы дизайна из папки «Исходники» товара (06.12.2026, Марк: «в качестве доказательства — элементы исходников:
// плашки, фото чая, карта; у каждого чая своя папка с понятным именем, внутри — «Исходники»») ---
// rels — все файлы указателя (относительные пути от папки исходников, разделитель \ или /).
const SRC_DIR_RE = /^исходник/i;
const parts = (rel) => String(rel || '').split(/[\\/]/).filter(Boolean);
const lower = (s) => String(s).toLowerCase().replace(/ё/g, 'е');
// Папки товаров: те, у которых есть подпапка «Исходники…». { dir: ['Карточки товара','Ай Тиа','Смола ГАБА'], name, src: 'Исходники' }.
export function teaFolders(rels) {
  const out = new Map();
  for (const rel of rels) {
    const p = parts(rel);
    for (let i = 1; i < p.length - 1; i++) {
      if (SRC_DIR_RE.test(p[i])) { const dir = p.slice(0, i); const k = lower(dir.join('/')); if (!out.has(k)) out.set(k, { dir, name: dir[dir.length - 1], src: p[i] }); break; }
    }
  }
  return [...out.values()];
}
// Слова названия без окончаний (габа / габы, смола / смолы → «габ», «смол»), от двух букв (чтобы «шу пуэр» ≠ «пуэр»).
const words = (s) => [...new Set(lower(s).replace(/[^a-zа-я0-9]+/g, ' ').split(' ').filter((w) => w.length >= 2)
  .map((w) => (w.length > 3 ? w.replace(/[аеиоуыэюяйь]+$/, '') : w).slice(0, 6)))];
// Папка товара для копии: 1) та, внутри которой лежит подобранный готовый макет (самый надёжный путь — без угадывания по имени);
// 2) иначе — по названию: все слова имени папки есть в названии карточки (продавца или нашей). Несколько — с самым длинным именем.
export function teaFolderFor(folders, { sourceRel = '', titles = [] } = {}) {
  if (sourceRel && !/^[a-z]:|^\\\\|^\//i.test(sourceRel)) {
    const p = lower(parts(sourceRel).join('/'));
    const hit = folders.filter((f) => p.startsWith(`${lower(f.dir.join('/'))}/`)).sort((a, b) => b.dir.length - a.dir.length)[0];
    if (hit) return { ...hit, how: 'папка макета' };
  }
  const t = new Set(titles.flatMap(words));
  const fit = folders.filter((f) => { const w = words(f.name); return w.length && w.every((x) => t.has(x)); })
    .sort((a, b) => words(b.name).length - words(a.name).length);
  return fit[0] ? { ...fit[0], how: 'по названию' } : null;
}
// Время файла для сравнения «что раньше»: самая ранняя из даты съёмки/создания и даты изменения (мс).
const fileTime = (e) => Math.min(Date.parse(e.date || '') || Infinity, Number(e.mtime) || Infinity);
const DAY = 86_400_000;
// Файлы-элементы папки «Исходники» товара (со всеми подпапками). files — idx.files { rel: { date, mtime, err } }.
// Порядок: сначала самые похожие на фото продавца (если есть отпечатки), потом по дате создания. Не больше max.
// maket — подобранный готовый макет { rel, mtime } (06.12.2026, Марк: «элементы 3, 4, 8 — от другой карточки, Габа лом»).
// Элемент не берём, если:
//  1) он новее макета (позже суток после него) — в этот макет он попасть не мог;
//  2) его имя — слово из имени другого макета этой папки, которого нет в имени нашего («лом» → «Смола Габы лом»,
//     «Скидка» → «Смола Габы Титул Скидка»): это элемент другой карточки.
export function teaElements(files, folder, { max = 9, vec = null, maket = null } = {}) {
  if (!folder) return [];
  const pre = `${lower([...folder.dir, folder.src].join('/'))}/`;
  const top = `${lower(folder.dir.join('/'))}/`;
  const mRel = maket?.rel ? lower(parts(maket.rel).join('/')) : '';
  const mTime = maket ? fileTime({ date: maket.date, mtime: maket.mtime ?? files?.[maket.rel]?.mtime }) : Infinity;
  const mine = new Set(mRel ? words(baseName(maket.rel).replace(/\.\w+$/, '')) : []);
  const otherWords = new Set();
  for (const rel of Object.keys(files || {})) {
    const p = lower(parts(rel).join('/'));
    if (!p.startsWith(top) || p.startsWith(pre) || p === mRel) continue;
    for (const w of words(baseName(rel).replace(/\.\w+$/, ''))) if (!/^\d+$/.test(w) && !mine.has(w)) otherWords.add(w);
  }
  const foreign = (rel) => {
    const w = words(baseName(rel).replace(/\.\w+$/, '')).filter((x) => !/^\d+$/.test(x));
    return w.length > 0 && w.every((x) => otherWords.has(x));
  };
  const list = Object.entries(files || {}).filter(([rel, e]) => !e.err && lower(parts(rel).join('/')).startsWith(pre))
    .filter(([rel, e]) => !(fileTime(e) > mTime + DAY) && !foreign(rel))
    .map(([rel, e]) => ({ rel, date: e.date || '', mtime: e.mtime || 0, score: vec && e.e ? Math.max(0, dot(vec, unpackVec(e.e))) : 0 }));
  list.sort((a, b) => b.score - a.score || String(a.date || a.mtime).localeCompare(String(b.date || b.mtime)) || a.rel.localeCompare(b.rel, 'ru'));
  return list.slice(0, max).map(({ rel, date, mtime }) => ({ rel, date, mtime }));
}
// Плашки из папки «Иконки», найденные на макете: только те, что старше макета (как и элементы).
export function teaIcons(found, maket, { max = 8 } = {}) {
  const mTime = maket ? fileTime(maket) : Infinity;
  return (found || []).filter((f) => !(Number(f.mtime) > mTime + DAY)).slice(0, max);
}
