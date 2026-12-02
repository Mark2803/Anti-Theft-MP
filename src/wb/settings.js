// Настройки робота Wildberries (решение Марка 02.12.2026: «сначала ищем по фотографии»).
// Хранятся вместе с настройками Ozon (data/ozon/settings.json, ключ wb), меняются во вкладке «Wildberries».

export const DEFAULT_WB = {
  photoSearch: true,   // искать копии через «поиск по фото» Wildberries
  // Папка на компьютере с вашими фото (jpg, png, webp). Пусто — робот берёт фото ваших карточек Ozon
  // (обложки и слайды), скачивает их в папку на компьютере и загружает оттуда.
  photoDir: '',
  photosPerRun: 12,    // сколько своих фото искать за прогон (остальные — в следующие прогоны, по кругу)
  maxResults: 300,     // сколько товаров выдачи ВБ на одно фото сверять (ВБ отдаёт ~250)
  copyPercent: 75,     // нейросеть SSCD: с какого сходства (%) считать копией (как у Ozon)
  morePhotos: true,    // обложка похожа наполовину (60–75 %) — сверить и другие фото карточки (до 6)
  wholeImage: true,    // искать по всему фото (ВБ сам вырезает «предмет» — тогда находит похожие товары, а не копии)
  mySellers: [],       // свои продавцы на ВБ (номер продавца или название) — в список не попадают
  myNms: [],           // свои артикулы ВБ — в список не попадают
};

const clampInt = (v, lo, hi, def) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
};
const list = (v, max, re) => [...new Set((Array.isArray(v) ? v : String(v || '').split(/[\n,;]+/))
  .map((x) => String(x).trim()).filter((x) => x && (!re || re.test(x))))].slice(0, max);

export function normalizeWb(input = {}) {
  const d = DEFAULT_WB;
  if (!input || typeof input !== 'object') input = {};
  const bool = (k) => (input[k] === undefined ? d[k] : Boolean(input[k]));
  return {
    photoSearch: bool('photoSearch'),
    photoDir: String(input.photoDir ?? d.photoDir).trim().slice(0, 400),
    photosPerRun: clampInt(input.photosPerRun, 1, 200, d.photosPerRun),
    maxResults: clampInt(input.maxResults, 10, 1000, d.maxResults),
    copyPercent: clampInt(input.copyPercent, 50, 99, d.copyPercent),
    morePhotos: bool('morePhotos'),
    wholeImage: bool('wholeImage'),
    mySellers: list(input.mySellers ?? d.mySellers, 30).map((x) => x.slice(0, 120)),
    myNms: list((Array.isArray(input.myNms) ? input.myNms.join(' ') : String(input.myNms ?? '')).split(/[^\d]+/), 2000, /^\d{4,12}$/),
  };
}

// Свой ли это товар ВБ: по артикулу или продавцу (номер или название без учёта регистра).
export function isMineWb(wb, item) {
  if (wb.myNms.includes(String(item.nm))) return true;
  const id = String(item.supplierId || '');
  const name = String(item.supplier || '').trim().toLowerCase();
  return wb.mySellers.some((m) => { const x = m.toLowerCase(); return (id && x === id) || (name && x === name); });
}
