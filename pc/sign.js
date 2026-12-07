// Робот подписи (06.12.2026, просьба Марка): этап 6 — факсимиле в проверенные документы жалоб ВБ.
//
// Файл подписи Марк указывает в окне приложения («Подпись (факсимиле)», хранится в config.json → signature).
// Картинку (PNG, JPG, WEBP, BMP) читает Chrome без окна, дальше src/common/facsimile.js: обрезает поля, белый фон
// делает прозрачным, вписывает подпись в место для подписи каждого документа и дописывает её в конец PDF.
// Подписываются только продавцы со статусом «Проверено» (этап 4) — после подписи статус «Подписано».
//
// Что в папке продавца после подписи:
//   претензия-подписана.pdf — была «претензия-для-подписи.pdf» (старое имя убирается: этот файл и есть она же, с подписью);
//   доказательства.pdf, права-исходники.pdf — пересохранены на месте, с подписью;
//   подпись.json — когда и какой подписью подписано, размеры файлов до подписи (отрезать до них — подписи не станет).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync, statSync, unlinkSync, mkdirSync, readdirSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { signPdf, prepareSignature, countSlots } from '../src/common/facsimile.js';
import { claimsRoot, SHARED } from './wb-claims.js';

// Какие документы подписывать: файл → куда сохранить подписанный (без out — на месте).
export const SIGN_DOCS = [
  { file: 'претензия-для-подписи.pdf', out: 'претензия-подписана.pdf' },
  { file: 'доказательства.pdf' },
  { file: 'права-исходники.pdf' },
];
export const SIGNED_CLAIM = 'претензия-подписана.pdf';
const IMG = /\.(png|jpe?g|webp|bmp|gif)$/i;

// Проверить путь к подписи (до сохранения в настройки): есть ли файл и картинка ли это.
export function checkSignaturePath(file) {
  const f = String(file || '').trim().replace(/^"(.*)"$/, '$1');
  if (!f) return { ok: false, file: '', error: 'Путь пустой' };
  if (!IMG.test(f)) return { ok: false, file: f, error: 'Нужна картинка: PNG (лучше с прозрачным фоном), JPG, WEBP или BMP' };
  if (!existsSync(f) || !statSync(f).isFile()) return { ok: false, file: f, error: 'Файл не найден' };
  if (statSync(f).size > 20e6) return { ok: false, file: f, error: 'Файл больше 20 МБ — сохраните подпись поменьше' };
  return { ok: true, file: f };
}

// Картинка подписи → точки RGBA (через Chrome без окна: он читает любой формат), не больше 1600 точек по длинной стороне.
const cache = new Map();
export async function loadSignature(file, chromePath) {
  const chk = checkSignaturePath(file);
  if (!chk.ok) throw new Error(`Подпись: ${chk.error}${chk.file ? ` (${chk.file})` : ''}`);
  const st = statSync(chk.file);
  const key = `${chk.file}|${st.size}|${st.mtimeMs}`;
  if (cache.has(key)) return cache.get(key);
  const bytes = readFileSync(chk.file);
  const mime = /png$/i.test(chk.file) ? 'image/png' : /webp$/i.test(chk.file) ? 'image/webp' : /bmp$/i.test(chk.file) ? 'image/bmp' : /gif$/i.test(chk.file) ? 'image/gif' : 'image/jpeg';
  const browser = await chromium.launch({ headless: true, ...(chromePath && existsSync(chromePath) ? { executablePath: chromePath } : {}) });
  let raw;
  try {
    const page = await browser.newPage();
    raw = await page.evaluate(async ({ b64, mime: m }) => {
      const img = new Image();
      img.src = `data:${m};base64,${b64}`;
      await img.decode();
      const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * k)); const h = Math.max(1, Math.round(img.naturalHeight * k));
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      const d = ctx.getImageData(0, 0, w, h).data;
      let s = ''; for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode.apply(null, d.subarray(i, i + 0x8000));
      return { w, h, b64: btoa(s) };
    }, { b64: bytes.toString('base64'), mime });
  } catch (e) {
    throw new Error(`Подпись: картинка не открылась (${e.message.split('\n')[0]})`);
  } finally { await browser.close().catch(() => {}); }
  const sig = prepareSignature({ w: raw.w, h: raw.h, rgba: Buffer.from(raw.b64, 'base64') });
  sig.file = chk.file;
  sig.sha256 = createHash('sha256').update(bytes).digest('hex');
  cache.clear(); cache.set(key, sig);
  return sig;
}

// Записать файл «целиком или никак»: сначала рядом во временный, потом переименовать.
function writeAtomic(file, buf) {
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, buf);
  renameSync(tmp, file);
}

// Подписать документы одной папки продавца. Возвращает { signed: [...имена], already: [...], old: [...], errors: [...] }.
// old — документы без места для подписи (сделаны версией до 06.12.2026): их надо подготовить заново.
export function signFolder(dir, sig) {
  const res = { signed: [], already: [], old: [], errors: [] };
  const metaFile = path.join(dir, 'подпись.json');
  let meta = {};
  try { meta = JSON.parse(readFileSync(metaFile, 'utf8')); } catch { /* ещё не подписывали */ }
  meta.files = meta.files || {};
  for (const d of SIGN_DOCS) {
    const src = path.join(dir, d.file);
    const out = path.join(dir, d.out || d.file);
    if (!existsSync(src)) {
      if (d.out && existsSync(out)) res.already.push(d.out);
      continue;
    }
    try {
      const buf = readFileSync(src);
      const r = signPdf(buf, sig);
      if (!r.buf) { (meta.files[d.out || d.file] ? res.already : res.old).push(d.file); continue; }
      writeAtomic(out, r.buf);
      if (out !== src) unlinkSync(src);
      meta.files[d.out || d.file] = { from: d.file, unsignedBytes: buf.length, slots: r.slots };
      res.signed.push(d.out || d.file);
    } catch (e) { res.errors.push(`${d.file}: ${e.message}`); }
  }
  if (res.signed.length) {
    meta.signedAt = new Date().toISOString();
    meta.signature = { file: path.basename(sig.file || ''), sha256: sig.sha256 || '' };
    writeFileSync(metaFile, JSON.stringify(meta, null, 2));
  }
  return res;
}

// «Готовые документы» (07.12.2026, просьба Марка): в папке продавца — подпапка только с тем, что уходит в ВБ:
// три подписанных документа + выписка ЕГРЮЛ/ЕГРИП (всё из общей папки «Полномочия»). Служебные файлы остаются снаружи.
// Папка собирается заново каждый раз: лишнего и старого в ней не остаётся. Документ с пустым местом для подписи не кладётся.
export const READY_DIR = 'Готовые документы';
export function readyFolder(dir, root) {
  const out = path.join(dir, READY_DIR);
  const res = { dir: out, files: [], missing: [] };
  const want = [
    { file: SIGNED_CLAIM, name: 'подписанная претензия', need: true },
    { file: 'доказательства.pdf', name: 'доказательства', need: true },
    { file: 'права-исходники.pdf', name: 'права-исходники', need: false },
  ];
  const take = [];
  for (const w of want) {
    const f = path.join(dir, w.file);
    if (!existsSync(f)) { if (w.need) res.missing.push(`${w.name}: файла нет`); continue; }
    if (countSlots(readFileSync(f))) { res.missing.push(`${w.name}: ещё не подписан`); continue; }
    take.push(f);
  }
  const auth = path.join(root, SHARED.authority);
  const authFiles = existsSync(auth) ? readdirSync(auth).filter((n) => !/^ПРОЧТИ/i.test(n) && !n.startsWith('~$') && !n.startsWith('.')).map((n) => path.join(auth, n)).filter((f) => statSync(f).isFile()) : [];
  if (!authFiles.length) res.missing.push(`выписка ЕГРЮЛ: папка «${SHARED.authority}» пустая`);
  take.push(...authFiles);
  mkdirSync(out, { recursive: true });
  const names = new Set(take.map((f) => path.basename(f)));
  for (const n of readdirSync(out)) { const f = path.join(out, n); if (!names.has(n) && statSync(f).isFile()) unlinkSync(f); }
  for (const f of take) { copyFileSync(f, path.join(out, path.basename(f))); res.files.push(path.basename(f)); }
  return res;
}

// Сколько мест для подписи осталось в документах папки (для подсказки на странице).
export function folderSlots(dir) {
  let n = 0;
  for (const d of SIGN_DOCS) { const f = path.join(dir, d.file); if (existsSync(f)) n += countSlots(readFileSync(f)); }
  return n;
}

// Этап 5 целиком: всем продавцам «Проверено» (или одному — only) поставить подпись и отметку «Подписано».
// call(path, method, body) — запрос к серверу «Антивора»; state — для хода на странице.
export async function signClaims({ call, chromePath, cfg, only = '', state = {}, log = console.log }) {
  if (!cfg.signature) return { ok: false, text: 'Не указан файл подписи: «Подпись (факсимиле)» в блоке жалоб ВБ окна приложения.' };
  const sig = await loadSignature(cfg.signature, chromePath);
  const { rows } = await call('/api/ozon/wb-claims');
  const list = rows.filter((r) => r.status === 'checked' && (!only || r.key === only));
  Object.assign(state, { total: list.length, done: 0 });
  if (!list.length) return { ok: false, text: only ? 'Этот продавец не ждёт подписи: сначала «Проверено» (этап 4).' : 'Подписывать нечего: нет продавцов со статусом «Проверено» (этап 4).' };
  const ok = []; const problems = [];
  for (const r of list) {
    if (state.stop) break;
    if (!r.folder || !existsSync(r.folder)) { problems.push(`«${r.name}»: нет папки с документами — «Подготовить документы» заново`); state.done++; continue; }
    const res = signFolder(r.folder, sig);
    state.done++;
    const claimOk = res.signed.includes(SIGNED_CLAIM) || res.already.includes(SIGNED_CLAIM);
    if (res.errors.length) problems.push(`«${r.name}»: ${res.errors.join('; ')}`);
    if (res.old.length && !claimOk) problems.push(`«${r.name}»: в документах нет места для подписи (сделаны старой версией) — «Подготовить документы» заново`);
    if (!claimOk) { log(`Подпись: «${r.name}» — претензия не подписана`); continue; }
    let ready = null;
    try { ready = readyFolder(r.folder, claimsRoot(cfg)); } catch (e) { problems.push(`«${r.name}»: папка «${READY_DIR}» не собрана — ${e.message}`); }
    if (ready?.missing.length) problems.push(`«${r.name}», «${READY_DIR}»: ${ready.missing.join('; ')}`);
    await call('/api/ozon/wb-claims/mark', 'POST', { key: r.key, action: 'signed', note: res.signed.join(', ') || 'уже было' });
    ok.push(r.name);
    log(`Подпись ${state.done}/${list.length}: «${r.name}» — ${res.signed.length ? `подписано: ${res.signed.join(', ')}` : 'уже было подписано'}`);
  }
  return { ok: ok.length > 0, text: `Подписано продавцов: ${ok.length} из ${list.length}.${problems.length ? `\n${problems.join('\n')}` : ''}` };
}
