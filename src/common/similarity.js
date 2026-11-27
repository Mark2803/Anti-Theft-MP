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

// Отпечатки одной картинки: { p, pc, d } (из ответа браузера { g32, g32c, g9 }).
export function imageHashes(px) {
  return { p: pHash(px.g32), pc: pHash(px.g32c), d: dHash(px.g9) };
}

// Расстояние 0 → 100 %, 32 бита (как у двух случайных картинок) → 0 %.
export const hamToPercent = (h) => Math.max(0, Math.round((1 - h / 32) * 100));

// Лучшее совпадение двух картинок: минимальное расстояние по трём отпечаткам.
export function compareHashes(a, b) {
  const p = Math.min(hamming(a.p, b.p), hamming(a.pc, b.pc), hamming(a.p, b.pc), hamming(a.pc, b.p));
  const d = hamming(a.d, b.d);
  return { p, d, percent: Math.max(hamToPercent(p), hamToPercent(d + 2)) };
}

// Лучшая пара «моё фото — их фото». mine/theirs — [{ url, h }].
export function bestImageMatch(mine, theirs) {
  let best = null;
  for (const m of mine) for (const t of theirs) {
    if (!m.h || !t.h) continue;
    const c = compareHashes(m.h, t.h);
    if (!best || c.percent > best.percent) best = { ...c, mine: m.url, theirs: t.url };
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
