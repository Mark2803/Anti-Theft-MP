// Разбор JSON, которым Ozon наполняет свои страницы
// (/api/entrypoint-api.bx/page/json/v2?url=…). Внутри — widgetStates: виджеты страницы,
// каждый — строка с JSON. Формат виджетов Ozon меняет, поэтому разбор не завязан
// на точные поля: ищем товары по ссылке /product/…-SKU/ и фото по адресу CDN Ozon.
// Чистые функции без сети — покрыты тестами.

const IMG_RE = /^https?:\/\/(?:ir|cdn\d*|ir-\d+)\.ozone\.ru\/[^\s"']+\.(?:jpe?g|png|webp)(?:\?[^\s"']*)?$/i;
const PRODUCT_RE = /\/product\/(?:[^/?#"]*?-)?(\d{5,12})\/?(?:[?#]|$)/;
const SELLER_RE = /\/seller\/([^/?#"]+)\/?/;

export function widgets(json) {
  const out = [];
  const ws = json?.widgetStates;
  if (!ws || typeof ws !== 'object') return out;
  for (const [key, raw] of Object.entries(ws)) {
    let value = raw;
    if (typeof raw === 'string') { try { value = JSON.parse(raw); } catch { continue; } }
    out.push({ key, value });
  }
  return out;
}

// Адрес фото в наибольшем размере: Ozon кладёт размер в путь (…/wc250/…, /w500/…).
export function fullImage(url) {
  return String(url).replace(/\/(?:wc|w|c)\d{2,4}\//, '/').replace(/\?.*$/, '');
}

function collectImages(node, out, depth = 0) {
  if (depth > 8 || node == null) return out;
  if (typeof node === 'string') { if (IMG_RE.test(node)) out.add(fullImage(node)); return out; }
  if (Array.isArray(node)) { for (const x of node) collectImages(x, out, depth + 1); return out; }
  if (typeof node === 'object') for (const v of Object.values(node)) collectImages(v, out, depth + 1);
  return out;
}

// SKU и путь карточки (/product/название-SKU/) из плитки товара.
function productLink(o) {
  const cands = [o?.action?.link, o?.link, o?.deeplink, o?.action?.url, o?.url];
  for (const c of cands) if (typeof c === 'string') {
    const m = c.match(PRODUCT_RE);
    if (m) {
      const path = (c.match(/\/product\/[^?#"\s]*/) || [''])[0];
      return { sku: m[1], path: path && !path.endsWith('/') ? `${path}/` : path };
    }
  }
  return null;
}

// Название из плитки: textAtom с самым длинным текстом, либо поле title/name.
function tileTitle(o) {
  let best = '';
  const walk = (n, d) => {
    if (d > 6 || n == null || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach((x) => walk(x, d + 1)); return; }
    for (const [k, v] of Object.entries(n)) {
      if (typeof v === 'string' && (k === 'text' || k === 'title' || k === 'name') && !/^https?:/.test(v)) {
        const t = v.replace(/<[^>]+>/g, '').trim();
        if (t.length > best.length && !/^[\d\s₽%.,−-]+$/.test(t)) best = t;
      } else if (typeof v === 'object') walk(v, d + 1);
    }
  };
  walk(o, 0);
  return best.slice(0, 300);
}

// Все товары на странице (выдача поиска, «Похожие», «Рекомендуем»).
// Ответ: [{ sku, title, images: [url], widget }] без повторов, в порядке появления.
export function extractProducts(json) {
  const seen = new Map();
  for (const { key, value } of widgets(json)) {
    const walk = (n, d) => {
      if (d > 12 || n == null || typeof n !== 'object') return;
      if (Array.isArray(n)) { n.forEach((x) => walk(x, d + 1)); return; }
      const link = productLink(n);
      if (link) {
        const { sku, path } = link;
        const images = [...collectImages(n, new Set())];
        const prev = seen.get(sku);
        if (!prev) seen.set(sku, { sku, title: tileTitle(n), images, widget: key, path });
        else {
          if (!prev.images.length && images.length) prev.images = images;
          if (!prev.path && path) prev.path = path;
        }
        return;
      }
      for (const v of Object.values(n)) if (typeof v === 'object') walk(v, d + 1);
    };
    walk(value, 0);
  }
  return [...seen.values()];
}

// Карточка товара: название, продавец, все фото галереи, описание.
// pages — ответы для страницы товара (первый и продолжения nextPage).
export function extractProduct(pages, sku) {
  const out = { sku: String(sku), title: '', seller: '', sellerUrl: '', images: [], description: '', outOfStock: false, exists: false };
  const imgs = new Set();
  const desc = [];
  for (const json of pages) {
    for (const { key, value } of widgets(json)) {
      const k = key.toLowerCase();
      if (k.startsWith('webgallery')) {
        collectImages(value, imgs);
        out.exists = true;
      } else if (k.startsWith('webproductheading') && !out.title) {
        out.title = String(value?.title || tileTitle(value)).slice(0, 300);
        out.exists = true;
      } else if (k.includes('seller') && !out.seller) {
        const s = findSeller(value);
        if (s) Object.assign(out, s);
      } else if (k.startsWith('webdescription') || k.startsWith('webcharacteristics') || k.startsWith('webrichcontent')) {
        desc.push(textOf(value));
      } else if (k.startsWith('weboutofstock') || k.startsWith('websaleoutofstock')) {
        out.outOfStock = true;
      }
    }
  }
  // Фото ЧУЖИХ товаров на этой же странице («Похожие», «Рекомендуем», «С этим покупают»).
  // Раньше они могли попасть в фото карточки: тогда своя карточка «содержала» чужие фото,
  // и любой товар из «Похожих» давал «фото 100 %» (ошибка, найденная 30.11.2026 по скриншоту Марка).
  const foreign = new Set();
  // Виджеты самой карточки (галерея, выбор веса/вкуса) не считаем: там бывают ссылки на свои же
  // варианты товара с теми же фото.
  for (const json of pages) for (const x of extractProducts(json)) {
    if (x.sku !== out.sku && !/gallery|aspect|variant|heading/i.test(x.widget)) x.images.forEach((u) => foreign.add(u));
  }
  const galleryFound = imgs.size > 0;
  // Запасной путь — только первая часть страницы (там галерея), только /s3/multimedia-…
  if (!imgs.size && pages[0]) for (const { value } of widgets(pages[0])) {
    for (const u of collectImages(value, new Set())) if (/multimedia/.test(u)) imgs.add(u);
  }
  let clean = [...imgs].filter((u) => !foreign.has(u));
  if (!clean.length && galleryFound) clean = [...imgs]; // галерея целиком «чужая» — так не бывает, верим галерее
  out.images = clean.slice(0, 30);
  out.foreignDropped = imgs.size - out.images.length;
  out.description = desc.join('\n').replace(/\s+\n/g, '\n').slice(0, 20000);
  if (out.images.length) out.exists = true;
  return out;
}

function findSeller(node) {
  let found = null;
  const walk = (n, d) => {
    if (found || d > 8 || n == null || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach((x) => walk(x, d + 1)); return; }
    for (const v of Object.values(n)) {
      if (typeof v === 'string') {
        const m = v.match(SELLER_RE);
        if (m) {
          const name = n.name || n.title || n.text || tileTitle(n);
          found = { seller: String(name || m[1]).replace(/<[^>]+>/g, '').slice(0, 120), sellerUrl: `https://www.ozon.ru/seller/${m[1]}/`, sellerSlug: m[1] };
          return;
        }
      }
    }
    for (const v of Object.values(n)) if (typeof v === 'object') walk(v, d + 1);
  };
  walk(node, 0);
  return found;
}

function textOf(node) {
  const parts = [];
  const walk = (n, d) => {
    if (d > 12 || n == null) return;
    if (typeof n === 'string') {
      if (n.length > 2 && !/^https?:\/\//.test(n) && !/^[a-z]+[A-Z][\w]*$/.test(n)) parts.push(n.replace(/<[^>]+>/g, ' '));
      return;
    }
    if (Array.isArray(n)) { n.forEach((x) => walk(x, d + 1)); return; }
    if (typeof n === 'object') for (const [k, v] of Object.entries(n)) {
      if (/^(type|key|id|link|url|style|color|theme|align|size|testInfo|trackingInfo)$/i.test(k)) continue;
      walk(v, d + 1);
    }
  };
  walk(node, 0);
  return parts.join(' ');
}

// Это страница карточки товара (а не выдача поиска, куда Ozon перекидывает короткие ссылки /product/SKU/)?
export function isProductPage(json) {
  return widgets(json).some(({ key }) => /^(webGallery|webProductHeading)/i.test(key));
}

// Адрес продолжения страницы (Ozon отдаёт длинные страницы частями).
export function nextPage(json) {
  const n = json?.nextPage;
  return typeof n === 'string' && n.startsWith('/') ? n : null;
}

// Признак, что вместо данных пришла проверка «вы не робот».
export function looksBlocked(status, text) {
  if (status === 403 || status === 429) return true;
  const t = String(text || '').slice(0, 3000).toLowerCase();
  return /<html|captcha|antibot|доступ ограничен|подтвердите, что вы не робот|variti/.test(t) && !t.trim().startsWith('{');
}

// Числовой номер продавца Ozon — нужен для поиска внутри магазина (/search/?text=…&seller=ID).
// Обычно он в конце адреса магазина (…-4429084), иначе — в ссылке «О магазине» (seller_id=…).
export function sellerIdFrom(slug, json) {
  const m = String(slug || '').match(/-(\d{4,})$/);
  if (m) return m[1];
  const t = json ? JSON.stringify(json) : '';
  return (t.match(/seller_id=(\d{3,})/) || [])[1] || '';
}
