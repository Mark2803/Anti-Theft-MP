// Последняя проверка перед выгрузкой TXT (03.12.2026, просьба Марка «чтобы я сам на себя случайно не пожаловался»):
// из списка SKU копий убираются СВОИ SKU Ozon и свои артикулы Wildberries.
//
// Откуда берутся свои SKU:
//  1) «Менеджмент» → «Товары и остатки» (бывшая «Себестоимость», репозиторий Managment):
//     GET /management/api/own-skus → { data: { ozon: [...], wb: [...] } } — SKU Ozon и артикулы WB всех своих товаров
//     (колонки «SKU Ozon» и «Артикул WB» листа «Себестоимость» + свежие данные Ozon/WB по API).
//     Адрес — OWN_SKUS_URL, ключ — OWN_SKUS_TOKEN (заголовок X-Service-Token), тот же ключ в .env Менеджмента.
//  2) То, что «Антивор» и так знает: свои SKU из настроек, свои карточки (originals), свои артикулы ВБ из настроек.
//  3) Свой магазин: находка, у которой продавец — один из «своих продавцов» из настроек, тоже убирается.
// Если «Менеджмент» не ответил — выгрузка идёт по пунктам 2–3, а страница предупреждает об этом.

const CACHE_MS = 10 * 60_000; // список своих SKU меняется редко: спрашиваем «Менеджмент» не чаще раза в 10 минут
let cache = null;

const digits = (v) => String(v ?? '').trim().replace(/^wb/i, '');
const skuSet = (arr, re) => new Set((Array.isArray(arr) ? arr : []).map(digits).filter((x) => re.test(x)));

// Спросить «Менеджмент». Возвращает { ok, ozon: Set, wb: Set, error? }. Ошибки не бросает.
export async function fetchOwnSkus({ url, token, fetchImpl = fetch, timeoutMs = 15_000, now = Date.now(), useCache = true } = {}) {
  if (!url) return { ok: false, ozon: new Set(), wb: new Set(), error: 'не настроено (OWN_SKUS_URL в .env)' };
  if (useCache && cache && cache.url === url && now - cache.at < CACHE_MS) return cache.result;
  let result;
  try {
    const r = await fetchImpl(url, { headers: { 'X-Service-Token': token || '', Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) throw new Error(`«Менеджмент» ответил ${r.status}`);
    const body = await r.json();
    const d = body?.data ?? body;
    const ozon = skuSet(d?.ozon, /^\d{5,12}$/);
    const wb = skuSet(d?.wb, /^\d{4,12}$/);
    if (!ozon.size && !wb.size) throw new Error('«Менеджмент» прислал пустой список своих SKU');
    result = { ok: true, ozon, wb };
    cache = { url, at: now, result };
  } catch (e) {
    const error = e?.name === 'TimeoutError' ? '«Менеджмент» не ответил вовремя' : String(e?.message || e);
    // Не ответил — берём последний полученный список (если был): лучше старый список своих, чем никакого.
    const last = cache?.url === url ? cache.result : null;
    result = { ok: false, ozon: last?.ozon ?? new Set(), wb: last?.wb ?? new Set(), error: last ? `${error}; взят список от ${new Date(cache.at).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })} МСК` : error };
  }
  return result;
}

export function clearOwnSkusCache() { cache = null; }

const norm = (s) => String(s ?? '').trim().toLowerCase();

// Свои SKU, которые «Антивор» знает сам (настройки и свои карточки).
export function localOwn(settings = {}, originals = {}) {
  const ozon = skuSet([...(settings.mySkus || []), ...Object.keys(originals || {})], /^\d{5,12}$/);
  const wb = skuSet(settings.wb?.myNms || [], /^\d{4,12}$/);
  const sellers = new Set([...(settings.mySellers || []), ...(settings.wb?.mySellers || [])].map(norm).filter(Boolean));
  return { ozon, wb, sellers };
}

// Код находки для сверки: Ozon — SKU, ВБ — артикул без «wb».
const codeOf = (s, mp) => (mp === 'wb' ? digits(s?.nm ?? s?.sku) : String(s?.sku ?? '').trim());

// Продавец находки — свой? (название, slug из ссылки /seller/<slug>/ или номер продавца ВБ)
function ownSeller(s, sellers) {
  if (!sellers.size) return false;
  const slug = (String(s?.sellerUrl || '').match(/\/seller\/([^/?#]+)/) || [])[1];
  return [s?.seller, slug, s?.sellerId].some((v) => v !== undefined && v !== null && sellers.has(norm(v)));
}

// Главная проверка: делит находки на «оставить» и «убрано — это ваш товар».
// own = { ozon: Set, wb: Set, sellers: Set }. Возвращает { kept, removed: [{ code, why }] }.
export function excludeOwn(list, mp, own) {
  const ids = mp === 'wb' ? own.wb : own.ozon;
  const kept = [];
  const removed = [];
  for (const s of list || []) {
    const code = codeOf(s, mp);
    if (code && ids.has(code)) removed.push({ code, why: 'ваш SKU' });
    else if (ownSeller(s, own.sellers)) removed.push({ code, why: 'ваш магазин' });
    else kept.push(s);
  }
  return { kept, removed };
}

// Объединить свои SKU из «Менеджмента» и из «Антивора».
export function mergeOwn(remote, local) {
  return {
    ozon: new Set([...(remote?.ozon || []), ...local.ozon]),
    wb: new Set([...(remote?.wb || []), ...local.wb]),
    sellers: local.sellers,
  };
}
