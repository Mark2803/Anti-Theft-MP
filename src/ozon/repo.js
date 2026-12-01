// Где робот берёт и куда складывает данные.
//  localRepo  — файлы data/ozon/ на этом же компьютере (сервер);
//  remoteRepo — те же данные на сервере через API «Антивора» (робот на компьютере Марка).
// Сканер работает с обоими одинаково.
import { appendFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { readJson, update } from '../common/store.js';
import { applyRecheck } from '../common/lifecycle.js';
import { normalizeSettings } from './settings.js';
import { DIR, FILES } from './files.js';

// Ключи ИИ по провайдерам (+ перенос старого единственного ключа Claude).
export async function readAiKeys() {
  const keys = await readJson(FILES.aiKeys, {});
  if (!keys.anthropic) { const old = await readJson(FILES.aiKey, {}); if (old.key) keys.anthropic = { key: old.key, at: old.at || '' }; }
  return keys;
}

export function localRepo() {
  mkdirSync(DIR, { recursive: true });
  return {
    async bundle() {
      return {
        settings: normalizeSettings(await readJson(FILES.settings, {})),
        originals: await readJson(FILES.originals, {}),
        suspects: await readJson(FILES.suspects, {}),
        seen: await readJson(FILES.seen, {}),
        sellers: await readJson(FILES.sellers, {}),
        // Выбранный ИИ и его ключ — робот на компьютере получает их вместе с данными (вход по ключу робота).
        ai: await (async () => {
          const s = normalizeSettings(await readJson(FILES.settings, {}));
          const k = (await readAiKeys())[s.aiProvider];
          return s.aiProvider !== 'none' && k?.key ? { provider: s.aiProvider, key: k.key, folder: k.folder || '', model: s.aiModels[s.aiProvider] } : null;
        })(),
      };
    },
    async saveOriginals(originals) { await update(FILES.originals, {}, (cur) => ({ ...cur, ...originals })); },
    async recheck(sku, check, minPhoto) {
      const all = await update(FILES.suspects, {}, (cur) => { if (cur[sku]) cur[sku] = applyRecheck(cur[sku], check, { minPhoto }); });
      return all[sku] || null;
    },
    async addSuspect(s) { await update(FILES.suspects, {}, (cur) => { if (!cur[s.sku]) cur[s.sku] = s; }); },
    async saveSeen(seen) { await update(FILES.seen, {}, (cur) => ({ ...cur, ...seen })); },
    async saveSeller(slug, patch) { await update(FILES.sellers, {}, (cur) => { cur[slug] = { ...(cur[slug] || {}), ...patch }; }); },
    async addRun(run) { await update(FILES.runs, [], (runs) => [run, ...runs].slice(0, 90)); },
    async progress(p, logText = '', resetLog = false) {
      writeFileSync(FILES.run, JSON.stringify({ ...p, at: Date.now() }));
      if (resetLog) writeFileSync(FILES.log, '');
      if (logText) appendFileSync(FILES.log, logText);
    },
  };
}

// API на сервере. base — адрес «Антивора», например https://tea-master-team.ru/management/anti-theft
export function remoteRepo(base, token) {
  const root = String(base).replace(/\/+$/, '');
  const call = async (p, method = 'GET', body) => {
    let last;
    for (let i = 0; i < 4; i++) {
      try {
        const res = await fetch(`${root}/api/agent/ozon/${p}`, {
          method,
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(60_000),
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 401) throw Object.assign(new Error('Сервер не принял ключ робота (AGENT_TOKEN). Переустановите приложение с верным ключом.'), { fatal: true });
        if (!res.ok) throw new Error(data?.error?.message || `сервер ответил ${res.status}`);
        return data;
      } catch (e) {
        if (e.fatal) throw e;
        last = e;
        await new Promise((r) => setTimeout(r, 3000 * (i + 1)));
      }
    }
    throw new Error(`Нет связи с сервером «Антивора»: ${last?.message}`);
  };
  return {
    bundle: () => call('bundle'),
    saveOriginals: (originals) => call('originals', 'POST', { originals }),
    recheck: async (sku, check, minPhoto) => (await call('recheck', 'POST', { sku, check, minPhoto })).suspect,
    addSuspect: (suspect) => call('suspects', 'POST', { suspect }),
    saveSeen: (seen) => call('seen', 'POST', { seen }),
    saveSeller: (slug, patch) => call('sellers', 'POST', { slug, patch }),
    addRun: (run) => call('runs', 'POST', { run }),
    progress: (p, logText = '', resetLog = false) => call('progress', 'POST', { progress: p, log: logText, reset: resetLog }),
  };
}
