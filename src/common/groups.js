// Группы своих товаров (идея Марка 30.11.2026): товары, которые отличаются только весом
// (50 г, 100 г, 125 г…), — по сути одна карточка с одинаковыми фото. Искать копии по фото
// достаточно для одного товара группы, а сравнивать найденное — со всеми.
// Чистые функции без сети — покрыты тестами.
import { compareImages, titleSimilarity } from './similarity.js';

// Название без веса, количества и чисел: «Чай Ассам, 125 г» → «чай ассам».
const UNITS = new Set(['кг', 'гр', 'г', 'мг', 'мл', 'л', 'шт', 'штук', 'штуки', 'пак', 'пакетиков', 'пакетов', 'капсул', 'таблеток', 'x', 'х', 'вес', 'объем', 'упаковка', 'набор', 'грамм', 'граммов']);
export function baseTitle(title) {
  return String(title || '').toLowerCase().replace(/ё/g, 'е')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && !/\d/.test(w) && !UNITS.has(w))
    .join(' ');
}

// Ручные группы из настроек: каждая строка — SKU через пробел или запятую.
export function parseGroups(lines) {
  const out = [];
  for (const line of Array.isArray(lines) ? lines : String(lines || '').split('\n')) {
    const skus = [...new Set(String(line).split(/[^\d]+/).filter((x) => /^\d{5,12}$/.test(x)))];
    if (skus.length > 1) out.push(skus);
  }
  return out;
}

// Похожи ли две свои карточки настолько, что это одна «группа».
// Нужно и похожее название (без веса), и одинаковые фото (хотя бы два одинаковых или одинаковая обложка).
export function sameGroup(a, b) {
  const t = titleSimilarity(baseTitle(a.title), baseTitle(b.title));
  if (t < 50) return false;
  const ai = (a.images || []).slice(0, 8); const bi = (b.images || []).slice(0, 8);
  if (!ai.length || !bi.length) return false;
  const cover = ai[0].h && bi[0].h ? compareImages(ai[0].h, bi[0].h).verdict === 'copy' : false;
  let same = 0;
  for (const x of ai) if (x.h && bi.some((y) => y.h && compareImages(x.h, y.h).verdict === 'copy')) same++;
  return cover || same >= 2;
}

// originals — [{ sku, title, images: [{ url, h }] }]. manual — [[sku, sku…]] из настроек.
// Ответ: [{ rep, skus, title, images }] — rep — товар, по фото которого ищем (у него больше всего фото);
// images — фото группы без повторов (сначала фото rep по порядку: обложка первой).
export function groupOriginals(originals, manual = []) {
  const list = originals.filter((o) => o.images?.length);
  const idx = new Map(list.map((o, i) => [o.sku, i]));
  const parent = list.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const join = (i, j) => { const a = find(i); const b = find(j); if (a !== b) parent[b] = a; };
  for (const g of manual) {
    const ids = g.map((s) => idx.get(String(s))).filter((x) => x !== undefined);
    for (const j of ids.slice(1)) join(ids[0], j);
  }
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    if (find(i) !== find(j) && sameGroup(list[i], list[j])) join(i, j);
  }
  const groups = new Map();
  list.forEach((o, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(o); });
  return [...groups.values()].map((members) => {
    const rep = [...members].sort((a, b) => b.images.length - a.images.length)[0];
    const images = [];
    for (const o of [rep, ...members.filter((m) => m !== rep)]) {
      for (const img of o.images) {
        if (images.some((x) => x.url === img.url || (x.h && img.h && compareImages(x.h, img.h).verdict === 'copy'))) continue;
        images.push({ ...img, sku: o.sku });
      }
    }
    return { rep: rep.sku, skus: members.map((m) => m.sku), title: rep.title, images };
  });
}

// План поиска по фото на сегодня. Обложку воруют чаще всего — обложку каждой группы ищем
// в каждый прогон. Остальные фото (2-е, 3-е…, до photoPerSku) — по очереди, extraPerRun штук
// за прогон: сегодня одни, завтра следующие, и так по кругу.
// Ответ: [{ group, img, k }] — k: номер фото в группе (0 — обложка).
export function photoPlan(groups, { photoPerSku = 6, photoExtraPerRun = 6 } = {}, now = new Date()) {
  const covers = groups.filter((g) => g.images.length).map((g) => ({ group: g, img: g.images[0], k: 0 }));
  const extras = [];
  for (let k = 1; k < photoPerSku; k++) for (const g of groups) if (g.images[k]) extras.push({ group: g, img: g.images[k], k });
  if (!extras.length || photoExtraPerRun <= 0) return covers;
  const day = Math.floor((now.getTime() + 3 * 3_600_000) / 86_400_000);
  const n = Math.min(photoExtraPerRun, extras.length);
  const start = (day * n) % extras.length;
  const picked = Array.from({ length: n }, (_, i) => extras[(start + i) % extras.length]);
  return [...covers, ...picked];
}
