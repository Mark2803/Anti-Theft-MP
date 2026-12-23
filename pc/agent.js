// Приложение «Антивор» на компьютере: страница http://127.0.0.1:3421 (открывается ярлыком «Антивор»).
// Показывает ту же страницу, что и на сайте (найденные копии, статусы, журнал событий, архив,
// настройки и свои SKU) — данные берутся с сервера по ключу робота. Плюс управление роботом
// на этом компьютере: запуск, остановка, расписание, журнал прогона.
// Страница доступна только с этого компьютера и только по ссылке с секретным ключом.
import http from 'node:http';
import { spawn, execFile } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync, openSync, readSync, closeSync, unlinkSync, appendFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, saveConfig, PATHS, HOME } from './config.js';
import { setSchedule, removeSchedule, scheduleInfo, POWERSHELL } from './schedule.js';
import { scanRunning } from '../src/ozon/files.js';
import { remoteRepo } from '../src/ozon/repo.js';
import { Review } from './review.js';
import { runSources, thumbPath, sourceErrors, sourceFull, lastSources } from './sources.js';
import { prepareClaims, ClaimFiller, claimsRoot, openFolder, openClaimsFolder, claimsZip, recheckKnown } from './wb-claims.js';
import { signClaims, loadSignature, checkSignaturePath, readyFolder, SIGNED_CLAIM } from './sign.js';
import { encodePng } from '../src/common/sources.js';

const PORT = 3421;
const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(APP, 'public');
const WIN = process.platform === 'win32';
const SYS32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
mkdirSync(HOME, { recursive: true });
const keyFile = path.join(HOME, 'agent.key');
const KEY = existsSync(keyFile) ? readFileSync(keyFile, 'utf8').trim() : (() => { const k = randomBytes(18).toString('hex'); writeFileSync(keyFile, k); return k; })();
const URL_UI = `http://127.0.0.1:${PORT}/?k=${KEY}`;
// Запуск по ссылке со страницы «Антивора» на сайте: antivor://run — сразу запустить робота, antivor://open — открыть окно.
const WANT_RUN = /antivor:\/*run/i.test(process.argv.slice(2).join(' '));
// antivor://wbscan — кнопка «Искать копии на ВБ» (этап 2) на сайте (23.12.2026): запустить поиск на Wildberries и показать его вкладку.
const WANT_WB = /antivor:\/*wbscan/i.test(process.argv.slice(2).join(' '));
// antivor://claims — открыть папку жалоб ВБ (кнопка «Открыть папку жалоб» на странице сайта, 04.12.2026).
const WANT_CLAIMS = /antivor:\/*claims/i.test(process.argv.slice(2).join(' '));
// antivor://proba/<продавец> — кнопка «Только этого (проба)» на сайте (04.12.2026): окно сразу на вкладке «Wildberries»,
// в блоке жалоб, подготовка документов только на этого продавца.
const PROBA = (() => {
  const m = process.argv.slice(2).join(' ').match(/antivor:\/*proba\/?([^\s"]*)/i);
  if (!m) return null;
  try { return decodeURIComponent(m[1]).replace(/\/+$/, '').slice(0, 200); } catch { return ''; }
})();
const urlUi = () => (PROBA !== null ? `${URL_UI}&mp=wb${PROBA ? `&proba=${encodeURIComponent(PROBA)}` : ''}` : WANT_WB ? `${URL_UI}&mp=wb` : URL_UI);

// Страница «Антивора» открывается отдельным окном-приложением Chrome/Edge со своим пустым
// профилем (без адресной строки, без личного профиля Марка). Если браузер не найден — обычным браузером.
function openBrowser(u) {
  const browser = loadConfig().browser;
  if (browser && existsSync(browser)) {
    const p = spawn(browser, [`--app=${u}`, `--user-data-dir=${path.join(HOME, 'window-profile')}`, '--no-first-run', '--no-default-browser-check', '--window-size=1280,900'],
      { stdio: 'ignore', detached: true });
    p.on('error', () => openDefault(u));
    p.unref();
    return;
  }
  openDefault(u);
}
function openDefault(u) {
  if (WIN) spawn(process.env.ComSpec || path.join(SYS32, 'cmd.exe'), ['/c', 'start', '""', u], { stdio: 'ignore', windowsHide: true, detached: true }).unref();
  else console.log(`Откройте: ${u}`);
}

function tail(file, bytes = 40_000) {
  try {
    const size = statSync(file).size; const len = Math.min(bytes, size);
    const fd = openSync(file, 'r'); const buf = Buffer.alloc(len); readSync(fd, buf, 0, len, size - len); closeSync(fd);
    return buf.toString('utf8');
  } catch { return ''; }
}

function startScan() {
  if (scanRunning(PATHS.lock) || scanRunning(PATHS.lockWb)) return false;
  spawn(process.execPath, [path.join(APP, 'pc', 'scan-pc.js')], { cwd: APP, detached: true, stdio: 'ignore', windowsHide: true }).unref();
  return true;
}

// Wildberries (02.12.2026): отдельный прогон — поиск по фото ВБ. Одновременно с Ozon не запускается.
function startWb() {
  if (scanRunning(PATHS.lock) || scanRunning(PATHS.lockWb)) return false;
  spawn(process.execPath, [path.join(APP, 'pc', 'scan-wb-pc.js')], { cwd: APP, detached: true, stdio: 'ignore', windowsHide: true }).unref();
  return true;
}
// Прогон остановили — сообщить серверу «работа закончена: остановлен вручную» (02.12.2026), иначе страница
// ещё 3 минуты показывала бы «идёт», а в итоге — прошлый прогон. Начало прогона — время создания файла-признака.
const WHERE = { ozon: 'компьютер', wb: 'компьютер (Wildberries)' };
function stopInfo(lock, kind) {
  let startedAt = '';
  try { startedAt = statSync(lock).mtime.toISOString(); } catch { /* файла уже нет */ }
  return { startedAt, where: WHERE[kind] };
}
async function markStopped(cfg, info, how = 'вручную') {
  if (!cfg.token) return;
  const repo = remoteRepo(cfg.server, cfg.token);
  const finishedAt = new Date().toISOString();
  try {
    await repo.progress({ running: false });
    await repo.addRun({ startedAt: info.startedAt || finishedAt, finishedAt, where: info.where, stopped: true, error: '', notes: [`Прогон остановлен ${how}. Всё, что робот нашёл до остановки, уже в списке.`] });
  } catch { /* сервер недоступен — страница поймёт по тишине через 3 минуты */ }
}
function killScan(lock, kind) {
  const pid = scanRunning(lock);
  if (!pid) return false;
  const info = stopInfo(lock, kind);
  const done = () => { markStopped(loadConfig(), info).catch(() => {}); };
  if (WIN) execFile(path.join(SYS32, 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, done);
  else { process.kill(pid); setTimeout(done, 500); }
  return true;
}
const stopWb = () => killScan(PATHS.lockWb, 'wb');
const stopScan = () => killScan(PATHS.lock, 'ozon');

// Принудительное завершение (просьба Марка 01.12.2026): закрыть прогон, даже если он завис или «потерялся»:
// процесс прогона (по файлу scan.lock и по командной строке scan-pc.js), Chrome робота (только профиль
// chrome-profile-v2 — личный Chrome Марка не трогаем), убрать scan.lock, записать в журнал и на сервер.
// Найденное уже лежит на сервере и не удаляется.
async function forceStop(cfg) {
  const pid = (() => { try { return Number(readFileSync(PATHS.lock, 'utf8')) || 0; } catch { return 0; } })();
  const was = scanRunning(PATHS.lockWb) ? stopInfo(PATHS.lockWb, 'wb') : scanRunning(PATHS.lock) ? stopInfo(PATHS.lock, 'ozon') : null;
  const run = (file, args) => new Promise((done) => execFile(file, args, { windowsHide: true, timeout: 30_000 }, () => done()));
  if (WIN) {
    if (pid) await run(path.join(SYS32, 'taskkill.exe'), ['/PID', String(pid), '/T', '/F']);
    const ps = "Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'node.exe' -and ($_.CommandLine -like '*scan-pc.js*' -or $_.CommandLine -like '*scan-wb-pc.js*')) -or ($_.Name -in 'chrome.exe','msedge.exe' -and ($_.CommandLine -like '*chrome-profile-v2*' -or $_.CommandLine -like '*chrome-profile-wb*')) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
    await run(POWERSHELL, ['-NoProfile', '-Command', ps]);
  } else if (pid) { try { process.kill(pid, 'SIGKILL'); } catch { /* уже нет */ } }
  try { unlinkSync(PATHS.lock); } catch { /* нет файла */ }
  try { unlinkSync(PATHS.lockWb); } catch { /* нет файла */ }
  const line = `${new Date().toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })}  Прогон остановлен вручную (принудительно). Найденное сохранено.`;
  try { appendFileSync(PATHS.log, `${line}\n`); } catch { /* нет файла */ }
  try { if (cfg.token) await remoteRepo(cfg.server, cfg.token).progress({ running: false }, `${line}\n`, false); } catch { /* сервер недоступен */ }
  if (was) await markStopped(cfg, was, 'принудительно');
  return true;
}

// «Проверка глазами»: решения сразу уходят на сервер.
async function serverCall(cfg, p, method = 'GET', body) {
  const r = await fetch(`${cfg.server.replace(/\/+$/, '')}${p}`, {
    method, headers: { authorization: `Bearer ${cfg.token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d?.error?.message || `сервер ответил ${r.status}`);
  return d;
}
const review = new Review({
  chromePath: loadConfig().browser,
  profileDir: path.join(HOME, 'review-profile'),
  log: (m) => console.log(m),
  setVerdict: async (sku, verdict) => {
    const cfg = loadConfig();
    const cur = review.info[sku];
    // Карточки больше нет на сайте — та же отметка, что ставит ежедневная перепроверка: «Удалена» (02.12.2026).
    if (verdict === 'gone') {
      await serverCall(cfg, '/api/agent/ozon/recheck', 'POST', { sku, check: { exists: false } });
      return;
    }
    // «Копия» не понижает уже поданную жалобу; «Не копия» — всегда «Не копия».
    if (verdict === 'copy' && cur && cur.status !== 'new' && cur.status !== 'dismissed') return;
    await serverCall(cfg, `/api/ozon/suspects/${sku}`, 'PATCH', { status: verdict === 'copy' ? 'confirmed' : 'dismissed', note: verdict === 'copy' ? (cur?.note || '') : (cur?.note ? cur.note : 'Проверено глазами: не копия') });
    if (cur) cur.status = verdict === 'copy' ? 'confirmed' : 'dismissed';
  },
});

// Жалобы на продавцов ВБ (04.12.2026): подготовка документов и заполнение формы ВБ — в этом процессе.
const claims = { busy: false, text: '', dir: '' };
const filler = new ClaimFiller({
  chromePath: loadConfig().browser,
  profileDir: path.join(HOME, 'chrome-profile-wb-claims'),
  call: (p, method, body) => serverCall(loadConfig(), p, method, body),
  log: (m) => console.log(m),
});
const recheck = { running: false, text: '', stop: false };
// Исходники (04.12.2026): указатель папки исходников и подбор файла к каждой копии.
const sources = { busy: false, phase: '', done: 0, total: 0, text: '', stop: false };
// Робот подписи (этап 5, 06.12.2026).
const signing = { busy: false, text: '', done: 0, total: 0, stop: false };
function claimsStatus() {
  const c = loadConfig();
  return {
    ...claims, fill: filler.status(), recheck: { ...recheck }, sources: { ...sources }, root: claimsRoot(c),
    sign: { ...signing, file: c.signature, ok: c.signature ? checkSignaturePath(c.signature).ok : false, autoSign: c.autoSign }, wbSend: c.wbSend,
  };
}
function startSign(cfg, only = '') {
  if (signing.busy) return false;
  Object.assign(signing, { busy: true, stop: false, done: 0, total: 0, text: 'Подписываю проверенные документы…' });
  signClaims({ call: (q, m, b) => serverCall(cfg, q, m, b), chromePath: cfg.browser, cfg, only, state: signing, log: (m) => { signing.text = m; console.log(m); } })
    .then((r) => { signing.text = r.text; })
    .catch((e) => { signing.text = `Не получилось: ${e.message}`; })
    .finally(() => { signing.busy = false; });
  return true;
}
function startSources(cfg) {
  if (sources.busy || claims.busy) return false;
  Object.assign(sources, { busy: true, stop: false, phase: '', done: 0, total: 0, text: 'Читаю папку исходников…' });
  const call = (q, m, b) => serverCall(cfg, q, m, b);
  call('/api/ozon/wb-claims/batch')
    .then((b) => runSources({ call, chromePath: cfg.browser, profile: b.profile, state: sources, log: (m) => console.log(m) }))
    .then((r) => { sources.text = r.text; return r; })
    .catch((e) => { sources.text = `Не получилось: ${e.message}`; return null; })
    .then(async (r) => {
      Object.assign(sources, { busy: false, phase: '' });
      // Исходники подобраны — документы продавцов, которые уже готовили, переделываются сами: в них появятся
      // колонка «Исходник» и «права-исходники.pdf» (05.12.2026, Марк: «документы на права так и не сформировались»).
      if (!r?.ok) return;
      try {
        const st = await call('/api/ozon/wb-claims');
        const keys = st.rows.filter((x) => (x.status === 'prepared' || x.status === 'filled') && st.ready.some((g) => g.key === x.key)).map((x) => x.key);
        if (keys.length) startPrepare(cfg, keys, `Исходники подобраны — обновляю документы (${keys.length} продавцов)…`);
      } catch { /* нет связи — документы можно подготовить кнопкой */ }
    });
  return true;
}
function startPrepare(cfg, only = '', why = '') {
  if (claims.busy || sources.busy) return false;
  Object.assign(claims, { busy: true, text: why || 'Готовлю документы…', dir: '', ok: null, phase: 'sources', done: 0, total: 0, current: '', startedAt: Date.now() });
  Object.assign(sources, { stop: false, done: 0, total: 0 });
  prepareClaims({ call: (q, m, b) => serverCall(cfg, q, m, b), chromePath: cfg.browser, cfg, only, sources, state: claims, log: (m) => { claims.text = m; console.log(m); } })
    .then((r) => { Object.assign(claims, { text: r.text, dir: r.dir || '', ok: r.ok !== false, phase: '' }); })
    .catch((e) => { Object.assign(claims, { text: `Не получилось: ${e.message}`, ok: false, phase: '' }); })
    .finally(() => { claims.busy = false; });
  return true;
}
// После «Проверки глазами» с отметками «копия» на ВБ — документы для жалоб готовятся сами (просьба Марка 04.12.2026).
// Ничего не отправляется: Марк смотрит документы, подписывает и сам даёт команду по каждому продавцу.
review.onFinish = (st) => {
  if (!(st.results || []).some((r) => /^wb/.test(r.sku) && r.verdict === 'copy' && !r.error)) return;
  // Убранных из списка («Очистить раздел», 23.12.2026) сами не возвращаем — только если у них нашлись новые копии.
  const cfg = loadConfig(); const why = 'Проверка закончена — готовлю документы для жалоб ВБ…';
  serverCall(cfg, '/api/ozon/wb-claims').then((d) => {
    const off = new Map(d.rows.filter((r) => r.status === 'cleared').map((r) => [r.key, (r.clearedNms || []).length]));
    const keys = d.ready.filter((g) => !off.has(g.key) || g.count > off.get(g.key)).map((g) => g.key);
    if (!off.size) startPrepare(cfg, '', why); else if (keys.length) startPrepare(cfg, keys, why);
  }).catch((e) => console.log(`Документы не готовлю: ${e.message}`));
};

const send = (res, status, body, type = 'application/json; charset=utf-8', extra = {}) => {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', ...extra });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
async function rawBody(req, limit = 2 * 1024 * 1024) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) throw new Error('Слишком большой запрос'); chunks.push(c); }
  return Buffer.concat(chunks);
}
const keyOk = (k) => { const a = Buffer.from(String(k || '')); const b = Buffer.from(KEY); return a.length === b.length && timingSafeEqual(a, b); };

// Запрос страницы «Антивора» → на сервер, с ключом робота.
async function proxy(req, res, url, cfg) {
  const target = `${cfg.server.replace(/\/+$/, '')}${url.pathname}${url.search.replace(/([?&])k=[^&]*&?/, '$1').replace(/[?&]$/, '')}`;
  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await rawBody(req);
  try {
    const r = await fetch(target, {
      method: req.method,
      headers: { authorization: `Bearer ${cfg.token}`, 'content-type': req.headers['content-type'] || 'application/json' },
      body,
      signal: AbortSignal.timeout(60_000),
    });
    const buf = Buffer.from(await r.arrayBuffer());
    const headers = { 'Content-Type': r.headers.get('content-type') || 'application/octet-stream', 'Cache-Control': 'no-store' };
    const cd = r.headers.get('content-disposition'); if (cd) headers['Content-Disposition'] = cd;
    res.writeHead(r.status, headers);
    res.end(buf);
  } catch (e) {
    send(res, 502, { error: { code: 'NO_SERVER', message: `Нет связи с сервером «Антивора»: ${e.message}` } });
  }
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

const server = http.createServer(async (req, res) => {
  try {
    // Защита от чужих сайтов в браузере: только адрес 127.0.0.1 и только с ключом.
    if (req.headers.host !== `127.0.0.1:${PORT}`) return send(res, 403, { error: 'host' });
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    const p = url.pathname;

    if (!p.startsWith('/api/')) {
      if (p === '/' && !keyOk(url.searchParams.get('k'))) return send(res, 403, 'Откройте «Антивор» ярлыком на рабочем столе.', 'text/plain; charset=utf-8');
      // Файлы страницы (без секретов): index.html, app.js, style.css.
      const full = path.join(PUBLIC, path.normalize(decodeURIComponent(p === '/' ? '/index.html' : p)));
      if (!full.startsWith(PUBLIC + path.sep)) return send(res, 404, 'Не найдено', 'text/plain; charset=utf-8');
      try { if (!(await stat(full)).isFile()) throw new Error(); } catch { return send(res, 404, 'Не найдено', 'text/plain; charset=utf-8'); }
      return send(res, 200, await readFile(full), TYPES[path.extname(full)] || 'application/octet-stream');
    }

    if (!keyOk(req.headers['x-key'] || url.searchParams.get('k'))) return send(res, 403, { error: { code: 'KEY', message: 'Откройте «Антивор» ярлыком на рабочем столе.' } });
    if (req.method !== 'GET' && !String(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, { error: 'Нужен JSON' });
    const cfg = loadConfig();

    // Данные «Антивора» — с сервера.
    if (p.startsWith('/api/ozon/') || p.startsWith('/api/wb/')) {
      if (!cfg.token) return send(res, 401, { error: { code: 'NO_TOKEN', message: 'Не задан ключ робота.' } });
      return proxy(req, res, url, cfg);
    }

    // Робот на этом компьютере.
    if (p === '/api/pc/status') {
      return send(res, 200, { running: Boolean(scanRunning(PATHS.lock)), log: tail(PATHS.log), schedule: cfg.schedule, task: await scheduleInfo(), hasToken: Boolean(cfg.token), hasAiKey: Boolean(cfg.aiKey || process.env.ANTHROPIC_API_KEY) });
    }
    if (p === '/api/pc/clear-log' && req.method === 'POST') {
      if (scanRunning(PATHS.lock)) return send(res, 409, { error: 'Идёт прогон — журнал очистится после него' });
      try { writeFileSync(PATHS.log, ''); } catch { /* файла ещё нет */ }
      return send(res, 200, { ok: true });
    }
    if (p === '/api/pc/run' && req.method === 'POST') return send(res, 200, { ok: startScan() });
    if (p === '/api/pc/wb/status') return send(res, 200, { running: Boolean(scanRunning(PATHS.lockWb)), ozonRunning: Boolean(scanRunning(PATHS.lock)), log: tail(PATHS.logWb), schedule: cfg.scheduleWb, task: await scheduleInfo('wb') });
    if (p === '/api/pc/wb/run' && req.method === 'POST') return send(res, 200, { ok: startWb(), ozonRunning: Boolean(scanRunning(PATHS.lock)) });
    if (p === '/api/pc/wb/stop' && req.method === 'POST') return send(res, 200, { ok: stopWb() });
    if (p === '/api/pc/stop' && req.method === 'POST') return send(res, 200, { ok: stopScan() });
    if (p === '/api/pc/force-stop' && req.method === 'POST') return send(res, 200, { ok: await forceStop(cfg) });
    if (p === '/api/pc/schedule' && req.method === 'POST') {
      let b = {}; try { b = JSON.parse((await rawBody(req, 10_000)).toString() || '{}'); } catch { /* пусто */ }
      const kind = b.kind === 'wb' ? 'wb' : 'ozon'; // у робота Wildberries своё расписание (02.12.2026)
      const key = kind === 'wb' ? 'scheduleWb' : 'schedule';
      const time = String(b.time || cfg[key].time);
      try {
        if (b.enabled) await setSchedule(time, kind); else await removeSchedule(kind);
      } catch (e) { return send(res, 400, { error: e.message }); }
      cfg[key] = { enabled: Boolean(b.enabled), time };
      saveConfig(cfg);
      return send(res, 200, { ok: true, task: await scheduleInfo(kind) });
    }
    // Ключ ИИ для спорных фото — хранится только в config.json на этом компьютере.
    if (p === '/api/pc/ai-key' && req.method === 'POST') {
      let b = {}; try { b = JSON.parse((await rawBody(req, 10_000)).toString() || '{}'); } catch { /* пусто */ }
      const key = String(b.key || '').trim();
      if (key && !/^sk-ant-[\w-]{20,}$/.test(key)) return send(res, 400, { error: 'Ключ Claude API начинается с sk-ant-' });
      cfg.aiKey = key;
      saveConfig(cfg);
      return send(res, 200, { ok: true });
    }
    // Жалобы на продавцов ВБ.
    if (p === '/api/pc/wb/claims/status') return send(res, 200, claimsStatus());
    if (p === '/api/pc/wb/claims/prepare' && req.method === 'POST') {
      let b = {}; try { b = JSON.parse((await rawBody(req, 10_000)).toString() || '{}'); } catch { /* пусто */ }
      // only — один продавец (проба: «сначала на одного, посмотреть, как пройдёт»).
      // only — ключ продавца или список (у кого документов на компьютере нет — «Подготовить заново всех без документов»).
      const only = Array.isArray(b.only) ? b.only.map(String).filter(Boolean).slice(0, 500) : String(b.only || '');
      if (!startPrepare(cfg, only)) return send(res, 409, { error: claims.busy ? `Документы уже готовятся${claims.total ? `: ${claims.done} из ${claims.total}` : ''} — ход виден на этапе 4, дождитесь конца.` : 'Сейчас идёт подбор исходников — дождитесь конца, потом нажмите ещё раз.' });
      return send(res, 200, claimsStatus());
    }
    // У каких продавцов документов на компьютере нет (06.12.2026, Марк: «папка продавца, документы — ошибки, ничего не отображается»):
    // папку удалили или перенесли, а на сервере осталось «готово / подписано». Таким — «Подготовить заново».
    if (p === '/api/pc/wb/claims/missing' && req.method === 'GET') {
      try {
        const st = await serverCall(cfg, '/api/ozon/wb-claims');
        const missing = (st.rows || []).filter((r) => ['prepared', 'checked', 'signed', 'filled'].includes(r.status))
          .filter((r) => !r.folder || !['претензия-для-подписи.pdf', 'претензия-подписана.pdf'].some((f) => existsSync(path.join(r.folder, f))))
          .map((r) => r.key);
        return send(res, 200, { missing });
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    // Архив документов: всех готовых продавцов (без key) или одного (key=…).
    if (p === '/api/pc/wb/claims/zip' && req.method === 'GET') {
      try {
        const st = await serverCall(cfg, '/api/ozon/wb-claims');
        const key = url.searchParams.get('key') || '';
        const rows = key ? st.rows.filter((r) => r.key === key) : st.rows.filter((r) => r.status === 'prepared' || r.status === 'filled');
        const zip = claimsZip(rows);
        if (!zip) return send(res, 404, 'Документов ещё нет — сначала «Подготовить документы».', 'text/plain; charset=utf-8');
        const name = `Жалобы ВБ ${key ? (rows[0]?.name || key) : 'все'} ${st.today}.zip`.replace(/[<>:"/\\|?*]+/g, ' ');
        return send(res, 200, zip, 'application/zip', { 'Content-Disposition': `attachment; filename="claims.zip"; filename*=UTF-8''${encodeURIComponent(name)}` });
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    // Посмотреть документ продавца прямо в окне (PDF открывается во встроенном просмотрщике Chrome).
    if (p === '/api/pc/wb/claims/file' && req.method === 'GET') {
      // Документ показывается в окне просмотра на странице (рамка той же страницы). Общий заголовок «X-Frame-Options: DENY»
      // запрещал рамку — Chrome рисовал вместо PDF «грустный лист» (06.12.2026, Марк: «документы не открываются»).
      const inFrame = { 'X-Frame-Options': 'SAMEORIGIN', 'Content-Disposition': 'inline' };
      try {
        const st = await serverCall(cfg, '/api/ozon/wb-claims');
        const row = st.rows.find((r) => r.key === url.searchParams.get('key'));
        let f = ['претензия-для-подписи.pdf', 'претензия-подписана.pdf', 'доказательства.pdf', 'права-исходники.pdf'].find((x) => x === url.searchParams.get('f'));
        // После подписи (этап 5) претензия называется «претензия-подписана.pdf».
        if (f === 'претензия-для-подписи.pdf' && row?.folder && !existsSync(path.join(row.folder, f)) && existsSync(path.join(row.folder, 'претензия-подписана.pdf'))) f = 'претензия-подписана.pdf';
        const full = row?.folder && f ? path.join(row.folder, f) : '';
        // Почему нет «права-исходники.pdf» (06.12.2026, Марк: «не вижу файл») — сказать прямо, что делать.
        if (f === 'права-исходники.pdf' && full && !existsSync(full)) {
          return send(res, 404, `Файла «права-исходники.pdf» у этого продавца нет: к его копиям не подобран исходник (похожесть от 60 % или ваш выбор).\n\nЧто сделать: вкладка «Wildberries» → «Исходники к копиям» → «Подобрать исходники заново» (или «Другой файл…» у копии), затем «Подготовить заново» у продавца (этап 4).\n\nПапка продавца: ${row.folder}`, 'text/plain; charset=utf-8', inFrame);
        }
        if (!full || !existsSync(full)) return send(res, 404, 'Файла нет — подготовьте документы заново.', 'text/plain; charset=utf-8', inFrame);
        return send(res, 200, readFileSync(full), 'application/pdf', inFrame);
      } catch (e) { return send(res, 400, `Не удалось открыть документ: ${e.message}`, 'text/plain; charset=utf-8', inFrame); }
    }
    // «Перепроверить уже найденное» (без нового поиска): открыть карточки ВБ с жалобой / подтверждённые, отметить удалённые.
    if (p === '/api/pc/wb/claims/recheck' && req.method === 'POST') {
      let b = {}; try { b = JSON.parse((await rawBody(req, 10_000)).toString() || '{}'); } catch { /* пусто */ }
      if (b.stop) { recheck.stop = true; return send(res, 200, claimsStatus()); }
      if (recheck.running) return send(res, 409, { error: 'Перепроверка уже идёт' });
      if (scanRunning(PATHS.lockWb)) return send(res, 409, { error: 'Идёт поиск на Wildberries — перепроверьте после него' });
      Object.assign(recheck, { running: true, stop: false, text: 'Открываю карточки…' });
      recheckKnown({ call: (q, m, bb) => serverCall(cfg, q, m, bb), chromePath: cfg.browser, profileDir: PATHS.profileWb, state: recheck, only: b.only === 'complained' ? 'complained' : '', log: (m) => { recheck.text = m; console.log(m); } })
        .then((t) => { recheck.text = t; })
        .catch((e) => { recheck.text = `Не получилось: ${e.message}`; })
        .finally(() => { recheck.running = false; });
      return send(res, 200, claimsStatus());
    }
    // «Войти в кабинет ВБ» (06.12.2026): окно робота открывается на кабинете, Марк входит сам (телефон + код), окно запоминает вход.
    if (p === '/api/pc/wb/claims/login' && req.method === 'POST') {
      if (filler.state.running || filler.queue?.running) return send(res, 409, { error: 'Робот уже работает в окне ВБ' });
      filler.chromePath = cfg.browser;
      filler.login().catch(() => {});
      return send(res, 200, claimsStatus());
    }
    if (p === '/api/pc/wb/claims/fill' && req.method === 'POST') {
      let b = {}; try { b = JSON.parse((await rawBody(req, 10_000)).toString() || '{}'); } catch { /* пусто */ }
      try {
        const st = await serverCall(cfg, '/api/ozon/wb-claims');
        const entry = st.rows.find((r) => r.key === String(b.key || ''));
        if (!entry) return send(res, 404, { error: 'Нет такого продавца в журнале — сначала «Подготовить документы»' });
        filler.chromePath = cfg.browser;
        filler.fill({ entry, profile: st.profile, root: claimsRoot(cfg) }).catch(() => {});
        return send(res, 200, claimsStatus());
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    // Этап 5 — подпись: настройки (файл подписи, сразу после «Проверено», режим отправки), просмотр, запуск.
    if (p === '/api/pc/wb/sign/settings' && req.method === 'POST') {
      let b = {}; try { b = JSON.parse((await rawBody(req, 10_000)).toString() || '{}'); } catch { /* пусто */ }
      if (b.signature !== undefined) {
        const f = String(b.signature || '').trim();
        if (f) {
          const chk = checkSignaturePath(f);
          if (!chk.ok) return send(res, 400, { error: `${chk.error}: ${chk.file}` });
          try { await loadSignature(chk.file, cfg.browser); } catch (e) { return send(res, 400, { error: e.message }); }
          cfg.signature = chk.file;
        } else cfg.signature = '';
      }
      if (b.autoSign !== undefined) cfg.autoSign = Boolean(b.autoSign);
      if (b.wbSend !== undefined) cfg.wbSend = b.wbSend === 'live' ? 'live' : 'dry';
      saveConfig(cfg);
      return send(res, 200, claimsStatus());
    }
    if (p === '/api/pc/wb/sign/preview' && req.method === 'GET') {
      try {
        const sig = await loadSignature(cfg.signature, cfg.browser);
        // Подпись на белом — как она ляжет на лист (после обрезки полей и удаления фона).
        const rgb = Buffer.alloc(sig.w * sig.h * 3);
        for (let i = 0; i < sig.w * sig.h; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = Math.round((sig.rgb[i * 3 + c] * sig.alpha[i] + 255 * (255 - sig.alpha[i])) / 255);
        return send(res, 200, encodePng(sig.w, sig.h, rgb), 'image/png');
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (p === '/api/pc/wb/sign/run' && req.method === 'POST') {
      let b = {}; try { b = JSON.parse((await rawBody(req, 10_000)).toString() || '{}'); } catch { /* пусто */ }
      if (b.stop) { signing.stop = true; return send(res, 200, claimsStatus()); }
      if (b.auto && !cfg.autoSign) return send(res, 200, claimsStatus());
      if (!cfg.signature) return send(res, 400, { error: 'Сначала укажите файл подписи («Подпись (факсимиле)»)' });
      if (!startSign(cfg, String(b.only || ''))) return send(res, 409, { error: 'Робот подписи уже работает' });
      return send(res, 200, claimsStatus());
    }
    // Этап 6 — отправка подписанных в форму ВБ. «По-настоящему» — только если так выбрано в настройке
    // И страница передала подтверждение словом ОТПРАВИТЬ (Марк вводит его сам перед каждой отправкой).
    if (p === '/api/pc/wb/claims/send' && req.method === 'POST') {
      let b = {}; try { b = JSON.parse((await rawBody(req, 10_000)).toString() || '{}'); } catch { /* пусто */ }
      if (b.stop) { if (filler.queue) filler.queue.stop = true; return send(res, 200, claimsStatus()); }
      const mode = b.mode === 'live' ? 'live' : 'dry';
      if (mode === 'live' && cfg.wbSend !== 'live') return send(res, 400, { error: 'Отправка по-настоящему выключена: в настройке отправки выбран «Пробный прогон»' });
      if (mode === 'live' && String(b.confirm || '').trim().toUpperCase() !== 'ОТПРАВИТЬ') return send(res, 400, { error: 'Для отправки по-настоящему введите слово ОТПРАВИТЬ' });
      if (filler.state.running || filler.queue?.running) return send(res, 409, { error: 'Робот уже заполняет форму ВБ' });
      try {
        const st = await serverCall(cfg, '/api/ozon/wb-claims');
        const entries = st.rows.filter((r) => (r.status === 'signed' || (r.status === 'filled' && r.signedAt)) && (!b.only || r.key === b.only));
        if (!entries.length) return send(res, 400, { error: 'Отправлять нечего: нет подписанных продавцов (этап 5)' });
        filler.chromePath = cfg.browser;
        filler.sendQueue({ entries, profile: st.profile, root: claimsRoot(cfg), mode }).catch((e) => { if (filler.queue) filler.queue.text = `Не получилось: ${e.message}`; });
        return send(res, 200, claimsStatus());
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    // Исходники: подобрать заново (указатель папки + подбор), остановить, миниатюра, показать файл в Проводнике.
    if (p === '/api/pc/wb/sources/run' && req.method === 'POST') {
      let b = {}; try { b = JSON.parse((await rawBody(req, 10_000)).toString() || '{}'); } catch { /* пусто */ }
      if (b.stop) { sources.stop = true; return send(res, 200, claimsStatus()); }
      if (!startSources(cfg)) return send(res, 409, { error: 'Уже идёт подбор исходников или подготовка документов' });
      return send(res, 200, claimsStatus());
    }
    if (p === '/api/pc/wb/sources/thumb' && req.method === 'GET') {
      const f = thumbPath(url.searchParams.get('rel') || '');
      if (!existsSync(f)) return send(res, 404, 'нет миниатюры', 'text/plain; charset=utf-8');
      return send(res, 200, readFileSync(f), 'image/jpeg', { 'Cache-Control': 'max-age=3600' });
    }
    if (p === '/api/pc/wb/sources/errors' && req.method === 'GET') return send(res, 200, { files: sourceErrors() });
    if (p === '/api/pc/wb/sources/last' && req.method === 'GET') return send(res, 200, { last: lastSources() });
    if (p === '/api/pc/wb/sources/show' && req.method === 'POST') {
      let b = {}; try { b = JSON.parse((await rawBody(req, 10_000)).toString() || '{}'); } catch { /* пусто */ }
      try {
        const st = await serverCall(cfg, '/api/ozon/wb-claims');
        const full = sourceFull(String(b.rel || ''), st.profile?.sourcesDir);
        if (!full || !existsSync(full)) return send(res, 404, { error: `Файла нет: ${full}` });
        // Проводник: открыть папку исходника и выделить файл. Путь — в кавычках и без «переупаковки» аргументов Node:
        // иначе Node берёт в кавычки весь «/select,путь с пробелами», Проводник его не понимает и открывает «Документы» (06.12.2026, Марк).
        if (process.platform === 'win32') spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), [`/select,"${full}"`], { stdio: 'ignore', detached: true, windowsVerbatimArguments: true }).unref();
        return send(res, 200, { ok: true });
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (p === '/api/pc/wb/claims/open' && req.method === 'POST') {
      let b = {}; try { b = JSON.parse((await rawBody(req, 10_000)).toString() || '{}'); } catch { /* пусто */ }
      const dir = String(b.dir || '');
      if (!dir) return send(res, 200, { ok: openClaimsFolder(cfg), dir: claimsRoot(cfg) });
      // Только папки внутри папки жалоб.
      if (!path.resolve(dir).startsWith(path.resolve(claimsRoot(cfg)))) return send(res, 400, { error: 'Не та папка' });
      if (!existsSync(dir)) return send(res, 404, { error: `Папки продавца на компьютере нет (удалена или перенесена): ${dir}. Нажмите «Подготовить заново» — робот сделает её снова.` });
      // «Папка продавца» (07.12.2026, Марк): если документы подписаны — открыть «Готовые документы» (собрать заново).
      if (existsSync(path.join(dir, SIGNED_CLAIM))) {
        try {
          const ready = readyFolder(dir, claimsRoot(cfg));
          return send(res, 200, { ok: openFolder(ready.dir), dir: ready.dir, files: ready.files, missing: ready.missing });
        } catch (e) { console.log(`Готовые документы: ${e.message}`); }
      }
      return send(res, 200, { ok: openFolder(dir), dir });
    }
    // «Проверка глазами».
    if (p === '/api/pc/review/status') return send(res, 200, review.status());
    if (p === '/api/pc/review/start' && req.method === 'POST') {
      let b = {}; try { b = JSON.parse((await rawBody(req, 200_000)).toString() || '{}'); } catch { /* пусто */ }
      try {
        const st = await serverCall(cfg, '/api/ozon/state');
        const info = Object.fromEntries(st.suspects.map((x) => [x.sku, { ...x, statusText: st.statuses[x.status] }]));
        review.chromePath = cfg.browser;
        await review.start({ skus: String(b.skus || '').split(/[\s,;]+/), mode: b.mode, interval: b.interval, info });
        return send(res, 200, review.status());
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (p === '/api/pc/review/key' && req.method === 'POST') {
      let b = {}; try { b = JSON.parse((await rawBody(req, 10_000)).toString() || '{}'); } catch { /* пусто */ }
      await review.onKey(String(b.key || ''));
      return send(res, 200, review.status());
    }
    if (p === '/api/pc/check' && req.method === 'POST') {
      try {
        const d = await remoteRepo(cfg.server, cfg.token).bundle();
        return send(res, 200, { ok: true, text: `Связь с сервером есть. Своих SKU: ${d.settings.mySkus.length}, запросов: ${d.settings.queries.length}, найденных копий: ${Object.keys(d.suspects).length}.` });
      } catch (e) { return send(res, 200, { ok: false, text: e.message }); }
    }
    return send(res, 404, { error: 'Не найдено' });
  } catch (e) { console.error(e); return send(res, 500, { error: e.message }); }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    // Приложение уже работает: попросим его запустить робота (если просили) и покажем окно.
    const ask = WANT_RUN || WANT_WB
      ? fetch(`http://127.0.0.1:${PORT}/api/pc/${WANT_WB ? 'wb/run' : 'run'}`, { method: 'POST', headers: { 'x-key': KEY, 'content-type': 'application/json' }, body: '{}' }).catch(() => {})
      : WANT_CLAIMS
        ? fetch(`http://127.0.0.1:${PORT}/api/pc/wb/claims/open`, { method: 'POST', headers: { 'x-key': KEY, 'content-type': 'application/json' }, body: '{}' }).catch(() => {})
        : Promise.resolve();
    ask.finally(() => {
      if (!WANT_CLAIMS) { openBrowser(urlUi()); console.log('«Антивор» уже открыт — показываю окно.'); }
      setTimeout(() => process.exit(0), 1500);
    });
    return;
  }
  console.error(e); process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => {
  console.log('«Антивор» работает. Страница открыта в браузере.');
  console.log('Это окно можно свернуть. Если его закрыть, расписание и начатый прогон продолжат работать,');
  console.log('а страницу можно снова открыть ярлыком «Антивор».');
  if (WANT_RUN && startScan()) console.log('Робот запущен по ссылке со страницы «Антивора».');
  if (WANT_WB && startWb()) console.log('Поиск на Wildberries запущен по ссылке со страницы «Антивора».');
  if (WANT_CLAIMS) openClaimsFolder(loadConfig());
  openBrowser(urlUi());
});
