// Выгрузка SKU найденных копий (дубликатов) Ozon в TXT-файлы: SKU через пробел,
// в одном файле не больше SKU_TXT_LIMIT символов (вместе с пробелами).
// SKU никогда не разрывается: если очередной SKU (с пробелом перед ним) не влезает
// в текущий файл, он целиком уходит в следующий файл.

// Предел символов в одном TXT-файле (решение Марка 02.12.2026).
export const SKU_TXT_LIMIT = 1000;

// Только SKU Ozon (находки ВБ — с ключом wb…), без повторов, в порядке списка.
export function ozonSkus(list) {
  const out = [];
  const seen = new Set();
  for (const s of list) {
    const sku = String(s?.sku ?? '').trim();
    if (!/^\d{5,12}$/.test(sku) || seen.has(sku)) continue;
    seen.add(sku);
    out.push(sku);
  }
  return out;
}

// Артикулы Wildberries (02.12.2026, просьба Марка «и для ВБ так же»): находки ВБ хранятся как wb<артикул>,
// в файл идёт сам артикул (только цифры), без повторов, в порядке списка.
export function wbNms(list) {
  const out = [];
  const seen = new Set();
  for (const s of list) {
    if (s?.mp !== 'wb' && !/^wb/.test(String(s?.sku ?? ''))) continue;
    const nm = String(s?.nm ?? String(s?.sku ?? '').replace(/^wb/, '')).trim();
    if (!/^\d{5,12}$/.test(nm) || seen.has(nm)) continue;
    seen.add(nm);
    out.push(nm);
  }
  return out;
}

// Раскладка SKU по файлам. Возвращает массив строк — содержимое файлов по порядку.
// SKU длиннее предела (на практике не бывает) кладётся целиком в отдельный файл.
export function packSkus(skus, limit = SKU_TXT_LIMIT) {
  const files = [];
  let cur = '';
  for (const raw of skus) {
    const sku = String(raw).trim();
    if (!sku) continue;
    if (!cur) { cur = sku; continue; }
    if (cur.length + 1 + sku.length <= limit) cur += ` ${sku}`;
    else { files.push(cur); cur = sku; }
  }
  if (cur) files.push(cur);
  return files;
}

// Имя файла: antivor-ozon-sku-<вид>-<дата>-<номер>.txt (номер с 1, по порядку); для ВБ — antivor-wb-sku-….
export function skuTxtName(view, date, part, mp = 'ozon') {
  return `antivor-${mp === 'wb' ? 'wb' : 'ozon'}-sku-${view}-${date}-${part}.txt`;
}

// Wildberries: артикулы копий по продавцам (04.12.2026, просьба Марка «столько TXT, сколько продавцов с контрафактом,
// в файле продавца — все его артикулы-копии»). Продавец — номер продавца ВБ (sellerId), без номера — номер из ссылки
// /seller/<номер>, иначе название. Находки без продавца (например, добавленные вручную) — одна группа «продавец не указан».
// Порядок: сначала продавцы с большим числом копий, при равенстве — по названию.
export function wbBySeller(list) {
  const map = new Map();
  for (const s of list) {
    if (s?.mp !== 'wb' && !/^wb/.test(String(s?.sku ?? ''))) continue;
    const nm = String(s?.nm ?? String(s?.sku ?? '').replace(/^wb/, '')).trim();
    if (!/^\d{5,12}$/.test(nm)) continue;
    const fromUrl = (String(s?.sellerUrl || '').match(/\/seller\/([^/?#]+)/) || [])[1] || '';
    const id = String(s?.sellerId ?? '').trim() || fromUrl;
    const name = String(s?.seller || '').trim();
    const key = id ? `id:${id}` : name ? `name:${name.toLowerCase()}` : 'none';
    let g = map.get(key);
    if (!g) { g = { id, name: name || (id ? `продавец ${id}` : 'продавец не указан'), nms: [], seen: new Set() }; map.set(key, g); }
    if (!g.name && name) g.name = name;
    if (g.seen.has(nm)) continue;
    g.seen.add(nm);
    g.nms.push(nm);
  }
  return [...map.values()]
    .map(({ id, name, nms }) => ({ id, name, nms }))
    .sort((a, b) => b.nms.length - a.nms.length || a.name.localeCompare(b.name, 'ru'));
}

// Название продавца для имени файла: без знаков, запрещённых в Windows, пробелы → «_», не длиннее 40 символов.
export function safeFilePart(s) {
  return String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim().replace(/\s+/g, '_').replace(/\.+$/, '').slice(0, 40) || 'продавец';
}

// Файлы ВБ по продавцам: один продавец — один файл; если его артикулы длиннее предела (1000 символов),
// только его список делится на части _1, _2… (артикул не разрывается). Возвращает [{ name, text, seller, sellerId, count }].
export function wbSellerFiles(list, view, date, limit = SKU_TXT_LIMIT) {
  const out = [];
  for (const g of wbBySeller(list)) {
    const parts = packSkus(g.nms, limit);
    const base = `antivor-wb-${view}-${date}-${safeFilePart(g.name)}${g.id ? `-${safeFilePart(g.id)}` : ''}`;
    parts.forEach((text, i) => out.push({
      name: `${base}${parts.length > 1 ? `_${i + 1}` : ''}.txt`,
      text, seller: g.name, sellerId: g.id, count: text.split(' ').length,
    }));
  }
  return out;
}
