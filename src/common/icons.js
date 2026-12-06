// Плашки и иконки из папки «Иконки» на готовом макете (06.12.2026, Марк: «доказательства — ещё из папки „Иконки“,
// плашки берутся из этого файла»). Без библиотек и без нейросети: иконка — линейный рисунок одного цвета на прозрачном фоне.
// На макете ищем «пятна» цвета иконки (связные области), каждое пятно сравниваем с иконками того же цвета
// (форма по прозрачности иконки против «похожести цвета» на макете, корреляция). Одно пятно — одна лучшая иконка.

export const ICON_MIN = 0.5; // корреляция формы: ниже — не считаем совпадением

// Иконка: { w, h, data: RGBA } → цвет, обрезка по рисунку, прозрачность 0..1.
export function iconShape(img) {
  const { w, h, data } = img;
  let x0 = w; let y0 = h; let x1 = -1; let y1 = -1; let sa = 0; let r = 0; let g = 0; let b = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const a = data[i + 3] / 255;
      if (a <= 0.1) continue;
      sa += a; r += data[i] * a; g += data[i + 1] * a; b += data[i + 2] * a;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return null;
  return { color: [r / sa, g / sa, b / sa], x0, y0, cw: x1 - x0 + 1, ch: y1 - y0 + 1, w, data };
}

// Прозрачность иконки, уменьшенная до tw×th усреднением по клеткам.
function alphaAt(sh, tw, th) {
  const out = new Float32Array(tw * th);
  for (let ty = 0; ty < th; ty++) {
    const sy0 = sh.y0 + Math.floor((ty * sh.ch) / th);
    const sy1 = Math.max(sy0 + 1, sh.y0 + Math.floor(((ty + 1) * sh.ch) / th));
    for (let tx = 0; tx < tw; tx++) {
      const sx0 = sh.x0 + Math.floor((tx * sh.cw) / tw);
      const sx1 = Math.max(sx0 + 1, sh.x0 + Math.floor(((tx + 1) * sh.cw) / tw));
      let s = 0;
      for (let y = sy0; y < sy1; y++) for (let x = sx0; x < sx1; x++) s += sh.data[(y * sh.w + x) * 4 + 3];
      out[ty * tw + tx] = s / 255 / ((sy1 - sy0) * (sx1 - sx0));
    }
  }
  return out;
}

function ncc(a, b) {
  const n = a.length;
  let ma = 0; let mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
  ma /= n; mb /= n;
  let ab = 0; let aa = 0; let bb = 0;
  for (let i = 0; i < n; i++) { const x = a[i] - ma; const y = b[i] - mb; ab += x * y; aa += x * x; bb += y * y; }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0;
}

// Связные области (пятна) цвета col на макете: рамки { x0, y0, x1, y1 } и карта похожести цвета.
export function iconBlobs(img, col, { near = 110, grow = 3, minSide = 0.035, maxSide = 0.45 } = {}) {
  const { w, h, data } = img;
  const sim = new Float32Array(w * h);
  const on = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const dr = data[i * 4] - col[0]; const dg = data[i * 4 + 1] - col[1]; const db = data[i * 4 + 2] - col[2];
    const s = Math.max(0, 1 - Math.sqrt(dr * dr + dg * dg + db * db) / near);
    sim[i] = s;
    if (s > 0.35) on[i] = 1;
  }
  // Расширяем, чтобы тонкие линии одного рисунка слились в одно пятно.
  const big = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!on[y * w + x]) continue;
      for (let dy = -grow; dy <= grow; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= h) continue;
        for (let dx = -grow; dx <= grow; dx++) { const xx = x + dx; if (xx >= 0 && xx < w) big[yy * w + xx] = 1; }
      }
    }
  }
  const seen = new Uint8Array(w * h);
  const out = [];
  const stack = [];
  const lo = minSide * w; const hi = maxSide * w;
  for (let s = 0; s < w * h; s++) {
    if (!big[s] || seen[s]) continue;
    let x0 = w; let y0 = h; let x1 = 0; let y1 = 0;
    seen[s] = 1; stack.push(s);
    while (stack.length) {
      const p = stack.pop();
      const x = p % w; const y = (p - x) / w;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && big[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack.push(p - 1); }
      if (x < w - 1 && big[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack.push(p + 1); }
      if (y > 0 && big[p - w] && !seen[p - w]) { seen[p - w] = 1; stack.push(p - w); }
      if (y < h - 1 && big[p + w] && !seen[p + w]) { seen[p + w] = 1; stack.push(p + w); }
    }
    // Рамка без расширения.
    x0 = Math.min(w - 1, x0 + grow); y0 = Math.min(h - 1, y0 + grow); x1 = Math.max(x0, x1 - grow); y1 = Math.max(y0, y1 - grow);
    const side = Math.max(x1 - x0 + 1, y1 - y0 + 1);
    if (side >= lo && side <= hi && Math.min(x1 - x0, y1 - y0) >= 6) out.push({ x0, y0, x1, y1 });
  }
  return { sim, list: out };
}

// Найти иконки на макете. maket — { w, h, data: RGBA } (≈ 450 точек по ширине), icons — [{ id, w, h, data }].
// Ответ: [{ id, score, box: { x, y, w, h } в долях макета }] — по убыванию сходства, каждая иконка и каждое пятно — один раз.
export function findIcons(maket, icons, { min = ICON_MIN } = {}) {
  const shapes = icons.map((ic) => ({ id: ic.id, sh: iconShape(ic) })).filter((x) => x.sh);
  // Иконки одного цвета ищем вместе.
  const groups = [];
  for (const s of shapes) {
    const c = s.sh.color;
    const g = groups.find((q) => Math.hypot(q.col[0] - c[0], q.col[1] - c[1], q.col[2] - c[2]) < 40);
    if (g) g.items.push(s); else groups.push({ col: c, items: [s] });
  }
  const cand = [];
  for (const g of groups) {
    const { sim, list } = iconBlobs(maket, g.col);
    list.forEach((bx, bi) => {
      const bw = bx.x1 - bx.x0 + 1; const bh = bx.y1 - bx.y0 + 1;
      const crop = new Float32Array(bw * bh);
      for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) crop[y * bw + x] = sim[(bx.y0 + y) * maket.w + bx.x0 + x];
      for (const s of g.items) {
        const ar = (s.sh.cw / s.sh.ch) / (bw / bh);
        if (ar < 0.75 || ar > 1.33) continue;
        const score = ncc(alphaAt(s.sh, bw, bh), crop);
        if (score >= min) cand.push({ id: s.id, blob: `${groups.indexOf(g)}:${bi}`, score, box: { x: bx.x0 / maket.w, y: bx.y0 / maket.h, w: bw / maket.w, h: bh / maket.h } });
      }
    });
  }
  cand.sort((a, b) => b.score - a.score);
  const usedIcon = new Set(); const usedBlob = new Set(); const out = [];
  for (const c of cand) {
    if (usedIcon.has(c.id) || usedBlob.has(c.blob)) continue;
    usedIcon.add(c.id); usedBlob.add(c.blob);
    out.push({ id: c.id, score: Math.round(c.score * 100) / 100, box: c.box });
  }
  return out;
}
