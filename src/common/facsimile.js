// Факсимильная подпись в готовых PDF (06.12.2026, просьба Марка «робот подписывает сформированные документы»).
//
// Как это устроено, без библиотек:
//  • В документах, которые делает «Антивор» (претензия, доказательства, права-исходники), на месте подписи стоит
//    невидимая внутренняя ссылка `#antivor-podpis-…`. Chrome при печати в PDF превращает её в «аннотацию-ссылку»
//    с точными координатами на нужной странице — так робот знает, куда ставить подпись, даже если лист перенёсся.
//  • Подпись (картинка Марка) обрезается по краям, белый фон делается прозрачным, затем она вписывается в это место
//    с сохранением пропорций (по низу — на линию подписи, по центру).
//  • Файл не пересобирается: в конец дописывается «добавочное обновление» PDF (картинка + новая версия страницы).
//    Всё, что Марк проверил на этапе 4, остаётся байт в байт; убрать подпись — отрезать файл до прежнего размера.
//  • Ссылка-метка после подписи удаляется со страницы: повторно этот файл не подписывается.
import { deflateSync } from 'node:zlib';

export const SLOT_PREFIX = 'antivor-podpis';

// ---------- Разбор PDF (только то, что пишет Chrome: обычная таблица xref, объекты не в потоках) ----------

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([...'()<>[]{}/%'].map((c) => c.charCodeAt(0)));

class Lexer {
  constructor(buf, pos = 0) { this.b = buf; this.p = pos; }
  skip() {
    const b = this.b;
    while (this.p < b.length) {
      const c = b[this.p];
      if (WS.has(c)) this.p++;
      else if (c === 37) { while (this.p < b.length && b[this.p] !== 10 && b[this.p] !== 13) this.p++; } // % комментарий
      else break;
    }
  }
  word() {
    const s = this.p;
    while (this.p < this.b.length && !WS.has(this.b[this.p]) && !DELIM.has(this.b[this.p])) this.p++;
    return this.b.toString('latin1', s, this.p);
  }
  value() {
    this.skip();
    const b = this.b; const c = b[this.p];
    if (c === 47) { this.p++; return { t: 'name', v: this.word() }; } // /Имя
    if (c === 91) { // [ … ]
      this.p++; const arr = [];
      for (;;) { this.skip(); if (b[this.p] === 93) { this.p++; return arr; } if (this.p >= b.length) throw new Error('PDF: оборван массив'); arr.push(this.value()); }
    }
    if (c === 60 && b[this.p + 1] === 60) { // << … >>
      this.p += 2; const d = new Map();
      for (;;) {
        this.skip();
        if (b[this.p] === 62 && b[this.p + 1] === 62) { this.p += 2; return { t: 'dict', d }; }
        if (this.p >= b.length) throw new Error('PDF: оборван словарь');
        const k = this.value();
        if (k?.t !== 'name') throw new Error('PDF: ключ словаря — не имя');
        d.set(k.v, this.value());
      }
    }
    if (c === 60) { const s = this.p; while (this.p < b.length && b[this.p] !== 62) this.p++; this.p++; return { t: 'raw', v: b.toString('latin1', s, this.p) }; } // <hex>
    if (c === 40) { // (строка) — со вложенными скобками и \-экранированием
      const s = this.p; let depth = 0;
      for (; this.p < b.length; this.p++) {
        const ch = b[this.p];
        if (ch === 92) { this.p++; continue; }
        if (ch === 40) depth++;
        else if (ch === 41 && --depth === 0) { this.p++; break; }
      }
      return { t: 'raw', v: b.toString('latin1', s, this.p) };
    }
    const w = this.word();
    if (!w) throw new Error(`PDF: непонятный знак на ${this.p}`);
    if (/^[+-]?\d+$/.test(w)) { // число или ссылка «N G R»
      const save = this.p; this.skip(); const g = this.word(); this.skip();
      if (/^\d+$/.test(g) && this.b[this.p] === 82 && (this.p + 1 >= b.length || WS.has(b[this.p + 1]) || DELIM.has(b[this.p + 1]))) { this.p++; return { t: 'ref', n: Number(w), g: Number(g) }; }
      this.p = save;
    }
    return { t: 'raw', v: w }; // число, true/false/null
  }
}

export function ser(v) {
  if (Array.isArray(v)) return `[${v.map(ser).join(' ')}]`;
  if (v.t === 'name') return `/${v.v}`;
  if (v.t === 'ref') return `${v.n} ${v.g} R`;
  if (v.t === 'dict') return `<<${[...v.d].map(([k, x]) => `/${k} ${ser(x)}`).join('\n')}>>`;
  return v.v;
}
const num = (v) => Number(v?.v);
const name = (v) => (v?.t === 'name' ? v.v : '');

// Таблица xref (с цепочкой /Prev от добавочных обновлений) → номер объекта → смещение.
export function readPdf(buf) {
  if (buf.toString('latin1', 0, 5) !== '%PDF-') throw new Error('Это не PDF');
  const tail = buf.toString('latin1', Math.max(0, buf.length - 1100));
  const m = tail.match(/startxref\s+(\d+)\s+%%EOF\s*$/);
  if (!m) throw new Error('PDF: нет startxref');
  const startxref = Number(m[1]);
  const offsets = new Map();
  let trailer = null;
  const seen = new Set();
  for (let at = startxref; at && !seen.has(at);) {
    seen.add(at);
    const lx = new Lexer(buf, at);
    lx.skip();
    if (lx.word() !== 'xref') throw new Error('PDF: таблица xref в виде потока не поддерживается (этот файл сделан не «Антивором»)');
    for (;;) {
      lx.skip();
      const w = lx.word();
      if (w === 'trailer') break;
      if (!/^\d+$/.test(w)) throw new Error('PDF: испорчена таблица xref');
      lx.skip(); const count = Number(lx.word());
      for (let i = 0; i < count; i++) {
        lx.skip(); const off = Number(lx.word()); lx.skip(); lx.word(); lx.skip(); const kind = lx.word();
        const n = Number(w) + i;
        if (!offsets.has(n)) offsets.set(n, kind === 'n' ? off : -1);
      }
    }
    const tr = lx.value();
    if (!trailer) trailer = tr;
    at = tr.d.get('Prev') ? num(tr.d.get('Prev')) : 0;
  }
  const cache = new Map();
  const obj = (n) => {
    if (cache.has(n)) return cache.get(n);
    const off = offsets.get(n);
    if (!(off >= 0)) return null;
    const lx = new Lexer(buf, off);
    lx.skip(); lx.word(); lx.skip(); lx.word(); lx.skip();
    if (lx.word() !== 'obj') throw new Error(`PDF: объект ${n} не найден`);
    const v = lx.value();
    cache.set(n, v);
    return v;
  };
  const get = (v) => (v?.t === 'ref' ? obj(v.n) : v);
  const size = Math.max(num(trailer.d.get('Size')) || 0, ...[...offsets.keys()].map((k) => k + 1));
  return { buf, startxref, trailer, obj, get, size };
}

// Страницы документа по порядку: [{ n (номер объекта), dict }].
export function pdfPages(pdf) {
  const out = [];
  const root = pdf.get(pdf.trailer.d.get('Root'));
  const walk = (ref, depth = 0) => {
    if (depth > 30) return;
    const node = pdf.get(ref);
    if (!node || node.t !== 'dict') return;
    if (name(node.d.get('Type')) === 'Pages') for (const k of pdf.get(node.d.get('Kids')) || []) walk(k, depth + 1);
    else out.push({ n: ref.n, dict: node });
  };
  walk(root.d.get('Pages'));
  return out;
}

// Места для подписи: ссылки-метки `#antivor-podpis-…` на страницах.
export function findSlots(pdf) {
  const slots = [];
  pdfPages(pdf).forEach((pg, i) => {
    for (const a of pdf.get(pg.dict.d.get('Annots')) || []) {
      const ad = pdf.get(a);
      if (!ad || ad.t !== 'dict') continue;
      let dest = ad.d.get('Dest');
      if (!dest) { const act = pdf.get(ad.d.get('A')); dest = act?.d?.get('D') || act?.d?.get('URI'); }
      const label = dest?.t === 'name' ? dest.v : dest?.t === 'raw' ? dest.v.replace(/^\(|\)$/g, '') : '';
      if (!label.includes(SLOT_PREFIX)) continue;
      const r = (pdf.get(ad.d.get('Rect')) || []).map(num);
      if (r.length !== 4 || r.some((x) => !Number.isFinite(x))) continue;
      slots.push({ page: i, pageRef: pg.n, annot: a, label, rect: [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])] });
    }
  });
  return slots;
}

// ---------- Картинка подписи ----------

// rgba (Uint8Array/Buffer, 4 байта на точку) → обрезать пустые края; белый фон (у JPG и сканов) — в прозрачность.
// Возвращает { w, h, rgb, alpha } для PDF или бросает ошибку «на картинке нет подписи».
export function prepareSignature({ w, h, rgba }, { white = 235 } = {}) {
  if (!w || !h || !rgba || rgba.length < w * h * 4) throw new Error('Картинка подписи не прочиталась');
  let hasAlpha = false;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] < 250) { hasAlpha = true; break; }
  // Прозрачность каждой точки: своя (PNG) × «не белое» (чем светлее, тем прозрачнее — мягкий край без «лесенки»).
  const a = new Uint8Array(w * h);
  for (let i = 0, j = 0; j < w * h; i += 4, j++) {
    const lum = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
    const ink = lum >= white ? 0 : lum <= white - 60 ? 255 : Math.round(((white - lum) / 60) * 255);
    a[j] = hasAlpha ? Math.round((rgba[i + 3] * ink) / 255) : ink;
  }
  let x0 = w; let y0 = h; let x1 = -1; let y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (a[y * w + x] > 24) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) throw new Error('На картинке подписи нет тёмных линий — нужна подпись на белом или прозрачном фоне');
  const pad = 2;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
  const cw = x1 - x0 + 1; const ch = y1 - y0 + 1;
  const rgb = Buffer.alloc(cw * ch * 3); const alpha = Buffer.alloc(cw * ch);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const s = ((y + y0) * w + (x + x0)); const d = y * cw + x;
      rgb[d * 3] = rgba[s * 4]; rgb[d * 3 + 1] = rgba[s * 4 + 1]; rgb[d * 3 + 2] = rgba[s * 4 + 2];
      alpha[d] = a[s];
    }
  }
  return { w: cw, h: ch, rgb, alpha };
}

// Вписать картинку w×h в прямоугольник [x0,y0,x1,y1] (точки PDF): с полями, по низу, по центру, без растяжения.
export function fitBox(w, h, rect, { pad = 2, maxScale = Infinity } = {}) {
  const bw = Math.max(1, rect[2] - rect[0] - 2 * pad); const bh = Math.max(1, rect[3] - rect[1] - 2 * pad);
  const k = Math.min(bw / w, bh / h, maxScale);
  const dw = w * k; const dh = h * k;
  return { x: rect[0] + pad + (bw - dw) / 2, y: rect[1] + pad, w: dw, h: dh };
}

// ---------- Подпись в PDF ----------

const fmt = (x) => (Math.round(x * 1000) / 1000).toString();

// buf — PDF «Антивора», sig — результат prepareSignature. Возвращает { buf, slots } — новый PDF и сколько мест подписано.
// Мест нет — { buf: null, slots: 0 } (файл не трогаем).
export function signPdf(buf, sig) {
  const pdf = readPdf(buf);
  const slots = findSlots(pdf);
  if (!slots.length) return { buf: null, slots: 0 };
  let next = pdf.size;
  const objs = []; // [номер, текст или Buffer]
  const stream = (dict, data) => Buffer.concat([Buffer.from(`<<${dict}/Length ${data.length}>>\nstream\n`, 'latin1'), data, Buffer.from('\nendstream', 'latin1')]);
  const maskN = next++; const imgN = next++;
  objs.push([maskN, stream(`/Type/XObject/Subtype/Image/Width ${sig.w}/Height ${sig.h}/ColorSpace/DeviceGray/BitsPerComponent 8/Filter/FlateDecode`, deflateSync(sig.alpha))]);
  objs.push([imgN, stream(`/Type/XObject/Subtype/Image/Width ${sig.w}/Height ${sig.h}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/FlateDecode/SMask ${maskN} 0 R`, deflateSync(sig.rgb))]);
  const qN = next++;
  objs.push([qN, stream('', Buffer.from('q\n', 'latin1'))]);
  const byPage = new Map();
  for (const s of slots) byPage.set(s.pageRef, [...(byPage.get(s.pageRef) || []), s]);
  for (const [pageRef, list] of byPage) {
    const page = pdf.obj(pageRef);
    const d = new Map(page.d);
    // Ресурсы: добавить картинку подписи под своим именем.
    const res = new Map(pdf.get(d.get('Resources'))?.d || []);
    const xo = new Map(pdf.get(res.get('XObject'))?.d || []);
    let nm = 'AvSig'; for (let i = 1; xo.has(nm); i++) nm = `AvSig${i}`;
    xo.set(nm, { t: 'ref', n: imgN, g: 0 });
    res.set('XObject', { t: 'dict', d: xo });
    d.set('Resources', { t: 'dict', d: res });
    // Содержимое: «q» + прежнее + «Q» + подпись — прежнее рисование не сдвигает подпись.
    const draw = list.map((s) => { const b = fitBox(sig.w, sig.h, s.rect); return `q ${fmt(b.w)} 0 0 ${fmt(b.h)} ${fmt(b.x)} ${fmt(b.y)} cm /${nm} Do Q`; }).join('\n');
    const cN = next++;
    objs.push([cN, stream('', Buffer.from(`Q\n${draw}\n`, 'latin1'))]);
    const old = d.get('Contents');
    const oldList = Array.isArray(old) ? old : Array.isArray(pdf.get(old)) ? pdf.get(old) : old ? [old] : [];
    d.set('Contents', [{ t: 'ref', n: qN, g: 0 }, ...oldList, { t: 'ref', n: cN, g: 0 }]);
    // Ссылки-метки убрать: подписанное место больше не «место для подписи».
    const drop = new Set(list.map((s) => s.annot?.t === 'ref' ? `${s.annot.n}` : ''));
    const annots = (pdf.get(d.get('Annots')) || []).filter((a) => !(a.t === 'ref' && drop.has(`${a.n}`)));
    if (annots.length) d.set('Annots', annots); else d.delete('Annots');
    objs.push([pageRef, `<<${[...d].map(([k, v]) => `/${k} ${ser(v)}`).join('\n')}>>`]);
  }
  // Добавочное обновление: объекты, таблица xref по ним, трейлер с /Prev.
  const parts = [Buffer.from(buf[buf.length - 1] === 10 ? '' : '\n', 'latin1')];
  let pos = buf.length + parts[0].length;
  const offs = new Map();
  for (const [n, body] of objs.sort((a, b) => a[0] - b[0])) {
    const chunk = Buffer.concat([Buffer.from(`${n} 0 obj\n`, 'latin1'), Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1'), Buffer.from('\nendobj\n', 'latin1')]);
    offs.set(n, pos); pos += chunk.length; parts.push(chunk);
  }
  const nums = [...offs.keys()].sort((a, b) => a - b);
  // Подраздел «0 1» — как у обычных программ: некоторые просмотрщики иначе ворчат на таблицу.
  let xref = 'xref\n0 1\n0000000000 65535 f\r\n';
  for (let i = 0; i < nums.length;) {
    let j = i; while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
    xref += `${nums[i]} ${j - i + 1}\n`;
    for (let k = i; k <= j; k++) xref += `${String(offs.get(nums[k])).padStart(10, '0')} 00000 n\r\n`;
    i = j + 1;
  }
  const tr = new Map(pdf.trailer.d);
  tr.set('Size', { t: 'raw', v: String(next) });
  tr.set('Prev', { t: 'raw', v: String(pdf.startxref) });
  tr.delete('XRefStm');
  xref += `trailer\n${ser({ t: 'dict', d: tr })}\nstartxref\n${pos}\n%%EOF\n`;
  parts.push(Buffer.from(xref, 'latin1'));
  return { buf: Buffer.concat([buf, ...parts]), slots: slots.length };
}

// Сколько мест для подписи в PDF (0 — подписан или сделан старой версией без меток).
export function countSlots(buf) {
  try { return findSlots(readPdf(buf)).length; } catch { return 0; }
}
