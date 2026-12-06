// Исходники для жалоб ВБ на компьютере Марка (04.12.2026, просьба Марка: «робот сам анализирует папку с исходниками
// и подбирает нужный файл под каждую жалобу»).
//
// 1) Указатель папки (по умолчанию G:\Мой диск\Чайный Мастер\Фирменый стиль, со всеми подпапками): для каждого файла —
//    отпечаток нейросети SSCD (та же, что ищет копии на ВБ), дата создания/съёмки и камера, миниатюра для просмотра.
//    Хранится в %LOCALAPPDATA%\Antivor\sources-index.json; при следующем запуске досматриваются только новые
//    и изменённые файлы. Google Диск сам скачивает файлы «только в облаке» при первом чтении.
// 2) Подбор: фото каждой подтверждённой копии ВБ → 3 самых похожих исходника → на сервер (/api/ozon/wb-claims/sources).
//    Ниже 60 % исходник сам не подставляется. Марк подтверждает или меняет выбор в блоке «Жалобы на продавцов ВБ».
// Картинки JPG/PNG/WEBP разбирает Chrome без окна; PSD — сам робот (src/common/sources.js).
import { createHash } from 'node:crypto';
import { readdirSync, statSync, readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { readFile, open as openFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { HOME, PATHS } from './config.js';
import { loadSscd } from '../src/common/sscd.js';
import { SOURCE_EXT, SKIP_EXT, SOURCES_DEFAULT_DIR, packVec, unpackVec, topSources, exifInfo, psdImage } from '../src/common/sources.js';

export const SOURCE_FILES = {
  index: path.join(HOME, 'sources-index.json'),
  last: path.join(HOME, 'sources-last.json'),   // итог последнего подбора — показывается на странице
  copies: path.join(HOME, 'sources-copies.json'), // отпечатки фото копий ВБ (по адресу), чтобы не скачивать заново
  thumbs: path.join(HOME, 'sources-thumbs'),
};
const INDEX_V = 1;
const MAX_FILES = 30_000;
const MAX_BYTES = 80e6;      // JPG/PNG больше — пропускаем (это уже не картинка для карточки)
const MAX_PSD = 1.5e9;       // PSD читаем целиком — до 1,5 ГБ
const THUMB = 600;           // миниатюра для просмотра и «Доказательств»

const readJson = (f, d) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { const t = `${f}.tmp`; writeFileSync(t, JSON.stringify(v)); renameSync(t, f); };
export const thumbPath = (rel) => path.join(SOURCE_FILES.thumbs, `${createHash('sha1').update(rel).digest('hex').slice(0, 20)}.jpg`);

// Нейросеть грузится один раз на всё время работы приложения.
let netP = null;
const getNet = (log) => (netP ||= loadSscd({ dir: PATHS.models, log }).catch((e) => { netP = null; throw e; }));

// Все файлы папки: { files: [{ rel, full, size, mtime }], skipped: { ext: count } }.
export function walkSources(dir) {
  const files = []; const skipped = {};
  const walk = (d, depth) => {
    let list;
    try { list = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const f of list) {
      if (files.length >= MAX_FILES) return;
      if (/^[.~$]/.test(f.name) || /^desktop\.ini$/i.test(f.name)) continue;
      const full = path.join(d, f.name);
      if (f.isDirectory()) { if (depth < 10) walk(full, depth + 1); continue; }
      if (SOURCE_EXT.test(f.name)) {
        try { const st = statSync(full); if (st.size > 2000) files.push({ rel: path.relative(dir, full), full, size: st.size, mtime: Math.round(st.mtimeMs) }); } catch { /* нет доступа */ }
      } else if (SKIP_EXT.test(f.name)) {
        const ext = path.extname(f.name).slice(1).toUpperCase();
        skipped[ext] = (skipped[ext] || 0) + 1;
      }
    }
  };
  walk(dir, 0);
  return { files, skipped };
}

// Chrome без окна для разбора картинок: страница на «своём» адресе, файл отдаётся ей через route (без base64 в обе стороны).
export async function decoder(chromePath) {
  const browser = await chromium.launch({ headless: true, ...(chromePath && existsSync(chromePath) ? { executablePath: chromePath } : {}) });
  const page = await browser.newPage();
  let body = Buffer.alloc(0);
  await page.route('https://antivor.local/**', (r) => (r.request().url().endsWith('/f')
    ? r.fulfill({ status: 200, body, contentType: 'application/octet-stream' })
    : r.fulfill({ status: 200, body: '<!doctype html><title>a</title>', contentType: 'text/html' })));
  await page.goto('https://antivor.local/');
  return {
    browser,
    page,
    // Картинка → квадрат size×size RGB (вход нейросети, растянуто — как у робота ВБ) и миниатюра JPEG.
    async decode(bytes, size, thumb = THUMB) {
      body = bytes;
      const r = await page.evaluate(async ({ n, t }) => {
        const blob = await (await fetch('/f', { cache: 'no-store' })).blob();
        // Большие фото сразу уменьшаем — дальше рисовать и сжимать миниатюру быстрее.
        const full = await createImageBitmap(blob);
        const kk = Math.min(1, Math.max(t || 0, n * 2) / Math.max(full.width, full.height));
        const bmp = kk < 1 ? await createImageBitmap(full, { resizeWidth: Math.max(1, Math.round(full.width * kk)), resizeHeight: Math.max(1, Math.round(full.height * kk)), resizeQuality: 'medium' }) : full;
        if (bmp !== full) full.close();
        const c = new OffscreenCanvas(n, n);
        const x = c.getContext('2d', { willReadFrequently: true });
        x.fillStyle = '#fff'; x.fillRect(0, 0, n, n); x.drawImage(bmp, 0, 0, n, n);
        const d = x.getImageData(0, 0, n, n).data;
        const out = new Uint8Array(n * n * 3);
        for (let i = 0; i < n * n; i++) { out[i * 3] = d[i * 4]; out[i * 3 + 1] = d[i * 4 + 1]; out[i * 3 + 2] = d[i * 4 + 2]; }
        const b64 = (u) => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
        let jpg = '';
        if (t) {
          const k = Math.min(1, t / Math.max(bmp.width, bmp.height));
          const tc = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)));
          const tx = tc.getContext('2d'); tx.fillStyle = '#fff'; tx.fillRect(0, 0, tc.width, tc.height); tx.drawImage(bmp, 0, 0, tc.width, tc.height);
          jpg = b64(new Uint8Array(await (await tc.convertToBlob({ type: 'image/jpeg', quality: 0.85 })).arrayBuffer()));
        }
        const res = { rgb: b64(out), jpg, w: bmp.width, h: bmp.height };
        bmp.close();
        return res;
      }, { n: size, t: thumb });
      return { rgb: new Uint8Array(Buffer.from(r.rgb, 'base64')), jpg: r.jpg ? Buffer.from(r.jpg, 'base64') : null, w: r.w, h: r.h };
    },
    close: () => browser.close().catch(() => {}),
  };
}

// Один файл папки → запись указателя.
// Чтение файла с диска. PSD — без слоёв (06.12.2026, «сканирование очень долгое»): заголовок, ресурсы и «сведённая»
// картинка в конце файла; слои (обычно бо́льшая часть PSD) пропускаются.
export async function loadBytes(f) {
  const isPsd = /\.ps[db]$/i.test(f.full);
  if (f.size > (isPsd ? MAX_PSD : MAX_BYTES)) return { err: 'слишком большой файл' };
  if (!isPsd) return { buf: await readFile(f.full) };
  const fh = await openFile(f.full, 'r');
  try {
    const read = async (pos, len) => { const b = Buffer.alloc(len); const { bytesRead } = await fh.read(b, 0, len, pos); return b.subarray(0, bytesRead); };
    const head = await read(0, 30);
    if (head.toString('latin1', 0, 4) !== '8BPS') return { buf: await readFile(f.full) };
    const psb = head.readUInt16BE(4) === 2;
    const cm = head.readUInt32BE(26);
    const resAt = 30 + cm;
    const resLen = (await read(resAt, 4)).readUInt32BE(0);
    const layAt = resAt + 4 + resLen;
    const lb = await read(layAt, psb ? 8 : 4);
    const layLen = psb ? Number(lb.readBigUInt64BE(0)) : lb.readUInt32BE(0);
    const imgAt = layAt + lb.length + layLen;
    const front = await read(0, layAt);
    const image = await read(imgAt, Math.max(0, f.size - imgAt));
    return { buf: Buffer.concat([front, Buffer.alloc(lb.length), image]) }; // слои = 0
  } finally { await fh.close(); }
}

async function readSource(f, dec, net, pre) {
  const isPsd = /\.ps[db]$/i.test(f.full);
  const got = pre || await loadBytes(f);
  if (got.err) return { err: got.err };
  const buf = got.buf;
  let bytes = buf; let meta = {}; let from = '';
  if (isPsd) {
    const img = psdImage(buf);
    if (!img) return { err: 'не PSD' };
    meta = { date: img.info.date || '', camera: img.info.camera || '' };
    if (!img.from) return { err: 'в PSD нет картинки — сохраните с «Максимальной совместимостью» или экспортируйте JPG' };
    bytes = img.png || img.jpeg;
    from = img.from;
  } else if (/\.jpe?g$/i.test(f.full)) meta = exifInfo(buf);
  const d = await dec.decode(bytes, net.size);
  const v = await net.embed(d.rgb);
  if (d.jpg) { mkdirSync(SOURCE_FILES.thumbs, { recursive: true }); writeFileSync(thumbPath(f.rel), d.jpg); }
  return { e: packVec(v), w: isPsd ? 0 : d.w, h: isPsd ? 0 : d.h, date: meta.date || '', camera: meta.camera || '', kind: isPsd ? 'psd' : path.extname(f.full).slice(1).toLowerCase(), from };
}

// Обновить указатель. state — { phase, done, total, text, stop } для показа на странице.
export async function indexSources({ dir, dec, net, state = {}, log = () => {}, until = 0 }) {
  const old = readJson(SOURCE_FILES.index, {});
  const idx = old.v === INDEX_V && old.dir === dir ? old : { v: INDEX_V, dir, files: {} };
  const { files, skipped } = walkSources(dir);
  const fresh = files.filter((f) => { const e = idx.files[f.rel]; return !e || e.size !== f.size || e.mtime !== f.mtime; });
  const keep = new Set(files.map((f) => f.rel));
  let removed = 0;
  for (const rel of Object.keys(idx.files)) if (!keep.has(rel)) { delete idx.files[rel]; removed++; }
  Object.assign(state, { phase: 'папка исходников', done: 0, total: fresh.length });
  log(`Исходники: файлов ${files.length}, новых или изменённых ${fresh.length}${removed ? `, убрано ${removed}` : ''}`);
  let errors = 0;
  let cut = false;
  // Файлы с Google Диска качаются по сети: читаем несколько следующих заранее, пока нейросеть занята текущим.
  const AHEAD = 6;
  const pending = new Map();
  const want = (i) => { if (i < fresh.length && !pending.has(i)) pending.set(i, loadBytes(fresh[i]).catch((e) => ({ err: String(e.message || e).split('\n')[0].slice(0, 200) }))); };
  const t0 = Date.now();
  for (let i = 0; i < fresh.length; i++) {
    const f = fresh[i];
    if (state.stop) break;
    if (until && Date.now() > until) { cut = true; break; }
    for (let k = i; k < i + AHEAD; k++) want(k);
    const left = state.done > 5 ? Math.round(((Date.now() - t0) / state.done) * (fresh.length - state.done) / 60000) : null;
    state.text = `Читаю исходники: ${state.done + 1} из ${fresh.length}${left !== null ? ` (осталось ≈ ${left} мин)` : ''} — ${f.rel}`;
    const pre = await pending.get(i);
    pending.delete(i);
    let rec;
    try { rec = await readSource(f, dec, net, pre); } catch (e) {
      const m = String(e.message || e).split('\n')[0];
      rec = { err: /decode|could not be decoded|InvalidState/i.test(m) ? 'картинка не открылась (файл повреждён или не докачан с Диска)' : m.replace(/^page\.\w+:\s*/, '').slice(0, 200) };
    }
    if (rec.err) errors++;
    idx.files[f.rel] = { size: f.size, mtime: f.mtime, ...rec };
    state.done++;
    if (state.done % 20 === 0) writeJson(SOURCE_FILES.index, idx);
  }
  idx.at = new Date().toISOString();
  idx.skipped = skipped;
  writeJson(SOURCE_FILES.index, idx);
  return { idx, total: files.length, fresh: fresh.length, read: state.done, cut, errors, skipped };
}

// Записи указателя для подбора.
export function indexEntries(idx) {
  return Object.entries(idx?.files || {}).filter(([, e]) => e.e).map(([rel, e]) => ({ rel, v: unpackVec(e.e), date: e.date, camera: e.camera, kind: e.kind, mtime: e.mtime }));
}

// Подбор исходников к копиям продавцов, готовых к жалобе. only — ключ продавца.
export async function matchSources({ call, dec, net, idx, state = {}, log = () => {}, only = '' }) {
  const batch = await call('/api/ozon/wb-claims/batch');
  const want = [].concat(only || []);
  const items = (want.length ? batch.groups.filter((g) => want.includes(g.key)) : batch.groups).flatMap((g) => g.items).filter((x) => x.theirs);
  const entries = indexEntries(idx);
  if (!entries.length) return { count: 0, text: 'в папке исходников нет прочитанных картинок' };
  const copies = readJson(SOURCE_FILES.copies, {});
  const matches = {};
  Object.assign(state, { phase: 'подбор', done: 0, total: items.length });
  let failed = 0;
  for (const x of items) {
    if (state.stop) break;
    state.text = `Подбираю исходник: ${state.done + 1} из ${items.length} — артикул ${x.nm}`;
    try {
      let v = copies[x.theirs] ? unpackVec(copies[x.theirs]) : null;
      if (!v) {
        const res = await dec.page.request.get(x.theirs, { headers: { referer: 'https://www.wildberries.ru/' }, timeout: 30_000 });
        if (!res.ok()) throw new Error(`фото ${res.status()}`);
        v = await net.embed((await dec.decode(await res.body(), net.size, 0)).rgb);
        copies[x.theirs] = packVec(v);
      }
      matches[x.sku] = { theirs: x.theirs, top: topSources(v, entries) };
    } catch (e) { failed++; log(`  ${x.nm}: фото копии не скачалось (${e.message})`); }
    state.done++;
  }
  writeJson(SOURCE_FILES.copies, copies);
  // На сервер — частями по 100 (06.12.2026: одним запросом сотни копий не влезали в предел запроса, и подбор терялся).
  const keys = Object.keys(matches);
  for (let i = 0; i < keys.length; i += 100) await call('/api/ozon/wb-claims/sources', 'POST', { matches: Object.fromEntries(keys.slice(i, i + 100).map((k) => [k, matches[k]])) });
  const best = Object.values(matches).map((m) => m.top[0]?.score || 0);
  const good = best.filter((x) => x >= 60).length;
  return { count: keys.length, good, failed, items: items.length, best };
}

// Полный шаг: указатель + подбор. Ответ — { ok, text }.
// quick — при подготовке документов (04.12.2026, Марк ждал документы, а робот читал всю папку): если папку ещё ни разу
// не читали — не ждём, документы готовятся без исходников; иначе досматриваем новое не дольше 2 минут.
export async function runSources({ call, chromePath, profile, state = {}, log = () => {}, only = '', net: netIn = null, quick = false }) {
  const dir = profile?.sourcesDir || SOURCES_DEFAULT_DIR;
  if (!existsSync(dir)) return { ok: false, text: `Папка исходников не найдена: ${dir}. Запущен ли Google Диск? Путь можно поменять в «Данных для претензии».` };
  if (quick) {
    const old = readJson(SOURCE_FILES.index, {});
    if (old.dir !== dir || !Object.keys(old.files || {}).length) {
      return { ok: false, text: 'Исходники не подобраны: папку исходников ещё не читали. Нажмите «Подобрать исходники заново» в блоке «Исходники к копиям» (первый раз — долго), потом подготовьте документы ещё раз.' };
    }
  }
  const net = netIn || await getNet(log);
  const dec = await decoder(chromePath);
  try {
    const r = await indexSources({ dir, dec, net, state, log, until: quick ? Date.now() + 120_000 : 0 });
    if (state.stop) return { ok: false, text: 'Остановлено. Прочитанное сохранено — продолжу с этого места.' };
    const m = await matchSources({ call, dec, net, idx: r.idx, state, log, only });
    const skippedText = Object.entries(r.skipped).map(([k, n]) => `${k} — ${n}`).join(', ');
    // Итог — в файл: страница показывает его в «Исходниках к копиям», даже если окно открыли позже.
    const band = (lo, hi) => (m.best || []).filter((x) => x >= lo && x < hi).length;
    writeJson(SOURCE_FILES.last, {
      at: new Date().toISOString(), dir, files: r.total, indexed: indexEntries(r.idx).length, read: r.read, errors: r.errors, cut: r.cut,
      copies: m.items ?? 0, matched: m.count, good: m.good ?? 0, failed: m.failed ?? 0, note: m.text || '',
      bands: { '75+': band(75, 101), '60–74': band(60, 75), '40–59': band(40, 60), '<40': band(0, 40) }, skipped: r.skipped,
    });
    const text = [
      `Исходники: в папке ${r.total} картинок (новых прочитано ${r.read}${r.cut ? ` из ${r.fresh} — остальное позже, «Подобрать исходники заново»` : ''}${r.errors ? `, не прочитались ${r.errors}` : ''}).`,
      m.text ? `Подбор: ${m.text}.` : `Подбор: копий ${m.count}, с похожим исходником (от 60 %) — ${m.good}${m.failed ? `, фото копии не скачалось — ${m.failed}` : ''}.`,
      !m.text && m.count && !m.good ? `Ни одной копии не нашлось исходника от 60 % (лучшие: ${[...(m.best || [])].sort((a, b) => b - a).slice(0, 5).join(', ')} %). Откройте «Исходники к копиям» → «Другие варианты» у копии или «Другой файл…».` : '',
      skippedText ? `Не читаются (нужен экспорт в JPG/PNG): ${skippedText}.` : '',
    ].filter(Boolean).join('\n');
    return { ok: true, text };
  } finally { await dec.close(); }
}

// Файлы указателя, которые не прочитались (для подсказки на странице).
export function sourceErrors(limit = 50) {
  const idx = readJson(SOURCE_FILES.index, {});
  return Object.entries(idx.files || {}).filter(([, e]) => e.err).slice(0, limit).map(([rel, e]) => ({ rel, err: e.err }));
}

// Полный путь исходника: относительный — от папки исходников, или полный путь, который Марк указал сам.
export function sourceFull(rel, dir) {
  if (!rel) return '';
  if (path.isAbsolute(rel)) return rel;
  return path.join(dir || SOURCES_DEFAULT_DIR, rel);
}

// Итог последнего подбора (для страницы).
export const lastSources = () => readJson(SOURCE_FILES.last, null);
