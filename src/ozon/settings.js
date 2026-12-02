// Настройки робота Ozon по умолчанию. Марк меняет их в интерфейсе «Антивора»,
// сохранённые лежат в data/ozon/settings.json.
import { PROVIDER_IDS } from '../common/ai-providers.js';
import { normalizeWb } from '../wb/settings.js';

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
  photoPerSku: 6,       // сколько фото каждой группы своих товаров участвуют в поиске по фото (обложка + слайды)
  photoExtraPerRun: 6,  // обложка каждой группы ищется в каждый прогон; остальных фото — столько за прогон, по кругу
  photoResultPages: 40, // до скольких страниц выдачи поиска по фото листать (по 12 товаров; у Марка копии до 33-й страницы)
  photoStopEmpty: 6,    // листать дальше не нужно после стольких страниц подряд без похожих плиток
  photoDeepTop: 3,      // первые N товаров выдачи по 2-му, 3-му… фото открывать целиком, даже если обложка другая
  groups: [],           // ручные группы своих товаров (строка — SKU через пробел); остальные робот группирует сам
  searchByQueries: false, // дополнительно искать по поисковым запросам (названиям) — по решению Марка 30.11.2026 выключено
  shopMaxPages: 15,     // сколько страниц магазина нарушителя просматривать при полной проверке
  // Поиск внутри магазина с копиями (01.12.2026): у больших магазинов копии глубоко в каталоге,
  // поиск по этим словам с фильтром продавца находит их сразу. Найденные так товары открываются целиком.
  shopQueries: ['смола', 'ча гао', 'чайная паста', 'габа'],
  shopSearchPages: 5,   // страниц выдачи на каждое слово внутри магазина
  knownSkus: [],        // «Известные нарушители» — SKU копий, найденные Марком сам: мерка полноты и затравка магазинов
  autoShopScan: true,
  // Проверочный режим нейросети (01.12.2026): ссылки на выдачи поиска по фото, на которых робот сравнит
  // нынешнюю сверку и нейросеть SSCD. Находки не меняются. Модель (~98 МБ) скачивается один раз.
  sscdCheck: false,
  checkLinks: [],
  checkPages: 3,        // сколько страниц выдачи по ссылке листать (копии Марка — на первых страницах)   // нашли уверенную копию → сразу в этом же прогоне проверить весь магазин продавца
  // Какой ИИ смотрит выдачу и спорные пары (решение Марка 01.12.2026: выбирать самому). 'none' — без ИИ.
  // Ключи — не здесь, а на сервере (data/ozon/ai-keys.json), у каждого ИИ свой.
  aiProvider: 'deepseek',
  aiModels: { deepseek: 'deepseek-flash', yandex: 'qwen3.6-35b-a3b', openai: 'gpt-5-mini', gemini: 'gemini-2.5-flash-lite', anthropic: 'claude-haiku-5-5' },
  aiMaxPerRun: 40,      // не больше стольких обращений к ИИ за прогон
  recParts: 4,          // сколько частей рекомендаций в каждой своей карточке смотреть (1–6)
  similarBlocks: true,  // смотреть «Похожие товары» на своих карточках
  minPhoto: 60,         // без ИИ: спорную пару фото (не «уверенная копия») считать находкой, если совпадение не ниже (новая шкала 30.11.2026)
  minText: 40,          // с какого совпадения описания (%) считать кандидатом
  delayMinSec: 8,       // пауза между страницами Ozon, секунды (случайная в этих пределах)
  delayMaxSec: 15,
  maxPagesPerRun: 700,  // предохранитель: больше страниц за прогон не открываем (≈ 2 часа ночью); робот останавливается аккуратно, остаток — в следующий прогон
};

const clampInt = (v, lo, hi, def) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
};
const list = (v, max, re) => [...new Set((Array.isArray(v) ? v : String(v || '').split(/[\n,;]+/))
  .map((x) => String(x).trim()).filter((x) => x && (!re || re.test(x))))].slice(0, max);

// Проверка и приведение настроек из интерфейса.
// Версия настроек. v2 (30.11.2026): только поиск по фото — запросы выключаются; новая шкала совпадения фото — порог 60.
export const SETTINGS_VERSION = 7;

export function normalizeSettings(input = {}) {
  const d = DEFAULT_SETTINGS;
  if (!input || typeof input !== 'object') input = {};
  if ((Number(input.v) || 1) < 2 && Object.keys(input).length) {
    input = { ...input, searchByQueries: false, minPhoto: 60, photoPerSku: Math.max(Number(input.photoPerSku) || 0, d.photoPerSku) };
  }
  // v5 (01.12.2026): выдача поиска по фото — ~8 товаров на страницу, копии идут до 4–6-й страницы.
  if ((Number(input.v) || 1) < 5 && Object.keys(input).length && (Number(input.photoResultPages) || 0) < 6) input = { ...input, photoResultPages: 6 };
  // v4 (01.12.2026): ИИ выключен — спорное Марк смотрит глазами сам.
  if ((Number(input.v) || 1) < 4 && Object.keys(input).length) input = { ...input, aiJudge: false };
  // v3 (01.12.2026): проверка магазинов целиком требует больше страниц — старый предел 400 обрывал прогон.
  if ((Number(input.v) || 1) < 3 && Object.keys(input).length && (Number(input.maxPagesPerRun) || 0) <= 400) {
    input = { ...input, maxPagesPerRun: d.maxPagesPerRun };
  }
  // v6 (01.12.2026): глубокая выдача по фото (12 товаров на страницу, до 40 страниц) и ИИ-агент по просьбе Марка
  // (включается только при введённом ключе).
  if ((Number(input.v) || 1) < 6 && Object.keys(input).length) input = { ...input, aiJudge: true, photoResultPages: Math.max(Number(input.photoResultPages) || 0, d.photoResultPages) };
  const s = {
    v: SETTINGS_VERSION,
    mySkus: list(input.mySkus ?? d.mySkus, 200, /^\d{5,12}$/),
    mySellers: list(input.mySellers ?? d.mySellers, 20),
    queries: list(input.queries ?? d.queries, 60).map((q) => q.slice(0, 120)),
    topPages: clampInt(input.topPages, 1, 20, d.topPages),
    deepPagesPerDay: clampInt(input.deepPagesPerDay, 0, 30, d.deepPagesPerDay),
    cycleDays: clampInt(input.cycleDays, 1, 14, d.cycleDays),
    photoSearch: input.photoSearch === undefined ? d.photoSearch : Boolean(input.photoSearch),
    photoPerSku: clampInt(input.photoPerSku, 1, 10, d.photoPerSku),
    photoExtraPerRun: clampInt(input.photoExtraPerRun, 0, 40, d.photoExtraPerRun),
    photoResultPages: clampInt(input.photoResultPages, 1, 60, d.photoResultPages),
    photoStopEmpty: clampInt(input.photoStopEmpty, 2, 60, d.photoStopEmpty),
    photoDeepTop: clampInt(input.photoDeepTop, 0, 10, d.photoDeepTop),
    groups: list(Array.isArray(input.groups) ? input.groups : String(input.groups ?? '').split('\n'), 50).map((g) => g.replace(/[^\d]+/g, ' ').trim()).filter((g) => g.split(' ').length > 1),
    searchByQueries: input.searchByQueries === undefined ? d.searchByQueries : Boolean(input.searchByQueries),
    shopMaxPages: clampInt(input.shopMaxPages, 1, 60, d.shopMaxPages),
    shopQueries: list(input.shopQueries ?? d.shopQueries, 20).map((q) => q.slice(0, 60)),
    shopSearchPages: clampInt(input.shopSearchPages, 1, 10, d.shopSearchPages),
    knownSkus: list((Array.isArray(input.knownSkus) ? input.knownSkus.join(' ') : String(input.knownSkus ?? '')).split(/[^\d]+/), 1000, /^\d{5,12}$/),
    autoShopScan: input.autoShopScan === undefined ? d.autoShopScan : Boolean(input.autoShopScan),
    sscdCheck: Boolean(input.sscdCheck),
    checkPages: clampInt(input.checkPages, 1, 60, d.checkPages),
    checkLinks: list(input.checkLinks ?? d.checkLinks, 10, /image_id=[A-Za-z0-9]+/).map((x) => x.slice(0, 400)),
    aiProvider: ['none', ...PROVIDER_IDS].includes(input.aiProvider) ? input.aiProvider : d.aiProvider,
    aiModels: Object.fromEntries(PROVIDER_IDS.map((k) => [k, String(input.aiModels?.[k] || d.aiModels[k]).trim().slice(0, 120) || d.aiModels[k]])),
    aiMaxPerRun: clampInt(input.aiMaxPerRun, 0, 300, d.aiMaxPerRun),
    recParts: clampInt(input.recParts, 0, 6, d.recParts),
    similarBlocks: input.similarBlocks === undefined ? d.similarBlocks : Boolean(input.similarBlocks),
    minPhoto: clampInt(input.minPhoto, 30, 100, d.minPhoto),
    minText: clampInt(input.minText, 10, 100, d.minText),
    delayMinSec: clampInt(input.delayMinSec, 3, 120, d.delayMinSec),
    delayMaxSec: clampInt(input.delayMaxSec, 3, 180, d.delayMaxSec),
    maxPagesPerRun: clampInt(input.maxPagesPerRun, 10, 2000, d.maxPagesPerRun),
    // Wildberries (02.12.2026) — свои настройки, хранятся здесь же.
    wb: normalizeWb(input.wb),
  };
  s.aiJudge = s.aiProvider !== 'none'; // старое имя: «ИИ включён»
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
