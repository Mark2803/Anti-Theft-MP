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

// Один TXT для ВБ (04.12.2026, Марк: «куча файлов по одному артикулу — неудобно»): все продавцы в одном файле.
// Блок продавца — название магазина, его номер, ниже его артикулы-копии через пробел; между продавцами — пустые строки.
// Предел 1000 символов здесь не действует. Пусто, если копий нет.
export function wbSellerText(list) {
  return wbBySeller(list)
    .map((g) => [`Магазин: ${g.name}`, `Номер продавца: ${g.id || 'не указан'}`, g.nms.join(' ')].join('\r\n'))
    .join('\r\n\r\n\r\n');
}
