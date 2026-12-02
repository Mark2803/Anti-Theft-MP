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

// Имя файла: antivor-ozon-sku-<вид>-<дата>-<номер>.txt (номер с 1, по порядку).
export function skuTxtName(view, date, part) {
  return `antivor-ozon-sku-${view}-${date}-${part}.txt`;
}
