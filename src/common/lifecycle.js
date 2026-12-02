// Жизнь найденной копии: статусы, история, итоги. Чистые функции — покрыты тестами.
import { mskDate, daysBetween } from './env.js';

// Статусы, которые ставит Марк:
//  new        — робот нашёл, ждёт проверки глазами;
//  confirmed  — это копия, жалобы ещё нет;
//  complained — жалоба подана (дата и номер обращения);
//  dismissed  — не копия (робот больше не показывает).
// Отдельно от статуса — состояние карточки по последней проверке робота:
//  active / removed (карточки нет или фото заменили).
export const STATUSES = {
  new: 'Новая — проверить',
  confirmed: 'Копия, жалобы нет',
  complained: 'Жалоба подана',
  dismissed: 'Не копия',
};

export function newSuspect({ sku, now = new Date(), source, match, product, original }) {
  const day = mskDate(now);
  return {
    sku: String(sku),
    url: product.link ? `https://www.ozon.ru${product.link}` : `https://www.ozon.ru/product/${sku}/`,
    title: product.title || '',
    seller: product.seller || '',
    sellerUrl: product.sellerUrl || '',
    image: product.images?.[0]?.url || '',
    originalSku: String(original.sku),
    originalTitle: original.title || '',
    photoPercent: match.photo ?? 0,
    textPercent: match.text ?? 0,
    pair: match.pair || null,
    how: match.how || '',
    ...(match.features ? { features: match.features } : {}),
    ...(match.rulesV ? { rulesV: match.rulesV } : {}),
    source,
    status: 'new',
    foundAt: day,
    complaintDate: '',
    ticket: '',
    note: '',
    state: 'active',
    lastCheckAt: day,
    removedAt: '',
    archived: '',
    history: [{ at: day, text: `Найдена (${source}): фото ${match.photo ?? 0} %, текст ${match.text ?? 0} %${match.how ? ` — ${match.how}` : ''}` }],
  };
}

// Изменение от Марка из интерфейса.
export function applyUserEdit(s, edit, now = new Date()) {
  const day = mskDate(now);
  const out = { ...s, history: [...(s.history || [])] };
  if (edit.status !== undefined) {
    if (!STATUSES[edit.status]) throw Object.assign(new Error('Неизвестный статус'), { status: 400 });
    if (edit.status !== s.status) out.history.push({ at: day, text: `Статус: ${STATUSES[edit.status]}` });
    out.status = edit.status;
  }
  if (edit.complaintDate !== undefined) {
    const d = String(edit.complaintDate);
    if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw Object.assign(new Error('Дата жалобы — в виде ГГГГ-ММ-ДД'), { status: 400 });
    if (d !== s.complaintDate) out.history.push({ at: day, text: d ? `Жалоба подана ${d.split('-').reverse().join('.')}` : 'Дата жалобы стёрта' });
    out.complaintDate = d;
    if (d && (out.status === 'new' || out.status === 'confirmed')) out.status = 'complained';
  }
  if (edit.ticket !== undefined) {
    const t = String(edit.ticket).slice(0, 80);
    if (t !== s.ticket) out.history.push({ at: day, text: `Номер обращения: ${t || '—'}` });
    out.ticket = t;
  }
  if (edit.note !== undefined) out.note = String(edit.note).slice(0, 500);
  if (edit.archived !== undefined) {
    const on = Boolean(edit.archived);
    if (on && !s.archived) { out.archived = day; out.history.push({ at: day, text: 'Перенесена в архив вручную' }); }
    if (!on && s.archived) { out.archived = ''; out.history.push({ at: day, text: 'Возвращена из архива — робот снова проверяет' }); }
  }
  return out;
}

// Действие сразу над несколькими карточками (кнопки над списком, 30.11.2026).
// all — объект { sku: карточка }, меняется на месте. Ответ: { changed: [sku], deleted: [sku] }.
//  confirm — «Копия, жалобы нет» (поданную жалобу не понижает); dismiss — «Не копия»;
//  new — вернуть в «Проверить»; complained — жалоба подана сегодня; archive / unarchive;
//  delete — убрать из списка насовсем (робот больше не будет её предлагать).
export const BULK_ACTIONS = ['confirm', 'dismiss', 'new', 'complained', 'archive', 'unarchive', 'delete'];
export function applyBulk(all, skus, action, now = new Date()) {
  if (!BULK_ACTIONS.includes(action)) throw Object.assign(new Error('Неизвестное действие'), { status: 400 });
  const out = { changed: [], deleted: [] };
  for (const sku of new Set(skus.map(String))) {
    const s = all[sku];
    if (!s) continue;
    if (action === 'delete') { delete all[sku]; out.deleted.push(sku); continue; }
    let edit;
    if (action === 'confirm') edit = s.status === 'complained' ? null : { status: 'confirmed' };
    else if (action === 'dismiss') edit = { status: 'dismissed' };
    else if (action === 'new') edit = { status: 'new' };
    else if (action === 'complained') edit = s.complaintDate ? { status: 'complained' } : { complaintDate: mskDate(now) };
    else edit = { archived: action === 'archive' };
    if (!edit) continue;
    all[sku] = applyUserEdit(s, edit, now);
    out.changed.push(sku);
  }
  return out;
}

// Результат ежедневной перепроверки. check: { exists, photoPercent }.
// Через сколько дней удалённая копия, которая так и не вернулась, уходит в архив.
export const ARCHIVE_AFTER_DAYS = 30;

// Результат ежедневной перепроверки. check: { exists, photoPercent }.
// В историю пишется каждая проверка; одинаковые подряд («всё ещё висит») склеиваются в одну строку.
export function applyRecheck(s, check, { now = new Date(), minPhoto = 60 } = {}) {
  const day = mskDate(now);
  const out = { ...s, history: [...(s.history || [])], lastCheckAt: day };
  if (check.rulesV) out.rulesV = check.rulesV;
  const note = (text, kind) => {
    const last = out.history.at(-1);
    if (kind && last?.kind === kind) {
      const n = (last.count || 1) + 1;
      out.history[out.history.length - 1] = { ...last, count: n, to: day, text: `${text} (проверок: ${n}, последняя ${day.split('-').reverse().join('.')})` };
    } else out.history.push(kind ? { at: day, kind, count: 1, text } : { at: day, text });
  };
  if (check.error) { out.lastCheckError = String(check.error).slice(0, 200); return out; }
  delete out.lastCheckError;
  // Ложная находка старой версии робота: совпадение было с чужим фото, которое попало в «отпечатки»
  // своей карточки из блока «Похожие» (исправлено 30.11.2026). Новые, ещё не проверенные Марком —
  // убираем в «Не копия» с пояснением; решения Марка не трогаем.
  if (check.falseMatch && s.status === 'new') {
    out.status = 'dismissed';
    out.autoDismissed = true; // поставил робот — на таких отметках он не учится
    out.history.push({ at: day, text: check.falseReason ? `Робот убрал в «Не копия»: ${check.falseReason}` : `Ложная находка: совпадение было с чужим фото в своей карточке, сейчас фото совпадает на ${check.photoPercent ?? 0} % — робот убрал в «Не копия»` });
    if (typeof check.photoPercent === 'number') out.photoNow = check.photoPercent;
    return out;
  }
  const gone = !check.exists;
  // Если робот сообщил вердикт сверки — «фото заменили» только когда картинки уже точно разные.
  const photoChanged = check.exists && (check.verdict
    ? check.verdict === 'no' && s.photoPercent >= minPhoto
    : typeof check.photoPercent === 'number' && s.photoPercent >= minPhoto && check.photoPercent < minPhoto - 10);
  if (gone || photoChanged) {
    if (s.state !== 'removed') {
      out.state = 'removed';
      out.removedAt = day;
      note(gone ? 'Карточка удалена' : `Фото заменили (сейчас совпадение ${check.photoPercent} %)`);
    } else {
      note('Проверка: по-прежнему удалена', 'still-removed');
      // Удалена давно и не вернулась — в архив, больше не проверяем.
      if (!out.archived && out.removedAt && daysBetween(out.removedAt, day) >= ARCHIVE_AFTER_DAYS) {
        out.archived = day;
        note(`Перенесена в архив: не вернулась за ${ARCHIVE_AFTER_DAYS} дней`);
      }
    }
  } else if (s.state === 'removed') {
    out.state = 'active';
    out.removedAt = '';
    out.archived = '';
    note('Карточка снова в продаже!');
  } else {
    note(s.status === 'complained' && s.complaintDate
      ? `Проверка: всё ещё висит после жалобы от ${s.complaintDate.split('-').reverse().join('.')}`
      : 'Проверка: всё ещё висит', 'still-active');
  }
  if (check.exists && typeof check.photoPercent === 'number') out.photoNow = check.photoPercent;
  return out;
}

// Нужно ли перепроверять карточку сегодня.
export function needsRecheck(s, now = new Date()) {
  if (s.status === 'dismissed' || s.archived) return false;
  if (s.mp === 'wb') return false; // находки Wildberries робот Ozon не перепроверяет (это другой сайт)
  if (s.lastCheckAt === mskDate(now)) return false;
  // Удалённые — раз в 7 дней: вдруг вернутся.
  if (s.state === 'removed') return !s.lastCheckAt || daysBetween(s.lastCheckAt, mskDate(now)) >= 7;
  return true;
}

// Сводка для верхних плашек и отчёта.
export function summarize(list, now = new Date()) {
  const today = mskDate(now);
  const sum = { new: 0, confirmed: 0, complainedActive: 0, removed: 0, foundToday: 0, removedToday: 0, overdue: 0, archived: 0, checkedToday: 0 };
  for (const s of list) {
    if (s.status === 'dismissed') continue;
    if (s.lastCheckAt === today && s.foundAt !== today) sum.checkedToday++;
    if (s.archived) { sum.archived++; continue; }
    if (s.foundAt === today) sum.foundToday++;
    if (s.state === 'removed') { sum.removed++; if (s.removedAt === today) sum.removedToday++; continue; }
    if (s.status === 'new') sum.new++;
    else if (s.status === 'confirmed') sum.confirmed++;
    else if (s.status === 'complained') {
      sum.complainedActive++;
      if (s.complaintDate && daysBetween(s.complaintDate, today) > 7) sum.overdue++;
    }
  }
  return sum;
}

// Текст жалобы — по одной позиции, как теперь требует Ozon (SKU оригинала + SKU копии).
export function complaintText(s, shopName = 'Чайный Мастер') {
  if (s.mp === 'wb') {
    return [
      `Копия нашей карточки: использованы наши фотографии/инфографика без разрешения.`,
      `Артикул копии на Wildberries: ${s.nm || String(s.sku).replace(/^wb/, '')} — ${s.url}`,
      s.seller ? `Продавец копии: ${s.seller}${s.sellerId ? ` (${s.sellerId})` : ''}` : '',
      `Наш оригинал: ${s.originalTitle || s.originalSku}${/^\d+$/.test(String(s.originalSku)) ? ` — https://www.ozon.ru/product/${s.originalSku}/` : ''}`,
      `Совпадение фото (нейросеть): ${s.photoPercent} %.`,
      `Права на фото принадлежат продавцу «${shopName}», исходные файлы готовы предоставить.`,
    ].filter(Boolean).join('\n');
  }
  const parts = [
    `Копия нашей карточки: использованы наши фотографии/инфографика${s.textPercent >= 30 ? ' и описание' : ''} без разрешения.`,
    `SKU оригинала: ${s.originalSku} — https://www.ozon.ru/product/${s.originalSku}/`,
    `SKU копии: ${s.sku} — https://www.ozon.ru/product/${s.sku}/`,
    s.seller ? `Продавец копии: ${s.seller}` : '',
    `Совпадение фото: ${s.photoPercent} %${s.textPercent ? `, совпадение описания: ${s.textPercent} %` : ''}.`,
    `Права на фото и тексты принадлежат продавцу «${shopName}», исходные файлы готовы предоставить.`,
  ];
  return parts.filter(Boolean).join('\n');
}

// --- Магазины нарушителей ---
// Адрес магазина: …/seller/<slug>/ → slug.
export function sellerSlug(url) {
  const m = String(url || '').match(/\/seller\/([^/?#]+)/);
  return m ? m[1].toLowerCase() : '';
}

// Через сколько дней магазин нарушителя проверяется целиком снова (новые копии).
export const SHOP_RESCAN_DAYS = 7;

// Сводка по магазинам: копии каждого продавца и статус.
// Нарушитель — если Марк так отметил или подтвердил хотя бы одну копию (если не отметил «не нарушитель»).
export function sellersSummary(suspects, sellers = {}, now = new Date()) {
  const map = new Map();
  for (const x of suspects) {
    if (x.mp === 'wb') continue; // магазины Wildberries — не магазины Ozon (робот Ozon их не открывает)
    const slug = sellerSlug(x.sellerUrl);
    if (!slug) continue;
    const m = map.get(slug) || { slug, name: x.seller || slug, url: `https://www.ozon.ru/seller/${slug}/`, total: 0, toCheck: 0, confirmed: 0, complained: 0, removed: 0, dismissed: 0, disputed: 0 };
    if (x.status === 'dismissed') m.dismissed++;
    else {
      m.total++;
      if (x.state === 'removed') m.removed++;
      else if (x.status === 'new') { m.toCheck++; if (/спорное/i.test(x.how || '')) m.disputed++; }
      else if (x.status === 'confirmed') m.confirmed++;
      else if (x.status === 'complained') m.complained++;
    }
    map.set(slug, m);
  }
  for (const [slug, s] of Object.entries(sellers)) {
    if (!map.has(slug)) map.set(slug, { slug, name: s.name || slug, url: `https://www.ozon.ru/seller/${slug}/`, total: 0, toCheck: 0, confirmed: 0, complained: 0, removed: 0, dismissed: 0, disputed: 0 });
  }
  const today = mskDate(now);
  return [...map.values()].map((m) => {
    const s = sellers[m.slug] || {};
    const thief = s.status === 'thief' || (s.status !== 'ok' && m.confirmed + m.complained + m.removed > 0);
    // «На контроле» — робот сам нашёл в магазине уверенную копию и проверил его целиком;
    // дальше магазин перепроверяется раз в неделю, пока Марк не отметит «Не нарушитель».
    const watch = !thief && s.status === 'watch';
    // «Под подозрением» — есть находки (не «не копия»), но Марк их ещё не подтвердил.
    // Такой магазин робот один раз проверяет целиком: копии обычно лежат пачкой (исправление 01.12.2026).
    // Только спорные непроверенные находки магазин «под подозрение» не ставят (ошибка 01.12.2026: moschaytorg).
    const sure = m.total - m.disputed;
    const suspect = !thief && !watch && s.status !== 'ok' && sure > 0;
    const due = ((thief || watch) && (s.rescan || !s.lastScan || daysBetween(s.lastScan, today) >= SHOP_RESCAN_DAYS))
      || (suspect && (s.rescan || !s.lastScan));
    // Показывать ли в списке: магазин, где все находки — «не копия», и без отметок, — не нарушитель.
    const shown = sure > 0 || thief || watch || s.status === 'ok';
    return { ...m, status: s.status || '', thief, watch, suspect, shown, lastScan: s.lastScan || '', scanned: s.scanned || 0, rescan: Boolean(s.rescan), due, note: s.note || '' };
  }).sort((a, b) => b.thief - a.thief || b.total - a.total);
}
