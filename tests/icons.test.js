// Плашки из папки «Иконки» на макете (src/common/icons.js): синтетические картинки.
import test from 'node:test';
import assert from 'node:assert/strict';
import { findIcons } from '../src/common/icons.js';

// Иконка w×w: линии цвета col на прозрачном фоне. shape(x, y) → true, если точка на линии (координаты 0..1).
function icon(id, w, col, shape) {
  const data = new Uint8Array(w * w * 4);
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
    if (!shape(x / w, y / w)) continue;
    const i = (y * w + x) * 4; data[i] = col[0]; data[i + 1] = col[1]; data[i + 2] = col[2]; data[i + 3] = 255;
  }
  return { id, w, h: w, data };
}
const ring = (x, y) => { const r = Math.hypot(x - 0.5, y - 0.5); return r > 0.4 && r < 0.47; };
const cross = (x, y) => (Math.abs(x - y) < 0.05 || Math.abs(x + y - 1) < 0.05);
const box = (x, y) => (x < 0.06 || x > 0.94 || y < 0.06 || y > 0.94);

test('на макете находится та иконка, что на нём стоит, и только она', () => {
  const W = 600; const H = 800;
  const m = { w: W, h: H, data: new Uint8Array(W * H * 4) };
  for (let i = 0; i < W * H; i++) { m.data[i * 4] = 30; m.data[i * 4 + 1] = 40; m.data[i * 4 + 2] = 35; m.data[i * 4 + 3] = 255; }
  // Кольцо 120×120 в точке (100, 300), светлое.
  const r = icon('кольцо', 120, [250, 240, 215], ring);
  for (let y = 0; y < 120; y++) for (let x = 0; x < 120; x++) {
    const s = (y * 120 + x) * 4; if (!r.data[s + 3]) continue;
    const d = ((300 + y) * W + 100 + x) * 4; m.data[d] = 250; m.data[d + 1] = 240; m.data[d + 2] = 215;
  }
  const icons = [icon('кольцо', 400, [250, 240, 215], ring), icon('крест', 400, [250, 240, 215], cross), icon('рамка', 400, [250, 240, 215], box), icon('коричневое кольцо', 400, [80, 45, 20], ring)];
  const found = findIcons(m, icons);
  assert.deepEqual(found.map((f) => f.id), ['кольцо']);
  assert.ok(found[0].score > 0.8);
  assert.ok(Math.abs(found[0].box.x - 100 / W) < 0.02 && Math.abs(found[0].box.y - 300 / H) < 0.02);
});
