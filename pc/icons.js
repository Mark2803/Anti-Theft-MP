// Плашки и иконки из папки «Иконки» (папка исходников → «Иконки», со всеми подпапками) на готовом макете карточки
// (06.12.2026, Марк: «доказательства — ещё из папки „Иконки“, плашки берутся из этого файла»).
// Картинки разбирает Chrome без окна (тот же, что делает PDF), поиск — src/common/icons.js (без нейросети).
// Найденное запоминается в %LOCALAPPDATA%\Antivor\icons-found.json: макет и иконки не менялись — второй раз не ищем.
import { readdirSync, statSync, readFileSync, writeFileSync, existsSync, renameSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { HOME } from './config.js';
import { findIcons } from '../src/common/icons.js';
import { SOURCES_DEFAULT_DIR } from '../src/common/sources.js';

const CACHE = path.join(HOME, 'icons-found.json');
const MAKET_W = 900;   // макет — до 900 точек по ширине (тонкие линии иконок при меньшем размере пропадают)
const ICON_SIDE = 400; // иконка — до 400 точек по большей стороне
const readJson = (f, d) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { mkdirSync(path.dirname(f), { recursive: true }); const t = `${f}.tmp`; writeFileSync(t, JSON.stringify(v)); renameSync(t, f); };

// Папка «Иконки» внутри папки исходников (имя начинается с «иконк», любой регистр).
export function iconsDir(srcDir) {
  const root = srcDir && srcDir !== '-' ? srcDir : SOURCES_DEFAULT_DIR;
  try {
    const d = readdirSync(root, { withFileTypes: true }).find((e) => e.isDirectory() && /^иконк/i.test(e.name));
    return d ? { root, dir: path.join(root, d.name), name: d.name } : null;
  } catch { return null; }
}

// PNG/WEBP папки «Иконки» (у JPG нет прозрачности — это не иконка). rel — от папки исходников, как в указателе.
export function iconFiles(srcDir) {
  const at = iconsDir(srcDir);
  if (!at) return [];
  const out = [];
  const walk = (d, depth) => {
    let list = [];
    try { list = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 4) walk(full, depth + 1); continue; }
      if (!/\.(png|webp)$/i.test(e.name)) continue;
      try { const s = statSync(full); if (s.size < 20e6) out.push({ rel: path.relative(at.root, full), full, mtime: Math.round(s.mtimeMs) }); } catch { /* недоступен */ }
    }
  };
  walk(at.dir, 0);
  return out;
}

// Страница Chrome, которой файл отдаётся через route (без base64 туда), обратно — RGBA (base64).
async function rgbaPage(browser) {
  const page = await browser.newPage();
  let body = Buffer.alloc(0);
  await page.route('https://antivor.local/**', (r) => (r.request().url().endsWith('/f')
    ? r.fulfill({ status: 200, body, contentType: 'application/octet-stream' })
    : r.fulfill({ status: 200, body: '<!doctype html><title>i</title>', contentType: 'text/html' })));
  await page.goto('https://antivor.local/');
  return {
    async read(file, { maxW = 0, maxSide = 0 }) {
      body = readFileSync(file);
      const r = await page.evaluate(async ({ maxW, maxSide }) => {
        const bmp = await createImageBitmap(await (await fetch('/f', { cache: 'no-store' })).blob());
        const k = Math.min(1, maxW ? maxW / bmp.width : 1, maxSide ? maxSide / Math.max(bmp.width, bmp.height) : 1);
        const w = Math.max(1, Math.round(bmp.width * k)); const h = Math.max(1, Math.round(bmp.height * k));
        const c = new OffscreenCanvas(w, h);
        const x = c.getContext('2d', { willReadFrequently: true });
        x.imageSmoothingQuality = 'high';
        x.drawImage(bmp, 0, 0, w, h);
        bmp.close();
        const d = new Uint8Array(x.getImageData(0, 0, w, h).data.buffer);
        let s = '';
        for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode(...d.subarray(i, i + 0x8000));
        return { w, h, b64: btoa(s) };
      }, { maxW, maxSide });
      return { w: r.w, h: r.h, data: new Uint8Array(Buffer.from(r.b64, 'base64')) };
    },
    close: () => page.close().catch(() => {}),
  };
}

// Иконки на макетах. makets — [{ rel, full, mtime }] (готовые макеты, подобранные к копиям).
// Ответ — Map(rel макета → [{ rel, full, mtime, score }]). Ошибки не прерывают подготовку документов.
export async function iconsOnMakets(browser, makets, srcDir, log = () => {}) {
  const out = new Map();
  const icons = iconFiles(srcDir);
  if (!icons.length || !makets.length) return out;
  const sig = `${icons.length}:${Math.max(...icons.map((i) => i.mtime))}`;
  const cache = readJson(CACHE, {});
  const need = makets.filter((m) => {
    const c = cache[m.rel];
    if (c && c.mtime === m.mtime && c.sig === sig) { out.set(m.rel, c.found); return false; }
    return existsSync(m.full);
  });
  if (need.length) {
    const page = await rgbaPage(browser);
    try {
      const shapes = [];
      for (const ic of icons) {
        try { shapes.push({ id: ic.rel, ...(await page.read(ic.full, { maxSide: ICON_SIDE })) }); } catch { /* битая иконка */ }
      }
      for (const m of need) {
        try {
          const img = await page.read(m.full, { maxW: MAKET_W });
          const byRel = new Map(icons.map((i) => [i.rel, i]));
          const found = findIcons(img, shapes).sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x).map((f) => ({ rel: f.id, mtime: byRel.get(f.id)?.mtime || 0, score: f.score }));
          out.set(m.rel, found);
          cache[m.rel] = { mtime: m.mtime, sig, found };
          log(`Иконки на «${path.basename(m.rel)}»: ${found.length ? found.map((f) => path.basename(f.rel).replace(/\.\w+$/, '')).join(', ') : 'нет'}`);
        } catch (e) { log(`Иконки на «${path.basename(m.rel)}» не проверены: ${String(e.message || e).split('\n')[0]}`); }
      }
    } finally { await page.close(); }
    try { writeJson(CACHE, cache); } catch { /* не записалось — найдём заново в следующий раз */ }
  }
  return out;
}
