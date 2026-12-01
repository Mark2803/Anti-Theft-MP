// Робот учится на отметках Марка (30.11.2026) — без ИИ и без затрат.
// Каждая находка хранит отпечаток «их» фото (pair.th). Когда Марк отмечает находку:
//  - «Не копия» — такое же «их» фото в паре с тем же «моим» робот больше копией не считает
//    (обычно это общее фото поставщика или похожий снимок, который сверка приняла за копию);
//  - «Копия» (или жалоба, или Ozon удалил) — такое же «их» фото у другого SKU (вор перевыложил карточку
//    или завёл ещё одну) робот считает копией, даже если сверка с моим фото сомневается.
// Чистые функции — покрыты тестами.
import { compareImages } from './similarity.js';

// Спорное фото принимаем, только если пару поддерживает что-то кроме узора картинки: похожее название
// (без веса), похожее описание или несколько похожих фото в их карточке. Без этого «спорное» — почти
// всегда чужой товар похожей стилистики (ошибка 01.12.2026: чай и травы магазина moschaytorg).
export const TOPIC_TITLE = 25;
export function topicSupport({ title = 0, text = 0, nMatch = 0 } = {}, minText = 40) {
  if (title >= TOPIC_TITLE) return true;
  if (text >= minText) return true;
  return nMatch >= 3; // у настоящих копий похожи 5–7 фото; у чужого чая бывает 2 (проверено 01.12.2026)
}

// autoDismissed — «не копию» поставил робот сам (чистка ложных), а не Марк: на этом не учимся.
const byMark = (s) => !s.autoDismissed;
const isCopy = (s) => s.status === 'confirmed' || s.status === 'complained' || (s.state === 'removed' && s.status !== 'dismissed' && s.status !== 'new');

// Примеры из отметок Марка: { negatives: [...], positives: [...] } — только находки с отпечатком фото.
export function examples(suspects) {
  const list = Object.values(suspects || {}).filter((s) => s.pair?.th && byMark(s));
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

// ---- Самообучение на спорных находках (просьба Марка 01.12.2026) ----
// Спорное фото (похоже, но не одно в одно) Марк решает глазами. Робот учится ТОЛЬКО на самой паре
// «моё фото — найденное» (решение Марка: доверие к магазину не годится — у магазина может быть тысяча
// чужих товаров, и «не копия» на чужом товаре ничего не говорит о его копиях). Признаки пары:
//   corr — насколько совпадают сами картинки, color — разница цвета, p — расстояние отпечатков,
//   nMatch — сколько фото их карточки похожи на мои, title — похоже ли название (без веса), text — описание.
// По отметкам «Копия / Не копия» робот подбирает веса признаков (логистическая регрессия — простая
// формула «сумма признаков с весами → вероятность копии»), а ещё нижний/верхний порог совпадения фото
// и «шумные» свои фото. Всё считается заново из отметок перед каждым прогоном: передумали — вывод меняется.
export const MIN_MARKS = 4;        // сколько одинаковых отметок нужно для порога
export const MIN_TRAIN = 3;        // для весов нужно хотя бы столько копий И столько «не копий»
const isDisputed = (s) => /спорное/i.test(s.how || '');

export const FEATURES = [
  ['corr', 'совпадение самих картинок'],
  ['color', 'разница цвета'],
  ['p', 'расстояние отпечатков'],
  ['nMatch', 'сколько их фото похожи на мои'],
  ['title', 'похожее название'],
  ['text', 'похожее описание'],
];
// Признаки пары → числа 0…1. У старых находок без признаков — что можно восстановить из процента.
export function pairFeatures(s) {
  const f = s.features || {};
  const pct = Number(s.photoPercent) || 0;
  return [
    f.corr ?? 0.5 + pct / 200,
    (f.color ?? 30) / 100,
    (f.p ?? 16) / 32,
    Math.min(f.nMatch ?? 1, 5) / 5,
    (f.title ?? 0) / 100,
    (f.text ?? (Number(s.textPercent) || 0)) / 100,
  ];
}

// Логистическая регрессия: несколько сотен шагов «подвинуть веса, чтобы ошибок стало меньше».
function train(X, y) {
  const n = X.length; const k = X[0].length;
  const mean = Array(k).fill(0); const sd = Array(k).fill(0);
  for (const x of X) x.forEach((v, j) => { mean[j] += v / n; });
  for (const x of X) x.forEach((v, j) => { sd[j] += (v - mean[j]) ** 2 / n; });
  for (let j = 0; j < k; j++) sd[j] = Math.sqrt(sd[j]) || 1;
  const Z = X.map((x) => x.map((v, j) => (v - mean[j]) / sd[j]));
  const w = Array(k).fill(0); let b = 0;
  const pos = y.filter(Boolean).length; const wPos = n / (2 * pos); const wNeg = n / (2 * (n - pos)); // классы поровну
  for (let it = 0; it < 600; it++) {
    const gw = Array(k).fill(0); let gb = 0;
    for (let i = 0; i < n; i++) {
      const z = b + Z[i].reduce((s, v, j) => s + v * w[j], 0);
      const e = (1 / (1 + Math.exp(-z)) - y[i]) * (y[i] ? wPos : wNeg);
      for (let j = 0; j < k; j++) gw[j] += e * Z[i][j];
      gb += e;
    }
    for (let j = 0; j < k; j++) w[j] -= 0.3 * (gw[j] / n + 0.05 * w[j]); // 0,05 — не переучиваться на малом числе отметок
    b -= 0.3 * gb / n;
  }
  return { w, b, mean, sd };
}
export function predict(weights, s) {
  if (!weights) return null;
  const x = pairFeatures(s);
  const z = weights.b + x.reduce((sum, v, j) => sum + ((v - weights.mean[j]) / weights.sd[j]) * weights.w[j], 0);
  return 1 / (1 + Math.exp(-z));
}

export function learnModel(suspects) {
  const all = Object.values(suspects || {});
  const decided = all.filter((s) => isDisputed(s) && byMark(s) && (s.status === 'dismissed' || isCopy(s)));
  const pct = (s) => Number(s.photoPercent) || 0;
  const yes = decided.filter(isCopy).map(pct);
  const no = decided.filter((s) => s.status === 'dismissed').map(pct);
  const minYes = yes.length ? Math.min(...yes) : Infinity;
  const maxNo = no.length ? Math.max(...no) : -Infinity;
  const lowNo = no.filter((p) => p < minYes);
  const highYes = yes.filter((p) => p > maxNo);
  const floor = lowNo.length >= MIN_MARKS ? Math.max(...lowNo) : null;
  const ceiling = highYes.length >= MIN_MARKS ? Math.min(...highYes) : null;

  // Свои фото, по которым спорные всегда «не копия» (например, общий снимок пакета).
  const photos = new Map();
  for (const s of decided) {
    const u = s.pair?.mine;
    if (!u) continue;
    const m = photos.get(u) || { yes: 0, no: 0, maxNo: 0 };
    if (isCopy(s)) m.yes++; else { m.no++; m.maxNo = Math.max(m.maxNo, pct(s)); }
    photos.set(u, m);
  }
  const noisyPhotos = {};
  for (const [u, m] of photos) if (m.yes === 0 && m.no >= MIN_MARKS - 1) noisyPhotos[u] = m.maxNo;

  const weights = yes.length >= MIN_TRAIN && no.length >= MIN_TRAIN ? train(decided.map(pairFeatures), decided.map((s) => (isCopy(s) ? 1 : 0))) : null;
  // Насколько формула угадывает ваши же отметки.
  const accuracy = weights ? Math.round(100 * decided.filter((s) => (predict(weights, s) >= 0.5) === isCopy(s)).length / decided.length) : null;

  const ex = examples(suspects);
  return { marks: decided.length, yes: yes.length, no: no.length, floor, ceiling, noisyPhotos, weights, accuracy, copyPhotos: ex.positives.length, notPhotos: ex.negatives.length };
}

// Что делать со СПОРНОЙ находкой по выученному. pair — { photoPercent, features, pair: { mine } }.
// Ответ: { skip: причина } | { boost: причина } | null. Формула решает, только если угадывает отметки
// хотя бы на 80 % и уверена (≤ 10 % или ≥ 90 %).
export function applyModel(model, pair) {
  if (!model) return null;
  const percent = Number(pair.photoPercent) || 0;
  const pr = model.weights && model.accuracy >= 80 ? predict(model.weights, pair) : null;
  if (pr !== null && pr >= 0.9) return { boost: `по вашим отметкам скорее копия (${Math.round(pr * 100)} %)` };
  if (model.ceiling !== null && percent >= model.ceiling) return { boost: `спорные от ${model.ceiling} % вы всегда отмечали копией` };
  if (pr !== null && pr <= 0.1) return { skip: `по вашим отметкам скорее не копия (${Math.round(pr * 100)} %)` };
  const mine = pair.pair?.mine;
  if (mine && model.noisyPhotos[mine] !== undefined && percent <= model.noisyPhotos[mine]) return { skip: 'по этому вашему фото спорные всегда были «не копия»' };
  if (model.floor !== null && percent <= model.floor) return { skip: `спорные до ${model.floor} % вы всегда отмечали «не копия»` };
  return null;
}

// Чему робот научился — простыми словами для страницы.
export function modelSummary(model) {
  if (!model) return [];
  if (!model.marks) return ['Пока нет ваших отметок по спорным находкам — робот присылает все спорные. Отмечайте «Копия / Не копия» — он будет учиться.'];
  const out = [`Ваших отметок по спорным: ${model.marks} (копий ${model.yes}, не копий ${model.no}).`];
  out.push(model.floor !== null ? `Нижний порог: спорные до ${model.floor} % больше не присылаю — вы их всегда отмечали «не копия».` : `Нижний порог ещё не выучен (нужно ${MIN_MARKS} отметки «не копия» ниже всех копий).`);
  out.push(model.ceiling !== null ? `Верхний порог: спорные от ${model.ceiling} % помечаю «скорее копия».` : 'Верхний порог ещё не выучен.');
  if (model.weights) {
    const ranked = FEATURES.map(([, name], j) => ({ name, w: model.weights.w[j] })).filter((x) => Math.abs(x.w) > 0.15).sort((a, b) => Math.abs(b.w) - Math.abs(a.w));
    const yesF = ranked.filter((x) => x.w > 0).map((x) => x.name); const noF = ranked.filter((x) => x.w < 0).map((x) => x.name);
    out.push(`Формула по признакам пары угадывает ваши отметки на ${model.accuracy} %${model.accuracy >= 80 ? ' — робот ей пользуется' : ' — пока мало, робот ей не пользуется'}.${yesF.length ? ` На копию указывает: ${yesF.join(', ')}.` : ''}${noF.length ? ` Против копии: ${noF.join(', ')}.` : ''}`);
  } else out.push(`Формула по признакам пары появится после ${MIN_TRAIN} отметок «копия» и ${MIN_TRAIN} «не копия» по спорным.`);
  const np = Object.keys(model.noisyPhotos).length;
  if (np) out.push(`Ваших фото, по которым спорные всегда «не копия»: ${np} — по ним присылаю только более похожие.`);
  if (model.copyPhotos || model.notPhotos) out.push(`Запомнено фото: копий ${model.copyPhotos} (узнаю их у других SKU), «не копий» ${model.notPhotos} (больше не предлагаю).`);
  return out;
}
