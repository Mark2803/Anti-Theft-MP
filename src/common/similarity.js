// Сравнение картинок и текстов. Чистые функции без сети — покрыты тестами.
//
// Картинки: браузер уменьшает фото до серых квадратиков (32×32 и 9×8 точек),
// а здесь из них считаются «отпечатки» (хэши) по 64 бита:
//  - pHash — общий рисунок яркости (почти не меняется от смены фона, логотипа, сжатия);
//  - pHash по центральной части — ловит копии с обрезанными краями или рамкой;
//  - dHash — перепады яркости слева направо.
// Чем меньше отличающихся битов (расстояние Хэмминга), тем больше похожи картинки.

// --- Картинки ---
const N = 32;
const COS = (() => {
  const t = new Float64Array(N * N);
  for (let k = 0; k < N; k++) for (let n = 0; n < N; n++) t[k * N + n] = Math.cos(((2 * n + 1) * k * Math.PI) / (2 * N));
  return t;
})();

// gray — 1024 числа 0..255 (картинка 32×32 построчно). Ответ — 16 шестнадцатеричных знаков.
export function pHash(gray) {
  if (!gray || gray.length !== N * N) throw new Error('pHash: нужна картинка 32×32');
  // Двумерное косинусное преобразование, берём частоты 8×8 без самой первой (средней яркости).
  const rows = new Float64Array(N * 8);
  for (let y = 0; y < N; y++) for (let k = 0; k < 8; k++) {
    let s = 0; for (let x = 0; x < N; x++) s += gray[y * N + x] * COS[k * N + x];
    rows[y * 8 + k] = s;
  }
  const f = [];
  for (let ky = 0; ky < 8; ky++) for (let kx = 0; kx < 8; kx++) {
    let s = 0; for (let y = 0; y < N; y++) s += rows[y * 8 + kx] * COS[ky * N + y];
    f.push(s);
  }
  const rest = f.slice(1).sort((a, b) => a - b);
  const median = rest[Math.floor(rest.length / 2)];
  return bitsToHex(f.map((v) => v > median));
}

// gray — 72 числа (картинка 9×8 построчно).
export function dHash(gray) {
  if (!gray || gray.length !== 72) throw new Error('dHash: нужна картинка 9×8');
  const bits = [];
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits.push(gray[y * 9 + x] < gray[y * 9 + x + 1]);
  return bitsToHex(bits);
}

function bitsToHex(bits) {
  let hex = '';
  for (let i = 0; i < 64; i += 4) hex += ((bits[i] << 3) | (bits[i + 1] << 2) | (bits[i + 2] << 1) | bits[i + 3]).toString(16);
  return hex;
}

const POP = Array.from({ length: 16 }, (_, i) => (i & 1) + ((i >> 1) & 1) + ((i >> 2) & 1) + ((i >> 3) & 1));
export function hamming(a, b) {
  if (!a || !b || a.length !== b.length) return 64;
  let d = 0;
  for (let i = 0; i < a.length; i++) d += POP[parseInt(a[i], 16) ^ parseInt(b[i], 16)];
  return d;
}

// Серую картинку 32×32 храним компактно — строкой base64 (1024 байта → ~1,4 КБ).
export function packGray(arr) {
  if (!arr) return '';
  return Buffer.from(Uint8Array.from(arr, (v) => Math.max(0, Math.min(255, Math.round(v))))).toString('base64');
}
export function unpackGray(s) {
  if (!s) return null;
  return Array.from(Buffer.from(s, 'base64'));
}

// Отпечатки одной картинки (из ответа браузера { g32, g32c, g9, rgb4 }):
//  p, pc, d — хэши (быстрый отсев);
//  g, gm, gc — сама картинка 32×32 в сером: целиком, без 5 % и без 10 % по краям — для точной
//             сверки (так совпадают копии, которые обрезали или посадили в рамку);
//  c        — средние цвета сетки 4×4 (48 чисел) — отличает «тёмный чай на тёмном фоне» от другого.
export function imageHashes(px) {
  const out = { p: pHash(px.g32), pc: pHash(px.g32c), d: dHash(px.g9) };
  if (px.g32) out.g = packGray(px.g32);
  if (px.g32c) out.gc = packGray(px.g32c);
  if (px.g32m) out.gm = packGray(px.g32m);
  if (px.rgb4?.length === 48) out.c = packGray(px.rgb4);
  return out;
}

// Расстояние 0 → 100 %, 32 бита (как у двух случайных картинок) → 0 %.
export const hamToPercent = (h) => Math.max(0, Math.round((1 - h / 32) * 100));

// Корреляция двух серых картинок (−1…1). Одинаковый снимок, пережатый, чуть светлее
// или с другим логотипом в углу, даёт 0,85–1; другой снимок похожего товара — обычно меньше 0,6.
export function correlation(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  const n = a.length;
  let ma = 0; let mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
  ma /= n; mb /= n;
  let sab = 0; let saa = 0; let sbb = 0;
  for (let i = 0; i < n; i++) { const x = a[i] - ma; const y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
  if (saa < 1e-6 || sbb < 1e-6) return saa < 1e-6 && sbb < 1e-6 ? 1 : 0;
  return sab / Math.sqrt(saa * sbb);
}

// «Устойчивая» корреляция: обе картинки приводим к одной яркости и контрасту (целиком), делим на
// 16 кусков 8×8 и считаем, насколько совпадает каждый кусок. Худшую четверть кусков отбрасываем:
// чужой логотип, наклейка «хит» или новая надпись в углу не портят сравнение. Однотонные в обеих
// картинках куски (белый фон) не считаем — иначе любые два товара на белом фоне «похожи».
// Ответ −1…1 (как корреляция) или null, если узора слишком мало.
export function robustCorrelation(a, b) {
  if (!a || !b || a.length !== 1024 || b.length !== 1024) return null;
  const z = (v) => {
    let m = 0; for (const x of v) m += x; m /= v.length;
    let sd = 0; for (const x of v) sd += (x - m) ** 2; sd = Math.sqrt(sd / v.length);
    return sd < 1e-6 ? null : v.map((x) => (x - m) / sd);
  };
  const za = z(a); const zb = z(b);
  if (!za || !zb) return null;
  const blocks = [];
  for (let by = 0; by < 4; by++) for (let bx = 0; bx < 4; bx++) {
    let d = 0; let va = 0; let vb = 0; let ma = 0; let mb = 0;
    const idx = [];
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) idx.push((by * 8 + y) * 32 + bx * 8 + x);
    for (const i of idx) { ma += a[i]; mb += b[i]; d += (za[i] - zb[i]) ** 2; }
    ma /= 64; mb /= 64;
    for (const i of idx) { va += (a[i] - ma) ** 2; vb += (b[i] - mb) ** 2; }
    const flat = Math.sqrt(va / 64) < 6 && Math.sqrt(vb / 64) < 6;
    if (flat && Math.abs(ma - mb) < 20) continue; // одинаковый фон в обеих — не говорит ни о чём
    blocks.push(d / 64);
  }
  if (blocks.length < 6) return null;
  blocks.sort((x, y) => x - y);
  const kept = blocks.slice(0, Math.ceil(blocks.length * 0.75));
  const msd = kept.reduce((s, x) => s + x, 0) / kept.length;
  return Math.max(-1, 1 - msd / 2);
}

// Зеркальное отражение картинки 32×32 (воры иногда отражают фото).
export function mirror32(g) {
  if (!g || g.length !== 1024) return null;
  const out = new Array(1024);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) out[y * 32 + x] = g[y * 32 + 31 - x];
  return out;
}

// Зеркальная сетка цветов 4×4 (по 3 числа на клетку).
function mirrorColors(c) {
  const out = [];
  for (let y = 0; y < 4; y++) for (let x = 3; x >= 0; x--) out.push(...c.slice((y * 4 + x) * 3, (y * 4 + x) * 3 + 3));
  return out;
}

// Средняя разница цветов сетки 4×4, 0 (одинаково) … 255.
export function colorDistance(a, b) {
  if (!a || !b || a.length !== b.length) return null;
  let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}

// Сравнение двух картинок. Ответ: { p, d, corr, color, percent, verdict }.
//  verdict: 'copy'  — это та же картинка (уверенно);
//           'maybe' — похоже, нужна проверка (ИИ или глаза Марка);
//           'no'    — разные картинки.
// Раньше решали только по 64-битным хэшам — у тёмных фото чая похожей компоновки они
// часто «совпадают» на 60–70 %. Теперь хэш — только подсказка, а решение — по сверке самих
// картинок 32×32 (обычной и «устойчивой» корреляцией, в том числе зеркально) и по цвету.
// Пороги подобраны на фото со скриншота Марка (30.11.2026): разные товары дают не больше 0,77,
// одна и та же картинка с логотипом, обрезкой, рамкой, пережатием — 0,85 и выше.
export const COPY = { corr: 0.86, maybeCorr: 0.7, color: 45 };
export function compareImages(a, b) {
  const p = Math.min(hamming(a.p, b.p), hamming(a.pc, b.pc), hamming(a.p, b.pc), hamming(a.pc, b.p));
  const d = hamming(a.d, b.d);
  const hashPct = Math.max(hamToPercent(p), hamToPercent(d + 2));
  const ga = unpackGray(a.g); const gb = unpackGray(b.g);
  if (!ga || !gb) {
    // Старые отпечатки без картинки 32×32 — решаем по хэшу, но строже, чем раньше.
    const verdict = p <= 6 ? 'copy' : p <= 12 ? 'maybe' : 'no';
    return { p, d, corr: null, color: null, percent: hashPct, verdict };
  }
  // Все сочетания «края обрезаны на 0 / 5 / 10 %» у обеих картинок, плюс зеркально.
  const va = [ga, unpackGray(a.gm), unpackGray(a.gc)].filter(Boolean);
  const vb = [gb, unpackGray(b.gm), unpackGray(b.gc)].filter(Boolean);
  let corr = -1;
  for (const x of va) for (const y0 of vb) for (const y of [y0, mirror32(y0)]) {
    // «Устойчивая» оценка может только подтянуть обычную, но не больше чем на 0,25: отбрасывание
    // худших кусков слегка завышает похожесть и у совсем разных картинок.
    const c = correlation(x, y); const r = robustCorrelation(x, y);
    corr = Math.max(corr, c, r === null ? -1 : Math.min(r, c + 0.25));
  }
  const ca = unpackGray(a.c); const cb = unpackGray(b.c);
  const color = ca && cb ? Math.min(colorDistance(ca, cb), colorDistance(ca, mirrorColors(cb))) : null;
  const colorOff = color !== null && color > COPY.color;
  let verdict = 'no';
  // Хэш тоже должен быть хоть немного согласен (или картинки совпали почти полностью — например, зеркально).
  if (corr >= COPY.corr && !colorOff && (p <= 20 || corr >= 0.95)) verdict = 'copy';
  // «Спорное» — только если и цвет близок: иначе рассыпной чай, мята, лемонграсс на тёмном фоне
  // «похожи» на нашу смолу по узору (ошибка 01.12.2026: магазин moschaytorg).
  // Очень высокая корреляция (≥ 0,9) — цвет не учитываем: обрезка сдвигает сетку цветов 4×4.
  else if ((corr >= COPY.maybeCorr || p <= 6) && (!colorOff || corr >= 0.9)) verdict = 'maybe';
  // Процент для Марка: 0,5 → 0 %, 1 → 100 %; «не копия» не выше 49 %.
  let percent = Math.max(0, Math.min(100, Math.round(((corr - 0.5) / 0.5) * 100)));
  if (verdict === 'no') percent = Math.min(percent, 49);
  if (verdict === 'maybe') percent = Math.min(percent, 79);
  if (verdict === 'copy') percent = Math.max(percent, 80);
  return { p, d, corr: Math.round(corr * 100) / 100, color: color === null ? null : Math.round(color), percent, verdict };
}

// Для старых вызовов: только процент и расстояния.
export function compareHashes(a, b) { return compareImages(a, b); }

const RANK = { copy: 2, maybe: 1, no: 0 };
// Лучшая пара «моё фото — их фото». mine/theirs — [{ url, h }]. Лучшая — по вердикту, затем по проценту.
export function bestImageMatch(mine, theirs) {
  let best = null;
  for (const m of mine) for (const t of theirs) {
    if (!m.h || !t.h) continue;
    const c = compareImages(m.h, t.h);
    if (!best || RANK[c.verdict] > RANK[best.verdict] || (RANK[c.verdict] === RANK[best.verdict] && c.percent > best.percent)) {
      best = { ...c, mine: m.url, theirs: t.url, mineSku: m.sku };
    }
  }
  return best;
}

// --- Тексты ---
export function words(text) {
  return String(text || '').toLowerCase().replace(/ё/g, 'е')
    .replace(/<[^>]+>/g, ' ').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
}

function shingles(ws, k) {
  const s = new Set();
  if (ws.length < k) { if (ws.length) s.add(ws.join(' ')); return s; }
  for (let i = 0; i + k <= ws.length; i++) s.add(ws.slice(i, i + k).join(' '));
  return s;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0; for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

// Похожесть описаний 0..100: доля общих «троек слов». Переписанный своими словами
// текст даёт 0–10 %, скопированный с мелкими правками — 40 % и больше.
export function textSimilarity(a, b) {
  const wa = words(a); const wb = words(b);
  if (wa.length < 8 || wb.length < 8) return 0;
  // Сравниваем с более коротким текстом: копия часто — кусок оригинала.
  const sa = shingles(wa, 3); const sb = shingles(wb, 3);
  let inter = 0; for (const x of sa) if (sb.has(x)) inter++;
  const containment = inter / Math.min(sa.size, sb.size);
  return Math.round(Math.max(jaccard(sa, sb), containment * 0.9) * 100);
}

// Похожесть названий 0..100 (по словам).
export function titleSimilarity(a, b) {
  return Math.round(jaccard(new Set(words(a)), new Set(words(b))) * 100);
}
