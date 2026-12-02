// Интерфейс «Антивора». Обычный JS без сборки.
import { APP_VERSION } from './version.js';
let aiModels = {}; // модели ИИ по провайдерам (из настроек; поле «Модель»)
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SKU_RE = /^\d{5,12}$/;
let state = null;
let view = 'todo';
let query = '';
const selected = new Set(); // выбранные галочками SKU

// Страница открыта в приложении на компьютере Марка (127.0.0.1:3421): ключ из ссылки ярлыка.
const KEY = new URLSearchParams(location.search).get('k') || '';
const PC = Boolean(KEY);

async function api(p, opt = {}) {
  const headers = { 'Content-Type': 'application/json', ...(PC ? { 'x-key': KEY } : {}) };
  const res = await fetch(`api/${p}`, { credentials: 'same-origin', ...opt, headers });
  const body = res.headers.get('content-type')?.includes('json') ? await res.json() : {};
  if (!res.ok) throw Object.assign(new Error(body?.error?.message || (typeof body?.error === 'string' ? body.error : '') || `Ошибка ${res.status}`), { status: res.status });
  return body;
}
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 3500);
}
const pic = (u) => (u ? `<img loading="lazy" src="${esc(u)}" alt="">` : '<div class="noimg">нет фото</div>');
const fmtDate = (d) => (d ? d.split('-').reverse().join('.') : '—');
const daysSince = (d) => (d ? Math.round((Date.parse(state.today) - Date.parse(d)) / 86_400_000) : 0);
const dt = (iso) => (iso ? new Date(iso).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');

// --- Вход ---
async function login() {
  const m = location.hash.match(/t=([A-Za-z0-9_-]{10,200})/);
  if (m) {
    history.replaceState(null, '', location.pathname + location.search);
    try { await api('session', { method: 'POST', body: JSON.stringify({ token: m[1] }) }); } catch (e) { $('#gate-msg').textContent = e.message; $('#gate').hidden = false; return false; }
  }
  try { await load(); return true; } catch (e) {
    if (e.status === 401) { $('#gate').hidden = false; return false; }
    throw e;
  }
}

// --- Данные ---
async function load() {
  state = await api('ozon/state');
  render();
  showAi();
}

function render() {
  const s = state.summary;
  $('#sum').innerHTML = [
    ['Проверить', s.new, 'Робот нашёл, нужно посмотреть глазами', 'todo'],
    ['Подать жалобу', s.confirmed, 'Копии, по которым жалобы ещё нет', 'complain'],
    ['Висят после жалобы', s.complainedActive, s.overdue ? `из них ${s.overdue} дольше 7 дней` : 'Ozon ещё не удалил', 'hanging', s.overdue > 0],
    ['Удалены', s.removed, s.removedToday ? `сегодня: ${s.removedToday}` : 'После жалоб или сами', 'removed'],
    ['Найдено сегодня', s.foundToday, s.checkedToday ? `перепроверено сегодня: ${s.checkedToday}` : 'Новые копии за сегодняшний прогон', 'journal'],
    ['В архиве', s.archived, 'Удалены и не вернулись за 30 дней', 'archive'],
  ].map(([t, n, hint, v, warn]) => `<button class="card${warn ? ' warn' : ''}" data-go="${v}"><b>${n}</b><span>${t}</span><small>${esc(hint)}</small></button>`).join('');

  const r = state.run; const last = state.runs[0];
  let info = '';
  if (r.running) {
    // Этап, полоска и «осталось ≈ N мин» (по средней скорости этого прогона).
    const st = r.stage || {};
    const ms = Date.now() - Date.parse(r.startedAt || new Date().toISOString());
    const pages = r.pages || 0;
    const pct = r.est ? Math.min(99, Math.round((pages / r.est) * 100)) : 0;
    const left = pages >= 5 && r.est > pages ? Math.max(1, Math.round(((ms / pages) * (r.est - pages)) / 60000)) : null;
    info = `<p class="live">Идёт прогон${r.where ? ` (${esc(r.where)})` : ''}: этап ${st.n || 0} из ${st.of || 4} — ${esc(st.name || 'подготовка')}${st.total ? ` (${Math.min((st.done || 0) + 1, st.total)} из ${st.total})` : ''}</p>
      <div class="bar"><i style="width:${pct}%"></i></div>
      <p class="hint">${esc(r.step || '')} · страниц Ozon: ${pages} · идёт ${Math.round(ms / 60000)} мин${left ? ` · осталось примерно ${left} мин` : ' · время подсчитывается…'}</p>`;
  }
  if (last) {
    info += `<p>Последний прогон${last.where ? ` (${esc(last.where)})` : ''}: ${dt(last.startedAt)}–${dt(last.finishedAt).slice(-5)} · страниц ${last.pages}, фото ${last.images}, кандидатов ${last.candidates}, подробно ${last.detailed}, <b>новых копий ${last.found}</b>, перепроверено ${last.rechecked}, удалено ${last.removed}${last.returned ? `, <b>вернулись ${last.returned}</b>` : ''}</p>`;
    if (last.error) info += `<p class="err">Прогон прервался: ${esc(last.error)}</p>`;
    for (const n of last.notes || []) info += `<p class="note">${esc(n)}</p>`;
  } else if (!r.running) info = state.runMode === 'pc' ? '<p>Робот ещё ни разу не запускался. Он работает с вашего компьютера: ярлык «Антивор» на рабочем столе.</p>' : '<p>Робот ещё ни разу не запускался. Он работает каждую ночь, около 3:00 по Москве, или по кнопке.</p>';
  // Как часто робот угадывает — по вашим отметкам «Копия / Не копия» (на них он и учится).
  const q = (state.quality || []).filter((m) => m.yes + m.no > 0);
  if (q.length) info += `<p class="hint">По вашим отметкам: ${q.map((m) => `«${esc(m.how)}» — копий ${m.yes}, не копий ${m.no}${m.open ? `, ждут ${m.open}` : ''}`).join('; ')}. Робот запоминает ваши решения: такое же фото, отмеченное «не копия», больше не предлагает, а фото подтверждённой копии узнаёт у других SKU.</p>`;
  // Ключ ИИ не введён — заметная подсказка, где его вставить.
  const aiSel = state.settings?.aiProvider;
  if (state.ai && aiSel && aiSel !== 'none' && !state.ai.providers[aiSel]?.set) info = `<p class="err">Выбран ИИ «${esc(state.ai.providers[aiSel].name)}», но его ключ не введён — робот работает без ИИ. Вставьте ключ: <a href="#ai-key-row" class="open-ai-key">открыть поле ключа</a> или выберите там другой ИИ.</p>${info}`;
  // Версии: страница/приложение на компьютере старее сервера — значит, обновили не всё.
  if (state.version && state.version !== APP_VERSION) info = `<p class="err">Эта страница — версия ${esc(APP_VERSION)}, а сервер — ${esc(state.version)}. ${PC ? 'Обновите приложение на компьютере: PowerShell → irm https://raw.githubusercontent.com/Mark2803/Anti-Theft-MP/main/pc/install.ps1 | iex' : 'Обновите страницу (Ctrl+F5).'}</p>${info}`;
  else if (last && last.where === 'компьютер' && last.version !== state.version) info = `<p class="err">Последний прогон сделала старая версия робота на компьютере${last.version ? ` (${esc(last.version)})` : ''}. Обновите приложение на компьютере: PowerShell → irm https://raw.githubusercontent.com/Mark2803/Anti-Theft-MP/main/pc/install.ps1 | iex</p>${info}`;
  if (state.learning?.length) info += `<details class="learned"><summary>Чему робот научился по вашим отметкам</summary><ul>${state.learning.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></details>`;
  $('#run-info').innerHTML = info;
  $('#run-now').disabled = !!r.running;
  $('#run-now').hidden = state.runMode === 'pc';
  $('#pc-hint').hidden = state.runMode !== 'pc' || PC;
  $('#pc-box').hidden = !PC;

  const counts = viewCounts();
  for (const b of document.querySelectorAll('#views button')) {
    b.setAttribute('aria-pressed', String(b.dataset.view === view));
    if (!b.dataset.label) b.dataset.label = b.textContent;
    const n = counts[b.dataset.view];
    b.textContent = n === undefined ? b.dataset.label : `${b.dataset.label} · ${n}`;
  }
  $('#view-hint').textContent = VIEW_HINTS[view] || '';
  const csvView = ['todo', 'disputed', 'dismissed', 'journal', 'shops'].includes(view) ? 'all' : view;
  $('#csv').href = `api/ozon/export.csv?view=${csvView}${PC ? `&k=${KEY}` : ''}`;
  $('#sku-txt').dataset.view = csvView;
  renderList();
  renderSettings();
  renderWb();
  renderOriginals();
}

// Подсказка под вкладками: что здесь делать.
const VIEW_HINTS = {
  disputed: 'Спорные: фото похоже, но не одно в одно (переделанный слайд, другая обрезка, надписи). Робот присылает их все — решаете вы. Быстро: отметьте галочками («Выбрать все») и нажмите «Копия» или «Не копия»; робот запомнит, и такое же фото больше не предложит.',
  todo: 'Новые находки робота. Посмотрите на пару фото: «Копия» — в «Подать жалобу», «Не копия» — убрать. Можно отметить галочками несколько и решить разом.',
  complain: 'Копии без жалобы. «Скопировать текст жалобы» → подайте в Ozon → «Жалоба подана» (можно вписать № обращения).',
  hanging: 'Жалоба подана, карточка ещё висит. Красным — дольше 7 дней: повод напомнить Ozon.',
  removed: 'Ozon удалил карточку (или вор сменил фото). Робот проверяет раз в неделю, не вернулась ли.',
  all: 'Все находки, кроме «Не копий» и архива.',
  dismissed: 'Вы отметили, что это не копии. Робот их больше не предлагает. Ошиблись — «Вернуть в Проверить».',
  archive: 'Удалены и не вернулись за 30 дней. Робот их больше не проверяет.',
};

function matchesQuery(x) {
  if (!query) return true;
  const q = query.toLowerCase();
  return [x.sku, x.title, x.seller, x.originalSku, x.note, x.ticket].some((v) => String(v || '').toLowerCase().includes(q));
}

function viewCounts() {
  const out = {};
  for (const v of ['todo', 'disputed', 'complain', 'hanging', 'removed', 'all', 'dismissed', 'archive']) out[v] = state.suspects.filter((x) => inViewOf(x, v)).length;
  // Считаем только магазины с копиями (или с вашей отметкой); где все находки — «не копия», не считаем.
  out.shops = (state.sellers || []).filter((m) => m.shown !== false).length;
  return out;
}

// Спорная находка — фото похоже, но не уверенно (решает Марк глазами).
function isDisputed(x) { return /спорное/i.test(x.how || ''); }
function inView(x) { return inViewOf(x, view) && matchesQuery(x); }
function inViewOf(x, view) {
  const removed = x.state === 'removed';
  if (view === 'archive') return Boolean(x.archived) && x.status !== 'dismissed';
  if (x.archived && view !== 'all') return false;
  switch (view) {
    case 'todo': return !removed && x.status === 'new';
    case 'disputed': return !removed && x.status === 'new' && isDisputed(x);
    case 'complain': return !removed && x.status === 'confirmed';
    case 'hanging': return !removed && x.status === 'complained';
    case 'removed': return removed && x.status !== 'dismissed';
    case 'dismissed': return x.status === 'dismissed';
    default: return x.status !== 'dismissed';
  }
}

// Журнал событий: все записи истории по всем копиям, свежие сверху.
function renderJournal() {
  const rows = [];
  for (const x of state.suspects) {
    if (x.status === 'dismissed') continue;
    (x.history || []).forEach((h, i) => rows.push({ at: h.to || h.at, i, sku: x.sku, url: x.url, text: h.text }));
  }
  rows.sort((a, b) => b.at.localeCompare(a.at) || b.i - a.i);
  const cls = (t) => (/удалена|заменили|архив/i.test(t) && !/по-прежнему/.test(t) ? 'removed' : /^Найдена/.test(t) ? 'found' : /снова в продаже/i.test(t) ? 'back' : '');
  $('#list').innerHTML = rows.length
    ? `<ul class="journal">${rows.slice(0, 500).map((r) => `<li class="${cls(r.text)}"><span>${fmtDate(r.at)}</span><span><a href="${esc(r.url)}" target="_blank" rel="noopener">SKU ${esc(r.sku)}</a></span><span>${esc(r.text)}</span></li>`).join('')}</ul>`
    : '<p class="empty-list">Событий пока нет.</p>';
}

// Магазины: продавцы найденных копий; нарушители проверяются роботом целиком раз в неделю.
function renderShops() {
  const all = state.sellers || [];
  const list = all.filter((m) => m.shown !== false);
  const hidden = all.length - list.length;
  if (!list.length) { $('#list').innerHTML = '<p class="empty-list">Магазинов пока нет — они появятся, когда робот найдёт копии.</p>'; return; }
  $('#list').innerHTML = `<p class="hint">Как только робот находит в магазине уверенную копию, он сразу проверяет весь магазин и берёт его «на контроль» — перепроверка раз в неделю. Нарушителем магазин становится, когда вы подтверждаете хотя бы одну его копию. «Не нарушитель» — магазин больше целиком не проверяется.</p>
  ${hidden ? `<p class="hint">Не показано магазинов: ${hidden} — все их находки вы (или робот) отметили «не копия».</p>` : ''}
  <table class="shops"><thead><tr><th>Магазин</th><th>Статус</th><th>Копии</th><th>Проверен целиком</th><th></th></tr></thead><tbody>
  ${list.map((m) => `<tr data-slug="${esc(m.slug)}">
    <td><a href="${esc(m.url)}" target="_blank" rel="noopener">${esc(m.name)}</a><div class="hint">${esc(m.slug)}</div></td>
    <td>${m.thief ? '<span class="tag thief">Нарушитель</span>' : m.status === 'ok' ? '<span class="tag okshop">Не нарушитель</span>' : m.watch ? '<span class="tag thief">На контроле</span>' : `<span class="tag">Под подозрением</span>${m.lastScan ? '' : '<div class="hint">робот проверит целиком</div>'}`}</td>
    <td><button class="link" data-seller-view="${esc(m.name)}">всего ${m.total}</button>${m.toCheck ? ` · проверить ${m.toCheck}` : ''}${m.confirmed ? ` · без жалобы ${m.confirmed}` : ''}${m.complained ? ` · жалоба ${m.complained}` : ''}${m.removed ? ` · удалено ${m.removed}` : ''}${m.dismissed ? ` · не копии ${m.dismissed}` : ''}</td>
    <td>${m.lastScan ? `${fmtDate(m.lastScan)}, товаров ${m.scanned}` : '—'}${(m.thief || m.watch) && m.due ? '<div class="hint">в следующий прогон</div>' : ''}</td>
    <td><div class="row">
      ${m.thief ? '' : '<button class="ghost" data-shop="thief">Нарушитель</button>'}
      ${m.status !== 'ok' ? '<button class="ghost" data-shop="ok">Не нарушитель</button>' : '<button class="ghost" data-shop="">Снять отметку</button>'}
      ${(m.thief || m.watch) && !m.due ? '<button class="ghost" data-shop="rescan">Проверить заново</button>' : ''}
    </div></td></tr>`).join('')}
  </tbody></table>`;
}

// Кнопки действий над выбранными — зависят от раздела.
const BULK = {
  todo: [['confirm', 'Копия', 'blue'], ['dismiss', 'Не копия', 'red']],
  disputed: [['confirm', 'Копия', 'blue'], ['dismiss', 'Не копия', 'red']],
  complain: [['complained', 'Жалоба подана сегодня', 'blue'], ['dismiss', 'Не копия', 'ghost'], ['new', 'Вернуть в «Проверить»', 'ghost']],
  hanging: [['archive', 'В архив', 'ghost'], ['confirm', 'Вернуть в «Подать жалобу»', 'ghost']],
  removed: [['archive', 'В архив', 'blue']],
  all: [['confirm', 'Копия', 'ghost'], ['dismiss', 'Не копия', 'ghost'], ['archive', 'В архив', 'ghost']],
  dismissed: [['new', 'Вернуть в «Проверить»', 'ghost']],
  archive: [['unarchive', 'Вернуть из архива', 'ghost']],
};
const BULK_DONE = { confirm: 'отмечено копиями', dismiss: 'отмечено «не копия»', new: 'возвращено в «Проверить»', complained: 'жалоба отмечена поданной', archive: 'перенесено в архив', unarchive: 'возвращено из архива', delete: 'удалено из списка' };

// Главные кнопки на карточке — то, что обычно делают в этом состоянии.
function cardActions(x) {
  if (x.archived) return '<button class="ghost" data-act="unarchive">Вернуть из архива</button>';
  if (x.status === 'dismissed') return '<button class="ghost" data-act="new">Вернуть в «Проверить»</button>';
  if (x.state === 'removed') return '<button class="ghost" data-act="archive">В архив</button>';
  if (x.status === 'new') return '<div class="row two"><button class="blue" data-act="confirm">✓ Копия</button><button class="red" data-act="dismiss">✕ Не копия</button></div>';
  if (x.status === 'confirmed') return `<button class="blue" data-copy>Скопировать текст жалобы</button>
    <button class="ghost" data-act="complained">Жалоба подана сегодня</button>`;
  return `<button class="ghost" data-copy>Скопировать текст жалобы ещё раз</button>
    <label>Дата жалобы<input type="date" data-f="complaintDate" value="${esc(x.complaintDate)}"></label>
    <label>№ обращения<input data-f="ticket" value="${esc(x.ticket)}" maxlength="80" placeholder="необязательно"></label>`;
}

function renderList() {
  const listView = !['journal', 'shops'].includes(view);
  $('#bulk').hidden = !listView;
  if (view === 'journal') return renderJournal();
  if (view === 'shops') return renderShops();
  const items = state.suspects.filter(inView);
  // Выбор переживает обновление списка, но только для карточек, которые сейчас видны.
  const visible = new Set(items.map((x) => x.sku));
  for (const k of [...selected]) if (!visible.has(k)) selected.delete(k);
  renderBulk(items);
  if (!items.length) { $('#list').innerHTML = `<p class="empty-list">${query ? 'Ничего не найдено.' : 'Здесь пусто.'}</p>`; return; }
  $('#list').innerHTML = items.map((x) => {
    const st = Object.entries(state.statuses).map(([k, v]) => `<option value="${k}"${k === x.status ? ' selected' : ''}>${esc(v)}</option>`).join('');
    const days = x.complaintDate && x.state !== 'removed' ? daysSince(x.complaintDate) : null;
    const badge = x.archived ? `<span class="tag ok">В архиве с ${fmtDate(x.archived)}</span>`
      : x.state === 'removed' ? `<span class="tag ok">Удалена ${fmtDate(x.removedAt)}</span>`
      : days !== null ? `<span class="tag${days > 7 ? ' bad' : ''}">Висит ${days} дн. после жалобы</span>`
      : view === 'all' || view === 'dismissed' ? `<span class="tag">${esc(state.statuses[x.status] || '')}</span>` : '';
    const pair = x.pair || {};
    return `<article class="item${selected.has(x.sku) ? ' sel' : ''}" data-sku="${esc(x.sku)}">
      <label class="pick" title="Выбрать"><input type="checkbox" data-pick${selected.has(x.sku) ? ' checked' : ''}></label>
      <div class="pics">
        <figure>${pic(pair.mine)}<figcaption>Моё (${esc(x.mineFile || x.originalSku)})</figcaption></figure>
        <figure>${pic(pair.theirs || x.image)}<figcaption>Их</figcaption></figure>
      </div>
      <div class="info">
        <div class="ttl">${x.mp === 'wb' ? `<span class="tag wb">ВБ</span> <a href="${esc(x.url)}" target="_blank" rel="noopener">арт. ${esc(x.nm || x.sku)}</a>` : `<a href="${esc(x.url)}" target="_blank" rel="noopener">SKU ${esc(x.sku)}</a>`} ${badge}${isDisputed(x) && x.status === 'new' ? ' <span class="tag disputed">спорное</span>' : ''}</div>
        <div class="name">${esc(x.title || '—')}</div>
        <div class="meta">Продавец: ${x.sellerUrl ? `<a href="${esc(x.sellerUrl)}" target="_blank" rel="noopener">${esc(x.seller || '—')}</a>` : esc(x.seller || '—')}</div>
        <div class="meta">Фото: <b>${x.photoPercent} %</b>${x.photoNow !== undefined && x.photoNow !== x.photoPercent ? ` (сейчас ${x.photoNow} %)` : ''}${x.textPercent ? ` · описание: <b>${x.textPercent} %</b>` : ''} · найдена ${fmtDate(x.foundAt)}</div>
        ${x.how ? `<div class="meta">Почему: <b>${esc(x.how)}</b></div>` : ''}
        ${x.note ? `<div class="meta">Заметка: ${esc(x.note)}</div>` : ''}
        ${x.lastCheckError ? `<div class="meta err">Последняя проверка с ошибкой: ${esc(x.lastCheckError)}</div>` : ''}
      </div>
      <div class="acts">
        ${cardActions(x)}
        <details class="more"><summary>Ещё</summary>
          <label>Статус<select data-f="status">${st}</select></label>
          ${x.status !== 'complained' ? `<label>Дата жалобы<input type="date" data-f="complaintDate" value="${esc(x.complaintDate)}"></label><label>№ обращения<input data-f="ticket" value="${esc(x.ticket)}" maxlength="80"></label>` : ''}
          <label>Заметка<input data-f="note" value="${esc(x.note)}" maxlength="500"></label>
          ${x.status !== 'new' && x.status !== 'confirmed' && x.status !== 'complained' ? '' : '<button class="ghost" data-copy>Скопировать текст жалобы</button>'}
          <button class="ghost" data-act="${x.archived ? 'unarchive' : 'archive'}">${x.archived ? 'Вернуть из архива' : 'В архив'}</button>
          <button class="red" data-act="delete">Удалить из списка</button>
          <div class="hint">Найдена: ${esc(x.source || '—')} · проверена ${fmtDate(x.lastCheckAt)}</div>
          <div class="hist"><b>История</b><ul>${(x.history || []).map((h) => `<li>${fmtDate(h.at)} — ${esc(h.text)}</li>`).join('')}</ul></div>
        </details>
      </div>
    </article>`;
  }).join('');
}

// Полоса над списком: «выбрать все» и действия над выбранными.
function renderBulk(items) {
  const n = selected.size;
  const all = items.length > 0 && items.every((x) => selected.has(x.sku));
  $('#sel-all').checked = all;
  $('#sel-all').indeterminate = n > 0 && !all;
  $('#sel-all').disabled = !items.length;
  $('#sel-count').textContent = n ? `Выбрано: ${n} из ${items.length}` : `Выбрать все (${items.length})`;
  const acts = (BULK[view] || []).map(([a, t, c]) => `<button class="${c}" data-bulk="${a}">${esc(t)}</button>`);
  if (PC) acts.push('<button class="ghost" data-bulk="review">Проверить глазами</button>');
  acts.push('<button class="ghost" data-bulk="copy">Скопировать SKU</button>', '<button class="red" data-bulk="delete">Удалить из списка</button>', '<button class="ghost" data-bulk="clear">Снять выбор</button>');
  $('#bulk-acts').innerHTML = n ? acts.join('') : '<span class="hint">Отметьте карточки галочками слева, чтобы решить сразу за несколько.</span>';
  $('#bulk').classList.toggle('on', n > 0);
}

async function bulk(action, skus) {
  if (!skus.length) return;
  if (action === 'delete' && !confirm(`Удалить из списка ${skus.length === 1 ? 'эту карточку' : `${skus.length} карточек`}?\n\nРобот больше не будет их предлагать. Если это просто «не копия» — лучше нажать «Не копия»: тогда её можно вернуть.`)) return;
  try {
    const r = await api('ozon/suspects/bulk', { method: 'POST', body: JSON.stringify({ skus, action }) });
    const n = (r.changed?.length || 0) + (r.deleted?.length || 0);
    toast(`${n === 1 ? 'Карточка' : `Карточек: ${n}`} — ${BULK_DONE[action]}`);
    for (const k of skus) selected.delete(k);
    await load();
  } catch (err) { toast(err.message); }
}

const NUM_SETTINGS = ['topPages', 'deepPagesPerDay', 'cycleDays', 'minPhoto', 'minText', 'maxPagesPerRun', 'delayMinSec', 'delayMaxSec', 'photoPerSku', 'photoExtraPerRun', 'photoResultPages', 'photoStopEmpty', 'photoDeepTop', 'shopMaxPages', 'shopSearchPages', 'aiMaxPerRun', 'checkPages'];
// --- Wildberries (02.12.2026) ---
function renderWb() {
  const f = $('#wb-settings'); const w = state.settings?.wb;
  if (!w) return;
  const list = state.suspects.filter((x) => x.mp === 'wb');
  const lastWb = (state.runs || []).find((r) => /Wildberries/.test(r.where || ''));
  $('#wb-stat').textContent = `В списке находок Wildberries: ${list.length} (проверить: ${list.filter((x) => x.status === 'new' && !x.archived).length}).${lastWb ? ` Последний поиск: ${dt(lastWb.startedAt)} — поисков по фото ${lastWb.photos ?? 0}, сверено ${lastWb.detailed ?? 0}, новых копий ${lastWb.found ?? 0}${lastWb.error ? `, ошибка: ${lastWb.error}` : ''}.` : ' Поиск ещё не запускался.'}`;
  $('#wb-pc').hidden = !PC; $('#wb-nopc').hidden = PC;
  if (f.dataset.dirty) return;
  for (const k of ['photoDir', 'photosPerRun', 'maxResults', 'copyPercent']) f.elements[k].value = w[k];
  for (const k of ['photoSearch', 'morePhotos', 'wholeImage']) f.elements[k].checked = w[k];
  f.elements.mySellers.value = w.mySellers.join('\n');
  f.elements.myNms.value = w.myNms.join('\n');
}
$('#wb-settings').addEventListener('input', (e) => { e.currentTarget.dataset.dirty = '1'; });
$('#wb-settings').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const wb = {
    photoDir: f.elements.photoDir.value.trim(), photosPerRun: Number(f.elements.photosPerRun.value), maxResults: Number(f.elements.maxResults.value),
    copyPercent: Number(f.elements.copyPercent.value), photoSearch: f.elements.photoSearch.checked, morePhotos: f.elements.morePhotos.checked,
    wholeImage: f.elements.wholeImage.checked, mySellers: f.elements.mySellers.value.split('\n'), myNms: f.elements.myNms.value.split('\n'),
  };
  try { await api('ozon/settings', { method: 'PUT', body: JSON.stringify({ ...state.settings, wb }) }); delete f.dataset.dirty; toast('Настройки Wildberries сохранены'); await load(); } catch (err) { toast(err.message); }
});
async function wbRefresh() {
  const s = await api('pc/wb/status');
  $('#wb-state').textContent = s.running ? 'Идёт поиск на Wildberries' : s.ozonRunning ? 'Идёт прогон Ozon — ВБ можно запустить после него' : '';
  $('#wb-run').disabled = s.running || s.ozonRunning;
  $('#wb-stop').hidden = !s.running;
  const l = $('#wb-log');
  if (!l.hidden) { const end = l.scrollTop + l.clientHeight >= l.scrollHeight - 20; l.textContent = s.log || 'Журнал пуст.'; if (end) l.scrollTop = l.scrollHeight; }
  return s;
}
if (PC) {
  $('#wb-run').addEventListener('click', async () => {
    if ($('#wb-settings').dataset.dirty) { toast('Сначала сохраните настройки Wildberries'); return; }
    const r = await api('pc/wb/run', { method: 'POST', body: '{}' });
    toast(r.ok ? 'Поиск на Wildberries запущен — откроется окно Chrome.' : r.ozonRunning ? 'Идёт прогон Ozon — запустите ВБ после него.' : 'Поиск на Wildberries уже идёт.');
    setTimeout(() => wbRefresh().catch(() => {}), 1500);
  });
  $('#wb-stop').addEventListener('click', async () => { if (confirm('Остановить поиск на Wildberries? Уже найденное сохранится.')) { await api('pc/wb/stop', { method: 'POST', body: '{}' }); setTimeout(() => wbRefresh().catch(() => {}), 2000); } });
  $('#wb-show-log').addEventListener('click', async () => { const l = $('#wb-log'); l.hidden = !l.hidden; if (!l.hidden) { await wbRefresh(); l.scrollTop = l.scrollHeight; } });
  setInterval(() => { if (!$('#wb').hidden) wbRefresh().catch(() => {}); }, 5000);
}

function renderSettings() {
  const f = $('#settings'); const s = state.settings;
  if (f.dataset.dirty) return;
  for (const k of ['mySkus', 'mySellers', 'queries', 'shopQueries', 'knownSkus', 'groups', 'checkLinks']) f.elements[k].value = (s[k] || []).join('\n');
  for (const k of NUM_SETTINGS) f.elements[k].value = s[k];
  f.elements.autoShopScan.checked = s.autoShopScan;
  f.elements.sscdCheck.checked = s.sscdCheck;
  f.elements.aiProvider.value = s.aiProvider;
  aiModels = { ...s.aiModels };
  f.elements.searchByQueries.checked = s.searchByQueries;
  f.elements.similarBlocks.checked = s.similarBlocks;
  f.elements.photoSearch.checked = s.photoSearch;
  const pl = state.plan;
  const photo = s.photoSearch ? `по одной карточке из каждой группы своих товаров: обложка — каждый прогон, ещё ${s.photoExtraPerRun} фото (из первых ${s.photoPerSku}) — по очереди, до ${s.photoResultPages} стр. выдачи (стоп после ${s.photoStopEmpty} стр. подряд без похожих)` : 'выключен';
  const queries = s.searchByQueries
    ? `По запросам робот смотрит страницы ${pl.top.join(', ')}${pl.deep.length ? ` и глубокую порцию ${pl.deep[0]}–${pl.deep.at(-1)} (день ${pl.dayIndex + 1} из ${s.cycleDays})` : ''} по каждому из ${s.queries.length} запросов.`
    : 'Поиск по запросам выключен.';
  $('#plan').textContent = `Поиск по фото: ${photo}. ${queries}`;
  $('#add-orig').innerHTML = s.mySkus.map((k) => `<option>${esc(k)}</option>`).join('');
}

function renderOriginals() {
  const o = state.originals;
  $('#originals').innerHTML = o.length ? o.map((x) => `<a class="orig" href="https://www.ozon.ru/product/${esc(x.sku)}/" target="_blank" rel="noopener">
    ${pic(x.image)}<b>${esc(x.sku)}</b><span>${esc(x.title)}</span><small>${x.photos} фото · ${dt(x.updatedAt)}${x.group && x.group !== x.sku ? ` · в группе с ${esc(x.group)}` : x.group ? ' · ищем по фото этой' : ''}</small></a>`).join('')
    : '<p class="hint">Появятся после первого прогона робота.</p>';
}

// --- События ---
document.addEventListener('click', async (e) => {
  const tab = e.target.closest('[data-tab]');
  if (tab) {
    for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', String(b === tab));
    $('#ozon').hidden = tab.dataset.tab !== 'ozon';
    $('#wb').hidden = tab.dataset.tab !== 'wb';
    if (PC && tab.dataset.tab === 'wb') wbRefresh().catch(() => {});
    return;
  }
  const v = e.target.closest('[data-view], [data-go]');
  if (v) { view = v.dataset.view || v.dataset.go; selected.clear(); render(); return; }
  const sv = e.target.closest('[data-seller-view]');
  if (sv) { view = 'all'; query = sv.dataset.sellerView; $('#q').value = query; selected.clear(); render(); return; }
  const shop = e.target.closest('[data-shop]');
  if (shop) {
    const slug = shop.closest('tr').dataset.slug;
    const v = shop.dataset.shop;
    try {
      await api(`ozon/sellers/${slug}`, { method: 'PATCH', body: JSON.stringify(v === 'rescan' ? { rescan: true } : { status: v }) });
      toast(v === 'rescan' ? 'Магазин проверится целиком в следующий прогон' : 'Сохранено');
      await load();
    } catch (err) { toast(err.message); }
    return;
  }
  const act = e.target.closest('[data-act]');
  if (act) { await bulk(act.dataset.act, [act.closest('.item').dataset.sku]); return; }
  const b = e.target.closest('[data-bulk]');
  if (b) {
    const skus = [...selected];
    const a = b.dataset.bulk;
    if (a === 'clear') { selected.clear(); renderList(); return; }
    if (a === 'copy') {
      try { await navigator.clipboard.writeText(skus.join('\n')); toast(`Скопировано SKU: ${skus.length}`); } catch { prompt('Скопируйте SKU:', skus.join(' ')); }
      return;
    }
    if (a === 'review') {
      $('#rv-skus').value = skus.join('\n');
      $('#review-box').scrollIntoView({ behavior: 'smooth' });
      toast(`В «Проверку глазами» взято SKU: ${skus.length} — нажмите «Начать проверку»`);
      return;
    }
    await bulk(a, skus);
    return;
  }
  if (e.target.closest('[data-copy]')) {
    const sku = e.target.closest('.item').dataset.sku;
    const x = state.suspects.find((y) => y.sku === sku);
    try { await navigator.clipboard.writeText(x.complaint); toast('Текст жалобы скопирован'); } catch { prompt('Скопируйте текст жалобы:', x.complaint); }
  }
});

document.addEventListener('change', async (e) => {
  if (e.target.matches('[data-pick]')) {
    const item = e.target.closest('.item');
    if (e.target.checked) selected.add(item.dataset.sku); else selected.delete(item.dataset.sku);
    item.classList.toggle('sel', e.target.checked);
    renderBulk(state.suspects.filter(inView));
    return;
  }
  if (e.target.id === 'sel-all') {
    const items = state.suspects.filter(inView);
    if (e.target.checked) items.forEach((x) => selected.add(x.sku)); else selected.clear();
    renderList();
    return;
  }
  const f = e.target.dataset?.f;
  if (!f) return;
  const sku = e.target.closest('.item').dataset.sku;
  try {
    await api(`ozon/suspects/${sku}`, { method: 'PATCH', body: JSON.stringify({ [f]: e.target.value }) });
    toast('Сохранено');
    await load();
  } catch (err) { toast(err.message); }
});

$('#q').addEventListener('input', (e) => { query = e.target.value.trim(); renderList(); });

$('#run-now').addEventListener('click', async () => {
  try { await api('ozon/run', { method: 'POST', body: '{}' }); toast('Робот запущен. Прогон занимает около часа.'); setTimeout(load, 3000); } catch (e) { toast(e.message); }
});
// История прогонов: таблица последних 30 прогонов и кнопка «Очистить историю».
$('#show-runs').addEventListener('click', () => {
  const box = $('#runs');
  if (!box.hidden) { box.hidden = true; return; }
  const rows = state.runs || [];
  box.innerHTML = `${rows.length ? `<table class="shops"><thead><tr><th>Когда</th><th>Где</th><th>Страниц</th><th>Кандидатов</th><th>Подробно</th><th>Новых копий</th><th>Удалено</th><th></th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${dt(r.startedAt)}</td><td>${esc(r.where || '')}${r.version ? `<div class="hint">${esc(r.version)}</div>` : ''}</td><td>${r.pages ?? ''}</td><td>${r.candidates ?? ''}</td><td>${r.detailed ?? ''}</td><td><b>${r.found ?? ''}</b></td><td>${r.removed ?? ''}</td><td>${r.error ? `<span class="err">${esc(r.error)}</span>` : ''}</td></tr>`).join('')}
    </tbody></table>` : '<p class="hint">Истории прогонов нет.</p>'}
    <div class="row"><button class="red" id="runs-clear" type="button">Очистить историю прогонов и журнал</button>
    <span class="hint">Находки, магазины и настройки не трогаются. Стереть всё найденное — «Начать заново» внизу страницы.</span></div>`;
  box.hidden = false;
  $('#runs-clear').onclick = async () => {
    if (!confirm('Очистить историю прогонов и журнал? Найденные копии останутся.')) return;
    try {
      await api('ozon/runs/clear', { method: 'POST', body: '{}' });
      if (PC) await api('pc/clear-log', { method: 'POST', body: '{}' }).catch(() => {});
      box.hidden = true; $('#log').hidden = true;
      toast('История прогонов очищена'); await load();
    } catch (e) { toast(e.message); }
  };
});
$('#go-reset').addEventListener('click', () => { const d = $('#reset-box'); d.open = true; d.scrollIntoView({ behavior: 'smooth' }); });

$('#show-log').addEventListener('click', async () => {
  const l = $('#log');
  if (!l.hidden) { l.hidden = true; return; }
  const { text } = PC ? { text: (await api('pc/status')).log } : await api('ozon/log');
  l.textContent = text || 'Журнал пуст.'; l.hidden = false; l.scrollTop = l.scrollHeight;
});

$('#settings').addEventListener('input', (e) => { e.currentTarget.dataset.dirty = '1'; });
$('#resetAll').addEventListener('click', async () => {
  const keepOriginals = $('#resetKeepOriginals').checked;
  if (!confirm(`Стереть все найденные копии, магазины, историю прогонов и журнал${keepOriginals ? '' : ' и свои карточки'}? Настройки останутся.`)) return;
  const word = prompt('Чтобы подтвердить, напишите слово СБРОС');
  if ((word || '').trim().toUpperCase() !== 'СБРОС') { toast('Сброс отменён'); return; }
  try {
    await api('ozon/reset', { method: 'POST', body: JSON.stringify({ confirm: 'СБРОС', keepOriginals }) });
    toast('Всё сброшено. Запустите проверку — робот начнёт с нуля.');
    await load();
  } catch (e) { toast(e.message); }
});

$('#settings').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget; const body = {};
  for (const k of ['mySkus', 'mySellers', 'queries', 'shopQueries', 'knownSkus', 'groups', 'checkLinks']) body[k] = f.elements[k].value.split('\n');
  for (const k of NUM_SETTINGS) body[k] = Number(f.elements[k].value);
  body.autoShopScan = f.elements.autoShopScan.checked;
  body.sscdCheck = f.elements.sscdCheck.checked;
  body.aiProvider = f.elements.aiProvider.value;
  body.aiModels = aiModels;
  body.searchByQueries = f.elements.searchByQueries.checked;
  body.similarBlocks = f.elements.similarBlocks.checked;
  body.photoSearch = f.elements.photoSearch.checked;
  body.wb = state.settings.wb; // настройки Wildberries сохраняются своей кнопкой — здесь не трогаем
  const bad = body.mySkus.map((x) => x.trim()).filter((x) => x && !SKU_RE.test(x));
  if (bad.length) { toast(`SKU — только цифры: ${bad.join(', ')}`); return; }
  try { await api('ozon/settings', { method: 'PUT', body: JSON.stringify(body) }); delete f.dataset.dirty; toast('Настройки сохранены'); await load(); } catch (err) { toast(err.message); }
});

$('#add').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  try {
    await api('ozon/suspects', { method: 'POST', body: JSON.stringify({ sku: f.elements.sku.value.trim(), originalSku: f.elements.originalSku.value, title: f.elements.title.value }) });
    f.reset(); toast('Добавлено. Робот проверит её при следующем прогоне.'); view = 'complain'; await load();
  } catch (err) { toast(err.message); }
});

// --- Робот на этом компьютере (только в приложении) ---
let pcFirst = true;
async function pcRefresh() {
  const s = await api('pc/status');
  $('#pc-state').textContent = s.running ? 'Идёт прогон' : 'Робот не работает';
  $('#pc-run').disabled = s.running;
  $('#pc-stop').hidden = !s.running;
  if (!s.hasToken) $('#pc-msg').textContent = 'Не задан ключ робота — переустановите приложение.';
  if (pcFirst) { $('#pc-sch-on').checked = s.schedule.enabled; $('#pc-sch-time').value = s.schedule.time; pcFirst = false; }
  const t = s.task || {};
  $('#pc-sch-info').textContent = t.error ? `Расписание недоступно: ${t.error}` : !t.exists ? 'Расписание выключено.' : `Расписание включено. Следующий запуск: ${t.next || '—'}${t.last ? ` · прошлый: ${t.last}` : ''}`;
  const l = $('#log');
  if (!l.hidden) { const end = l.scrollTop + l.clientHeight >= l.scrollHeight - 20; l.textContent = s.log || 'Журнал пуст.'; if (end) l.scrollTop = l.scrollHeight; }
  return s;
}
if (PC) {
  $('#pc-run').addEventListener('click', async () => { const r = await api('pc/run', { method: 'POST', body: '{}' }); toast(r.ok ? 'Робот запущен — откроется окно Chrome.' : 'Прогон уже идёт — новый не запущен. Новые настройки он не увидит: нажмите «Остановить» и запустите заново.'); setTimeout(() => pcRefresh().catch(() => {}), 1500); });
  $('#pc-kill').addEventListener('click', async () => {
    if (!confirm('Завершить прогон принудительно? Робот и его окно Chrome закроются сразу. Уже найденное сохранится.')) return;
    try { await api('pc/force-stop', { method: 'POST', body: '{}' }); toast('Прогон завершён принудительно. Можно запускать заново.'); } catch (e) { toast(e.message); }
    setTimeout(() => pcRefresh().catch(() => {}), 1500);
  });
  $('#pc-stop').addEventListener('click', async () => { if (confirm('Остановить прогон? Уже найденное сохранится.')) { await api('pc/stop', { method: 'POST', body: '{}' }); setTimeout(() => pcRefresh().catch(() => {}), 2000); } });
  $('#pc-check').addEventListener('click', async () => { $('#pc-msg').textContent = 'Проверяю…'; const r = await api('pc/check', { method: 'POST', body: '{}' }); $('#pc-msg').textContent = r.text; });
  $('#pc-sch-save').addEventListener('click', async () => {
    try { await api('pc/schedule', { method: 'POST', body: JSON.stringify({ enabled: $('#pc-sch-on').checked, time: $('#pc-sch-time').value }) }); toast('Расписание сохранено'); await pcRefresh(); } catch (e) { $('#pc-sch-info').textContent = e.message; }
  });
}

// --- «Проверка глазами» (только в приложении на компьютере) ---
async function rvRefresh() {
  const r = await api('pc/review/status');
  $('#rv-start').disabled = r.running;
  $('#rv-pause').hidden = !r.running || r.mode !== 'auto';
  $('#rv-stop').hidden = !r.running;
  $('#rv-status').textContent = r.running
    ? `Идёт проверка: ${r.n} из ${r.total} (SKU ${r.current})${r.paused ? ' — пауза' : ''} · копий: ${r.copies}, не копий: ${r.notCopies}`
    : r.finishedAt ? `Проверка закончена${r.error ? ` (${r.error})` : ''}: копий ${r.copies}, не копий ${r.notCopies}.` : '';
  $('#rv-results').innerHTML = r.results.map((x) => `<li class="${x.verdict === 'not' ? 'not' : ''}" title="${esc(x.note || x.error || '')}">${esc(x.sku)} — ${x.verdict === 'not' ? 'не копия' : 'копия'}${x.fix ? ' (исправлено)' : ''}${x.error ? ' ⚠' : ''}</li>`).join('');
  return r;
}
if (PC) {
  $('#review-box').hidden = false;
  $('#rv-fill').addEventListener('click', () => {
    const list = view === 'journal' || view === 'shops' ? [] : state.suspects.filter(inView).map((x) => x.sku);
    $('#rv-skus').value = list.join('\n');
    toast(list.length ? `Взято SKU: ${list.length}` : 'В этом разделе списка нет — откройте «Проверить» или «Подать жалобу»');
  });
  $('#rv-start').addEventListener('click', async () => {
    try {
      await api('pc/review/start', { method: 'POST', body: JSON.stringify({ skus: $('#rv-skus').value, mode: document.querySelector('[name=rv-mode]:checked').value, interval: Number($('#rv-interval').value) }) });
      toast('Открываю окно Chrome с карточками…');
      await rvRefresh();
    } catch (e) { toast(e.message); }
  });
  $('#rv-pause').addEventListener('click', () => api('pc/review/key', { method: 'POST', body: JSON.stringify({ key: 'Space' }) }).then(rvRefresh));
  $('#rv-stop').addEventListener('click', () => api('pc/review/key', { method: 'POST', body: JSON.stringify({ key: 'Escape' }) }).then(rvRefresh));
}

if (await login()) {
  if (PC) {
    let wasRunning = false;
    let rvWas = false;
    const tick = async () => {
      const rv = await rvRefresh().catch(() => ({}));
      if (rv.running || rvWas) await load();
      rvWas = Boolean(rv.running);
      const s = await pcRefresh();
      if (s.running || wasRunning) await load();
      if (wasRunning && !s.running) toast('Прогон завершён — итог в строке «Последний прогон».');
      wasRunning = s.running;
    };
    tick().catch(() => {});
    setInterval(() => tick().catch(() => {}), 5000);
  } else setInterval(() => { if (state?.run?.running) load().catch(() => {}); }, 20_000);
}

// --- Выбор ИИ и ключи (решение Марка 01.12.2026): у каждого ИИ свой ключ, меняется в любой момент ---
var AI_HELP = { // var: страница вызывает showAi() раньше, чем дочитан этот кусок
  none: 'Без ИИ робот решает сам по сверке фото; спорное — к вам на «Проверку глазами».',
  deepseek: 'Ключ: platform.deepseek.com → API keys. Модель с картинками — deepseek-flash. Работает из России.',
  yandex: 'Ключ и ID каталога: aistudio.yandex.ru → API-ключи (права ai.languageModels.user), ID каталога — у названия каталога. Модель с картинками — qwen3.6-35b-a3b. Работает из России, оплата в рублях.',
  openai: 'Ключ: platform.openai.com → API keys. Из России API не пускает — нужен зарубежный адрес у сервера и компьютера.',
  gemini: 'Ключ: aistudio.google.com → Get API key. Из России API не пускает.',
  anthropic: 'Ключ: console.anthropic.com → API Keys. Из России API не пускает.',
};
function aiCur() { return $('#settings').elements.aiProvider.value; }
function showAi() {
  const id = aiCur(); const p = state?.ai?.providers?.[id];
  const on = id !== 'none';
  $('#ai-key-fields').hidden = !on; $('#ai-key-buttons').hidden = !on;
  $('#ai-help').textContent = (AI_HELP || {})[id] || '';
  if (!on || !p) { $('#ai-key-info').textContent = ''; return; }
  $('#ai-name').textContent = p.name;
  $('#ai-key').placeholder = p.set ? `сохранён: …${p.tail} (вставьте новый, чтобы заменить)` : 'вставьте ключ';
  $('#ai-key-del').hidden = !p.set;
  $('#ai-folder-box').hidden = !p.folder && id !== 'yandex';
  $('#ai-folder').value = p.folder || '';
  $('#ai-model').value = aiModels[id] || p.model;
}
// Выбор ИИ сохраняется сразу (раньше — только кнопкой «Сохранить настройки», и красная надпись вверху
// говорила про старый выбор — замечание Марка 01.12.2026).
async function saveAiChoice(id) {
  const body = { ...state.settings, aiProvider: id, aiModels };
  const r = await api('ozon/settings', { method: 'PUT', body: JSON.stringify(body) });
  state.settings = r.settings;
}
$('#settings').elements.aiProvider.addEventListener('change', async () => {
  const id = aiCur(); showAi();
  try { await saveAiChoice(id); toast(id === 'none' ? 'Робот будет работать без ИИ' : `ИИ выбран: ${state.ai.providers[id].name}`); await load(); } catch (e) { $('#ai-key-info').textContent = e.message; }
});
$('#ai-model').addEventListener('input', () => { aiModels[aiCur()] = $('#ai-model').value.trim(); $('#settings').dataset.dirty = '1'; });
async function aiKeyCall(key, okText) {
  try {
    await api('ozon/ai-key', { method: 'POST', body: JSON.stringify({ provider: aiCur(), key, folder: $('#ai-folder').value.trim() }) });
    if (key && state.settings.aiProvider !== aiCur()) await saveAiChoice(aiCur());
    $('#ai-key').value = ''; toast(okText); await load();
  } catch (e) { $('#ai-key-info').textContent = e.message; }
}
$('#ai-key-save').addEventListener('click', () => { const k = $('#ai-key').value.trim(); if (k || $('#ai-folder').value.trim()) aiKeyCall(k || null, 'Сохранено — работает со следующего прогона'); });
$('#ai-key-del').addEventListener('click', () => { if (confirm('Удалить ключ этого ИИ?')) aiKeyCall('', 'Ключ удалён'); });
$('#ai-key-test').addEventListener('click', async () => {
  $('#ai-key-info').textContent = 'Проверяю (маленький запрос с картинкой)…';
  try {
    const r = await api('ozon/ai-key/test', { method: 'POST', body: JSON.stringify({ provider: aiCur(), key: $('#ai-key').value.trim(), folder: $('#ai-folder').value.trim(), model: $('#ai-model').value.trim() }) });
    $('#ai-key-info').textContent = (r.ok ? '✓ ' : '✗ ') + r.text;
  } catch (e) { $('#ai-key-info').textContent = e.message; }
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('.open-ai-key')) return;
  e.preventDefault();
  const row = $('#ai-key-row'); row.closest('details').open = true; $('#settings').elements.aiProvider.value = state.settings.aiProvider; showAi(); row.scrollIntoView({ behavior: 'smooth', block: 'center' }); $('#ai-key').focus();
});

// SKU копий в TXT: сервер раскладывает SKU по файлам (не больше 1000 символов в файле,
// SKU не разрывается), страница скачивает файлы по очереди.
$('#sku-txt').addEventListener('click', async (e) => {
  e.preventDefault();
  const view = e.currentTarget.dataset.view || 'all';
  try {
    const { files } = await api(`ozon/export-sku?view=${encodeURIComponent(view)}`);
    if (!files.length) return toast('В этом списке нет SKU копий Ozon');
    for (let i = 0; i < files.length; i++) {
      const a = document.createElement('a');
      a.href = `api/ozon/export-sku?view=${encodeURIComponent(view)}&part=${i + 1}${PC ? `&k=${KEY}` : ''}`;
      a.download = files[i].name;
      document.body.append(a); a.click(); a.remove();
      if (i < files.length - 1) await new Promise((r) => setTimeout(r, 400));
    }
    const n = files.reduce((t, f) => t + f.count, 0);
    toast(`Скачано файлов: ${files.length} (SKU: ${n})`);
  } catch (err) { toast(err.message); }
});
