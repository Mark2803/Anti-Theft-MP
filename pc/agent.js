// Приложение «Антивор» на компьютере: маленькая страница управления http://127.0.0.1:3421
// (открывается ярлыком «Антивор» на рабочем столе). Запуск робота, расписание, журнал.
// Страница доступна только с этого компьютера и только по ссылке с секретным ключом.
import http from 'node:http';
import { spawn, execFile } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, saveConfig, PATHS, HOME } from './config.js';
import { setSchedule, removeSchedule, scheduleInfo } from './schedule.js';
import { scanRunning } from '../src/ozon/files.js';
import { remoteRepo } from '../src/ozon/repo.js';

const PORT = 3421;
const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(HOME, { recursive: true });
const keyFile = path.join(HOME, 'agent.key');
const KEY = existsSync(keyFile) ? readFileSync(keyFile, 'utf8').trim() : (() => { const k = randomBytes(18).toString('hex'); writeFileSync(keyFile, k); return k; })();
const URL_UI = `http://127.0.0.1:${PORT}/?k=${KEY}`;

function openBrowser(u) {
  if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '""', u], { stdio: 'ignore', windowsHide: true, detached: true }).unref();
  else console.log(`Откройте: ${u}`);
}

function tail(file, bytes = 30_000) {
  try {
    const size = statSync(file).size; const len = Math.min(bytes, size);
    const fd = openSync(file, 'r'); const buf = Buffer.alloc(len); readSync(fd, buf, 0, len, size - len); closeSync(fd);
    return buf.toString('utf8');
  } catch { return ''; }
}

function startScan() {
  if (scanRunning(PATHS.lock)) return false;
  const p = spawn(process.execPath, [path.join(APP, 'pc', 'scan-pc.js')], { cwd: APP, detached: true, stdio: 'ignore', windowsHide: true });
  p.unref();
  return true;
}

function stopScan() {
  const pid = scanRunning(PATHS.lock);
  if (!pid) return false;
  if (process.platform === 'win32') execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
  else process.kill(pid);
  return true;
}

const send = (res, status, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};
async function body(req) {
  let s = ''; for await (const c of req) { s += c; if (s.length > 10_000) break; }
  try { return JSON.parse(s || '{}'); } catch { return {}; }
}
const keyOk = (k) => { const a = Buffer.from(String(k || '')); const b = Buffer.from(KEY); return a.length === b.length && timingSafeEqual(a, b); };

const server = http.createServer(async (req, res) => {
  try {
    // Защита от чужих сайтов в браузере: только адрес 127.0.0.1 и только с ключом.
    if (req.headers.host !== `127.0.0.1:${PORT}`) return send(res, 403, { error: 'host' });
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    if (url.pathname === '/') {
      if (!keyOk(url.searchParams.get('k'))) return send(res, 403, 'Откройте «Антивор» ярлыком на рабочем столе.', 'text/plain; charset=utf-8');
      return send(res, 200, readFileSync(path.join(APP, 'pc', 'ui.html'), 'utf8'), 'text/html; charset=utf-8');
    }
    if (!url.pathname.startsWith('/api/') || !keyOk(req.headers['x-key'])) return send(res, 403, { error: 'key' });
    if (req.method !== 'GET' && !String(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, { error: 'json' });
    const cfg = loadConfig();

    if (url.pathname === '/api/status') {
      return send(res, 200, { running: Boolean(scanRunning(PATHS.lock)), log: tail(PATHS.log), schedule: cfg.schedule, task: await scheduleInfo(), server: cfg.server, browser: cfg.browser, hasToken: Boolean(cfg.token) });
    }
    if (url.pathname === '/api/run' && req.method === 'POST') return send(res, 200, { ok: startScan() });
    if (url.pathname === '/api/stop' && req.method === 'POST') return send(res, 200, { ok: stopScan() });
    if (url.pathname === '/api/schedule' && req.method === 'POST') {
      const b = await body(req);
      const time = String(b.time || cfg.schedule.time);
      try {
        if (b.enabled) await setSchedule(time); else await removeSchedule();
      } catch (e) { return send(res, 400, { error: e.message }); }
      cfg.schedule = { enabled: Boolean(b.enabled), time };
      saveConfig(cfg);
      return send(res, 200, { ok: true, task: await scheduleInfo() });
    }
    if (url.pathname === '/api/check' && req.method === 'POST') {
      try {
        const d = await remoteRepo(cfg.server, cfg.token).bundle();
        return send(res, 200, { ok: true, text: `Связь с сервером есть. Своих SKU: ${d.settings.mySkus.length}, запросов: ${d.settings.queries.length}, найденных копий: ${Object.keys(d.suspects).length}.` });
      } catch (e) { return send(res, 200, { ok: false, text: e.message }); }
    }
    return send(res, 404, { error: 'not found' });
  } catch (e) { console.error(e); return send(res, 500, { error: e.message }); }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') { openBrowser(URL_UI); console.log('«Антивор» уже открыт — показываю страницу.'); setTimeout(() => process.exit(0), 1500); return; }
  console.error(e); process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => {
  console.log('«Антивор» работает. Страница управления открыта в браузере.');
  console.log('Это окно можно свернуть. Если его закрыть, расписание и начатый прогон продолжат работать,');
  console.log('а страницу управления можно снова открыть ярлыком «Антивор».');
  openBrowser(URL_UI);
});
