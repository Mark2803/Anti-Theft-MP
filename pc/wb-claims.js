// Жалобы на продавцов Wildberries с компьютера Марка (04.12.2026).
//
// 1) prepare — «Подготовить документы»: для каждого продавца с подтверждёнными копиями — папка
//    Документы\Антивор\Жалобы ВБ\<дата>\<NN продавец (номер)>\ с файлами:
//      претензия-для-подписи.pdf — претензия по шаблону ВБ, адресована продавцу, место для подписи пустое;
//      претензия.doc — то же для правки в Word; доказательства.pdf — их фото рядом с нашими, ссылки, сходство;
//      артикулы.txt — по одному в строке; ПРОЧТИ.txt — что делать.
//    В папке дня — «ВСЕ претензии для печати.pdf» (все претензии подряд, напечатать и подписать пачкой).
//    Подпись (06.12.2026, просьба Марка): после «Проверено» робот подписи (pc/sign.js) ставит факсимиле в места для подписи.
// 2) fill — «Заполнить форму ВБ» у продавца: отдельное окно Chrome (свой профиль, вход в кабинет WB Partners —
//    один раз вручную), робот выбирает тип и суть жалобы, ставит «Я правообладатель», e-mail/телефон, вводит артикулы,
//    прикрепляет файлы и ОСТАНАВЛИВАЕТСЯ: галочку согласия и «Отправить» нажимает Марк. Если Марк отправил в этом
//    окне — робот сам ставит «Подано» (отсчёт 10 дней); иначе Марк нажимает «Подано» на странице.
// 3) send — этап 6 (06.12.2026): «Отправить подписанные в ВБ» — по очереди все продавцы «Подписано». Режим — настройка
//    в окне приложения (cfg.wbSend): «Пробный прогон» (по умолчанию) — заполнить, поставить галочку согласия, подсветить
//    «Отправить» и НЕ нажимать; «По-настоящему» — нажать «Отправить», дождаться подтверждения ВБ, отметить «Подано».
//    По-настоящему отправляется только полный пакет: если чего-то не хватает — продавец пропускается, очередь останавливается.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, readdirSync, statSync, readFileSync, copyFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { HOME } from './config.js';
import { GONE_RE } from './review.js';
import { zipStore } from '../src/common/zip.js';
import { runSources, thumbPath, sourceFull, SOURCE_FILES } from './sources.js';
import { baseName, teaFolders, teaFolderFor, teaElements, teaIcons, unpackVec } from '../src/common/sources.js';
import { iconsOnMakets } from './icons.js';
import {
  claimBody, evidenceBody, rightsBody, htmlPage, wordDoc, readmeText, folderName, profileGaps, docSlot, WB_FORM,
} from '../src/common/wb-claims.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Папка жалоб: «Документы\Антивор\Жалобы ВБ» (если «Документов» нет — рядом с настройками приложения).
export function claimsRoot(cfg = {}) {
  if (cfg.claimsDir) return cfg.claimsDir;
  const docs = path.join(os.homedir(), 'Documents');
  return existsSync(docs) ? path.join(docs, 'Антивор', 'Жалобы ВБ') : path.join(HOME, 'Жалобы ВБ');
}

// Папки с общими документами для всех жалоб — кладёт Марк один раз.
export const SHARED = {
  rights: 'Документы на права',   // договор с фотографом/дизайнером, акт с изображениями, исходники…
  authority: 'Полномочия',         // выписка ЕГРИП/ЕГРЮЛ или доверенность
};
const DOC_EXT = /\.(pdf|jpe?g|png)$/i;
const filesIn = (dir) => {
  try { return readdirSync(dir).filter((f) => DOC_EXT.test(f) && statSync(path.join(dir, f)).isFile()).map((f) => path.join(dir, f)); } catch { return []; }
};

function ensureShared(root) {
  const notes = {
    rights: 'Положите сюда документы, подтверждающие ваше право на фото и инфографику (PDF, JPG или PNG):\r\nдоговор с фотографом или дизайнером об отчуждении права / авторского заказа и акт с изображениями,\r\nлибо исходники снимков с метаданными. Одного свидетельства о депонировании ВБ недостаточно,\r\nпереписка в мессенджерах не принимается.\r\nРобот прикрепляет эти файлы ко всем жалобам. ВБ принимает до 4 видов документов —\r\nесли файлов много, объедините их в один PDF.',
    authority: 'Положите сюда выписку из ЕГРИП / ЕГРЮЛ (если подаёте сами) или доверенность (если подаёт представитель).\r\nРобот прикрепляет эти файлы ко всем жалобам.',
  };
  for (const [k, dir] of Object.entries(SHARED)) {
    const full = path.join(root, dir);
    mkdirSync(full, { recursive: true });
    const readme = path.join(full, 'ПРОЧТИ.txt');
    if (!existsSync(readme)) writeFileSync(readme, notes[k]);
  }
}

// Отдельный Chrome без окна — только чтобы сделать PDF из HTML (картинки он скачивает сам).
async function pdfBrowser(chromePath) {
  return chromium.launch({ headless: true, ...(chromePath && existsSync(chromePath) ? { executablePath: chromePath } : {}) });
}
async function toPdf(browser, html, file) {
  const page = await browser.newPage();
  try {
    await page.setContent(html, { waitUntil: 'load', timeout: 60_000 });
    await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
    await page.pdf({ path: file, format: 'A4', printBackground: true, preferCSSPageSize: true });
  } finally { await page.close().catch(() => {}); }
}

// Подготовить документы. call(path, method, body) — запрос к серверу «Антивора» (с ключом робота).
// only — ключ продавца: подготовить только его (проба на одном продавце).
export async function prepareClaims({ call, chromePath, cfg = {}, log = console.log, only = '', sources = {}, state = {} }) {
  // state — ход для страницы (07.12.2026, Марк: «не вижу прогресс»): phase, done, total, current.
  Object.assign(state, { phase: 'sources', done: 0, total: 0, current: '' });
  let batch = await call('/api/ozon/wb-claims/batch');
  // Сначала — исходники (04.12.2026): обновить указатель папки и подобрать файл к каждой копии.
  const srcNote = [];
  if (batch.groups.length && batch.profile?.sourcesDir !== '-') {
    try {
      const r = await runSources({ call, chromePath, profile: batch.profile, state: sources, log, only, quick: true });
      srcNote.push(r.text);
      batch = await call('/api/ozon/wb-claims/batch');
    } catch (e) { srcNote.push(`Исходники не подобраны: ${e.message}`); } finally { sources.phase = ''; }
  }
  const { profile, day, noSeller } = batch;
  const want = [].concat(only || []);
  const groups = want.length ? batch.groups.filter((g) => want.includes(g.key)) : batch.groups;
  if (want.length && !groups.length) return { ok: false, text: 'Этого продавца нет среди готовых к жалобе (нет подтверждённых копий).' };
  if (!groups.length) {
    return { ok: false, text: 'Нет продавцов для жалоб: в жалобы идут находки ВБ со статусом «Копия, жалобы нет» (после «Проверки глазами»).' };
  }
  const root = claimsRoot(cfg);
  ensureShared(root);
  const dayDir = path.join(root, day);
  mkdirSync(dayDir, { recursive: true });
  const gaps = profileGaps(profile);
  if (gaps.length) log(`Внимание: не заполнено — ${gaps.join(', ')}. В претензии на этих местах будут пустые линии (можно дописать ручкой).`);
  Object.assign(state, { phase: 'docs', done: 0, total: groups.length, current: '', docsAt: Date.now() });
  const browser = await pdfBrowser(chromePath);
  const all = [];
  const done = [];
  let withRights = 0;
  const noRights = [];
  try {
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      const dir = path.join(dayDir, folderName(i, g));
      mkdirSync(dir, { recursive: true });
      // Подготовка заново: старая подпись и «Готовые документы» больше не годятся (07.12.2026).
      for (const f of ['претензия-подписана.pdf', 'подпись.json']) rmSync(path.join(dir, f), { force: true });
      rmSync(path.join(dir, 'Готовые документы'), { recursive: true, force: true });
      state.current = g.name;
      log(`${i + 1}/${groups.length}: «${g.name}» — ${g.items.length} арт.`);
      try { await attachIcons(g, browser, batch.profile?.sourcesDir, log); } catch (e) { log(`Плашки из «Иконки» не проверены: ${String(e.message || e).split('\n')[0]}`); }
      attachSources(g, dir, batch.profile?.sourcesDir);
      const claim = claimBody(g, profile, day);
      all.push(claim);
      await toPdf(browser, htmlPage(`Претензия — ${g.name}`, claim), path.join(dir, 'претензия-для-подписи.pdf'));
      writeFileSync(path.join(dir, 'претензия.doc'), wordDoc(`Претензия — ${g.name}`, claim));
      await toPdf(browser, htmlPage(`Доказательства — ${g.name}`, evidenceBody(g, profile, day)), path.join(dir, 'доказательства.pdf'));
      // Подтверждение права по исходникам — если к копиям подобраны исходные файлы.
      const rights = rightsBody(g, profile, day);
      if (rights) { await toPdf(browser, htmlPage(`Права — исходники — ${g.name}`, rights), path.join(dir, 'права-исходники.pdf')); withRights++; } else noRights.push(g.name);
      writeFileSync(path.join(dir, 'артикулы.txt'), g.items.map((x) => x.nm).join('\r\n'));
      writeFileSync(path.join(dir, 'ПРОЧТИ.txt'), readmeText(g, profile, day));
      await call('/api/ozon/wb-claims/mark', 'POST', { key: g.key, action: 'prepared', id: g.id, name: g.name, nms: g.items.map((x) => x.nm), folder: dir });
      done.push(g.name);
      state.done = done.length;
    }
    if (!want.length) await toPdf(browser, htmlPage('Все претензии для печати', all.join('')), path.join(dayDir, 'ВСЕ претензии для печати.pdf'));
  } finally { await browser.close().catch(() => {}); }
  const warn = [];
  if (noSeller?.length) warn.push(`Без продавца (не вошли): ${noSeller.join(' ')}`);
  if (noRights.length) warn.push(`«права-исходники.pdf» не сделан у: ${noRights.slice(0, 8).join(', ')}${noRights.length > 8 ? ' …' : ''} — к их копиям не подобран исходник (от 60 %). «Исходники к копиям» → «Подобрать исходники заново» или «Другой файл…».`);
  if (!filesIn(path.join(root, SHARED.rights)).length) warn.push(`Папка «${SHARED.rights}» пустая — положите туда договор/акт на фото.`);
  if (!filesIn(path.join(root, SHARED.authority)).length) warn.push(`Папка «${SHARED.authority}» пустая — положите выписку ЕГРИП.`);
  return { ok: true, dir: dayDir, count: done.length, text: `Готово: ${done.length} продавцов${withRights ? `, «права-исходники.pdf» — у ${withRights}` : ', исходников к копиям пока нет — «права-исходники.pdf» не сделан'}. Папка: ${dayDir}${srcNote.length ? `\n${srcNote.join('\n')}` : ''}${warn.length ? `\n${warn.join('\n')}` : ''}` };
}

// Подобранные исходники продавца: копия файла в папку «исходники» (для PSD — ещё превью JPG) и миниатюра для «Доказательств».
const COPY_MAX = 60e6;
// Картинка файла из папки исходников для PDF: миниатюра указателя (600 точек), без неё — сам JPG/PNG до 8 МБ.
const imgCache = new Map();
function sourceImg(rel, srcDir) {
  if (imgCache.has(rel)) return imgCache.get(rel);
  const thumb = thumbPath(rel);
  const full = sourceFull(rel, srcDir);
  let v = '';
  try {
    if (existsSync(thumb)) v = `data:image/jpeg;base64,${readFileSync(thumb).toString('base64')}`;
    else if (/\.(jpe?g|png)$/i.test(full) && existsSync(full) && statSync(full).size < 8e6) v = `data:image/${/png$/i.test(full) ? 'png' : 'jpeg'};base64,${readFileSync(full).toString('base64')}`;
  } catch { /* недоступен */ }
  imgCache.set(rel, v);
  return v;
}
const readJsonFile = (f, d) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
// Элементы дизайна из папки «Исходники» товара (06.12.2026, Марк): папка товара — та, где лежит подобранный готовый макет,
// иначе — по названию карточки. Самые похожие на фото продавца элементы — первыми (по отпечаткам нейросети), до 9 штук.
function attachTea(g, srcDir) {
  const idx = readJsonFile(SOURCE_FILES.index, {});
  const files = idx.files || {};
  const folders = teaFolders(Object.keys(files));
  if (!folders.length) return;
  const copies = readJsonFile(SOURCE_FILES.copies, {});
  for (const x of g.items) {
    const folder = teaFolderFor(folders, { sourceRel: x.source?.rel || '', titles: [x.title, x.mineLabel, x.originalTitle].filter(Boolean) });
    if (!folder) continue;
    const vec = x.theirs && copies[x.theirs] ? unpackVec(copies[x.theirs]) : null;
    const rel = x.source?.rel || '';
    const maket = rel ? { rel, mtime: Number(x.source.mtime) || files[rel]?.mtime || 0, date: files[rel]?.date || '' } : null;
    const elements = teaElements(files, folder, { vec, maket }).map((e) => ({ ...e, img: sourceImg(e.rel, srcDir) })).filter((e) => e.img);
    if (elements.length) x.tea = { name: folder.name, how: folder.how, elements };
  }
}
// Плашки из папки «Иконки», которые стоят на подобранном готовом макете (поиск — pc/icons.js), старше макета.
async function attachIcons(g, browser, srcDir, log) {
  const makets = new Map();
  for (const x of g.items) {
    const rel = x.source?.rel;
    if (!rel || makets.has(rel)) continue;
    const full = sourceFull(rel, srcDir);
    try { makets.set(rel, { rel, full, mtime: Math.round(statSync(full).mtimeMs) }); } catch { /* макета нет на диске */ }
  }
  const found = await iconsOnMakets(browser, [...makets.values()], srcDir, log);
  for (const x of g.items) {
    const m = makets.get(x.source?.rel);
    const list = m ? teaIcons(found.get(m.rel), { mtime: m.mtime }) : [];
    // Сам PNG (с прозрачностью — на сером фоне видны и светлые, и тёмные плашки); миниатюра указателя — на белом.
    const icons = list.map((f) => {
      const full = sourceFull(f.rel, srcDir);
      let img = '';
      try { if (statSync(full).size < 3e6) img = `data:image/${/webp$/i.test(full) ? 'webp' : 'png'};base64,${readFileSync(full).toString('base64')}`; } catch { /* недоступен */ }
      return { rel: f.rel, date: new Date(f.mtime).toISOString(), img };
    }).filter((f) => f.img);
    if (icons.length) x.icons = icons;
  }
}
function attachSources(g, dir, srcDir) {
  const used = new Set();
  try { attachTea(g, srcDir); } catch { /* без элементов — «права-исходники» по готовым макетам */ }
  for (const x of g.items) {
    if (!x.source?.rel) continue;
    const full = sourceFull(x.source.rel, srcDir);
    const thumb = thumbPath(x.source.rel);
    x.source.img = sourceImg(x.source.rel, srcDir);
    // Дата последнего изменения файла (06.12.2026: SHA-256 и размер убраны — Марк: «для ВБ это ничего не значит»).
    try { x.source.modified = new Date(statSync(full).mtimeMs).toISOString(); } catch { /* файла нет — останутся имя и дата из указателя */ }
    if (used.has(full)) continue;
    used.add(full);
    const out = path.join(dir, 'исходники');
    try {
      mkdirSync(out, { recursive: true });
      const name = baseName(x.source.rel);
      if (existsSync(full) && statSync(full).size <= COPY_MAX) copyFileSync(full, path.join(out, name));
      if (/\.ps[db]$/i.test(name) && existsSync(thumb)) copyFileSync(thumb, path.join(out, `${name.replace(/\.\w+$/, '')} (превью).jpg`));
    } catch { /* файл недоступен — в «Доказательствах» останется миниатюра */ }
  }
}

// Подписанный скан в папке продавца: файл со словом «подпис» в имени (кроме нашего «претензия-для-подписи.pdf»).
export function signedScan(dir) {
  return filesIn(dir).find((f) => /подпис/i.test(path.basename(f)) && !/для-подписи/i.test(path.basename(f))) || '';
}

// Открыть папку жалоб (04.12.2026, Марк: «не вижу кнопку»): сначала создать её и папки «Документы на права» и «Полномочия».
export function openClaimsFolder(cfg = {}) {
  const root = claimsRoot(cfg);
  mkdirSync(root, { recursive: true });
  ensureShared(root);
  return openFolder(root);
}

// Открыть папку в Проводнике.
export function openFolder(dir) {
  if (!dir || !existsSync(dir)) return false;
  if (process.platform === 'win32') spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), [dir], { stdio: 'ignore', detached: true }).unref();
  return true;
}


// Обычное окно Chrome со своим профилем и подключение к нему (как у «Проверки глазами»).
export async function openChrome(chromePath, profileDir, { maximized = false } = {}) {
  if (!chromePath) throw new Error('Не найден Chrome — переустановите приложение');
  const port = 9700 + Math.floor(Math.random() * 190);
  const proc = spawn(chromePath, [`--user-data-dir=${profileDir}`, `--remote-debugging-port=${port}`, '--no-first-run', '--no-default-browser-check', '--lang=ru-RU',
    ...(maximized ? ['--start-maximized'] : []),
    ...(process.env.CHROME_EXTRA_ARGS ? process.env.CHROME_EXTRA_ARGS.split(' ') : []), 'about:blank'], { stdio: 'ignore' });
  let browser = null;
  for (let i = 0; i < 40 && !browser; i++) {
    await sleep(500);
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 5000 }); } catch { /* ещё запускается */ }
  }
  if (!browser) throw new Error('Не удалось открыть окно Chrome');
  const ctx = browser.contexts()[0];
  const page = ctx.pages()[0] || await ctx.newPage();
  return { browser, page, proc };
}
async function closeChrome({ browser, proc }) {
  await browser?.close().catch(() => {});
  if (proc?.pid) {
    if (process.platform === 'win32') spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
    else try { process.kill(proc.pid); } catch { /* уже закрыт */ }
  }
}

// Архив для просмотра (04.12.2026, просьба Марка «скачать архивом — всё или одного продавца»):
// папки продавцов из журнала (rows — записи с folder) + общий «ВСЕ претензии для печати.pdf» их дней.
export function claimsZip(rows) {
  const files = []; const days = new Set();
  for (const r of rows) {
    if (!r.folder || !existsSync(r.folder)) continue;
    const top = path.basename(r.folder);
    for (const f of readdirSync(r.folder)) {
      const full = path.join(r.folder, f);
      const st = statSync(full);
      if (st.isFile()) files.push({ name: `${top}/${f}`, data: readFileSync(full) });
      else if (st.isDirectory()) {
        for (const ff of readdirSync(full)) {
          const sub = path.join(full, ff);
          if (statSync(sub).isFile()) files.push({ name: `${top}/${f}/${ff}`, data: readFileSync(sub) });
        }
      }
    }
    days.add(path.dirname(r.folder));
  }
  if (rows.length > 1) {
    for (const d of days) {
      const all = path.join(d, 'ВСЕ претензии для печати.pdf');
      if (existsSync(all)) files.push({ name: `ВСЕ претензии для печати ${path.basename(d)}.pdf`, data: readFileSync(all) });
    }
  }
  return files.length ? zipStore(files) : null;
}

// Сценарий «перепроверить уже найденное» (без нового поиска): робот по очереди открывает карточки ВБ
// (жалоба подана / подтверждённые) в окне Chrome робота ВБ и отмечает на сервере: карточки нет → «Удалена».
// Официального API ВБ, где видно чужие карточки или статус обращения правообладателя, нет (проверено 04.12.2026),
// поэтому — через браузер, как «Проверка глазами».
export async function recheckKnown({ call, chromePath, profileDir, state, log = console.log, only = '' }) {
  const { items } = await call(`/api/ozon/wb-claims/recheck-list${only ? `?only=${only}` : ''}`);
  Object.assign(state, { total: items.length, done: 0, gone: 0, alive: 0, errors: 0 });
  if (!items.length) return 'Перепроверять нечего: нет находок ВБ с поданной жалобой или подтверждённых.';
  const chrome = await openChrome(chromePath, profileDir);
  try {
    for (const it of items) {
      if (state.stop) break;
      let check;
      try {
        await chrome.page.goto(it.url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
        let verdict = 'wait';
        for (let i = 0; i < 16 && verdict === 'wait'; i++) {
          await sleep(700);
          const r = await chrome.page.evaluate(() => ({ text: (document.body?.innerText || '').slice(0, 3000), title: Boolean(document.querySelector('h1, [class*="product-page__title"], [class*="productTitle"]')) })).catch(() => ({ text: '', title: false }));
          verdict = GONE_RE.test(r.text) ? 'gone' : r.title ? 'card' : 'wait';
        }
        if (verdict === 'wait') check = { error: 'страница не открылась' };
        else check = { exists: verdict === 'card' };
      } catch (e) { check = { error: e.message.split('\n')[0] }; }
      await call('/api/agent/ozon/recheck', 'POST', { sku: it.sku, check }).catch(() => {});
      state.done++;
      if (check.error) state.errors++; else if (check.exists) state.alive++; else state.gone++;
      log(`Перепроверка ВБ ${state.done}/${items.length}: ${it.nm} — ${check.error ? `ошибка (${check.error})` : check.exists ? 'карточка на месте' : 'карточки нет'}`);
      await sleep(3000 + Math.random() * 3000);
    }
  } finally { await closeChrome(chrome); }
  return `Перепроверено ${state.done} из ${items.length}: карточки нет — ${state.gone}, на месте — ${state.alive}${state.errors ? `, не открылись — ${state.errors}` : ''}.`;
}

// --- Заполнение формы ВБ ---

// Совпадает ли магазин, который ВБ показал в форме, с продавцом жалобы (без регистра, кавычек, «ё»).
export function sellerMatches(shown, name) {
  const norm = (x) => String(x || '').toLowerCase().replace(/ё/g, 'е').replace(/[«»"'`]/g, '').replace(/\s+/g, ' ').trim();
  const n = norm(name);
  return Boolean(n) && norm(shown).includes(n);
}

// Сверка продавца на шаге «Продавец и товары» (06.12.2026, скрин Марка): ВБ показывает не название магазина,
// а юрлицо, ИНН и группу бренда («Бренд отсутствует»), под ними — принятые артикулы. Продавца ВБ подвязывает сам.
// Годится, если: совпало название магазина, ИЛИ в блоке ровно один продавец (одно «ИНН») и все наши артикулы приняты.
export function sellerCheck(shown, name, nms = []) {
  const t = String(shown || '');
  const m = t.match(/^(.*?)\s*ИНН\s*:?\s*([0-9A-ZА-Я]{6,20})/i);
  const legal = m ? m[1].trim() : '';
  const inn = m ? m[2] : '';
  const sellers = (t.match(/ИНН\s*:?/gi) || []).length;
  const missing = nms.filter((nm) => !t.includes(nm));
  const err = /не найден|не существует|другого продавца|ошибк/i.test(t);
  if (sellerMatches(t, name)) return { ok: true, legal, inn, why: 'название магазина совпало' };
  if (err) return { ok: false, legal, inn, why: 'ВБ показал ошибку у артикулов' };
  if (sellers !== 1) return { ok: false, legal, inn, why: sellers ? `в форме ${sellers} продавца` : 'ВБ не показал продавца' };
  if (missing.length) return { ok: false, legal, inn, why: `ВБ не принял артикулы: ${missing.join(', ')}` };
  return { ok: true, legal, inn, why: 'один продавец, все артикулы приняты' };
}

// Полоса поверх формы ВБ (в странице).
function banner({ text, color }) {
  let el = document.getElementById('antivor-claim');
  if (!el) { el = document.createElement('div'); el.id = 'antivor-claim'; document.documentElement.appendChild(el); }
  el.style.cssText = `position:fixed;left:0;right:0;bottom:0;z-index:2147483647;background:${color};color:#fff;font:600 16px/1.45 system-ui,sans-serif;padding:14px 20px;box-shadow:0 -4px 18px rgba(0,0,0,.35);white-space:pre-line;pointer-events:none`;
  el.textContent = text;
}

export class ClaimFiller {
  constructor({ chromePath, profileDir, call, log = console.log }) {
    Object.assign(this, { chromePath, profileDir, call, log });
    this.formUrl = WB_FORM.url; // адрес формы (для проверки на макете — другой)
    this.state = { running: false, key: '', step: '', error: '', done: [], login: '' };
    // Робот работает на виду (06.12.2026, Марк: «хочу видеть, что и как он нажимает»): перед каждым действием —
    // рамка вокруг поля или кнопки и строка внизу окна, пауза pace мс.
    this.pace = Number(process.env.ANTIVOR_WB_PACE ?? 1200);
  }

  status() { return { ...this.state, queue: this.queue ? { ...this.queue } : null }; }

  async ensureBrowser() {
    if (this.page && !this.page.isClosed()) return;
    ({ browser: this.browser, page: this.page, proc: this.proc } = await openChrome(this.chromePath, this.profileDir, { maximized: true }));
    const ctx = this.browser.contexts()[0];
    // Марк нажал «Отправить» в этом окне — запомним (сами мы эту кнопку не нажимаем никогда).
    await this.page.exposeBinding('antivorSent', () => { this.sentAt = Date.now(); }).catch(() => {});
    await ctx.addInitScript(() => {
      document.addEventListener('click', (e) => {
        const b = e.target?.closest?.('button');
        if (b && /отправить/i.test(b.innerText || '') && e.isTrusted) window.antivorSent?.();
      }, true);
    });
    this.browser.on('disconnected', () => { this.browser = null; this.page = null; });
  }

  step(t) { this.state.step = t; this.log(`Форма ВБ: ${t}`); }

  // Показать, что робот сейчас сделает: рамка вокруг элемента (locator) и строка внизу окна, потом пауза.
  async show(text, locator = null) {
    if (text) await this.say(`АНТИВОР: ${text}`);
    if (locator) {
      await locator.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
      await locator.evaluate((el) => {
        document.querySelectorAll('[data-antivor-mark]').forEach((x) => { x.style.outline = ''; x.removeAttribute('data-antivor-mark'); });
        el.setAttribute('data-antivor-mark', '1'); el.style.outline = '4px solid #f2b705'; el.style.outlineOffset = '2px';
      }).catch(() => {});
    }
    await sleep(this.pace);
  }

  // Страница входа ВБ (seller-auth…) или форма? Ждём, пока Марк войдёт в кабинет в этом окне (до 15 минут).
  async waitLogin() {
    const atLogin = () => /seller-auth|passport|\/login|auth\./i.test(this.page.url());
    if (!atLogin()) return;
    this.state.login = 'wait';
    this.step('ждёт, пока вы войдёте в кабинет WB Partners в окне робота');
    await this.say('АНТИВОР ЖДЁТ ВХОДА: войдите в кабинет WB Partners в этом окне — номер телефона и код из СМС.\nОдин раз: окно запомнит вход. После входа робот продолжит сам.', '#7a3fd1');
    const end = Date.now() + 15 * 60_000;
    while (Date.now() < end) {
      if (!this.page || this.page.isClosed()) throw new Error('окно робота закрыто');
      await sleep(1500);
      if (!atLogin()) { this.state.login = 'ok'; return; }
    }
    this.state.login = '';
    throw new Error('вход в кабинет не выполнен за 15 минут');
  }

  // «Войти в кабинет ВБ» (один раз): открыть окно робота на кабинете, дождаться входа, ничего не заполнять.
  async login() {
    if (this.state.running) throw new Error('Робот уже заполняет форму');
    Object.assign(this.state, { running: true, error: '', key: '' });
    try {
      await this.ensureBrowser();
      await this.page.bringToFront().catch(() => {});
      this.step('открываю кабинет WB Partners');
      await this.page.goto(this.formUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await sleep(2500);
      await this.waitLogin();
      this.state.login = 'ok';
      this.step('вход в кабинет выполнен — окно робота его запомнило');
      await this.say('АНТИВОР: вход выполнен, окно робота его запомнило. Можно запускать «Пробный прогон» — робот будет работать в этом окне у вас на глазах.', '#1b6b3a');
    } catch (e) { this.state.error = e.message; this.step(`вход: ${e.message}`); } finally { this.state.running = false; }
    return this.status();
  }
  async say(text, color = '#5b2a86') { await this.page.evaluate(banner, { text, color }).catch(() => {}); }

  // Галочка согласия на последнем шаге (только для этапа 6: пробный прогон и «по-настоящему»).
  async tickConsent() {
    return this.page.evaluate(() => {
      const boxes = [...document.querySelectorAll('input[type=checkbox]')];
      const near = (el) => { let p = el; for (let i = 0; i < 6 && p; i++) { const t = (p.innerText || '').trim(); if (t) return t; p = p.parentElement; } return ''; };
      const box = boxes.find((b) => /соглас|подтвержда|ознакомлен|достоверн/i.test(near(b)));
      if (!box) return false;
      if (!box.checked) box.click();
      return box.checked;
    }).catch(() => false);
  }

  // Кнопка «Отправить» внизу формы: только найти (и подсветить), нажимает её submitForm в режиме «по-настоящему».
  submitButton() {
    return this.page.locator('button', { hasText: /^\s*Отправить\s*$/i }).filter({ visible: true }).last();
  }

  async submitForm(entry) {
    const b = this.submitButton();
    if (!(await b.count())) throw new Error('кнопка «Отправить» не найдена');
    if (await b.isDisabled().catch(() => false)) throw new Error('кнопка «Отправить» неактивна — форма заполнена не полностью');
    const before = this.page.url();
    await this.show(`нажимаю «Отправить» — продавец «${entry.name}»`, b);
    await sleep(1500);
    await b.click({ timeout: 10_000 });
    const end = Date.now() + 60_000;
    while (Date.now() < end) {
      await sleep(1500);
      const t = await this.page.evaluate(() => document.body?.innerText || '').catch(() => '');
      if (/Обращение (успешно )?(отправлено|создано)|успешно отправлен/i.test(t) || (this.page.url() !== before && !this.page.url().includes('new-appeal'))) {
        const ticket = (t.match(/(?:обращени[ея]|номер)[^\d]{0,20}(\d{4,})/i) || [])[1] || '';
        await this.call('/api/ozon/wb-claims/mark', 'POST', { key: entry.key, action: 'filed', ...(ticket ? { ticket } : {}) });
        return ticket;
      }
      if (/ошибк|не удалось|заполните обязательн/i.test(t.slice(-2000)) && Date.now() > end - 50_000) throw new Error('ВБ показал ошибку после «Отправить» — посмотрите окно формы');
    }
    throw new Error('ВБ не подтвердил отправку за минуту — проверьте «Исходящие» в кабинете');
  }

  // Этап 6: по очереди все продавцы entries. mode — 'dry' (пробный прогон) или 'live' (по-настоящему).
  async sendQueue({ entries, profile, root, mode }) {
    if (this.state.running || this.queue?.running) throw new Error('Робот уже заполняет форму');
    const q = this.queue = { running: true, mode, total: entries.length, done: 0, sent: 0, dry: 0, failed: [], stop: false, text: '' };
    try {
      for (const entry of entries) {
        if (q.stop) { q.text = 'Остановлено.'; break; }
        q.text = `${q.done + 1}/${q.total}: «${entry.name}»`;
        const r = await this.fill({ entry, profile, root, mode });
        q.done++;
        if (r.error) {
          q.failed.push(`«${entry.name}»: ${r.error}`);
          if (mode === 'live') { q.text = `Остановлено на «${entry.name}»: ${r.error}`; break; }
        } else if (mode === 'live') q.sent++; else q.dry++;
        if (mode === 'dry' && q.done < q.total) await sleep(15_000); // время посмотреть заполненную форму
        else await sleep(3000 + Math.random() * 3000);
      }
      if (!q.stop && !/^Остановлено/.test(q.text)) {
        q.text = mode === 'live'
          ? `Отправлено в ВБ: ${q.sent} из ${q.total}.${q.failed.length ? ` Не отправлено: ${q.failed.join('; ')}` : ''}`
          : `Пробный прогон: форма заполнена у ${q.dry} из ${q.total}, ничего не отправлено.${q.failed.length ? ` Не получилось: ${q.failed.join('; ')}` : ''}`;
      }
    } finally { q.running = false; }
    return { ...q };
  }

  // Нажать кнопку по тексту. Кнопки отправки — запрещены.
  async clickButton(text) {
    if (WB_FORM.forbidden.test(text)) throw new Error('Робот не нажимает кнопки отправки');
    const b = this.page.locator('button', { hasText: text }).filter({ hasNotText: WB_FORM.forbidden }).filter({ visible: true }).first();
    await this.show(`нажимаю «${text}»`, b);
    await b.click({ timeout: 10_000 });
  }

  // Выпадающий список ВБ: открыть поле под подписью label и выбрать пункт, начинающийся с option.
  async choose(label, option) {
    const field = this.page.locator(`xpath=//*[normalize-space(text())="${label}"]/following::*[contains(normalize-space(.),"Выберите вариант") or @role="combobox"][1]`).first();
    await this.show(`«${label}» — открываю список`, field);
    await field.click({ timeout: 10_000 }).catch(() => {});
    await sleep(600);
    await this.page.evaluate((opt) => {
      const p = [...document.querySelectorAll('p,span,div')].find((e) => e.children.length === 0 && (e.textContent || '').trim().startsWith(opt));
      if (p) { document.querySelectorAll('[data-antivor-mark]').forEach((x) => { x.style.outline = ''; x.removeAttribute('data-antivor-mark'); }); p.setAttribute('data-antivor-mark', '1'); p.style.outline = '4px solid #f2b705'; p.scrollIntoView({ block: 'center' }); }
    }, option).catch(() => {});
    await this.show(`«${label}» → выбираю «${option}…»`);
    const ok = await this.page.evaluate((opt) => {
      const p = [...document.querySelectorAll('p,span,div')].find((e) => e.children.length === 0 && (e.textContent || '').trim().startsWith(opt));
      let el = p;
      for (let i = 0; i < 10 && el; i++) { const inp = el.querySelector?.('input[type=radio],input[type=checkbox]'); if (inp) { inp.click(); return true; } el = el.parentElement; }
      if (p) { p.click(); return true; }
      return false;
    }, option);
    await sleep(500);
    return ok;
  }

  async radio(text) {
    await this.page.evaluate((t) => {
      const lab = [...document.querySelectorAll('*')].find((e) => e.children.length === 0 && (e.textContent || '').trim() === t);
      if (lab) { document.querySelectorAll('[data-antivor-mark]').forEach((x) => { x.style.outline = ''; x.removeAttribute('data-antivor-mark'); }); lab.setAttribute('data-antivor-mark', '1'); lab.style.outline = '4px solid #f2b705'; lab.scrollIntoView({ block: 'center' }); }
    }, text).catch(() => {});
    await this.show(`отмечаю «${text}»`);
    return this.page.evaluate((t) => {
      const lab = [...document.querySelectorAll('*')].find((e) => e.children.length === 0 && (e.textContent || '').trim() === t);
      let el = lab;
      for (let i = 0; i < 8 && el; i++) { const inp = el.querySelector?.('input[type=radio]'); if (inp) { if (!inp.checked) inp.click(); return true; } el = el.parentElement; }
      return false;
    }, text);
  }

  // Поле ввода под подписью: заполнить, только если пустое (ВБ подставляет данные кабинета).
  async fillIfEmpty(label, value) {
    if (!value) return false;
    const inp = this.page.locator(`xpath=//*[normalize-space(text())="${label}"]/following::input[1]`).first();
    if (!(await inp.count())) return false;
    if (String(await inp.inputValue().catch(() => '')).trim()) return true;
    await this.show(`вписываю «${label}»`, inp);
    await inp.fill(value);
    return true;
  }

  async waitText(re, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (!this.page || this.page.isClosed()) throw new Error('окно формы закрыто');
      const t = await this.page.evaluate(() => document.body?.innerText || '').catch(() => '');
      if (re.test(t)) return t;
      await sleep(1000);
    }
    return '';
  }

  // Заполнить обращение по продавцу. entry — запись журнала (folder, nms), profile — данные правообладателя, root — папка жалоб.
  // mode: 'manual' — остановиться для Марка (как раньше); 'dry' / 'live' — этап 6 (см. sendQueue).
  async fill({ entry, profile, root, mode = 'manual' }) {
    if (this.state.running) throw new Error('Робот уже заполняет форму');
    Object.assign(this.state, { running: true, key: entry.key, step: '', error: '', done: [] });
    this.sentAt = 0;
    try {
      const nms = (entry.nms || []).filter((x) => /^\d{5,12}$/.test(x));
      if (!nms.length) throw new Error('У продавца нет артикулов');
      if (!profile.email) throw new Error('Не указан e-mail в «Данных для претензии» — в форме ВБ он обязателен');
      if (mode !== 'manual' && !(entry.status === 'signed' || (entry.status === 'filled' && entry.signedAt))) throw new Error('отправляются только подписанные документы (этап 6 — сначала «Подписать»)');
      const files = {
        claim: entry.folder ? signedScan(entry.folder) : '',
        evidence: entry.folder && existsSync(path.join(entry.folder, 'доказательства.pdf')) ? path.join(entry.folder, 'доказательства.pdf') : '',
        // Документы на права + исходники этого продавца (JPG/PNG/PDF из папки «исходники», до 10 МБ).
        rights: [...filesIn(path.join(root, SHARED.rights)), ...(entry.folder && existsSync(path.join(entry.folder, 'права-исходники.pdf')) ? [path.join(entry.folder, 'права-исходники.pdf')] : []), ...(entry.folder ? filesIn(path.join(entry.folder, 'исходники')).filter((f) => statSync(f).size <= 10e6) : [])],
        authority: filesIn(path.join(root, SHARED.authority)),
      };
      await this.ensureBrowser();
      await this.page.bringToFront().catch(() => {});
      this.step('открываю форму обращения');
      await this.page.goto(this.formUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await sleep(2500);
      await this.waitLogin();
      await this.say(`АНТИВОР: заполняю обращение — продавец «${entry.name}», артикулов ${nms.length}. Смотрите, что робот делает.`);
      let text = await this.waitText(/Жалоба на нарушение/, 60_000);
      if (!text) {
        // После входа ВБ мог открыть главную — вернёмся на форму.
        await this.page.goto(this.formUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
        text = await this.waitText(/Жалоба на нарушение/, 60_000);
        if (!text) throw new Error('Форма не открылась (нет входа в кабинет WB Partners?)');
      }
      const miss = [];
      this.step('тип и суть жалобы');
      if (!(await this.choose('Жалоба на нарушение', WB_FORM.type))) miss.push('«Жалоба на нарушение» → «Авторских прав»');
      await this.waitText(/Суть жалобы/, 10_000);
      if (!(await this.choose('Суть жалобы', WB_FORM.essence))) miss.push('«Суть жалобы» → «Незаконно используются объекты авторского права…»');
      await this.waitText(/Контактная информация|Данные правообладателя/, 10_000);
      this.step('данные правообладателя и контакты');
      if (!(await this.radio(WB_FORM.holder))) miss.push('«Я правообладатель»');
      await this.fillIfEmpty('Название компании (правообладателя)', profile.holder);
      await this.fillIfEmpty('ФИО обращающегося', profile.signer);
      if (!(await this.fillIfEmpty('E-mail', profile.email))) miss.push('E-mail');
      await this.fillIfEmpty('Телефон', profile.phone.replace(/\D/g, ''));
      await this.clickButton('Продолжить');
      await sleep(1500);

      this.step(`артикулы (${nms.length})`);
      const okNms = await this.addArticles(nms);
      if (okNms < nms.length) miss.push(`артикулы: введено ${okNms} из ${nms.length} — проверьте список (файл «артикулы.txt» в папке продавца)`);
      // Сверка продавца (06.12.2026, Марк: «по номеру ВБ выдаёт совсем другого продавца»): после артикулов ВБ сам показывает,
      // чьи это товары (юрлицо, ИНН, магазин). Магазин должен быть тот, на кого жалоба, — иначе по-настоящему не отправляем.
      const who = await this.sellerShown();
      const sc = sellerCheck(who, entry.name, nms);
      this.formSeller = sc.legal ? `${sc.legal}${sc.inn ? `, ИНН ${sc.inn}` : ''}` : '';
      if (!sc.ok) miss.push(`продавец в форме под вопросом (${sc.why}): ВБ показал «${who.slice(0, 160) || 'ничего'}», жалоба на «${entry.name}» — проверьте артикулы`);
      else await this.show(`продавец в форме: ${this.formSeller || entry.name} — ${sc.why}`);
      await this.clickButton('Продолжить').catch(() => miss.push('кнопка «Продолжить» на шаге «Продавец и товары»'));
      await sleep(1500);

      this.step('документы');
      miss.push(...await this.attach(files));
      if (mode !== 'manual') return await this.finishSend(entry, mode, miss, nms);
      // Галочку согласия и «Отправить» — только Марк.
      const note = [
        'АНТИВОР: форма заполнена, ничего не отправлено.',
        `Продавец: ${entry.name} · артикулов: ${nms.length}.`,
        miss.length ? `Сделайте вручную: ${miss.join('; ')}.` : '',
        'Проверьте все шаги, поставьте галочку согласия и нажмите «Отправить» сами.',
      ].filter(Boolean).join('\n');
      await this.say(note, miss.length ? '#b5451b' : '#1b6b3a');
      this.state.done = miss;
      await this.call('/api/ozon/wb-claims/mark', 'POST', { key: entry.key, action: 'filled' }).catch(() => {});
      this.step(miss.length ? `заполнено, вручную: ${miss.join('; ')}` : 'заполнено — ждёт вашей проверки и «Отправить»');
      this.watchSubmit(entry).catch(() => {});
    } catch (e) {
      this.state.error = e.message;
      this.log(`Форма ВБ: ошибка — ${e.message}`);
      await this.say(`АНТИВОР: ${e.message}. Дальше — вручную.`, '#b5451b');
    } finally {
      this.state.running = false;
    }
    return this.status();
  }

  // Конец этапа 6 для одного продавца: галочка согласия, затем «Отправить» (live) или подсветка без нажатия (dry).
  async finishSend(entry, mode, miss, nms) {
    // Чего-то не хватает (пустая папка «Полномочия», нет подписанной претензии…) — по-настоящему не отправляем.
    const hard = miss.filter((m) => !/папка «Документы на права» пустая/.test(m));
    await this.show('ставлю галочку согласия');
    if (!(await this.tickConsent())) hard.push('галочка согласия не найдена');
    if (hard.length) {
      await this.say(`АНТИВОР: ${mode === 'live' ? 'НЕ отправлено' : 'пробный прогон'} — не хватает: ${hard.join('; ')}.`, '#b5451b');
      if (mode === 'live') throw new Error(`не хватает: ${hard.join('; ')}`);
    }
    if (mode === 'dry') {
      await this.submitButton().evaluate((el) => { el.style.outline = '4px solid #f2b705'; el.style.outlineOffset = '3px'; }).catch(() => {});
      await this.say(`АНТИВОР — ПРОБНЫЙ ПРОГОН: «${entry.name}», артикулов ${nms.length}. Всё заполнено, галочка стоит.\nКнопка «Отправить» подсвечена — робот её НЕ нажимает.`, '#8a6d00');
      await this.call('/api/ozon/wb-claims/mark', 'POST', { key: entry.key, action: 'dry', note: (hard.length ? `не хватает: ${hard.join('; ')}` : `артикулов ${nms.length}`) + (this.formSeller ? `; ВБ показал продавца: ${this.formSeller}` : '') }).catch(() => {});
      this.step(`пробный прогон: «${entry.name}» — заполнено, не отправлено`);
      if (hard.length) throw new Error(`не хватает: ${hard.join('; ')}`);
      return this.status();
    }
    this.step(`«${entry.name}»: нажимаю «Отправить»`);
    const ticket = await this.submitForm(entry);
    await this.say(`АНТИВОР: «${entry.name}» отправлено${ticket ? `, обращение № ${ticket}` : ''}. Отмечено «Подано».`, '#1b6b3a');
    this.step(`«${entry.name}»: отправлено, отмечено «Подано»`);
    return this.status();
  }

  // Текст блока продавца на шаге «Продавец и товары» (юрлицо, ИНН, название магазина — их показывает ВБ по артикулам).
  async sellerShown() {
    return this.page.evaluate(() => {
      const t = document.body?.innerText || '';
      const i = t.search(/Спорные артикулы/);
      const part = i >= 0 ? t.slice(i) : t;
      const j = part.search(/\n\s*(Назад|Продолжить)\s*\n/);
      return (j > 0 ? part.slice(0, j) : part).replace(/Спорные артикулы|В одном обращении[^\n]*|Добавить вручную|Загрузить Excel|Артикул продавца|Добавить|Очистить все|Вы уже добавили этот артикул/g, ' ').replace(/\s+/g, ' ').trim();
    }).catch(() => '');
  }

  // Шаг «Продавец и товары» (06.12.2026, Марк: «добавлять по одному артикулу»): вписать ОДИН артикул в поле
  // «Артикул продавца» → нажать «Добавить» → дождаться, что ВБ показал его под продавцом → следующий.
  // Возвращает, сколько артикулов ВБ принял.
  async addArticles(nms) {
    const input = this.page.locator('xpath=//input[contains(translate(@placeholder,"АРТИКУЛ","артикул"),"артикул") or contains(translate(@aria-label,"АРТИКУЛ","артикул"),"артикул")] | //*[contains(translate(normalize-space(text()),"АРТИКУЛ","артикул"),"артикул")]/following::input[not(@type="file") and not(@type="checkbox") and not(@type="radio")][1]').first();
    if (!(await input.count())) return 0;
    const add = this.page.locator('button', { hasText: /^\s*Добавить\s*$/i }).filter({ visible: true }).first();
    const shown = (nm) => this.page.evaluate((x) => (document.body?.innerText || '').includes(x), nm).catch(() => false);
    let ok = 0;
    for (const nm of nms) {
      if (await shown(nm)) { ok++; continue; } // уже добавлен (повторный прогон формы)
      await this.show(`ввожу артикул ${nm}`, input);
      await input.fill('').catch(() => {});
      await input.fill(nm).catch(() => {});
      await sleep(300);
      if (await add.count()) {
        await this.show(`нажимаю «Добавить» для ${nm}`, add);
        await add.click({ timeout: 10_000 }).catch(() => {});
      } else await input.press('Enter').catch(() => {});
      let seen = false;
      for (let i = 0; i < 20 && !seen; i++) { await sleep(300); seen = await shown(nm); }
      if (seen) ok++;
      else await this.show(`ВБ не показал артикул ${nm} — иду дальше, проверьте его вручную`);
    }
    return ok;
  }

  // Шаг «Документы»: каждому полю файла — свои файлы по подписи рядом. Возвращает, что осталось сделать вручную.
  async attach(files) {
    const miss = [];
    if (!files.claim) miss.push('нет подписанного скана претензии в папке продавца (файл со словом «подпис» в имени) — прикрепите его');
    const inputs = this.page.locator('input[type=file]');
    const n = await inputs.count();
    if (!n) return [...miss, 'поля для файлов не найдены — прикрепите документы вручную'];
    const used = new Set();
    for (let i = 0; i < n; i++) {
      const inp = inputs.nth(i);
      const label = await inp.evaluate((el) => {
        let p = el; let t = '';
        for (let k = 0; k < 6 && p && t.length < 20; k++) { p = p.parentElement; t = (p?.innerText || '').trim(); }
        return t.slice(0, 300);
      }).catch(() => '');
      const slot = docSlot(label);
      const multiple = await inp.evaluate((el) => el.multiple).catch(() => false);
      // На ВБ претензия может быть в поле «фиксация нарушения (жалоба или претензия)» — тогда туда же и доказательства.
      const withEv = slot === 'claim' && multiple && !used.has('evidence') && files.evidence;
      const list = slot ? [].concat(files[slot] || [], withEv ? [files.evidence] : []).filter(Boolean) : [];
      if (!slot || !list.length || used.has(slot)) continue;
      const box = inp.locator('xpath=ancestor::*[string-length(normalize-space(.))>10][1]');
      await this.show(`прикрепляю: ${list.map((f) => path.basename(f)).join(', ')}`, (await box.count()) ? box : null);
      await inp.setInputFiles(multiple ? list : list.slice(0, 1)).then(() => { used.add(slot); if (withEv) used.add('evidence'); }).catch(() => {});
      await sleep(800);
    }
    // Одно общее поле для всех файлов.
    if (!used.size && n === 1) {
      const all = [files.claim, files.evidence, ...files.rights, ...files.authority].filter(Boolean);
      const multiple = await inputs.first().evaluate((el) => el.multiple).catch(() => false);
      if (all.length && multiple) { await inputs.first().setInputFiles(all).catch(() => {}); return miss; }
    }
    const names = { claim: 'подписанная претензия', evidence: 'доказательства.pdf', rights: 'документы на права', authority: 'выписка/доверенность' };
    for (const k of Object.keys(names)) if (!used.has(k) && [].concat(files[k] || []).filter(Boolean).length) miss.push(`прикрепите: ${names[k]}`);
    if (!files.rights.some((f) => path.basename(path.dirname(f)) === SHARED.rights)) miss.push(`папка «${SHARED.rights}» пустая`);
    if (!files.authority.length) miss.push(`папка «${SHARED.authority}» пустая`);
    return miss;
  }

  // После ручного «Отправить»: если в течение 30 минут Марк нажал её и страница ушла с формы — «Подано».
  async watchSubmit(entry) {
    const end = Date.now() + 30 * 60_000;
    while (Date.now() < end && this.page && !this.page.isClosed()) {
      await sleep(2000);
      const text = this.sentAt ? await this.page.evaluate(() => document.body?.innerText || '').catch(() => '') : '';
      if (this.sentAt && (!this.page.url().includes('new-appeal') || /Обращение (успешно )?(отправлено|создано)/i.test(text))) {
        await this.call('/api/ozon/wb-claims/mark', 'POST', { key: entry.key, action: 'filed' });
        this.step(`«${entry.name}»: отправлено — отмечено «Подано», ответ продавца — в течение 10 дней`);
        await this.say('АНТИВОР: обращение отправлено, в «Антиворе» отмечено «Подано». Срок ответа продавца — 10 дней.', '#1b6b3a');
        return;
      }
    }
  }
}
