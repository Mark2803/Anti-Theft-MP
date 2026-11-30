// Робот учится на отметках Марка (30.11.2026) — без ИИ и без затрат.
// Каждая находка хранит отпечаток «их» фото (pair.th). Когда Марк отмечает находку:
//  - «Не копия» — такое же «их» фото в паре с тем же «моим» робот больше копией не считает
//    (обычно это общее фото поставщика или похожий снимок, который сверка приняла за копию);
//  - «Копия» (или жалоба, или Ozon удалил) — такое же «их» фото у другого SKU (вор перевыложил карточку
//    или завёл ещё одну) робот считает копией, даже если сверка с моим фото сомневается.
// Чистые функции — покрыты тестами.
import { compareImages } from './similarity.js';

const isCopy = (s) => s.status === 'confirmed' || s.status === 'complained' || (s.state === 'removed' && s.status !== 'dismissed' && s.status !== 'new');

// Примеры из отметок Марка: { negatives: [...], positives: [...] } — только находки с отпечатком фото.
export function examples(suspects) {
  const list = Object.values(suspects || {}).filter((s) => s.pair?.th);
  return { negatives: list.filter((s) => s.status === 'dismissed'), positives: list.filter(isCopy) };
}

// Что говорят прошлые отметки про пару «моё фото mineUrl — их фото theirH».
// Ответ: { kind: 'not' | 'copy', sku } или null.
export function learnedVerdict(theirH, mineUrl, ex) {
  if (!theirH || !ex) return null;
  for (const s of ex.negatives) {
    if (s.pair.mine === mineUrl && compareImages(s.pair.th, theirH).verdict === 'copy') return { kind: 'not', sku: s.sku };
  }
  for (const s of ex.positives) {
    if (compareImages(s.pair.th, theirH).verdict === 'copy') return { kind: 'copy', sku: s.sku };
  }
  return null;
}

// Насколько робот угадывает — по решениям Марка, отдельно для каждой причины находки.
// Ответ: [{ how, yes, no, open }] — yes: подтверждены копией, no: «не копия», open: ещё не проверены.
export function decisionStats(suspects) {
  const by = new Map();
  for (const s of Object.values(suspects || {})) {
    const how = String(s.how || '').replace(/\s*\(\d+ %\)/, '') || 'до 30.11.2026';
    const m = by.get(how) || { how, yes: 0, no: 0, open: 0 };
    if (s.status === 'dismissed') m.no++;
    else if (isCopy(s)) m.yes++;
    else m.open++;
    by.set(how, m);
  }
  return [...by.values()].sort((a, b) => (b.yes + b.no + b.open) - (a.yes + a.no + a.open));
}
