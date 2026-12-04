// Последняя проверка перед выгрузкой TXT (03.12.2026, просьба Марка «чтобы я сам на себя случайно не пожаловался»):
// из списка SKU копий убираются СВОИ SKU Ozon и свои артикулы Wildberries.
//
// Откуда берутся свои SKU (решение Марка 03.12.2026: «Антивор» сам, без «Менеджмента»):
//  1) API Ozon и WB с ключами «только чтение», которые Марк вписывает в настройки «Антивора»
//     (файл data/ozon/mp-keys.json, права 600, наружу — последние 4 знака):
//     Ozon — /v3/product/list (все товары) + /v3/product/info/list (sku, fbo_sku, fbs_sku, sources[].sku);
//     WB — content-api /content/v2/get/cards/list (nmID всех карточек).
//     Список хранится в data/ozon/own-skus.json и обновляется не чаще раза в 30 минут; если API не ответил — берётся прошлый.
//  2) То, что «Антивор» и так знает: свои SKU из настроек, свои карточки (originals), свои артикулы ВБ из настроек.
//  3) Свой магазин: находка, у которой продавец — один из «своих продавцов» из настроек, тоже убирается.

export const OWN_REFRESH_MS = 30 * 60_000;
const OZON = 'https://api-seller.ozon.ru';
const WB_CARDS = 'https://content-api.wildberries.ru/content/v2/get/cards/list';

const digits = (v) => String(v ?? '').trim().replace(/^wb/i, '');
const skuSet = (arr, re) => new Set([...(arr || [])].map(digits).filter((x) => re.test(x)));
const OZON_RE = /^\d{5,12}$/;
const WB_RE = /^\d{4,12}$/;

// Запрос к API с понятной причиной ошибки по-русски (ключ в текст не попадает).
async function call(fetchImpl, name, url, headers, body) {
  let r;
  try {
    r = await fetchImpl(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  } catch (e) {
    throw new Error(`${name}: нет связи (${e?.name === 'TimeoutError' ? 'не ответил за минуту' : e?.message || 'ошибка сети'})`);
  }
  if (r.ok) return r.json();
  if (r.status === 401 || r.status === 403) throw new Error(`${name}: ключ не принят (${r.status}) — проверьте, что он вставлен целиком и не отозван`);
  if (r.status === 429) throw new Error(`${name}: слишком много запросов, попробуйте через минуту`);
  throw new Error(`${name}: ошибка ${r.status}`);
}

// Все SKU Ozon одного товара из /v3/product/info/list.
export function ozonSkusOf(item) {
  return [item?.sku, item?.fbo_sku, item?.fbs_sku, ...(item?.sources || []).map((s) => s?.sku)]
    .map((v) => String(v ?? '').trim()).filter((v) => OZON_RE.test(v));
}

// Свои SKU Ozon по API продавца.
export async function ozonOwnSkus({ clientId, apiKey }, fetchImpl = fetch) {
  const h = { 'Client-Id': clientId, 'Api-Key': apiKey };
  const ids = [];
  let last = '';
  for (let page = 0; page < 100; page++) {
    const d = await call(fetchImpl, 'Ozon', `${OZON}/v3/product/list`, h, { filter: { visibility: 'ALL' }, last_id: last, limit: 1000 });
    const items = d?.result?.items || [];
    for (const i of items) if (i?.product_id) ids.push(i.product_id);
    last = d?.result?.last_id || '';
    if (!last || items.length < 1000) break;
  }
  const out = new Set();
  for (let i = 0; i < ids.length; i += 1000) {
    const d = await call(fetchImpl, 'Ozon', `${OZON}/v3/product/info/list`, h, { product_id: ids.slice(i, i + 1000) });
    for (const it of d?.items || []) for (const s of ozonSkusOf(it)) out.add(s);
  }
  return out;
}

// Свои артикулы WB (nmID всех карточек).
export async function wbOwnNms({ token }, fetchImpl = fetch) {
  const out = new Set();
  let cursor = {};
  for (let page = 0; page < 100; page++) {
    const d = await call(fetchImpl, 'Wildberries', WB_CARDS, { Authorization: token }, { settings: { sort: { ascending: true }, cursor: { limit: 100, ...cursor }, filter: { withPhoto: -1 } } });
    const cards = d?.cards || [];
    for (const c of cards) if (c?.nmID) out.add(String(c.nmID));
    if (cards.length < 100 || !d?.cursor?.nmID) break;
    cursor = { updatedAt: d.cursor.updatedAt, nmID: d.cursor.nmID };
  }
  return out;
}

// Обновить список своих по API. keys = { ozon?: { clientId, apiKey }, wb?: { token } }, saved — прошлый список
// ({ ozon: [], wb: [], ozonAt, wbAt }). Ошибка одного маркетплейса не ломает другой: для него остаётся прошлый список.
export async function refreshOwn(keys = {}, saved = {}, { fetchImpl = fetch, now = Date.now() } = {}) {
  const list = { ozon: saved.ozon || [], wb: saved.wb || [], ozonAt: saved.ozonAt || 0, wbAt: saved.wbAt || 0 };
  const errors = [];
  const jobs = [];
  if (keys.ozon?.clientId && keys.ozon?.apiKey) {
    jobs.push(ozonOwnSkus(keys.ozon, fetchImpl).then((s) => {
      if (!s.size) throw new Error('Ozon: товаров не найдено — проверьте Client-Id');
      list.ozon = [...s].sort(); list.ozonAt = now;
    }).catch((e) => { errors.push(e.message); }));
  }
  if (keys.wb?.token) {
    jobs.push(wbOwnNms(keys.wb, fetchImpl).then((s) => {
      if (!s.size) throw new Error('Wildberries: карточек не найдено');
      list.wb = [...s].sort(); list.wbAt = now;
    }).catch((e) => { errors.push(e.message); }));
  }
  await Promise.all(jobs);
  return { list, errors };
}

// Нужно ли обновить список: ключ есть, а список по нему старше 30 минут или ещё не загружался.
export function needsRefresh(keys = {}, saved = {}, now = Date.now()) {
  const old = (at) => !at || now - at > OWN_REFRESH_MS;
  return Boolean((keys.ozon?.apiKey && old(saved.ozonAt)) || (keys.wb?.token && old(saved.wbAt)));
}

const norm = (s) => String(s ?? '').trim().toLowerCase();

// Свои SKU, которые «Антивор» знает сам (настройки и свои карточки).
export function localOwn(settings = {}, originals = {}) {
  const ozon = skuSet([...(settings.mySkus || []), ...Object.keys(originals || {})], OZON_RE);
  const wb = skuSet(settings.wb?.myNms || [], WB_RE);
  const sellers = new Set([...(settings.mySellers || []), ...(settings.wb?.mySellers || [])].map(norm).filter(Boolean));
  return { ozon, wb, sellers };
}

// Объединить список из API и то, что «Антивор» знает сам.
export function mergeOwn(api, local) {
  return {
    ozon: new Set([...skuSet(api?.ozon, OZON_RE), ...local.ozon]),
    wb: new Set([...skuSet(api?.wb, WB_RE), ...local.wb]),
    sellers: local.sellers,
  };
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
