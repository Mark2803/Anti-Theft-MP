// Настройки робота Ozon по умолчанию. Марк меняет их в интерфейсе «Антивора»,
// сохранённые лежат в data/ozon/settings.json.

export const DEFAULT_SETTINGS = {
  // Свои товары-оригиналы (SKU Ozon). Список — из стратегии магазина 24.11.2026.
  mySkus: [
    '5210616330', '5210741510', '5211050462', '5211097619', '5211170394',
    '5001307208', '5124860396', '5123416177', '5130458333', '5130480628',
  ],
  // Свои магазины: их товары копиями не считаются (часть адреса ozon.ru/seller/…/ или название).
  mySellers: ['chaynyy-master-ozon', 'Чайный Мастер'],
  // Поисковые запросы, по которым ищем копии.
  queries: [
    'смола габа', 'габа смола', 'смола шу пуэра', 'смола пуэра', 'ча гао', 'cha gao',
    'чайная паста', 'чайная смола', 'чай габа', 'растворимый пуэр', 'пуэр смола', 'габа улун смола',
  ],
  topPages: 3,          // каждый день: первые N страниц выдачи по каждому запросу
  deepPagesPerDay: 4,   // плюс «глубокая» порция: ещё N страниц, каждый день следующие
  cycleDays: 5,         // через столько дней глубокая порция начинается сначала
  photoSearch: true,    // искать через «поиск по фото» Ozon — главный способ
  photoPerSku: 3,       // сколько фото каждой своей карточки загружать в поиск по фото (обложка + слайды)
  searchByQueries: true, // дополнительно искать по поисковым запросам (названиям)
  shopMaxPages: 15,     // сколько страниц магазина нарушителя просматривать при полной проверке
  similarBlocks: true,  // смотреть «Похожие товары» на своих карточках
  minPhoto: 60,         // с какого совпадения фото (%) считать кандидатом
  minText: 40,          // с какого совпадения описания (%) считать кандидатом
  delayMinSec: 8,       // пауза между страницами Ozon, секунды (случайная в этих пределах)
  delayMaxSec: 15,
  maxPagesPerRun: 400,  // предохранитель: больше страниц за один прогон не открываем
};

const clampInt = (v, lo, hi, def) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
};
const list = (v, max, re) => [...new Set((Array.isArray(v) ? v : String(v || '').split(/[\n,;]+/))
  .map((x) => String(x).trim()).filter((x) => x && (!re || re.test(x))))].slice(0, max);

// Проверка и приведение настроек из интерфейса.
export function normalizeSettings(input = {}) {
  const d = DEFAULT_SETTINGS;
  const s = {
    mySkus: list(input.mySkus ?? d.mySkus, 200, /^\d{5,12}$/),
    mySellers: list(input.mySellers ?? d.mySellers, 20),
    queries: list(input.queries ?? d.queries, 60).map((q) => q.slice(0, 120)),
    topPages: clampInt(input.topPages, 1, 20, d.topPages),
    deepPagesPerDay: clampInt(input.deepPagesPerDay, 0, 30, d.deepPagesPerDay),
    cycleDays: clampInt(input.cycleDays, 1, 14, d.cycleDays),
    photoSearch: input.photoSearch === undefined ? d.photoSearch : Boolean(input.photoSearch),
    photoPerSku: clampInt(input.photoPerSku, 1, 10, d.photoPerSku),
    searchByQueries: input.searchByQueries === undefined ? d.searchByQueries : Boolean(input.searchByQueries),
    shopMaxPages: clampInt(input.shopMaxPages, 1, 60, d.shopMaxPages),
    similarBlocks: input.similarBlocks === undefined ? d.similarBlocks : Boolean(input.similarBlocks),
    minPhoto: clampInt(input.minPhoto, 30, 100, d.minPhoto),
    minText: clampInt(input.minText, 10, 100, d.minText),
    delayMinSec: clampInt(input.delayMinSec, 3, 120, d.delayMinSec),
    delayMaxSec: clampInt(input.delayMaxSec, 3, 180, d.delayMaxSec),
    maxPagesPerRun: clampInt(input.maxPagesPerRun, 10, 2000, d.maxPagesPerRun),
  };
  if (s.delayMaxSec < s.delayMinSec) s.delayMaxSec = s.delayMinSec;
  return s;
}

// Какие страницы выдачи смотреть сегодня: верх каждый день + глубокая порция по кругу.
export function pagesForDay(settings, now = new Date()) {
  const top = Array.from({ length: settings.topPages }, (_, i) => i + 1);
  if (!settings.deepPagesPerDay) return { top, deep: [], dayIndex: 0 };
  // Номер дня по Москве (сутки начинаются в 00:00 МСК).
  const day = Math.floor((now.getTime() + 3 * 3_600_000) / 86_400_000);
  const dayIndex = day % settings.cycleDays;
  const start = settings.topPages + 1 + dayIndex * settings.deepPagesPerDay;
  const deep = Array.from({ length: settings.deepPagesPerDay }, (_, i) => start + i);
  return { top, deep, dayIndex };
}

export function isMySeller(settings, product, learned = []) {
  if (product.sellerSlug && learned.includes(String(product.sellerSlug).toLowerCase())) return true;
  const slug = String(product.sellerSlug || '').toLowerCase();
  const name = String(product.seller || '').toLowerCase();
  return settings.mySellers.some((m) => {
    const x = m.toLowerCase();
    // Адрес магазина у Ozon бывает с номером на конце (…/seller/chaynyy-master-ozon-123456/).
    return (slug && (slug === x || slug.startsWith(`${x}-`))) || (name && name === x);
  });
}
