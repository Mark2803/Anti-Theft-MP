// Сервер «Антивора». Node 22, без сторонних библиотек (браузер нужен только сканеру).
// Отдаёт страницу, пускает только по ссылке из «Менеджмента» (токен проверяется
// по базе сайта через psql, как у редактора rich-контента), показывает найденные
// копии, принимает отметки Марка (статус, дата жалобы, № обращения), выгружает CSV
// и запускает прогон робота вручную.
import http from 'node:http';
import { readFile, stat, open } from 'node:fs/promises';
import { mkdirSync, openSync, existsSync, copyFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createHmac, createHash, timingSafeEqual, randomBytes } from 'node:crypto';
import path from 'node:path';
import { ROOT, mskDate } from './src/common/env.js';
import { pgEnv } from './src/common/pg-env.js';
import { readJson, update } from './src/common/store.js';
import { decisionStats, learnModel, modelSummary } from './src/common/learn.js';
import { applyUserEdit, applyBulk, summarize, complaintText, STATUSES, newSuspect, sellersSummary } from './src/common/lifecycle.js';
import { localRepo, readAiKeys } from './src/ozon/repo.js';
import { suspectsCsv, exportList } from './src/common/csv.js';
import { SKU_TXT_LIMIT, ozonSkus, packSkus, skuTxtName, wbBySeller, wbSellerText } from './src/common/sku-txt.js';
import { normalizeProfile, profileGaps, claimGroups, markClaim, resetChecks, clearStage, restoreCleared, claimRows, claimStats, statsCsv, recheckTargets, claimStages } from './src/common/wb-claims.js';
import { mergeMatches, chooseSource, pickSource, SOURCE_MIN } from './src/common/sources.js';
import { refreshOwn, needsRefresh, localOwn, mergeOwn, excludeOwn } from './src/common/own-skus.js';
import { DIR, FILES, scanRunning } from './src/ozon/files.js';
import { APP_VERSION } from './src/common/version.js';
import { testVision, PROVIDERS, PROVIDER_IDS } from './src/common/ai-providers.js';
import { normalizeSettings, DEFAULT_SETTINGS, pagesForDay } from './src/ozon/settings.js';

const cfg = {
  port: Number(process.env.PORT || 3420),
  host: process.env.HOST || '127.0.0.1',
  noAuth: process.env.AUTH_DISABLED === '1',
  secret: process.env.SESSION_SECRET || '',
  db: process.env.DATABASE_URL || '',
  authSql: process.env.AUTH_SQL || '',
  ttlMin: Number(process.env.SESSION_TTL_MIN || 60),
  cookiePath: process.env.COOKIE_PATH || '/',
  shopName: process.env.SHOP_NAME || 'Чайный Мастер',
  // Ключ робота на компьютере Марка (приложение «Антивор» для Windows).
  agentToken: process.env.AGENT_TOKEN || '',
  // pc — робот работает только с компьютера: кнопки «Запустить» на сайте нет.
  runMode: process.env.RUN_MODE === 'pc' ? 'pc' : 'server',
};
const PUBLIC = path.join(ROOT, 'public');

if (cfg.noAuth && process.env.NODE_ENV === 'production') {
  console.error('AUTH_DISABLED=1 нельзя включать на рабочем сервере: «Антивор» окажется открыт всем.');
  process.exit(1);
}
let PG_ENV = null;
if (!cfg.noAuth) {
  const miss = [];
  if (cfg.secret.length < 32) miss.push('SESSION_SECRET (не короче 32 символов)');
  if (!cfg.db) miss.push('DATABASE_URL');
  if (!cfg.authSql.includes(":'t")) miss.push("AUTH_SQL (запрос с :'t' или :'th')");
  if (miss.length) { console.error(`Не хватает настроек в .env: ${miss.join(', ')}`); process.exit(1); }
  try { PG_ENV = pgEnv(cfg.db); } catch (e) { console.error(`DATABASE_URL: ${e.message}`); process.exit(1); }
}
mkdirSync(DIR, { recursive: true });

// --- Вход (как у редактора rich-контента) ---
const COOKIE = 'antitheft_s';
const sign = (v) => createHmac('sha256', cfg.secret).update(v).digest('base64url');
function makeSession() {
  const v = `${Date.now() + cfg.ttlMin * 60_000}.${randomBytes(8).toString('hex')}`;
  return `${v}.${sign(v)}`;
}
function validSession(req) {
  if (cfg.noAuth) return true;
  const raw = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
  if (!raw) return false;
  const val = raw.slice(COOKIE.length + 1);
  const i = val.lastIndexOf('.');
  if (i < 0) return false;
  const a = Buffer.from(val.slice(i + 1)); const b = Buffer.from(sign(val.slice(0, i)));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  return Number(val.split('.')[0]) > Date.now();
}
function checkToken(token) {
  return new Promise((resolve) => {
    if (!/^[A-Za-z0-9_-]{20,200}$/.test(token)) return resolve(false);
    const th = createHash('sha256').update(token).digest('hex');
    const p = spawn('psql', ['-X', '-q', '-tA', '-v', 'ON_ERROR_STOP=1', '-v', `t=${token}`, '-v', `th=${th}`],
      { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH, ...PG_ENV } });
    let out = ''; let err = '';
    const timer = setTimeout(() => { p.kill(); resolve(false); }, 8000);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(timer); console.error('psql не запустился:', e.message); resolve(false); });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) console.error('Проверка токена: ошибка запроса', err.trim().split('\n')[0]);
      resolve(code === 0 && out.trim().length > 0);
    });
    p.stdin.end(`${cfg.authSql.trim().replace(/;?\s*$/, ';')}\n`);
  });
}
// Ключ приложения на компьютере Марка: заголовок Authorization: Bearer AGENT_TOKEN.
function agentOk(req) {
  const got = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(cfg.agentToken);
  return cfg.agentToken.length >= 32 && got.length === want.length && timingSafeEqual(got, want);
}
const tries = new Map();
function tooMany(ip) {
  const now = Date.now();
  const list = (tries.get(ip) || []).filter((t) => now - t < 600_000);
  list.push(now); tries.set(ip, list);
  return list.length > 20;
}

// --- Ответы ---
const SEC = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' https://*.ozone.ru https://*.wbbasket.ru https://*.wbcontent.net data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
};
function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...SEC, ...extra });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}
const fail = (res, status, code, message) => {
  if (String(res.req?.url || '').includes('/mp-keys')) console.warn(`Ключи Ozon/WB: отказ ${status} — ${message}`);
  return send(res, status, { error: { code, message } });
};
async function readBody(req, limit = 256 * 1024) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw Object.assign(new Error('Слишком большой запрос'), { status: 413 }); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw Object.assign(new Error('Неверный JSON'), { status: 400 }); }
}

// --- Свои SKU из API Ozon/WB (03.12.2026): ключи «только чтение», список — для проверки TXT ---
async function readMpKeys() {
  const k = await readJson(FILES.mpKeys, {});
  return { ozon: k.ozon?.apiKey ? k.ozon : null, wb: k.wb?.token ? k.wb : null };
}
// Свой список: обновить по API, если старше 30 минут (force — сейчас). Возвращает { list, errors, keys }.
async function ownSkuList(force = false) {
  const keys = await readMpKeys();
  const saved = await readJson(FILES.ownSkus, {});
  if (!force && !needsRefresh(keys, saved)) return { list: saved, errors: [], keys };
  const { list, errors } = await refreshOwn(keys, saved);
  await update(FILES.ownSkus, {}, () => list);
  return { list, errors, keys };
}
function mpKeysInfo(keys, list = {}) {
  return {
    ozon: { set: Boolean(keys.ozon), clientId: keys.ozon?.clientId || '', tail: keys.ozon ? keys.ozon.apiKey.slice(-4) : '' },
    wb: { set: Boolean(keys.wb), tail: keys.wb ? keys.wb.token.slice(-4) : '' },
    own: { ozon: (list.ozon || []).length, wb: (list.wb || []).length, ozonAt: list.ozonAt || 0, wbAt: list.wbAt || 0 },
  };
}

// --- Данные Ozon ---
async function ozonState() {
  const settings = normalizeSettings(await readJson(FILES.settings, DEFAULT_SETTINGS));
  const suspects = Object.values(await readJson(FILES.suspects, {}));
  const originals = Object.values(await readJson(FILES.originals, {})).map((o) => ({ sku: o.sku, title: o.title, image: o.images?.[0]?.url || '', photos: o.images?.length || 0, updatedAt: o.updatedAt, group: o.group || '' }));
  const runs = (await readJson(FILES.runs, [])).slice(0, 30);
  // Прогон идёт: на сервере — жив процесс; на компьютере — состояние обновлялось последние 3 минуты.
  const pid = scanRunning();
  const saved = await readJson(FILES.run, {});
  const run = pid || (saved.running && Date.now() - (saved.at || 0) < 180_000) ? saved : { running: false };
  const order = { new: 0, confirmed: 1, complained: 2, dismissed: 3 };
  suspects.sort((a, b) => (a.state === 'removed') - (b.state === 'removed') || order[a.status] - order[b.status] || b.foundAt.localeCompare(a.foundAt) || b.photoPercent - a.photoPercent);
  for (const s of suspects) s.complaint = complaintText(s, cfg.shopName);
  const sellers = sellersSummary(suspects, await readJson(FILES.sellers, {}));
  const keys = await readAiKeys();
  const ai = { providers: Object.fromEntries(PROVIDER_IDS.map((id) => [id, { ...PROVIDERS[id], set: Boolean(keys[id]?.key), tail: keys[id]?.key ? keys[id].key.slice(-4) : '', folder: keys[id]?.folder || '' }])) };
  const mpKeys = mpKeysInfo(await readMpKeys(), await readJson(FILES.ownSkus, {}));
  return { today: mskDate(), version: APP_VERSION, ai, mpKeys, runMode: cfg.runMode, sellers, quality: decisionStats(suspects), learning: modelSummary(learnModel(suspects)), settings, plan: pagesForDay(settings), summary: summarize(suspects), summaryByMp: { ozon: summarize(suspects.filter((x) => x.mp !== 'wb')), wb: summarize(suspects.filter((x) => x.mp === 'wb')) }, suspects, originals, runs, run, statuses: STATUSES };
}

function startScan() {
  if (cfg.runMode === 'pc' || scanRunning()) return false;
  const out = openSync(path.join(DIR, 'manual-run.out'), 'w');
  const p = spawn(process.execPath, [path.join(ROOT, 'src/ozon/scan.js')], { cwd: ROOT, detached: true, stdio: ['ignore', out, out], env: process.env });
  p.unref();
  return true;
}

async function tail(file, bytes = 20_000) {
  try {
    const s = await stat(file);
    const fh = await open(file, 'r');
    const len = Math.min(bytes, s.size);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, s.size - len);
    await fh.close();
    return buf.toString('utf8');
  } catch { return ''; }
}

// --- Робот на компьютере: те же операции, что у сканера на сервере (src/ozon/repo.js) ---
const repo = localRepo();
async function agentApi(req, res, op) {
  if (op === 'bundle' && req.method === 'GET') return send(res, 200, await repo.bundle());
  if (req.method !== 'POST') return fail(res, 405, 'METHOD', 'Метод не поддерживается');
  const b = await readBody(req, 8 * 1024 * 1024);
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  switch (op) {
    case 'originals':
      if (!isObj(b.originals)) return fail(res, 400, 'BAD', 'Нет данных');
      await repo.saveOriginals(b.originals); return send(res, 200, { ok: true });
    case 'recheck':
      if (!/^(?:wb)?\d{5,12}$/.test(String(b.sku)) || !isObj(b.check)) return fail(res, 400, 'BAD', 'Нет данных');
      return send(res, 200, { suspect: await repo.recheck(String(b.sku), b.check, Number(b.minPhoto) || 60) });
    case 'suspects':
      if (!isObj(b.suspect) || !/^(?:wb)?\d{5,12}$/.test(String(b.suspect.sku))) return fail(res, 400, 'BAD', 'Нет данных');
      await repo.addSuspect(b.suspect); return send(res, 200, { ok: true });
    case 'seen':
      if (!isObj(b.seen)) return fail(res, 400, 'BAD', 'Нет данных');
      await repo.saveSeen(b.seen); return send(res, 200, { ok: true });
    case 'sellers':
      if (!/^[a-z0-9_.-]{1,120}$/i.test(String(b.slug)) || !isObj(b.patch)) return fail(res, 400, 'BAD', 'Нет данных');
      await repo.saveSeller(String(b.slug).toLowerCase(), b.patch); return send(res, 200, { ok: true });
    case 'runs':
      if (!isObj(b.run)) return fail(res, 400, 'BAD', 'Нет данных');
      await repo.addRun(b.run); return send(res, 200, { ok: true });
    case 'progress':
      await repo.progress(isObj(b.progress) ? b.progress : { running: false }, String(b.log || '').slice(0, 200_000), Boolean(b.reset));
      return send(res, 200, { ok: true });
    default: return fail(res, 404, 'NOT_FOUND', 'Не найдено');
  }
}

// --- Статика ---
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
async function serveStatic(res, urlPath) {
  const rel = decodeURIComponent(urlPath === '/' ? '/index.html' : urlPath);
  const full = path.join(PUBLIC, path.normalize(rel));
  if (!full.startsWith(PUBLIC + path.sep)) return fail(res, 404, 'NOT_FOUND', 'Не найдено');
  try {
    const s = await stat(full);
    if (!s.isFile()) throw new Error('dir');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...SEC });
    res.end(await readFile(full));
  } catch { fail(res, 404, 'NOT_FOUND', 'Не найдено'); }
}

// --- Маршруты ---
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  const ip = String(req.headers['x-real-ip'] || req.socket.remoteAddress || '');
  try {
    if (p === '/api/health') return send(res, 200, { ok: true });

    if (p === '/api/session' && req.method === 'POST') {
      if (cfg.noAuth) return send(res, 200, { ok: true });
      if (tooMany(ip)) return fail(res, 429, 'TOO_MANY', 'Слишком много попыток. Подождите 10 минут.');
      const { token } = await readBody(req, 4096);
      if (!(await checkToken(String(token || '')))) return fail(res, 401, 'BAD_TOKEN', 'Ссылка недействительна или устарела. Откройте «Антивор» заново из «Менеджмента».');
      return send(res, 200, { ok: true }, undefined, {
        'Set-Cookie': `${COOKIE}=${makeSession()}; Path=${cfg.cookiePath}; HttpOnly; Secure; SameSite=Strict; Max-Age=${cfg.ttlMin * 60}`,
      });
    }

    // API для робота на компьютере Марка: вход по ключу AGENT_TOKEN (заголовок Authorization: Bearer …).
    if (p.startsWith('/api/agent/')) {
      if (!agentOk(req)) {
        if (tooMany(ip)) return fail(res, 429, 'TOO_MANY', 'Слишком много попыток');
        return fail(res, 401, 'AGENT', 'Неверный ключ робота');
      }
      return agentApi(req, res, p.slice('/api/agent/ozon/'.length));
    }

    if (p.startsWith('/api/')) {
      // Вход: сессия из «Менеджмента» или ключ приложения на компьютере Марка (оно показывает ту же страницу).
      if (!validSession(req) && !agentOk(req)) return fail(res, 401, 'AUTH', 'Нужен вход через «Менеджмент»');
      if (req.method !== 'GET' && !String(req.headers['content-type'] || '').startsWith('application/json')) return fail(res, 415, 'TYPE', 'Нужен JSON');

      if (p === '/api/ozon/state' && req.method === 'GET') return send(res, 200, await ozonState());

      if (p === '/api/ozon/settings' && req.method === 'PUT') {
        const s = normalizeSettings(await readBody(req));
        if (!s.mySkus.length) return fail(res, 400, 'NO_SKU', 'Нужен хотя бы один свой SKU');
        await update(FILES.settings, {}, () => s);
        return send(res, 200, { ok: true, settings: s });
      }

      const m = p.match(/^\/api\/ozon\/suspects\/((?:wb)?\d{5,12})$/);
      if (m && req.method === 'PATCH') {
        const edit = await readBody(req);
        let found = false;
        await update(FILES.suspects, {}, (all) => { if (all[m[1]]) { found = true; all[m[1]] = applyUserEdit(all[m[1]], edit); } });
        return found ? send(res, 200, { ok: true }) : fail(res, 404, 'NOT_FOUND', 'Такой карточки нет в списке');
      }

      // Ключи API Ozon и WB «только чтение» (03.12.2026): по ним «Антивор» сам узнаёт свои SKU и убирает их из TXT.
      // { ozonClientId, ozonApiKey } и/или { wbToken }; { remove: 'ozon' | 'wb' } — удалить. Файл data/ozon/mp-keys.json (права 600).
      if (p === '/api/ozon/mp-keys' && req.method === 'POST') {
        const b = await readBody(req);
        // В журнал службы (journalctl -u anti-theft) — что пришло, без самих ключей: так видно, доходит ли сохранение.
        console.warn(`Ключи Ozon/WB: сохранение — Client-Id ${b.ozonClientId ? `${String(b.ozonClientId).trim().length} знаков` : 'пусто'}, ключ Ozon ${b.ozonApiKey ? `${String(b.ozonApiKey).trim().length} знаков` : 'пусто'}, токен WB ${b.wbToken ? `${String(b.wbToken).trim().length} знаков` : 'пусто'}${b.remove ? `, удалить ${b.remove}` : ''}`);
        const k = await readJson(FILES.mpKeys, {});
        // Чистим то, что часто прилипает при копировании: пробелы, кавычки, «Bearer », «Api-Key:».
        const clean = (v) => String(v ?? '').trim().replace(/^["'«]+|["'»]+$/g, '').replace(/^(bearer|api-key:?|client-id:?)\s+/i, '').trim();
        const clientId = clean(b.ozonClientId).replace(/\s+/g, '');
        const apiKey = clean(b.ozonApiKey);
        const token = clean(b.wbToken);
        if (b.remove === 'ozon') delete k.ozon;
        else if (b.remove === 'wb') delete k.wb;
        if (clientId || apiKey) {
          if (!/^\d{3,12}$/.test(clientId || k.ozon?.clientId || '')) return fail(res, 400, 'BAD', 'Client-Id Ozon — только цифры (в кабинете Ozon: Настройки → Seller API)');
          if (apiKey && (apiKey.length < 20 || /\s/.test(apiKey))) return fail(res, 400, 'BAD', 'Похоже, API-ключ Ozon вставлен не целиком');
          if (!apiKey && !k.ozon?.apiKey) return fail(res, 400, 'BAD', 'Вставьте и API-ключ Ozon');
          k.ozon = { clientId: clientId || k.ozon.clientId, apiKey: apiKey || k.ozon.apiKey, at: new Date().toISOString() };
        }
        if (token) {
          if (token.length < 20 || /\s/.test(token)) return fail(res, 400, 'BAD', 'Похоже, токен Wildberries вставлен не целиком');
          k.wb = { token, at: new Date().toISOString() };
        }
        writeFileSync(FILES.mpKeys, JSON.stringify(k), { mode: 0o600 });
        console.warn(`Ключи Ozon/WB: записаны (${FILES.mpKeys})`);
        // Новый ключ — сразу загрузить список своих (старый по этому маркетплейсу сбрасываем).
        await update(FILES.ownSkus, {}, (o) => ({ ...o, ...(apiKey || clientId || b.remove === 'ozon' ? { ozon: [], ozonAt: 0 } : {}), ...(token || b.remove === 'wb' ? { wb: [], wbAt: 0 } : {}) }));
        const own = await ownSkuList(true);
        console.warn(`Ключи Ozon/WB: своих SKU Ozon ${(own.list.ozon || []).length}, WB ${(own.list.wb || []).length}${own.errors.length ? `; ошибки: ${own.errors.join('; ')}` : ''}`);
        return send(res, 200, { ok: !own.errors.length, errors: own.errors, info: mpKeysInfo(own.keys, own.list) });
      }
      // «Проверить»: загрузить список своих SKU по сохранённым ключам прямо сейчас.
      if (p === '/api/ozon/mp-keys/test' && req.method === 'POST') {
        const own = await ownSkuList(true);
        return send(res, 200, { ok: !own.errors.length, errors: own.errors, info: mpKeysInfo(own.keys, own.list) });
      }

      // Ключи ИИ: у каждого провайдера свой (DeepSeek, Яндекс, OpenAI, Gemini, Claude). Марк меняет их в любой момент,
      // пустой ключ — удалить. Файл data/ozon/ai-keys.json (права 600), наружу — только последние 4 знака.
      if (p === '/api/ozon/ai-key' && req.method === 'POST') {
        const b = await readBody(req);
        const id = String(b.provider || '');
        if (!PROVIDER_IDS.includes(id)) return fail(res, 400, 'BAD', 'Неизвестный ИИ');
        const key = String(b.key || '').trim();
        const folder = String(b.folder || '').trim();
        if (key && (key.length < 10 || /\s/.test(key))) return fail(res, 400, 'BAD', 'Похоже, ключ вставлен не целиком');
        if (folder && !/^[a-z0-9]{10,40}$/i.test(folder)) return fail(res, 400, 'BAD', 'ID каталога Яндекса — латинские буквы и цифры (вида b1g…)');
        const keys = await readAiKeys();
        if (key) keys[id] = { key, folder: folder || keys[id]?.folder || '', at: new Date().toISOString() };
        else if (folder && keys[id]) keys[id].folder = folder;
        else delete keys[id];
        writeFileSync(FILES.aiKeys, JSON.stringify(keys), { mode: 0o600 });
        if (id === 'anthropic' && !key) writeFileSync(FILES.aiKey, '{}', { mode: 0o600 });
        return send(res, 200, { ok: true, set: Boolean(keys[id]?.key), tail: keys[id]?.key ? keys[id].key.slice(-4) : '' });
      }
      // «Проверить»: настоящий крошечный запрос с картинкой (ключ из поля, если вписан, иначе сохранённый).
      if (p === '/api/ozon/ai-key/test' && req.method === 'POST') {
        const b = await readBody(req);
        const id = String(b.provider || '');
        if (!PROVIDER_IDS.includes(id)) return fail(res, 400, 'BAD', 'Неизвестный ИИ');
        const saved = (await readAiKeys())[id] || {};
        const s = normalizeSettings(await readJson(FILES.settings, {}));
        return send(res, 200, await testVision({ provider: id, key: String(b.key || '').trim() || saved.key || '', folder: String(b.folder || '').trim() || saved.folder || '', model: String(b.model || '').trim() || s.aiModels[id] }));
      }

      // Очистить историю прогонов и журнал (находки и магазины не трогаем).
      if (p === '/api/ozon/runs/clear' && req.method === 'POST') {
        await update(FILES.runs, [], () => []);
        writeFileSync(FILES.log, '');
        return send(res, 200, { ok: true });
      }

      // «Начать заново» (просьба Марка 01.12.2026): стереть находки, магазины, отметки «проверено»,
      // историю прогонов и журнал. Настройки остаются всегда; свои карточки — по выбору.
      // Обучение на отметках «копия / не копия» хранится в самих находках — сбрасывается вместе с ними.
      if (p === '/api/ozon/reset' && req.method === 'POST') {
        const b = await readBody(req);
        if (b.confirm !== 'СБРОС') return fail(res, 400, 'BAD', 'Нужно подтверждение');
        const saved = await readJson(FILES.run, {});
        if (scanRunning() || (saved.running && Date.now() - (saved.at || 0) < 180_000)) return fail(res, 409, 'BUSY', 'Сейчас идёт прогон — дождитесь конца или остановите его');
        const backup = path.join(DIR, `backup-${new Date().toISOString().replace(/[:.]/g, '-')}`);
        mkdirSync(backup, { recursive: true });
        // Сброс — своего маркетплейса (02.12.2026, просьба Марка «одинаково на Ozon и ВБ»): вкладка Ozon стирает находки,
        // память, магазины и прогоны Ozon; вкладка ВБ — находки, память и прогоны ВБ. Другой маркетплейс не трогается.
        const wb = b.mp === 'wb';
        const isWbKey = (k) => /^wb/.test(k);
        const keepOther = {
          suspects: (all) => Object.fromEntries(Object.entries(all || {}).filter(([k, v]) => (wb ? !(isWbKey(k) || v?.mp === 'wb') : isWbKey(k) || v?.mp === 'wb'))),
          seen: (all) => Object.fromEntries(Object.entries(all || {}).filter(([k]) => (wb ? !isWbKey(k) : isWbKey(k)))),
          runs: (all) => (all || []).filter((r) => (wb ? !/Wildberries/.test(r?.where || '') : /Wildberries/.test(r?.where || ''))),
          sellers: () => ({}),
          originals: () => ({}),
        };
        const names = wb ? ['suspects', 'seen', 'runs'] : ['suspects', 'seen', 'sellers', 'runs', ...(b.keepOriginals === false ? ['originals'] : [])];
        for (const n of names) {
          if (existsSync(FILES[n])) copyFileSync(FILES[n], path.join(backup, path.basename(FILES[n])));
          await update(FILES[n], n === 'runs' ? [] : {}, (cur) => keepOther[n](cur));
        }
        writeFileSync(FILES.run, JSON.stringify({ running: false }));
        if (!wb) writeFileSync(FILES.log, '');
        return send(res, 200, { ok: true, cleared: names, backup: path.basename(backup) });
      }

      // Сразу несколько карточек: копия / не копия / жалоба подана / архив / удалить из списка.
      if (p === '/api/ozon/suspects/bulk' && req.method === 'POST') {
        const b = await readBody(req);
        const skus = (Array.isArray(b.skus) ? b.skus : []).map(String).filter((x) => /^(?:wb)?\d{5,12}$/.test(x)).slice(0, 2000);
        if (!skus.length) return fail(res, 400, 'BAD', 'Не выбрано ни одной карточки');
        let r;
        await update(FILES.suspects, {}, (all) => { r = applyBulk(all, skus, String(b.action || '')); });
        // Удалённые насовсем робот больше не предлагает (иначе нашёл бы их снова в следующий прогон).
        if (r.deleted.length) {
          const day = mskDate();
          await update(FILES.seen, {}, (seen) => { for (const sku of r.deleted) seen[sku] = { img: '', at: day, v: 2, deleted: true }; });
        }
        return send(res, 200, { ok: true, ...r });
      }

      // Магазин: отметить нарушителем / не нарушителем / проверить целиком в следующий прогон.
      const ms = p.match(/^\/api\/ozon\/sellers\/([a-z0-9_.-]{1,120})$/i);
      if (ms && req.method === 'PATCH') {
        const b = await readBody(req);
        const patch = {};
        if (b.status !== undefined) { if (!['thief', 'ok', ''].includes(b.status)) return fail(res, 400, 'BAD', 'Неизвестный статус'); patch.status = b.status; }
        if (b.rescan !== undefined) patch.rescan = Boolean(b.rescan);
        if (b.name !== undefined) patch.name = String(b.name).slice(0, 120);
        await repo.saveSeller(ms[1].toLowerCase(), patch);
        return send(res, 200, { ok: true });
      }

      // Добавить копию вручную (нашли сами): робот будет её перепроверять.
      if (p === '/api/ozon/suspects' && req.method === 'POST') {
        const b = await readBody(req);
        const nm = String(b.sku || '').trim().replace(/^wb/i, ''); const orig = String(b.originalSku || '').trim();
        const wb = b.mp === 'wb'; // копия на Wildberries (02.12.2026): ключ wb<артикул>, как у находок робота ВБ
        if (!/^\d{5,12}$/.test(nm) || !/^\d{5,12}$/.test(orig)) return fail(res, 400, 'BAD_SKU', `Нужны ${wb ? 'артикул копии ВБ' : 'SKU копии'} и SKU своего оригинала (только цифры)`);
        const sku = wb ? `wb${nm}` : nm;
        await update(FILES.suspects, {}, (all) => {
          if (all[sku]) throw Object.assign(new Error('Эта карточка уже в списке'), { status: 409 });
          const s = newSuspect({ sku, source: 'добавлена вручную', match: { photo: 0, text: 0 }, product: { title: String(b.title || '').slice(0, 300) }, original: { sku: orig } });
          s.status = 'confirmed'; s.lastCheckAt = '';
          if (wb) Object.assign(s, { mp: 'wb', nm, url: `https://www.wildberries.ru/catalog/${nm}/detail.aspx` });
          all[sku] = s;
        });
        return send(res, 200, { ok: true });
      }

      if (p === '/api/ozon/run' && req.method === 'POST') {
        return startScan() ? send(res, 200, { ok: true }) : fail(res, 409, 'RUNNING', 'Прогон уже идёт');
      }
      if (p === '/api/ozon/log' && req.method === 'GET') return send(res, 200, { text: await tail(FILES.log) });

      if (p === '/api/ozon/export.csv' && req.method === 'GET') {
        const st = url.searchParams.get('view') || 'all';
        // mp=ozon / mp=wb — только находки этого маркетплейса (вкладка страницы); без mp — все.
        const mp = url.searchParams.get('mp');
        let list = exportList(await readJson(FILES.suspects, {}), st);
        if (mp === 'wb' || mp === 'ozon') list = list.filter((x) => (x.mp === 'wb') === (mp === 'wb'));
        return send(res, 200, suspectsCsv(list), 'text/csv; charset=utf-8', { 'Content-Disposition': `attachment; filename="antivor-${mp === 'wb' ? 'wb' : 'ozon'}-${st}-${mskDate()}.csv"` });
      }

      // SKU копий в TXT (через пробел, не больше SKU_TXT_LIMIT символов в файле).
      // Без part — список файлов (JSON), с part=N — сам N-й файл.
      if (p === '/api/ozon/export-sku' && req.method === 'GET') {
        const st = url.searchParams.get('view') || 'all';
        const mp = url.searchParams.get('mp') === 'wb' ? 'wb' : 'ozon'; // ВБ — артикулы находок ВБ (02.12.2026)
        const all = exportList(await readJson(FILES.suspects, {}), st).filter((x) => (x.mp === 'wb' || /^wb/.test(String(x.sku))) === (mp === 'wb'));
        // Последний этап (03.12.2026): свои SKU в файл не попадают — сверка со списком из API Ozon/WB (ключи «только чтение») и с настройками.
        const settings = normalizeSettings(await readJson(FILES.settings, DEFAULT_SETTINGS));
        const own = await ownSkuList();
        const { kept: list, removed } = excludeOwn(all, mp, mergeOwn(own.list, localOwn(settings, await readJson(FILES.originals, {}))));
        if (removed.length) console.warn(`TXT ${mp}: убраны свои SKU (${removed.length}): ${removed.map((r) => r.code).join(' ')}`);
        const day = mskDate();
        // Ozon — SKU подряд по файлам (не больше 1000 символов); ВБ (04.12.2026) — один файл: продавец за продавцом
        // (название магазина, номер, его артикулы-копии), между продавцами пустые строки.
        const groups = mp === 'wb' ? wbBySeller(list) : [];
        const wbText = mp === 'wb' ? wbSellerText(list) : '';
        const files = mp === 'wb'
          ? (wbText ? [{ name: skuTxtName(st, day, 1, mp).replace(/-1\.txt$/, '.txt'), text: wbText, count: groups.reduce((t, g) => t + g.nms.length, 0) }] : [])
          : packSkus(ozonSkus(list)).map((text, i) => ({ name: skuTxtName(st, day, i + 1, mp), text, count: text.split(' ').length }));
        const part = url.searchParams.get('part');
        if (part === null) {
          return send(res, 200, {
            limit: SKU_TXT_LIMIT,
            files: files.map((f) => ({ name: f.name, chars: f.text.length, count: f.count })),
            sellers: mp === 'wb' ? groups.length : undefined,
            removed,
            // Проверка по API этого маркетплейса: ключа нет / ошибка (взят прошлый список) / всё хорошо.
            ownCheck: {
              configured: Boolean(mp === 'wb' ? own.keys.wb : own.keys.ozon),
              count: (own.list[mp] || []).length,
              errors: own.errors.filter((e) => e.startsWith(mp === 'wb' ? 'Wildberries' : 'Ozon')),
            },
          });
        }
        const n = Number(part);
        if (!Number.isInteger(n) || n < 1 || n > files.length) return fail(res, 404, 'NOT_FOUND', 'Нет такого файла');
        const f = files[n - 1];
        const ascii = f.name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
        return send(res, 200, f.text, 'text/plain; charset=utf-8', { 'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.name)}` });
      }

      // Жалобы на продавцов ВБ (04.12.2026). Кто в жалобах: находки ВБ со статусом «Копия, жалобы нет» (после «Проверки
      // глазами»), без своих артикулов. Документы (PDF) и заполнение формы ВБ делает приложение на компьютере Марка.
      if (p.startsWith('/api/ozon/wb-claims')) {
        const readyGroups = async () => {
          const settings = normalizeSettings(await readJson(FILES.settings, DEFAULT_SETTINGS));
          const own = await ownSkuList();
          const all = Object.values(await readJson(FILES.suspects, {})).filter((x) => x.mp === 'wb' || /^wb/.test(String(x.sku)));
          const { kept } = excludeOwn(all, 'wb', mergeOwn(own.list, localOwn(settings, await readJson(FILES.originals, {}))));
          const src = await readJson(FILES.wbSources, {});
          // Выбранный исходник + другие версии того же макета (другие файлы из тройки от 60 %) — для «права-исходники.pdf».
          return claimGroups(kept, new Set(), (sku) => {
            const s = pickSource(src[sku]);
            return s && { ...s, versions: (src[sku]?.top || []).filter((t) => t.rel !== s.rel && t.score >= SOURCE_MIN).slice(0, 4).map((t) => ({ rel: t.rel, date: t.date || '' })) };
          });
        };
        if (p === '/api/ozon/wb-claims' && req.method === 'GET') {
          const profile = normalizeProfile(await readJson(FILES.wbClaimProfile, {}));
          const { groups, noSeller } = await readyGroups();
          const log = await readJson(FILES.wbClaims, {});
          const suspects = await readJson(FILES.suspects, {});
          return send(res, 200, {
            profile, gaps: profileGaps(profile), today: mskDate(),
            rows: claimRows(log, mskDate()),
            stats: claimStats(log, suspects),
            // Шесть этапов (06.12.2026): сколько ждёт на каждом — для плашек этапов на вкладке ВБ.
            stages: claimStages(suspects, log, groups, profileGaps(profile)),
            ready: groups.map((g) => ({ key: g.key, id: g.id, name: g.name, count: g.items.length })), noSeller,
          });
        }
        // Исходники (04.12.2026): что робот подобрал к каждой копии и что выбрал Марк — для просмотра в блоке жалоб.
        if (p === '/api/ozon/wb-claims/sources' && req.method === 'GET') {
          const { groups } = await readyGroups();
          const src = await readJson(FILES.wbSources, {});
          return send(res, 200, {
            sellers: groups.map((g) => ({
              key: g.key, name: g.name,
              items: g.items.map((x) => ({ sku: x.sku, nm: x.nm, url: x.url, title: x.title, theirs: x.theirs, photo: x.photo, source: x.source, top: src[x.sku]?.top || [], confirmed: Boolean(src[x.sku]?.confirmed), at: src[x.sku]?.at || '' })),
            })),
          });
        }
        // Робот на ПК присылает подбор: { matches: { [sku]: { theirs, top: [{ rel, score, date, camera, kind, mtime }] } } }.
        if (p === '/api/ozon/wb-claims/sources' && req.method === 'POST') {
          const b = await readBody(req);
          const matches = Object.fromEntries(Object.entries(b.matches || {}).filter(([k]) => /^wb\d{5,12}$/.test(k)).slice(0, 5000));
          const st = await update(FILES.wbSources, {}, (cur) => mergeMatches(cur, matches));
          return send(res, 200, { ok: true, count: Object.keys(matches).length, total: Object.keys(st).length });
        }
        // Выбор Марка: { sku, rel } — этот файл; { sku, none: true } — без исходника; { sku, confirm: true } — подтвердить
        // подбор робота; { sku } — вернуть подбор робота.
        if (p === '/api/ozon/wb-claims/source' && req.method === 'POST') {
          const b = await readBody(req);
          const sku = String(b.sku || '');
          if (!/^wb\d{5,12}$/.test(sku)) return fail(res, 400, 'BAD', 'Не указана находка ВБ');
          const rel = String(b.rel || '').trim().slice(0, 500);
          const st = await update(FILES.wbSources, {}, (cur) => chooseSource(cur, sku, { rel, none: Boolean(b.none), confirm: Boolean(b.confirm) }));
          return send(res, 200, { ok: true, source: pickSource(st[sku]), rec: st[sku] });
        }
        if (p === '/api/ozon/wb-claims/batch' && req.method === 'GET') {
          const { groups, noSeller } = await readyGroups();
          return send(res, 200, { profile: normalizeProfile(await readJson(FILES.wbClaimProfile, {})), day: mskDate(), groups, noSeller, log: await readJson(FILES.wbClaims, {}) });
        }
        // Статистика по продавцам и артикулам — в Excel.
        if (p === '/api/ozon/wb-claims/stats.csv' && req.method === 'GET') {
          const csv = statsCsv(claimStats(await readJson(FILES.wbClaims, {}), await readJson(FILES.suspects, {})));
          return send(res, 200, csv, 'text/csv; charset=utf-8', { 'Content-Disposition': `attachment; filename="antivor-wb-claims-${mskDate()}.csv"` });
        }
        // Сценарий «перепроверить уже найденное»: список карточек ВБ (жалоба подана / подтверждённые), робот на ПК открывает их.
        if (p === '/api/ozon/wb-claims/recheck-list' && req.method === 'GET') {
          return send(res, 200, { items: recheckTargets(await readJson(FILES.suspects, {}), { onlyComplained: url.searchParams.get('only') === 'complained' }) });
        }
        if (p === '/api/ozon/wb-claims/profile' && req.method === 'PUT') {
          const profile = normalizeProfile(await readBody(req));
          if (profile.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profile.email)) return fail(res, 400, 'BAD', 'Проверьте e-mail');
          await update(FILES.wbClaimProfile, {}, () => profile);
          return send(res, 200, { ok: true, profile, gaps: profileGaps(profile) });
        }
        // Разделы 4 и 5 (23.12.2026): reset-checks — снять «Проверено» / «Подписано» / «Ошибки» у всех, кто ещё не отправлен;
        // clear { stage } — убрать продавцов из списка; restore — вернуть убранных. Сначала — копия журнала.
        const mass = p.match(/^\/api\/ozon\/wb-claims\/(reset-checks|clear|restore)$/);
        if (mass && req.method === 'POST') {
          const b = await readBody(req);
          if (b.confirm !== true) return fail(res, 400, 'BAD', 'Нужно подтверждение');
          if (mass[1] === 'clear' && !['prepare', 'sign'].includes(b.stage)) return fail(res, 400, 'BAD', 'Очищаются только разделы 4 и 5');
          const ready = mass[1] === 'clear' ? (await readyGroups()).groups : [];
          const backup = path.join(DIR, `backup-${new Date().toISOString().replace(/[:.]/g, '-')}`);
          mkdirSync(backup, { recursive: true });
          if (existsSync(FILES.wbClaims)) copyFileSync(FILES.wbClaims, path.join(backup, path.basename(FILES.wbClaims)));
          let count = 0;
          await update(FILES.wbClaims, {}, (cur) => {
            const r = mass[1] === 'clear' ? clearStage(cur, b.stage, mskDate(), ready) : mass[1] === 'restore' ? restoreCleared(cur, mskDate()) : resetChecks(cur, mskDate());
            count = r.count; return r.log;
          });
          return send(res, 200, { ok: true, count, backup: path.basename(backup) });
        }
        if (p === '/api/ozon/wb-claims/mark' && req.method === 'POST') {
          const b = await readBody(req);
          const key = String(b.key || '').slice(0, 200);
          if (!key) return fail(res, 400, 'BAD', 'Не указан продавец');
          const day = mskDate();
          const log = await update(FILES.wbClaims, {}, (cur) => {
            if (!cur[key] && b.action !== 'prepared') throw Object.assign(new Error('Такого продавца нет в журнале жалоб'), { status: 404 });
            return markClaim(cur, key, String(b.action || ''), { day, date: b.date, ticket: b.ticket, note: b.note, name: b.name, id: b.id, nms: b.nms, folder: b.folder });
          });
          // «Подано»: находки этого продавца — «Жалоба подана» с датой (и номером), как при ручной отметке.
          if (b.action === 'filed') {
            const e = log[key];
            await update(FILES.suspects, {}, (all) => {
              for (const nm of e.nms || []) {
                const k = `wb${nm}`;
                if (all[k] && all[k].status !== 'dismissed') all[k] = applyUserEdit(all[k], { complaintDate: e.filedAt, ...(e.ticket ? { ticket: e.ticket } : {}) });
              }
            });
          }
          return send(res, 200, { ok: true, entry: log[key] });
        }
        return fail(res, 404, 'NOT_FOUND', 'Не найдено');
      }

      if (p === '/api/wb/state' && req.method === 'GET') return send(res, 200, { ready: false });
      return fail(res, 404, 'NOT_FOUND', 'Не найдено');
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'METHOD', 'Метод не поддерживается');
    return serveStatic(res, p);
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    return fail(res, status, 'ERROR', status === 500 ? 'Внутренняя ошибка сервера' : e.message);
  }
});

server.listen(cfg.port, cfg.host, () => {
  console.log(`«Антивор»: http://${cfg.host}:${cfg.port}/ ${cfg.noAuth ? '(без входа — только для проверки на своём компьютере)' : ''}`);
});
