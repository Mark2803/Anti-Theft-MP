// Разбор данных Wildberries. Чистые функции — покрыты тестами (tests/wb.test.js).
//
// Как устроен поиск по фото ВБ (проверено в браузере 02.12.2026):
//  1. значок камеры в строке поиска (#searchByImageFormAbNew) → окно «Найти товары по фото»
//     с полем выбора файла #popUpFileInput (адрес картинки ВБ не принимает — только файл с компьютера);
//  2. ВБ сам ищет на фото «предметы» (category-detection) и показывает окно «Выберите область с товаром»
//     (cropper.js). По умолчанию выделен один предмет — тогда ВБ ищет похожие ТОВАРЫ, а не копии фото.
//     Робот растягивает рамку на всё фото: так в выдаче оказываются карточки с тем же самым снимком;
//  3. «Найти товар» (#searchGoodsButton) → страница /search/image/<код>, ~250 товаров.
//     Данные товаров страница берёт запросами /__internal/u-card/cards/v4/list?nm=…;… (по 100 артикулов):
//     номер (id), название, продавец (supplier, supplierId), число фото (pics). Робот читает эти ответы.
//  4. Фото товара лежат на basket-NN.wbbasket.ru/volV/partP/NM/images/c516x688/K.webp, где V = NM / 100000,
//     P = NM / 1000, а номер «корзины» NN зависит от V (таблица ниже + проверка соседних).

export const WB = 'https://www.wildberries.ru';

export const productUrl = (nm) => `${WB}/catalog/${nm}/detail.aspx`;
export const sellerUrl = (id) => (id ? `${WB}/seller/${id}` : '');
export const wbKey = (nm) => `wb${nm}`; // ключ находки в общем списке (у Ozon — просто цифры SKU)

// Артикулы из адреса запроса cards/v4/list (порядок = место в выдаче).
export function nmsFromUrl(url) {
  try { return (new URL(url).searchParams.get('nm') || '').split(';').filter((x) => /^\d+$/.test(x)); } catch { return []; }
}

// Товар из ответа cards/v4/list → короткая запись.
export function parseProduct(p) {
  if (!p || !p.id) return null;
  return {
    nm: String(p.id),
    title: String(p.name || ''),
    brand: String(p.brand || ''),
    supplier: String(p.supplier || ''),
    supplierId: p.supplierId ? String(p.supplierId) : '',
    pics: Number(p.pics) || 1,
  };
}

// Выдача поиска по фото: ответы cards/v4/list (в порядке запросов) + картинки из плиток страницы.
// batches — [{ nms: [...], products: [...] }]; dom — [[nm, src], …]. Ответ — товары по порядку, без повторов.
export function collectResults(batches, dom = []) {
  const img = new Map(dom.filter(([nm, src]) => nm && /^https?:/.test(src || '')).map(([nm, src]) => [String(nm), String(src).replace(/\?.*$/, '')]));
  const out = new Map();
  for (const b of batches) {
    const byId = new Map((b.products || []).map((p) => [String(p.id), p]));
    for (const nm of (b.nms?.length ? b.nms : [...byId.keys()])) {
      if (out.has(nm)) continue;
      const x = parseProduct(byId.get(nm)) || { nm, title: '', brand: '', supplier: '', supplierId: '', pics: 1 };
      out.set(nm, { ...x, rank: out.size + 1, image: img.get(nm) || '' });
    }
  }
  // Плитки, которых не было в ответах (на всякий случай).
  for (const [nm, src] of img) if (!out.has(nm)) out.set(nm, { nm, title: '', brand: '', supplier: '', supplierId: '', pics: 1, rank: out.size + 1, image: src });
  return [...out.values()];
}

// --- Фото товаров ---
export const vol = (nm) => Math.floor(Number(nm) / 100000);
export const part = (nm) => Math.floor(Number(nm) / 1000);

// Верхние границы vol для «корзин» (собрано по адресам картинок на сайте 02.12.2026; дальше — примерно).
// Если угадали неточно, клиент проверяет соседние корзины (basketCandidates).
const BASKETS = [
  [143, 1], [287, 2], [431, 3], [719, 4], [1007, 5], [1061, 6], [1115, 7], [1169, 8], [1313, 9], [1601, 10],
  [1655, 11], [1919, 12], [2045, 13], [2189, 14], [2405, 15], [2621, 16], [2837, 17], [3053, 18], [3269, 19],
  [3485, 20], [3701, 21], [3917, 22], [4133, 23], [4349, 24], [4565, 25], [4877, 26], [5189, 27], [5501, 28],
  [5813, 29], [6125, 30], [6437, 31], [6749, 32], [7061, 33], [7373, 34], [7685, 35], [7997, 36], [8309, 37],
  [8741, 38], [9173, 39], [9605, 40], [10469, 41], [11333, 42], [12197, 43], [13061, 44], [13925, 45],
  [14789, 46], [15100, 47], [15800, 48], [16600, 49], [17200, 50], [18200, 51], [18800, 52], [19650, 53],
  [20300, 54], [21130, 55], [22000, 56], [22500, 57], [23500, 58], [24100, 59],
];

export function basketGuess(v) {
  for (const [hi, n] of BASKETS) if (v <= hi) return n;
  return 59 + Math.ceil((v - 24100) / 600); // новые корзины — примерно по 600 vol
}

// Порядок проверки корзин: угаданная, потом соседние (±1…±range).
export function basketCandidates(v, range = 6) {
  const g = basketGuess(v);
  const out = [g];
  for (let d = 1; d <= range; d++) { out.push(g + d); if (g - d >= 1) out.push(g - d); }
  return out;
}

export const pad2 = (n) => String(n).padStart(2, '0');
export const imageUrl = (nm, basket, k = 1, size = 'c516x688') => `https://basket-${pad2(basket)}.wbbasket.ru/vol${vol(nm)}/part${part(nm)}/${nm}/images/${size}/${k}.webp`;

// Номер корзины из адреса картинки на сайте (…basket-53.wbcontent.net/vol19021/…) → [vol, корзина].
export function basketFromSrc(src) {
  const m = String(src || '').match(/basket-(\d+)\.[a-z.]+\/vol(\d+)\//);
  return m ? [Number(m[2]), Number(m[1])] : null;
}

// Другое фото той же карточки по адресу её обложки (…/images/c516x688/1.webp → …/K.webp).
export const otherPhoto = (src, k) => String(src).replace(/\/images\/([^/]+)\/\d+\.(webp|jpg)$/, `/images/$1/${k}.$2`);

// --- Свои фото ---
export const PHOTO_EXT = /\.(jpe?g|png|webp|bmp|gif)$/i;

// Какие свои фото искать в этот прогон: по photosPerRun штук, каждый день — следующая порция (по кругу).
export function wbPhotoPlan(photos, perRun, now = new Date()) {
  if (photos.length <= perRun) return photos.slice();
  const day = Math.floor((now.getTime() + 3 * 3_600_000) / 86_400_000);
  const start = (day * perRun) % photos.length;
  return Array.from({ length: perRun }, (_, i) => photos[(start + i) % photos.length]);
}
