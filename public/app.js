// Интерфейс «Антивора». Обычный JS без сборки.
import { APP_VERSION } from './version.js';
let aiModels = {}; // модели ИИ по провайдерам (из настроек; поле «Модель»)
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SKU_RE = /^\d{5,12}$/;
let state = null;
let view = 'todo';
// Вкладка: 'ozon' или 'wb'. Счётчики, итог прогона и список находок — каждого маркетплейса свои, вид одинаковый.
let mp = 'ozon';
const ofMp = (x) => (x.mp === 'wb') === (mp === 'wb');
const isWbRun = (r) => /Wildberries/.test(r?.where || '');
const MP_NAME = { ozon: 'Ozon', wb: 'Wildberries' };
// Строка цифр итога прогона: [число, подпись, выделить?]
const statRow = (items) => `<div class="stats">${items.filter(([n]) => n !== undefined && n !== null).map(([n, t, hot]) => `<span${hot ? ' class="hot"' : ''}><b>${n}</b>${esc(t)}</span>`).join('')}</div>`;
// Ход прогона (просьба Марка 02.12.2026 — «видеть, сколько сделано, сколько осталось, закончена ли работа»):
// одинаково для Ozon и Wildberries. Полоска из этапов: пройденные — залиты, текущий — на сделанную долю.
function liveInfo(r) {
  const st = r.stage || {};
  const of = Math.max(1, st.of || 4); const n = Math.min(of, Math.max(1, st.n || 1));
  const part = st.total ? Math.min(1, (st.done || 0) / st.total) : 0;
  const ms = Date.now() - Date.parse(r.startedAt || new Date().toISOString());
  const pages = r.pages || 0;
  const pct = Math.max(1, Math.min(99, Math.round(r.est ? (pages / r.est) * 100 : ((n - 1 + part) / of) * 100)));
  const left = pages >= 5 && r.est > pages ? Math.max(1, Math.round(((ms / pages) * (r.est - pages)) / 60000)) : null;
  const segs = Array.from({ length: of }, (_, i) => `<i title="Этап ${i + 1}"><b style="width:${i + 1 < n ? 100 : i + 1 === n ? Math.round(part * 100) : 0}%"></b></i>`).join('');
  return `<div class="progress running">
    <div class="p-head"><span class="pill run"><i class="led"></i>Идёт прогон</span><b>Этап ${n} из ${of}: ${esc(st.name || 'подготовка')}</b>${st.total ? `<span class="p-count">${Math.min((st.done || 0) + 1, st.total)} из ${st.total}</span>` : ''}<span class="p-pct">≈ ${pct} %</span></div>
    <div class="segbar">${segs}</div>
    <p class="hint">${r.step ? `${esc(r.step)} · ` : ''}страниц ${isWbRun(r) ? 'Wildberries' : 'Ozon'}: ${pages} · идёт ${Math.round(ms / 60000)} мин${left ? ` · осталось примерно ${left} мин` : ''}${r.where ? ` · ${esc(r.where)}` : ''}</p></div>`;
}
// Итог последнего прогона: завершён / остановлен / прервался — крупно, с длительностью.
function finalInfo(x) {
  const [cls, label] = x.error ? ['fail', '✕ Прервался'] : x.stopped ? ['stop', '■ Остановлен'] : ['ok', '✓ Завершён'];
  const min = x.finishedAt && x.startedAt ? Math.max(1, Math.round((Date.parse(x.finishedAt) - Date.parse(x.startedAt)) / 60000)) : null;
  return `<div class="progress ${cls}"><div class="p-head"><span class="pill ${cls}">${label}</span><b>Последний прогон: ${dt(x.startedAt)}–${dt(x.finishedAt).slice(-5)}</b>${min ? `<span class="hint">длился ${min} мин${x.where ? ` · ${esc(x.where)}` : ''}</span>` : ''}</div></div>`;
}
let query = '';
const selected = new Set(); // выбранные галочками SKU
// Список находок можно свернуть (просьба Марка 02.12.2026: «дойти до настроек, не листая бесконечный список»);
// развёрнутый показывает карточки порциями по PAGE, дальше — «Показать ещё».
const PAGE = 20;
let shown = PAGE;
let findsOpen = localStorage.getItem('antivor-finds') !== 'closed';
function showFinds() {
  $('#finds-body').hidden = !findsOpen;
  const t = $('#finds-toggle');
  t.setAttribute('aria-expanded', String(findsOpen));
  const n = ['journal', 'shops'].includes(view) ? null : state ? state.suspects.filter(inView).length : null;
  t.textContent = findsOpen ? 'Свернуть список' : `Развернуть список${n !== null ? ` (${n})` : ''}`;
}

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
function toast(msg, ms = 3500) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, ms);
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
    if (e.status === 401) {
      // В окне приложения на компьютере «войти из Менеджмента» не поможет: нет ключа робота (04.12.2026, после удаления config.json).
      if (PC) $('#gate-msg').textContent = `${e.message} Нет ключа робота в настройках приложения. Выполните ещё раз команду установки приложения (PowerShell) и вставьте ключ AGENT_TOKEN с сервера, когда она спросит.`;
      $('#gate').hidden = false; return false;
    }
    throw e;
  }
}

// --- Данные ---
async function load() {
  state = await api('ozon/state');
  render();
  showAi();
  showMpKeys();
}

// --- Ключи Ozon/WB «только чтение» для своих SKU (03.12.2026) ---
// На каждой вкладке — только её ключ (23.12.2026, Марк: «почему в ВБ информация об API Озона?»).
function showMpKeys() {
  const k = state.mpKeys;
  if (!k) return;
  const when = (t) => (t ? new Date(t).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' }) : '');
  const part = (name, key, n, at) => (key.set
    ? `${name}: ключ сохранён (…${esc(key.tail)}), ваших ${name === 'Ozon' ? 'SKU' : 'артикулов'} — ${n}${at ? `, список от ${when(at)}` : ''}`
    : `${name}: ключ не введён — сверка только с вашими SKU из настроек`);
  $('#mp-own-info').innerHTML = mp === 'wb' ? part('Wildberries', k.wb, k.own.wb, k.own.wbAt) : part('Ozon', k.ozon, k.own.ozon, k.own.ozonAt);
  $('#mp-ozon-id').placeholder = k.ozon.clientId || 'например 123456';
  $('#mp-ozon-key').placeholder = k.ozon.set ? `сохранён: …${k.ozon.tail} (вставьте новый, чтобы заменить)` : 'вставьте ключ';
  $('#mp-wb-token').placeholder = k.wb.set ? `сохранён: …${k.wb.tail} (вставьте новый, чтобы заменить)` : 'вставьте токен';
  $('#mp-ozon-del').hidden = !k.ozon.set;
  $('#mp-wb-del').hidden = !k.wb.set;
}
async function mpKeysCall(path, body, wait) {
  const wb = mp === 'wb';
  $('#mp-keys-msg').textContent = wait;
  try {
    const r = await api(path, { method: 'POST', body: JSON.stringify(body || {}) });
    const i = r.info.own;
    const errors = (r.errors || []).filter((e) => e.startsWith('Wildberries') === wb); // сервер обновляет оба списка, показываем свой
    $('#mp-keys-msg').textContent = !r.info[wb ? 'wb' : 'ozon'].set ? `${wb ? 'Токен' : 'Ключ'} не введён — сверка только с вашими ${wb ? 'артикулами' : 'SKU'} из настроек.`
      : errors.length ? `✗ ${errors.join('; ')}`
      : wb ? `✓ Ваших артикулов ВБ: ${i.wb}. Они не попадут в TXT и в жалобы.` : `✓ Ваших SKU Ozon: ${i.ozon}. Они не попадут в TXT.`;
    toast($('#mp-keys-msg').textContent, 12000);
    for (const id of wb ? ['#mp-wb-token'] : ['#mp-ozon-id', '#mp-ozon-key']) $(id).value = '';
    await load();
  } catch (e) { $('#mp-keys-msg').textContent = `✗ ${e.message}`; toast(`✗ ${e.message}`, 12000); }
}
$('#mp-keys-save').addEventListener('click', () => {
  const body = mp === 'wb' ? { wbToken: $('#mp-wb-token').value.trim() } : { ozonClientId: $('#mp-ozon-id').value.trim(), ozonApiKey: $('#mp-ozon-key').value.trim() };
  if (!Object.values(body).some(Boolean)) return toast(mp === 'wb' ? 'Вставьте токен WB' : 'Вставьте ключ Ozon');
  mpKeysCall('ozon/mp-keys', body, 'Сохраняю и загружаю ваши SKU…');
});
$('#mp-keys-test').addEventListener('click', () => mpKeysCall('ozon/mp-keys/test', {}, mp === 'wb' ? 'Загружаю ваши артикулы из ВБ…' : 'Загружаю ваши SKU из Ozon…'));
$('#mp-ozon-del').addEventListener('click', () => { if (confirm('Удалить ключ Ozon?')) mpKeysCall('ozon/mp-keys', { remove: 'ozon' }, 'Удаляю…'); });
$('#mp-wb-del').addEventListener('click', () => { if (confirm('Удалить токен WB?')) mpKeysCall('ozon/mp-keys', { remove: 'wb' }, 'Удаляю…'); });

function render() {
  const s = state.summaryByMp?.[mp] || state.summary;
  $('#sum').innerHTML = [
    ['Проверить', s.new, 'Робот нашёл, нужно посмотреть глазами', 'todo'],
    ['Подать жалобу', s.confirmed, 'Копии, по которым жалобы ещё нет', 'complain'],
    ['Висят после жалобы', s.complainedActive, s.overdue ? `из них ${s.overdue} дольше 7 дней` : `${MP_NAME[mp]} ещё не удалил`, 'hanging', s.overdue > 0],
    ['Удалены', s.removed, s.removedToday ? `сегодня: ${s.removedToday}` : 'После жалоб или сами', 'removed'],
    ['Найдено сегодня', s.foundToday, s.checkedToday ? `перепроверено сегодня: ${s.checkedToday}` : 'Новые копии за сегодняшний прогон', 'journal'],
    ['В архиве', s.archived, 'Удалены и не вернулись за 30 дней', 'archive'],
  ].map(([t, n, hint, v, warn]) => `<button class="card${warn ? ' warn' : ''}${v === view ? ' active' : ''}" data-go="${v}"><b>${n}</b><span>${t}</span><small>${esc(hint)}</small></button>`).join('');

  const r = state.run.running && !isWbRun(state.run) ? state.run : { running: false };
  const last = state.runs.find((x) => !isWbRun(x));
  let info = r.running ? liveInfo(r) : '';
  if (last) {
    info += finalInfo(last);
    info += statRow([[last.found, 'новых копий', true], [last.pages, 'страниц'], [last.images, 'фото'], [last.candidates, 'кандидатов'], [last.detailed, 'открыто подробно'], [last.rechecked, 'перепроверено'], [last.removed, 'удалено'], [last.returned || undefined, 'вернулись', true]]);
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
  // Сервер старше страницы (23.12.2026) — обновлять надо сервер, а не приложение.
  const serverOld = state.version && state.version.localeCompare(APP_VERSION, 'en', { numeric: true }) < 0;
  if (state.version && state.version !== APP_VERSION) info = `<p class="err">Эта страница — версия ${esc(APP_VERSION)}, а сервер — ${esc(state.version)}. ${serverOld ? 'Приложение уже новое, обновите сервер: в окне SSH → sudo bash /home/ivanc1539/anti-theft-mp/deploy/install.sh' : PC ? 'Обновите приложение на компьютере: PowerShell → irm https://raw.githubusercontent.com/Mark2803/Anti-Theft-MP/main/pc/install.ps1 | iex' : 'Обновите страницу (Ctrl+F5).'}</p>${info}`;
  // Прогон старой версии: это про прошлый прогон, а не про сейчас (02.12.2026 — Марк обновился, а красное предупреждение
  // висело до следующего прогона). В окне приложения страница — это и есть приложение: версия совпала с сервером — оно новое.
  else if (last && last.where === 'компьютер' && last.version !== state.version && !PC) info = `<p class="note">Последний прогон (${dt(last.startedAt)}) сделала прошлая версия робота${last.version ? ` (${esc(last.version)})` : ''}. Если вы уже обновили приложение на компьютере — всё в порядке: следующий прогон пройдёт новой версией, и это сообщение пропадёт. Если нет — PowerShell → irm https://raw.githubusercontent.com/Mark2803/Anti-Theft-MP/main/pc/install.ps1 | iex</p>${info}`;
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
  $('#csv').href = `api/ozon/export.csv?view=${csvView}&mp=${mp}${PC ? `&k=${KEY}` : ''}`;
  $('#finds-title').textContent = `Находки ${MP_NAME[mp]}`;
  for (const c of document.querySelectorAll('#sum .card')) c.classList.toggle('active', c.dataset.go === view);
  $('#sku-txt').dataset.view = csvView;
  $('#sku-txt').textContent = mp === 'wb' ? 'Артикулы копий (TXT)' : 'SKU копий (TXT)';
  $('#sku-txt').title = mp === 'wb'
    ? 'Один TXT-файл: продавец за продавцом — название магазина, номер продавца, ниже его артикулы-копии'
    : 'SKU Ozon через пробел, не больше 1000 символов в файле';
  showFinds();
  // Тексты, которые зависят от вкладки.
  $('#add-sku-label').textContent = mp === 'wb' ? 'Артикул копии на Wildberries' : 'SKU копии';
  $('#add-hint').textContent = mp === 'wb' ? 'Копия попадёт в «Подать жалобу». Удалена ли она, на Wildberries пока отмечаете вы (кнопками на карточке).' : 'Робот будет каждый день проверять эту карточку: удалена или ещё висит.';
  $('#reset-sub').textContent = `Сбросить всё найденное на ${MP_NAME[mp]} (настройки останутся)`;
  renderList();
  renderSettings();
  renderWb();
  renderOriginals();
}

// Подсказка под вкладками: что здесь делать.
const VIEW_HINTS = {
  disputed: 'Спорные: фото похоже, но не одно в одно (переделанный слайд, другая обрезка, надписи). Робот присылает их все — решаете вы. Быстро: отметьте галочками («Выбрать все») и нажмите «Копия» или «Не копия»; робот запомнит, и такое же фото больше не предложит.',
  todo: 'Новые находки робота. Посмотрите на пару фото: «Копия» — в «Подать жалобу», «Не копия» — убрать. Можно отметить галочками несколько и решить разом.',
  complain: 'Копии без жалобы. «Скопировать текст жалобы» → подайте жалобу на маркетплейсе → «Жалоба подана» (можно вписать № обращения).',
  hanging: 'Жалоба подана, карточка ещё висит. Красным — дольше 7 дней: повод напомнить маркетплейсу.',
  removed: 'Маркетплейс удалил карточку (или вор сменил фото). Робот проверяет раз в неделю, не вернулась ли.',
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
  if (!ofMp(x)) return false;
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
    if (x.status === 'dismissed' || !ofMp(x)) continue;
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
  $('#list').innerHTML = items.slice(0, shown).map((x) => {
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
        <figure>${pic(pair.theirs || x.image)}<figcaption>Их${x.theirPhoto > 1 ? ` · ${x.theirPhoto}-е фото карточки` : ''}</figcaption></figure>
      </div>
      <div class="info">
        <div class="ttl">${x.mp === 'wb' ? `<span class="tag wb">ВБ</span> <a href="${esc(x.url)}" target="_blank" rel="noopener">арт. ${esc(x.nm || x.sku)}</a>` : `<a href="${esc(x.url)}" target="_blank" rel="noopener">SKU ${esc(x.sku)}</a>`} ${badge}${x.theirPhoto > 1 ? ` <span class="tag inner" title="Обложка у них своя, а ${x.theirPhoto}-е фото карточки — ваше">совпало ${x.theirPhoto}-е фото, не обложка</span>` : ''}${isDisputed(x) && x.status === 'new' ? ' <span class="tag disputed">спорное</span>' : ''}</div>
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
  }).join('') + (items.length > shown
    ? `<div class="more-bar"><span class="hint">Показано ${shown} из ${items.length}</span><button class="ghost" data-more type="button">Показать ещё ${Math.min(PAGE, items.length - shown)}</button><button class="ghost" data-more="all" type="button">Показать все</button><button class="ghost" data-collapse type="button">Свернуть список</button></div>`
    : items.length > PAGE ? '<div class="more-bar"><button class="ghost" data-collapse type="button">Свернуть список</button></div>' : '');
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
function scanButton(running, ozonRunning) {
  $('#st-scan').disabled = Boolean(running || ozonRunning);
  $('#st-scan').textContent = running ? 'Идёт поиск…' : ozonRunning ? 'Идёт прогон Ozon — подождите' : 'Искать копии на ВБ';
}
function renderWb() {
  const f = $('#wb-settings'); const w = state.settings?.wb;
  if (!w) return;
  const r0 = state.run;
  let info = r0.running && isWbRun(r0) ? liveInfo(r0) : '';
  const lastWb = (state.runs || []).find(isWbRun);
  if (lastWb) {
    info += finalInfo(lastWb);
    info += statRow([[lastWb.found, 'новых копий', true], [lastWb.photos, 'поисков по фото'], [lastWb.results, 'товаров в выдаче'], [lastWb.detailed ?? 0, 'сверено нейросетью'], [lastWb.inner || undefined, 'фото внутри карточек'], [lastWb.innerFound || undefined, 'копий не по обложке', true], [lastWb.cached || undefined, 'проверены раньше'], [lastWb.already, 'уже в списке'], [lastWb.mine, 'ваших']]);
    if (lastWb.error) info += `<p class="err">Поиск прервался: ${esc(lastWb.error)}</p>`;
    for (const n of lastWb.notes || []) if (!/^Wildberries: поисков/.test(n)) info += `<p class="note">${esc(n)}</p>`;
  } else if (!info) info = '<p>Поиск на Wildberries ещё не запускался.</p>';
  $('#wb-run-info').innerHTML = info;
  $('#wb-pc').hidden = !PC; $('#wb-nopc').hidden = PC;
  $('#st-scan-dir').textContent = w.photoDir ? `Фото для поиска — из папки: ${w.photoDir}` : 'Фото для поиска — из ваших карточек Ozon (своя папка не указана).';
  // Кнопка этапа 2 на сайте — по данным сервера; в приложении её состояние ставит wbRefresh().
  if (!PC) scanButton(r0.running && isWbRun(r0), r0.running && !isWbRun(r0));
  if (mp === 'wb') loadClaims().catch((err) => { $('#cl-ready').textContent = `Жалобы: ${err.message}`; });
  if (f.dataset.dirty) return;
  for (const k of ['photoDir', 'photosPerRun', 'maxResults', 'copyPercent', 'innerPhotos', 'innerTop', 'innerMaxPerRun']) f.elements[k].value = w[k];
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
    copyPercent: Number(f.elements.copyPercent.value),
    innerPhotos: Number(f.elements.innerPhotos.value), innerTop: Number(f.elements.innerTop.value), innerMaxPerRun: Number(f.elements.innerMaxPerRun.value),
    photoSearch: f.elements.photoSearch.checked, morePhotos: f.elements.morePhotos.checked,
    wholeImage: f.elements.wholeImage.checked, mySellers: f.elements.mySellers.value.split('\n'), myNms: f.elements.myNms.value.split('\n'),
  };
  try { await api('ozon/settings', { method: 'PUT', body: JSON.stringify({ ...state.settings, wb }) }); delete f.dataset.dirty; toast('Настройки Wildberries сохранены'); await load(); } catch (err) { toast(err.message); }
});
// --- Жалобы на продавцов ВБ (04.12.2026) ---
let claims = null;
let clearCount = { prepare: 0, sign: 0 }; // «Очистить раздел»: сколько продавцов на этапах 4 и 5
let resetRows = []; // «Начать проверку заново»: у кого есть что сбрасывать
let checkQueue = []; // этап 4: кого можно проверять по очереди / «Проверено для всех»
let checkBusy = false;
let prepBusy = false; // идёт подготовка документов (кнопку «на всех» ведёт renderPrep)
const ruDay = (d) => (d ? String(d).split('-').reverse().join('.') : '—');
let claimsMissing = new Set();
async function loadClaims() {
  claims = await api('ozon/wb-claims');
  const f = $('#cl-profile');
  if (!f.dataset.dirty) {
    for (const [k, v] of Object.entries(claims.profile)) if (f.elements[k]) { if (f.elements[k].type === 'checkbox') f.elements[k].checked = v; else f.elements[k].value = v; }
  }
  $('#cl-ready').textContent = claims.noSeller?.length ? `Копий без продавца (в жалобы не войдут): ${claims.noSeller.length}.` : '';
  if (!prepBusy) {
    $('#cl-prepare').disabled = !claims.ready.length;
    $('#cl-prepare').textContent = `Подготовить документы на всех (${claims.ready.length})`;
  }
  const pcUrl = (pth, q = {}) => `api/pc/${pth}?${new URLSearchParams({ k: KEY, ...q })}`;
  renderStages();
  $('#cl-zip').hidden = !PC || !claims.rows.some((r) => ['prepared', 'checked', 'signed', 'filled'].includes(r.status));
  if (PC) $('#cl-zip').href = pcUrl('wb/claims/zip');
  // Статистика: по продавцу — сколько артикулов, сколько уже удалено; по артикулу — состояние.
  const st = claims.stats || [];
  const tot = st.reduce((t, r) => t + r.total, 0); const rem = st.reduce((t, r) => t + r.removed, 0);
  $('#cl-stats-sub').textContent = st.length ? `Продавцов: ${st.length}, артикулов: ${tot}, удалено: ${rem}` : 'Пока пусто';
  $('#cl-stats').innerHTML = st.length ? `<table class="tbl"><thead><tr><th>Продавец</th><th>Подано</th><th>Удалено</th><th>Артикулы</th></tr></thead><tbody>${st.map((r) => `<tr>
    <td><b>${esc(r.name)}</b>${r.id ? `<br><span class="hint">№ ${esc(r.id)}</span>` : ''}</td>
    <td class="hint">${r.filedAt ? ruDay(r.filedAt) : '—'}</td>
    <td><b>${r.removed}</b> из ${r.total}</td>
    <td class="hint">${r.skus.map((x) => `<span title="${esc(x.stateText)}${x.lastCheckAt ? `, проверено ${ruDay(x.lastCheckAt)}` : ''}">${x.removed ? '✓' : '•'} ${esc(x.nm)}</span>`).join(' ')}</td></tr>`).join('')}</tbody></table><p class="hint">✓ — карточки нет или фото заменили, • — карточка на месте (по последней проверке).</p>` : '';
  $('#cl-recheck').hidden = !PC;
  $('#cl-stats-csv').href = PC ? `api/ozon/wb-claims/stats.csv?k=${encodeURIComponent(KEY)}` : 'api/ozon/wb-claims/stats.csv';
  // Документы, которых на компьютере уже нет (папку удалили или перенесли) — им «Подготовить заново».
  if (PC) { try { claimsMissing = new Set((await api('pc/wb/claims/missing')).missing || []); } catch { claimsMissing = new Set(); } }
  const lost = [...claimsMissing].filter((k) => claims.rows.some((r) => r.key === k));
  $('#cl-redo-missing').hidden = !PC || !lost.length;
  $('#cl-redo-missing').textContent = `Подготовить заново всех без документов (${lost.length})`;
  renderClaimRows();
  $('#cl-nopc').hidden = PC;
  $('#cl-prepare').hidden = !PC;
  $('#cl-src-run').hidden = !PC; $('#cl-src-errors').hidden = !PC;
  // Окно открыли, пока документы готовятся (или уже готовы) — показать, что делает робот и чем кончилось.
  if (PC && !clTimer) {
    api('pc/wb/claims/status').then((s) => {
      renderPrep(s);
      if (s.busy || s.sources?.busy || s.fill?.running || s.recheck?.running || s.sign?.busy || s.fill?.queue?.running) claimsWatch();
      else if (s.text) { const m = $('#cl-msg'); m.hidden = false; m.style.whiteSpace = 'pre-line'; m.textContent = s.text; }
    }).catch(() => {});
  }
  if (PC) loadSignBox().catch(() => {});
  // Счётчик «С исходником X из Y» виден и в свёрнутом блоке: X = 0 — значит, «права-исходники.pdf» делать не из чего.
  await loadSources().catch(() => { $('#cl-src-sub').textContent = ''; });
}
// Исходники к копиям (04.12.2026): что подобрал робот, выбор Марка.
let srcData = null;
async function loadSources() {
  srcData = await api('ozon/wb-claims/sources');
  const items = srcData.sellers.flatMap((g) => g.items);
  const withSrc = items.filter((x) => x.source).length;
  const unchecked = items.filter((x) => x.source && !x.source.confirmed).length;
  const never = items.filter((x) => !x.at).length;
  $('#cl-src-sub').textContent = items.length ? `С исходником ${withSrc} из ${items.length}${unchecked ? `, не проверено вами ${unchecked}` : ''}${never ? `, ещё не подбирали ${never}` : ''}` : 'Нет копий, готовых к жалобе';
  const pcUrl = (pth, q = {}) => `api/pc/${pth}?${new URLSearchParams({ k: KEY, ...q })}`;
  const name = (rel) => String(rel || '').split(/[\\/]/).pop();
  const pic = (rel) => (PC && rel ? `<img class="src-img" loading="lazy" src="${pcUrl('wb/sources/thumb', { rel })}" alt="" onerror="this.remove()">` : '');
  const b = (act, sku, t, extra = '', cls = 'ghost') => `<button class="${cls} small" type="button" data-src="${act}" data-sku="${esc(sku)}" ${extra}>${t}</button>`;
  const row = (x) => {
    const s = x.source;
    const state = !x.at ? 'ещё не подбирали' : s?.confirmed ? (s.manual ? 'выбран вами' : 'подтверждён') : s ? 'подобрал робот — проверьте' : x.confirmed ? 'без исходника (ваш выбор)' : 'похожего нет (меньше 60 %)';
    const alts = (x.top || []).filter((t) => t.rel !== s?.rel).map((t) => `<li>${pic(t.rel)}<span>${esc(name(t.rel))} — <b>${t.score} %</b>${t.date ? `, ${esc(t.date)}` : ''}</span> ${b('pick', x.sku, 'Взять этот', `data-rel="${esc(t.rel)}"`)}</li>`).join('');
    return `<tr>
      <td><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.nm)}</a>${x.theirs ? `<br><img class="src-img" loading="lazy" src="${esc(x.theirs)}" alt="">` : ''}</td>
      <td>${s ? `${pic(s.rel)}<b>${esc(name(s.rel))}</b>${s.score ? ` — ${s.score} %` : ''}<br><span class="hint">${esc(s.rel)}${s.date ? `<br>создан ${esc(s.date)}` : ''}${s.camera ? `, ${esc(s.camera)}` : ''}</span>` : '<span class="hint">—</span>'}
        <br><span class="tag">${esc(state)}</span>${alts ? `<details class="src-alts"${s ? '' : ' open'}><summary>${s ? 'Другие варианты' : 'Самые похожие (выберите, если подходит)'}</summary><ul>${alts}</ul></details>` : ''}</td>
      <td>${s && !s.confirmed ? b('confirm', x.sku, 'Подтвердить', '', 'blue') : ''}${b('manual', x.sku, 'Другой файл…')}${s || !x.confirmed ? b('none', x.sku, 'Без исходника') : ''}${x.confirmed ? b('reset', x.sku, 'Вернуть подбор робота') : ''}${PC && s ? b('show', x.sku, 'Показать исходник в папке', `data-rel="${esc(s.rel)}"`) : ''}</td></tr>`;
  };
  // Итог последнего подбора на этом компьютере (06.12.2026, Марк: «сканировал, и ничего не произошло»).
  if (PC) {
    api('pc/wb/sources/last').then(({ last: l }) => {
      const el = $('#cl-src-last');
      if (!l) { el.hidden = false; el.textContent = 'Подбор исходников на этом компьютере ещё ни разу не доходил до конца. Нажмите «Подобрать исходники заново».'; return; }
      const b = l.bands || {};
      el.hidden = false; el.style.whiteSpace = 'pre-line';
      el.textContent = [
        `Последний подбор: ${dt(l.at)}. Папка: ${l.dir}`,
        `Картинок в папке: ${l.files}, прочитано: ${l.indexed}${l.errors ? `, не прочитались: ${l.errors}` : ''}${l.cut ? ' (папка прочитана не до конца)' : ''}.`,
        l.note ? `Подбор: ${l.note}.` : `Копий: ${l.copies}, подобрано: ${l.matched}${l.failed ? `, фото копии не скачалось: ${l.failed}` : ''}. Лучшее сходство: от 75 % — ${b['75+'] || 0}, 60–74 % — ${b['60–74'] || 0}, 40–59 % — ${b['40–59'] || 0}, ниже 40 % — ${b['<40'] || 0}.`,
        !l.note && l.matched && !l.good ? 'От 60 % — ни одной: робот сам не подставил исходник. Посмотрите «Другие варианты» у копий ниже или выберите файл «Другой файл…».' : '',
      ].filter(Boolean).join('\n');
    }).catch(() => {});
  }
  $('#cl-src').innerHTML = srcData.sellers.map((g) => `<h4>${esc(g.name)} — ${g.items.length} арт.</h4><table class="tbl src-tbl"><thead><tr><th>Копия</th><th>Исходник</th><th></th></tr></thead><tbody>${g.items.map(row).join('')}</tbody></table>`).join('')
    || '<p class="hint">Копий, готовых к жалобе, нет.</p>';
}
$('#cl-src-box').addEventListener('toggle', (e) => { if (e.currentTarget.open) loadSources().catch((err) => toast(err.message)); });
$('#cl-src').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-src]'); if (!b) return;
  const sku = b.dataset.sku; const act = b.dataset.src;
  try {
    if (act === 'show') { await api('pc/wb/sources/show', { method: 'POST', body: JSON.stringify({ rel: b.dataset.rel }) }); return; }
    let body = { sku };
    if (act === 'confirm') body.confirm = true;
    else if (act === 'pick') body.rel = b.dataset.rel;
    else if (act === 'none') body.none = true;
    else if (act === 'manual') {
      const rel = prompt('Путь к файлу-исходнику: полный (G:\\…\\файл.jpg) или от папки исходников (Подпапка\\файл.psd):', '');
      if (!rel || !rel.trim()) return;
      body.rel = rel.trim().replace(/^"|"$/g, '');
    }
    await api('ozon/wb-claims/source', { method: 'POST', body: JSON.stringify(body) });
    await loadSources();
    toast('Сохранено. В документы попадёт при следующей подготовке («Подготовить документы»).');
  } catch (err) { toast(err.message); }
});
if (PC) {
  $('#cl-src-run').addEventListener('click', async () => {
    try { await api('pc/wb/sources/run', { method: 'POST', body: '{}' }); toast('Читаю папку исходников и подбираю файлы к копиям. Первый раз может занять долго.', 6000); claimsWatch(); } catch (err) { toast(err.message); }
  });
  $('#cl-src-stop').addEventListener('click', () => api('pc/wb/sources/run', { method: 'POST', body: JSON.stringify({ stop: true }) }).catch(() => {}));
  $('#cl-src-errors').addEventListener('click', async () => {
    try {
      const r = await api('pc/wb/sources/errors');
      const m = $('#cl-msg');
      m.hidden = false; m.style.whiteSpace = 'pre-line';
      m.textContent = r.files.length ? `Не прочитались (${r.files.length}):\n${r.files.map((f) => `${f.rel} — ${f.err}`).join('\n')}` : 'Все файлы папки исходников прочитаны.';
    } catch (err) { toast(err.message); }
  });
}
// Блок жалоб можно свернуть (06.12.2026, просьба Марка), положение помнится, как у списка находок.
function showClaimsBody() {
  const open = localStorage.getItem('antivor-claims') !== 'closed';
  $('#claims-body').hidden = !open;
  $('#claims-toggle').textContent = open ? 'Свернуть' : 'Развернуть';
  $('#claims-toggle').setAttribute('aria-expanded', String(open));
}
$('#claims-toggle').addEventListener('click', () => {
  localStorage.setItem('antivor-claims', $('#claims-body').hidden ? 'open' : 'closed');
  showClaimsBody();
});
showClaimsBody();
// «Открыть папку жалоб» — и на сайте: ссылка antivor://claims открывает папку через приложение на компьютере.
if (!PC) {
  $('#claims-body').addEventListener('click', (e) => {
    const b = e.target.closest('[data-only]'); if (!b) return;
    // Окно приложения откроется сразу на вкладке «Wildberries» и начнёт пробу на этого продавца.
    location.href = `antivor://proba/${encodeURIComponent(b.dataset.only)}`;
    toast('Открываю окно «Антивор» на компьютере: вкладка «Wildberries», документы только на этого продавца (Chrome может спросить разрешение).', 8000);
  });
}
$('#cl-open').addEventListener('click', () => {
  if (!PC) { location.href = 'antivor://claims'; toast('Открываю папку жалоб через приложение «Антивор» на компьютере (Chrome может спросить разрешение).', 6000); return; }
  api('pc/wb/claims/open', { method: 'POST', body: '{}' }).then((r) => toast(`Открыл папку: ${r.dir || 'жалобы ВБ'}. Внутри — «Документы на права» и «Полномочия».`, 6000)).catch((err) => toast(err.message));
});
$('#cl-profile').addEventListener('input', (e) => { e.currentTarget.dataset.dirty = '1'; });
$('#cl-profile').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const body = {};
  for (const el of f.elements) if (el.name) body[el.name] = el.type === 'checkbox' ? el.checked : el.value;
  try { await api('ozon/wb-claims/profile', { method: 'PUT', body: JSON.stringify(body) }); delete f.dataset.dirty; toast('Данные для претензии сохранены'); await loadClaims(); } catch (err) { toast(err.message); }
});
$('#claims-body').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-cl]'); if (!b) return;
  const key = b.dataset.key; const act = b.dataset.cl;
  const row = claims?.rows.find((r) => r.key === key);
  try {
    if (act === 'fill') {
      if ($('#cl-profile').dataset.dirty) { toast('Сначала сохраните данные для претензии'); return; }
      await api('pc/wb/claims/fill', { method: 'POST', body: JSON.stringify({ key }) });
      toast('Открываю форму ВБ в отдельном окне Chrome. Робот заполнит её и остановится — «Отправить» нажимаете вы.', 6000);
      claimsWatch();
      return;
    }
    if (act === 'folder') {
      const r = await api('pc/wb/claims/open', { method: 'POST', body: JSON.stringify({ dir: row?.folder || '' }) }).catch((err) => { toast(err.message, 8000); return null; });
      if (r?.files) toast(r.missing?.length ? `«Готовые документы»: ${r.files.length} файл(а). Не хватает: ${r.missing.join('; ')}` : `«Готовые документы»: ${r.files.length} файл(а) — всё для отправки`, 8000);
      return;
    }
    if (act === 'reprep') {
      // Документы старой версии (без места для подписи) — подготовить этого продавца заново.
      if ($('#cl-profile').dataset.dirty) { toast('Сначала сохраните данные для претензии (этап 1)'); return; }
      await api('pc/wb/claims/prepare', { method: 'POST', body: JSON.stringify({ only: key }) });
      toast('Готовлю документы этого продавца заново — потом они появятся здесь с кнопкой «Проверено ✓».', 6000); claimsWatch(); return;
    }
    if (act === 'view' || act === 'look') { openViewer(key, act === 'view'); return; }
    if (act === 'reject') { if (!(await markRejected(key))) return; } else
    if (act === 'checked') {
      await markChecked(key);
    } else if (act === 'unchecked') {
      if (!confirm('Снять «Проверено»? Документы снова будут ждать проверки. Если они уже подписаны, подпись в файлах останется — чтобы переделать, «Подготовить документы» заново.')) return;
      await api('ozon/wb-claims/mark', { method: 'POST', body: JSON.stringify({ key, action: 'unchecked' }) });
    } else if (act === 'sign') {
      await api('pc/wb/sign/run', { method: 'POST', body: JSON.stringify({ only: key }) });
      toast('Робот подписи ставит факсимиле…'); claimsWatch(); return;
    } else
    if (act === 'filed') {
      const date = prompt('Дата подачи (ДД.ММ.ГГГГ):', new Date().toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow' }));
      if (date === null) return;
      const m = date.trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
      if (!m) { toast('Дата — в виде ДД.ММ.ГГГГ'); return; }
      const ticket = prompt('Номер обращения на ВБ (если есть, можно пусто):', row?.ticket || '');
      if (ticket === null) return;
      await api('ozon/wb-claims/mark', { method: 'POST', body: JSON.stringify({ key, action: 'filed', date: `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`, ticket: ticket.trim() }) });
      toast('Отмечено «Подано»: ответ продавца — в течение 10 дней. Находки продавца — «Жалоба подана».');
    } else if (act === 'closed') {
      const note = prompt('Чем закончилось (например: продавец убрал фото / договорились / решение юриста ВБ):', '');
      if (note === null) return;
      await api('ozon/wb-claims/mark', { method: 'POST', body: JSON.stringify({ key, action: 'closed', note }) });
    } else if (act === 'reopen') {
      await api('ozon/wb-claims/mark', { method: 'POST', body: JSON.stringify({ key, action: 'reopen' }) });
    }
    await loadClaims(); await load();
  } catch (err) { toast(err.message); }
});
// Ход подготовки документов — прямо на этапе 4, у кнопки (07.12.2026, Марк: «не вижу прогресс выполнения»).
let prepLastReload = 0;
function renderPrep(s) {
  const box = $('#cl-prep-progress'); if (!box || !s) return;
  const src = s.sources || {};
  const res = $('#cl-prep-result');
  if (s.busy) {
    box.hidden = false; res.hidden = true;
    const min = s.startedAt ? Math.round((Date.now() - s.startedAt) / 60000) : 0;
    let pct = 0; let title = ''; let text = '';
    if (s.phase === 'docs' && s.total) {
      pct = Math.round((100 * s.done) / s.total);
      const left = s.done >= 3 ? Math.max(1, Math.round((((Date.now() - (s.docsAt || s.startedAt)) / s.done) * (s.total - s.done)) / 60000)) : null;
      title = `Шаг 2 из 2 — документы: ${s.done} из ${s.total} продавцов (${pct} %)`;
      text = `${s.current ? `сейчас: «${s.current}»` : ''}${left ? ` · осталось примерно ${left} мин` : ''}`;
    } else {
      pct = src.total ? Math.round((100 * src.done) / src.total) : 0;
      title = `Шаг 1 из 2 — подбор исходников${src.total ? `: ${src.done} из ${src.total} (${pct} %)` : '…'}`;
      text = src.text || s.text || '';
    }
    $('#cl-prep-title').textContent = title;
    $('#cl-prep-text').textContent = `${text}${min ? ` · идёт ${min} мин` : ''}`;
    $('#cl-prep-bar').value = pct;
    prepBusy = true; $('#cl-prepare').disabled = true; $('#cl-prepare').textContent = s.total ? `Готовлю… ${s.done} из ${s.total}` : 'Готовлю…';
    // Карточки продавцов обновляются по ходу (раз в 20 с), а не только в конце.
    if (s.phase === 'docs' && Date.now() - prepLastReload > 20000) { prepLastReload = Date.now(); loadClaims().catch(() => {}); }
    return;
  }
  prepBusy = false;
  if (s.ok === true || s.ok === false) {
    box.hidden = false;
    $('#cl-prep-title').textContent = s.ok ? 'Документы готовы' : 'Документы не подготовлены';
    $('#cl-prep-text').textContent = s.total ? `${s.done} из ${s.total} продавцов` : '';
    $('#cl-prep-bar').value = s.ok ? 100 : (s.total ? Math.round((100 * s.done) / s.total) : 0);
    res.hidden = false; res.textContent = s.text || ''; res.style.whiteSpace = 'pre-line'; res.classList.toggle('err', !s.ok);
  }
}
// Пока готовятся документы или заполняется форма — показываем, что делает робот.
let clTimer = null;
function claimsWatch() {
  if (clTimer) return;
  clTimer = setInterval(async () => {
    try {
      const s = await api('pc/wb/claims/status');
      renderPrep(s);
      const m = $('#cl-msg');
      const src = s.sources || {};
      const srcLine = src.phase ? `${src.text}${src.total ? ` (${Math.round((100 * src.done) / src.total)} %)` : ''}` : '';
      const q = s.fill?.queue;
      const t = s.busy ? [s.text, srcLine].filter(Boolean).join('\n') : src.busy ? srcLine || src.text : s.sign?.busy ? `Подпись: ${s.sign.text}` : q?.running ? `${q.mode === 'live' ? 'Отправка в ВБ' : 'Пробный прогон'}: ${q.text}${s.fill?.step ? ` — ${s.fill.step}` : ''}` : s.fill?.running ? `Форма ВБ: ${s.fill.step}` : s.recheck?.running ? s.recheck.text : [s.text, src.text, s.sign?.text ? `Подпись: ${s.sign.text}` : '', q?.text ? `${q.mode === 'live' ? 'Отправка' : 'Пробный прогон'}: ${q.text}` : '', !q && s.fill?.step ? `Форма ВБ: ${s.fill.step}` : '', !q && s.fill?.error ? `Ошибка: ${s.fill.error}` : '', s.recheck?.text || ''].filter(Boolean).join('\n');
      m.hidden = !t; m.textContent = t; m.style.whiteSpace = 'pre-line';
      $('#cl-recheck-stop').hidden = !s.recheck?.running;
      $('#cl-sign-stop').hidden = !s.sign?.busy;
      $('#cl-send-stop').hidden = !q?.running;
      $('#cl-src-stop').hidden = !(src.busy || (s.busy && src.phase));
      if (!s.busy && !src.busy && !s.fill?.running && !s.recheck?.running && !s.sign?.busy && !q?.running) { clearInterval(clTimer); clTimer = null; await loadClaims(); await load(); }
    } catch { /* нет связи */ }
  }, 2000);
}
if (PC) {
  $('#cl-prepare').addEventListener('click', async () => {
    if ($('#cl-profile').dataset.dirty) { toast('Сначала сохраните данные для претензии'); return; }
    if (claims?.gaps.length && !confirm(`Не заполнено: ${claims.gaps.join(', ')}. В претензии на этих местах будут пустые линии (можно дописать ручкой). Продолжить?`)) return;
    try { await api('pc/wb/claims/prepare', { method: 'POST', body: '{}' }); toast('Готовлю документы — ход виден здесь, на этапе 4.', 6000); claimsWatch(); } catch (err) { toast(err.message, 9000); claimsWatch(); }
  });
  $('#claims-body').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-only]'); if (!b) return;
    if ($('#cl-profile').dataset.dirty) { toast('Сначала сохраните данные для претензии'); return; }
    try { await api('pc/wb/claims/prepare', { method: 'POST', body: JSON.stringify({ only: b.dataset.only }) }); toast('Готовлю документы только на этого продавца — для пробы.'); claimsWatch(); } catch (err) { toast(err.message); }
  });
  $('#cl-login').addEventListener('click', async () => {
    try { await api('pc/wb/claims/login', { method: 'POST', body: '{}' }); toast('Открываю окно робота на кабинете ВБ. Войдите там (телефон и код из СМС) — окно запомнит вход.', 9000); claimsWatch(); } catch (err) { toast(err.message, 6000); }
  });
  $('#cl-redo-missing').addEventListener('click', async () => {
    const keys = [...claimsMissing].filter((k) => claims.rows.some((r) => r.key === k));
    if (!keys.length) return;
    if ($('#cl-profile').dataset.dirty) { toast('Сначала сохраните данные для претензии'); return; }
    if (!confirm(`Подготовить заново документы ${keys.length} продавцов, у которых папки на компьютере нет? Им снова понадобится «Проверено» и подпись.`)) return;
    try { await api('pc/wb/claims/prepare', { method: 'POST', body: JSON.stringify({ only: keys }) }); toast('Готовлю документы заново…'); claimsWatch(); } catch (err) { toast(err.message); }
  });
  $('#cl-recheck').addEventListener('click', async () => {
    if (!confirm('Перепроверить уже найденное на ВБ (поданные жалобы и подтверждённые копии)? Откроется окно Chrome, робот по очереди откроет карточки. Новый поиск не запускается.')) return;
    try { await api('pc/wb/claims/recheck', { method: 'POST', body: '{}' }); claimsWatch(); } catch (err) { toast(err.message); }
  });
  $('#cl-recheck-stop').addEventListener('click', () => api('pc/wb/claims/recheck', { method: 'POST', body: JSON.stringify({ stop: true }) }).catch(() => {}));
}

// Шесть этапов (06.12.2026, просьба Марка: «каждый этап — своя плашка, внутри свои кнопки»):
// 1 настройка → 2 поиск → 3 Y/N → 4 документы → 5 проверка («Проверено ✓») → 6 подпись и отправка.
// Плашка сворачивается; открыта та, где сейчас работа. Что Марк открыл или закрыл сам — не трогаем, пока этап не сменится.
const wbNew = () => (state?.suspects || []).filter((s) => (s.mp === 'wb' || /^wb/.test(String(s.sku))) && !s.archived && s.status === 'new' && s.state !== 'removed');
let stageNow = '';
let checkSig = '';
function setupMissing() {
  const miss = [...(claims?.gaps || [])];
  if (claims && !String(claims.profile?.sourcesDir || '').trim()) miss.push('папка исходников');
  if (PC && signInfo && !signInfo.ok) miss.push('файл подписи');
  return miss;
}
function renderStages() {
  if (!claims) return;
  const st = Object.fromEntries((claims.stages || []).map((x) => [x.id, { ...x }]));
  if (st.setup) { const miss = setupMissing(); st.setup.wait = miss.length; st.setup.info = miss.length ? `не заполнено: ${miss.join(', ')}` : 'всё заполнено'; }
  if (st.review) st.review.wait = wbNew().length;
  const order = ['setup', 'search', 'review', 'prepare', 'sign', 'send'];
  const now = order.find((id) => st[id]?.wait > 0) || '';
  for (const el of document.querySelectorAll('#claims details.stage')) {
    const x = st[el.dataset.stage] || {};
    el.classList.toggle('now', el.dataset.stage === now);
    el.classList.toggle('wait', x.wait > 0);
    const idx = order.indexOf(el.dataset.stage);
    const done = !x.wait && (el.dataset.stage === 'setup' || (idx > 1 && order.indexOf(now) > idx) || (!now && idx > 0));
    el.querySelector('.st-state').innerHTML = x.wait > 0 ? `<span class="pill wait">ждёт: ${x.wait}</span>` : done ? '<span class="pill ok">готово ✓</span>' : '';
    el.querySelector('.st-info').textContent = x.info || '';
  }
  if (now !== stageNow) { stageNow = now; const el = document.querySelector(`#claims details.stage[data-stage="${now}"]`); if (el) el.open = true; }
  // «Проверено ✓» не должно прятаться: появились новые документы на проверку — этап 4 раскрывается сам.
  const sig = (claims.rows || []).filter((r) => r.status === 'prepared').map((r) => r.key).join(',');
  if (sig && sig !== checkSig) document.querySelector('#claims details.stage[data-stage="prepare"]').open = true;
  checkSig = sig;
  // Списки с этапа 1.
  const miss = setupMissing();
  $('#st-setup-list').innerHTML = [
    ['данные правообладателя и текст претензии', !(claims.gaps || []).length, (claims.gaps || []).join(', ')],
    ['папка исходников', Boolean(String(claims.profile?.sourcesDir || '').trim()), ''],
    ...(PC ? [['файл подписи (факсимиле)', Boolean(signInfo?.ok), signInfo ? '' : 'проверяю…']] : []),
  ].map(([t, ok, more]) => `<li class="${ok ? 'ok' : 'no'}">${ok ? '✓' : '✗'} ${esc(t)}${!ok && more ? ` — <span class="hint">${esc(more)}</span>` : ''}</li>`).join('');
  $('#st-setup-list').dataset.miss = String(miss.length);
  // Этап 3: сколько ждёт «Проверки глазами».
  const nNew = wbNew().length;
  $('#st-review').textContent = nNew ? `Проверить глазами (${nNew})` : 'Проверить глазами';
  $('#st-review').disabled = PC && !nNew;
}
// Продавцы по этапам (06.12.2026, Марк: «документы показываются в окне внутри «Антивора», смотрю и жму «Проверено» или «Ошибки»»):
// 4 — подготовить → «Открыть и проверить» (окно просмотра) → «Проверено ✓» / «Ошибки»; 5 — подпись; 6 — отправка; ниже — поданные.
const clBtn = (act, key, t, cls = 'ghost small') => `<button class="${cls}" type="button" data-cl="${act}" data-key="${esc(key)}">${t}</button>`;
function renderClaimRows() {
  const btn = clBtn;
  const opened = new Set([...document.querySelectorAll('#claims .nms-fold[open]')].map((d) => d.dataset.key));
  const nms = (r) => ((r.nms || []).length ? `<details class="sub-fold nms-fold" data-key="${esc(r.key)}"${opened.has(r.key) ? ' open' : ''}><summary>Артикулы (${r.nms.length})</summary><p class="nms">${r.nms.map((n) => `<a href="https://www.wildberries.ru/catalog/${esc(n)}/detail.aspx" target="_blank" rel="noopener">${esc(n)}</a>`).join(' ')}</p></details>` : '');
  const old = (r) => r.status === 'filled' && !r.signedAt;
  const who = (r, tag) => `<div class="cl-who"><b>${esc(r.name)}</b>${r.id ? ` <span class="hint">№ ${esc(r.id)}</span>` : ''}<br><span class="tag">${esc(tag || (old(r) ? 'Документы старой версии' : r.statusText))}</span>${lost(r) ? '<br><span class="err">Документов на компьютере нет (папку удалили или перенесли) — «Подготовить заново».</span>' : ''}${r.problem ? `<br><span class="err">Ошибки: ${esc(r.problem)}</span>` : ''}${r.hint && !r.problem ? `<br><span class="hint">${esc(r.hint)}</span>` : ''}${nms(r)}</div>`;
  const dates = (r) => `<span class="hint">готово ${ruDay(r.preparedAt)}${r.checkedAt ? ` · проверено ${ruDay(r.checkedAt)}` : ''}${r.signedAt ? ` · подписано ${ruDay(r.signedAt)}` : ''}</span>`;
  const lost = (r) => PC && claimsMissing.has(r.key);
  const folder = (r) => (r.folder && PC && !lost(r) ? btn('folder', r.key, 'Папка продавца') : '');
  const only = (key, name, t, cls) => `<button class="${cls}" type="button" data-only="${esc(key)}" data-name="${esc(name)}">${t}</button>`;
  const rows = claims.rows || [];
  const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
  // Этап 4: продавцы, у которых документы ещё не готовы (или добавились артикулы), и те, чьи документы ждут проверки.
  const fresh = (g) => { const r = byKey[g.key]; return !r || r.status === 'closed' || (r.status !== 'filed' && g.count > ((r.status === 'cleared' ? r.clearedNms : r.nms) || []).length); };
  const check = rows.filter((r) => r.status === 'prepared' || old(r));
  const toPrep = (claims.ready || []).filter((g) => fresh(g) && !check.some((r) => r.key === g.key));
  // «Проверять по очереди» и «Проверено для всех» (07.12.2026, Марк): только те, чьи документы есть на компьютере.
  checkQueue = PC ? check.filter((r) => !old(r) && !lost(r)).map((r) => r.key) : [];
  $('#cl-check-all-row').hidden = !checkQueue.length || checkBusy;
  $('#cl-carousel').textContent = `Проверять по очереди (${checkQueue.length})`;
  $('#cl-check-all').textContent = `Проверено для всех (${checkQueue.length})`;
  // «Начать проверку заново» — на этапах 4 и 5, когда есть что сбрасывать (кого именно — решает и сервер, resetChecks).
  resetRows = rows.filter((r) => ['checked', 'signed'].includes(r.status) || (r.status === 'prepared' && r.problem));
  for (const b of document.querySelectorAll('[data-reset-checks]')) b.textContent = `Начать проверку заново (${resetRows.length})…`;
  // «Очистить раздел» — видна всегда; сколько продавцов уйдёт из списка (закрытые жалобы остаются в журнале).
  clearCount = { prepare: check.length + toPrep.filter((g) => byKey[g.key]?.status !== 'closed').length, sign: rows.filter((r) => r.status === 'checked').length };
  for (const b of document.querySelectorAll('[data-clear-stage]')) { const st = b.dataset.clearStage; b.textContent = `Очистить раздел ${st === 'sign' ? 5 : 4} (${clearCount[st]})…`; }
  const cleared = rows.filter((r) => r.status === 'cleared');
  $('#cl-cleared-box').hidden = !cleared.length;
  $('#cl-cleared-sub').textContent = `Продавцов: ${cleared.length}`;
  $('#cl-cleared-names').textContent = cleared.map((r) => r.name).join(', ');
  const card4 = (r) => {
    const g = (claims.ready || []).find((x) => x.key === r.key);
    // «Подготовить заново» — у каждого продавца всегда (06.12.2026, Марк: «как сформировать документы только для одного продавца
    // как тест?»): документы этого продавца собираются заново по новым правилам, остальные не трогаются.
    const redo = PC;
    const main = old(r) || lost(r) ? '' : PC ? btn('view', r.key, 'Открыть и проверить', 'blue big') : `${btn('checked', r.key, 'Проверено ✓', 'blue big')}${btn('reject', r.key, 'Ошибки', 'red')}`;
    return `<div class="cl-card cl-${r.phase}">${who(r)}<div class="cl-docs">${dates(r)}${g && fresh(g) && !old(r) ? `<br><span class="note">Добавились артикулы (${g.count} вместо ${(r.nms || []).length}) — подготовьте заново.</span>` : ''}${!PC ? '<br><span class="hint">Документы открываются в окне «Антивор» на компьютере.</span>' : ''}</div>
      <div class="cl-main">${main}${redo ? only(r.key, r.name, old(r) || lost(r) || r.problem || (g && fresh(g)) ? 'Подготовить заново' : 'Подготовить заново (только его)', old(r) || lost(r) || r.problem ? 'blue' : 'ghost small') : ''}${folder(r)}</div></div>`;
  };
  $('#cl-ready-list').innerHTML = [
    ...check.map(card4),
    ...toPrep.map((g) => `<div class="cl-card"><div class="cl-who"><b>${esc(g.name)}</b>${g.id ? ` <span class="hint">№ ${esc(g.id)}</span>` : ''}<br><span class="tag">Документы не готовы</span><br><span class="hint">${g.count} арт. — копии подтверждены, можно готовить претензию.</span></div><div class="cl-docs"></div>
      <div class="cl-main">${only(g.key, g.name, PC ? 'Подготовить документы' : 'Подготовить (в приложении)', 'blue')}</div></div>`),
  ].join('') || `<p class="hint">${rows.some((r) => r.status === 'cleared') ? 'Раздел пуст: продавцы убраны из списка. Чтобы начать заново — «Подготовить документы на всех», вернуть как было — «Убранные из списка» ниже.' : rows.some((r) => ['checked', 'signed'].includes(r.status)) ? 'Все документы проверены — дальше этап 5 «Подпись».' : 'Новых копий для жалоб нет: отметьте находки «Копия» на этапе 3.'}</p>`;
  // Этап 5. Проверенные — ждут подписи.
  const sign = rows.filter((r) => r.status === 'checked');
  $('#cl-sign-rows').innerHTML = sign.length ? `<details class="sub-fold" open><summary>Ждут подписи (${sign.length})</summary>${sign.map((r) => `<div class="cl-card cl-${r.phase}">${who(r)}
    <div class="cl-docs">${dates(r)}</div>
    <div class="cl-main">${lost(r) ? only(r.key, r.name, 'Подготовить заново', 'blue') : `${PC ? btn('sign', r.key, 'Подписать', 'blue') : ''}${PC ? btn('look', r.key, 'Документы') : ''}${btn('unchecked', r.key, 'Снять «Проверено»')}`}</div></div>`).join('')}</details>`
    : '<p class="hint">Здесь появятся продавцы после «Проверено ✓» на этапе 4.</p>';
  // Этап 6. Подписанные и заполненные формы.
  const send = rows.filter((r) => r.status === 'signed' || (r.status === 'filled' && r.signedAt));
  $('#cl-send-rows').innerHTML = send.length ? `<details class="sub-fold" open><summary>Ждут отправки (${send.length})</summary>${send.map((r) => `<div class="cl-card cl-${r.phase}">${who(r)}
    <div class="cl-docs">${dates(r)}</div>
    <div class="cl-main">${lost(r) ? only(r.key, r.name, 'Подготовить заново', 'blue') : `${PC ? btn('fill', r.key, 'Заполнить форму ВБ') : ''}${btn('filed', r.key, 'Подано')}${PC ? btn('look', r.key, 'Документы') : ''}${btn('unchecked', r.key, 'Снять «Проверено»')}${folder(r)}`}</div></div>`).join('')}</details>`
    : '<p class="hint">Здесь появятся продавцы после подписи (этап 5).</p>';
  // Поданные — журнал сроков.
  const filed = rows.filter((r) => r.status === 'filed' || r.status === 'closed');
  $('#cl-filed-sub').textContent = filed.length ? `Подано: ${filed.filter((r) => r.status === 'filed').length}${filed.some((r) => r.phase === 'overdue') ? `, срок прошёл: ${filed.filter((r) => r.phase === 'overdue').length}` : ''}, закрыто: ${filed.filter((r) => r.status === 'closed').length}` : 'Пока пусто';
  $('#cl-filed-rows').innerHTML = filed.length ? `<table class="tbl"><thead><tr><th>Продавец</th><th>Арт.</th><th>Статус</th><th>Даты</th><th></th></tr></thead><tbody>${filed.map((r) => `<tr class="cl-${r.phase}">
    <td><b>${esc(r.name)}</b>${r.id ? `<br><span class="hint">№ ${esc(r.id)}</span>` : ''}</td>
    <td>${(r.nms || []).length}</td>
    <td><b>${esc(r.statusText)}</b>${r.hint ? `<br><span class="hint">${esc(r.hint)}</span>` : ''}</td>
    <td class="hint">подано ${ruDay(r.filedAt)}${r.ticket ? `, № ${esc(r.ticket)}` : ''}<br>ответ до ${ruDay(r.deadline)}${r.closedAt ? `<br>закрыто ${ruDay(r.closedAt)}` : ''}</td>
    <td class="acts-cell">${r.status === 'filed' ? btn('closed', r.key, 'Закрыть') : btn('reopen', r.key, 'Открыть снова')}${PC ? btn('look', r.key, 'Документы') : ''}${folder(r)}</td></tr>`).join('')}</tbody></table>` : '';
}
// Окно просмотра документов продавца: вкладки-документы, внизу — «Проверено ✓» и «Ошибки» (только на этапе 4).
let viewKey = '';
// Карусель проверки (07.12.2026, Марк: «не нажимать для каждого по отдельности»): окно просмотра открывает продавцов подряд;
// «Проверено ✓» / «Ошибки» / «Пропустить →» — сразу следующий. Подпись — один раз в конце (если «Подписывать сразу»).
let carousel = null; // { list, i, ok, bad, skip }
function carouselShow() {
  const c = carousel;
  if (!c || c.i >= c.list.length) return carouselEnd();
  openViewer(c.list[c.i], true);
  $('#cv-pos').hidden = false; $('#cv-pos').textContent = `Продавец ${c.i + 1} из ${c.list.length}`;
  $('#cv-skip').hidden = false; $('#cv-stop').hidden = false;
}
async function carouselNext(kind) {
  if (!carousel) return;
  carousel[kind]++; carousel.i++;
  carouselShow();
}
async function carouselEnd() {
  const c = carousel; carousel = null;
  $('#cv-pos').hidden = true; $('#cv-skip').hidden = true; $('#cv-stop').hidden = true;
  if ($('#cl-viewer').open) closeViewer();
  if (!c) return;
  toast(`Проверка по очереди: проверено ${c.ok}, с ошибками ${c.bad}, пропущено ${c.skip}${c.i < c.list.length ? `, не дошли до ${c.list.length - c.i}` : ''}.`, 9000);
  if (c.ok) await autoSign();
  await loadClaims().catch(() => {}); await load().catch(() => {});
}
async function autoSign() {
  if (!(PC && signInfo?.autoSign && signInfo?.ok)) return;
  await api('pc/wb/sign/run', { method: 'POST', body: JSON.stringify({ auto: true }) }).then(() => { toast('Робот подписи ставит факсимиле проверенным…', 6000); claimsWatch(); }).catch((err) => toast(err.message, 6000));
}
if (PC) {
  $('#cl-carousel').addEventListener('click', () => {
    if (!checkQueue.length) return;
    carousel = { list: [...checkQueue], i: 0, ok: 0, bad: 0, skip: 0 };
    carouselShow();
  });
  $('#cv-skip').addEventListener('click', () => carouselNext('skip'));
  $('#cv-stop').addEventListener('click', () => carouselEnd());
  // «Проверено для всех»: без просмотра — только после явного подтверждения.
  $('#cl-check-all').addEventListener('click', async () => {
    const list = [...checkQueue]; if (!list.length) return;
    if (!confirm(`Отметить «Проверено ✓» документы всех ${list.length} продавцов, не открывая их?\n\nОшибку в документах (чужое фото, не тот продавец) тогда никто не увидит до отправки в ВБ. Надёжнее — «Проверять по очереди».`)) return;
    checkBusy = true; $('#cl-check-all-row').hidden = true;
    const box = $('#cl-prep-progress'); box.hidden = false; $('#cl-prep-result').hidden = true;
    let ok = 0; const errs = [];
    for (let i = 0; i < list.length; i++) {
      $('#cl-prep-title').textContent = `Отмечаю «Проверено ✓»: ${i + 1} из ${list.length}`;
      $('#cl-prep-text').textContent = '';
      $('#cl-prep-bar').value = Math.round((100 * i) / list.length);
      try { await api('ozon/wb-claims/mark', { method: 'POST', body: JSON.stringify({ key: list[i], action: 'checked' }) }); ok++; } catch (err) { errs.push(err.message); }
    }
    checkBusy = false;
    $('#cl-prep-title').textContent = `«Проверено ✓» отмечено: ${ok} из ${list.length}`;
    $('#cl-prep-bar').value = 100;
    const res = $('#cl-prep-result'); res.hidden = !errs.length; res.textContent = errs.length ? `Не отмечено ${errs.length}: ${[...new Set(errs)].slice(0, 3).join('; ')}` : ''; res.classList.add('err');
    if (ok) await autoSign();
    await loadClaims().catch(() => {}); await load().catch(() => {});
  });
}
function openViewer(key, check) {
  const r = claims?.rows.find((x) => x.key === key); if (!r) return;
  viewKey = key;
  const docsList = [[r.signedAt ? 'претензия-подписана.pdf' : 'претензия-для-подписи.pdf', 'Претензия'], ['доказательства.pdf', 'Доказательства'], ['права-исходники.pdf', 'Права (исходники)']];
  $('#cv-name').textContent = r.name;
  $('#cv-sub').textContent = `${r.id ? `№ ${r.id} · ` : ''}${(r.nms || []).length} арт. · ${r.statusText}`;
  $('#cv-tabs').innerHTML = docsList.map(([f, t], i) => `<button type="button" role="tab" data-f="${esc(f)}" aria-pressed="${i === 0}">${t}</button>`).join('');
  showDoc(key, docsList[0][0]);
  $('#cv-acts').hidden = !check; $('#cv-hint').hidden = !check;
  $('#cv-err').hidden = true; $('#cv-err').reset();
  if (!$('#cl-viewer').open) $('#cl-viewer').showModal();
  $('#cl-viewer').focus(); // клавиши Y / N — сразу, без щелчка
}
// «Начать проверку заново» (23.12.2026, Марк: «как очищать результат, чтобы всё проверять заново?»).
// Общее для массовых кнопок этапов 4 и 5: пока робот работает с документами, журнал не трогаем.
async function massClaims(path, body, done) {
  try {
    if (PC) {
      const s = await api('pc/wb/claims/status');
      if (s.busy || s.sign?.busy || s.fill?.running || s.fill?.queue?.running) { toast('Робот сейчас готовит, подписывает или отправляет документы. Дождитесь конца или остановите его, потом повторите.', 7000); return; }
    }
    const r = await api(`ozon/wb-claims/${path}`, { method: 'POST', body: JSON.stringify({ confirm: true, ...body }) });
    toast(done(r.count), 8000);
    await loadClaims(); await load();
  } catch (err) { toast(err.message, 7000); }
}
for (const b of document.querySelectorAll('[data-reset-checks]')) b.addEventListener('click', () => {
  if (!resetRows.length) { toast('Сбрасывать нечего: ни у кого нет отметок «Проверено», «Подписано» или «Ошибки». Чтобы убрать продавцов из списка — «Очистить раздел».', 8000); return; }
  const n = (st) => resetRows.filter((r) => r.status === st).length;
  if (!confirm(`Начать проверку заново? Продавцов: ${resetRows.length} (проверено ${n('checked')}, подписано ${n('signed')}, с ошибками ${n('prepared')}).\n\nОтметки снимутся, все они вернутся на этап 4. Документы на компьютере останутся. Поданные жалобы и уже заполненные формы не изменятся.`)) return;
  massClaims('reset-checks', {}, (c) => `Проверка начата заново: вернулись на этап 4 — ${c}.`);
});
// «Очистить раздел 4 / 5» (23.12.2026, Марк: «нужно очистить раздел 4, а очистить я его не могу»).
for (const b of document.querySelectorAll('[data-clear-stage]')) b.addEventListener('click', () => {
  const stage = b.dataset.clearStage; const n = stage === 'sign' ? 5 : 4;
  if (!clearCount[stage]) { toast(`Раздел ${n} уже пуст — очищать нечего.`); return; }
  if (!confirm(`Очистить раздел ${n}? Из списка уйдут все продавцы: ${clearCount[stage]}.\n\nДокументы на компьютере останутся. Вернуть продавцов можно в разделе 4 — «Убранные из списка». Поданные жалобы не изменятся.`)) return;
  massClaims('clear', { stage }, (c) => `Раздел ${n} очищен: убрано продавцов — ${c}. Вернуть: раздел 4 → «Убранные из списка».`);
});
$('#cl-restore').addEventListener('click', () => massClaims('restore', {}, (c) => `Вернулись в список: ${c}.`));
$('#cv-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-f]'); if (!b) return;
  for (const x of $('#cv-tabs').children) x.setAttribute('aria-pressed', String(x === b));
  showDoc(viewKey, b.dataset.f);
});
// Документ в окне просмотра (06.12.2026, Марк: «серый экран»): сначала скачать файл; не PDF (файла нет, папку удалили) —
// показать причину текстом вместо пустой рамки; PDF — в рамку как blob (Chrome рисует его своим просмотрщиком).
let docUrl = '';
async function showDoc(key, f) {
  const fr = $('#cv-frame'); const msg = $('#cv-msg');
  if (docUrl) { URL.revokeObjectURL(docUrl); docUrl = ''; }
  fr.src = 'about:blank'; fr.hidden = true; msg.hidden = false; msg.textContent = 'Открываю документ…';
  try {
    const r = await fetch(pcLink('wb/claims/file', { key, f }), { cache: 'no-store' });
    const blob = await r.blob();
    if (!r.ok || !/pdf/i.test(r.headers.get('content-type') || '')) throw new Error((await blob.text()) || `Ошибка ${r.status}`);
    if (viewKey !== key) return;
    docUrl = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }));
    fr.src = docUrl; fr.hidden = false; msg.hidden = true;
  } catch (err) { msg.textContent = String(err.message || err); }
}
const closeViewer = () => { $('#cl-viewer').close(); $('#cv-frame').src = 'about:blank'; if (docUrl) { URL.revokeObjectURL(docUrl); docUrl = ''; } };
$('#cv-close').addEventListener('click', () => (carousel ? carouselEnd() : closeViewer()));
$('#cl-viewer').addEventListener('cancel', (e) => { if (carousel) { e.preventDefault(); carouselEnd(); } });
// Клавиши в окне просмотра (23.12.2026, Марк: «полуавтоматический контроль через Y и Т»): по месту клавиши, а не по букве,
// поэтому работают и в русской раскладке: Y (Н) — «Проверено ✓», N (Т) — «Ошибки», → — пропустить (при проверке по очереди).
let answering = false; // ответ ещё сохраняется — второе нажатие не должно попасть в следующего продавца
$('#cl-viewer').addEventListener('keydown', (e) => {
  if ($('#cv-acts').hidden || e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.target.closest('input, textarea')) return;
  if (!['KeyY', 'KeyN', 'ArrowRight'].includes(e.code) || (e.code === 'ArrowRight' && !carousel)) return;
  e.preventDefault();
  if (answering) return;
  if (e.code === 'KeyN') { $('#cv-bad').click(); return; }
  if (e.code === 'ArrowRight') { $('#cv-skip').click(); return; }
  // «Проверено» клавишей — только когда документ уже виден: иначе легко отметить то, чего не видел.
  if ($('#cv-frame').hidden) { toast('Документ ещё не открылся — дождитесь его или нажмите «Проверено ✓» мышкой.'); return; }
  $('#cv-ok').click();
});
// Щелчок по PDF забирает клавиатуру себе (просмотрщик Chrome) — возвращаем её окну, иначе Y / N молчат.
window.addEventListener('blur', () => setTimeout(() => {
  if ($('#cl-viewer').open && !$('#cv-acts').hidden && document.activeElement === $('#cv-frame')) { $('#cv-frame').blur(); $('#cl-viewer').focus(); }
}, 150));
$('#cv-ok').addEventListener('click', async () => {
  if (answering) return;
  answering = true;
  try { await answerOk(); } finally { answering = false; }
});
async function answerOk() {
  if (carousel) {
    try { await api('ozon/wb-claims/mark', { method: 'POST', body: JSON.stringify({ key: viewKey, action: 'checked' }) }); await carouselNext('ok'); } catch (err) { toast(err.message, 6000); }
    return;
  }
  try { await markChecked(viewKey); closeViewer(); await loadClaims(); await load(); } catch (err) { toast(err.message, 6000); }
}
// «Ошибки»: поле «что не так» прямо в окне просмотра.
$('#cv-bad').addEventListener('click', () => { $('#cv-err').hidden = false; $('#cv-err').elements.why.focus(); });
$('#cv-err').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    if (await markRejected(viewKey, e.currentTarget.elements.why.value)) {
      if (carousel) { await carouselNext('bad'); return; }
      closeViewer(); await loadClaims();
    }
  } catch (err) { toast(err.message, 6000); }
});
// «Проверено ✓»: этап 4 → 5; если включено «Подписывать сразу» и файл подписи есть — робот подписи начинает сам.
async function markChecked(key) {
  await api('ozon/wb-claims/mark', { method: 'POST', body: JSON.stringify({ key, action: 'checked' }) });
  if (PC && signInfo?.autoSign && signInfo?.ok) {
    await api('pc/wb/sign/run', { method: 'POST', body: JSON.stringify({ auto: true }) }).then(() => { toast('Проверено ✓. Робот подписи ставит факсимиле…'); claimsWatch(); }).catch((err) => toast(err.message));
  } else toast(PC && !signInfo?.ok ? 'Проверено ✓. Чтобы робот подписал, укажите файл подписи (этап 1).' : 'Проверено ✓ — продавец перешёл на этап 5 «Подпись».', 6000);
}
// «Ошибки» (Марк: «либо всё хорошо, либо есть ошибки»; «не проверено» — это всё, что ещё не смотрели): коротко, что не так.
// Продавец остаётся на этапе 4 с этой пометкой, пока документы не подготовят заново.
async function markRejected(key, text) {
  const why = text ?? prompt('Что не так в документах? (коротко — например: «не тот ИНН», «чужое фото в доказательствах»)', '');
  if (why === null) return false;
  if (!String(why).trim()) { toast('Напишите, что не так — без этого «Ошибки» не сохраняются.'); return false; }
  await api('ozon/wb-claims/mark', { method: 'POST', body: JSON.stringify({ key, action: 'rejected', note: String(why).trim() }) });
  toast('Отмечено «Ошибки». Исправьте данные (этап 1 или исходники) и нажмите «Подготовить заново».', 8000);
  return true;
}
// Кнопки этапов 2 и 3: те же действия, что в блоках «Робот Wildberries» и «Проверка глазами».
const wbRobotBox = () => document.querySelector('section.run[data-mp-only="wb"]');
// «Папка с фото и настройки поиска» (23.12.2026, Марк: «не вижу поле „Папка с вашими фото“») — раскрыть настройки внизу страницы и встать на это поле.
$('#st-scan-photos').addEventListener('click', () => {
  const field = $('#wb-settings').elements.photoDir;
  field.closest('details').open = true;
  field.scrollIntoView({ behavior: 'smooth', block: 'center' });
  field.focus({ preventScroll: true });
});
$('#st-scan-more').addEventListener('click', () => wbRobotBox()?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
$('#st-review').hidden = !PC;
if (!PC) {
  // На сайте кнопка запускает поиск через приложение на компьютере: ссылка antivor://wbscan (23.12.2026).
  $('#st-scan-hint').textContent = 'Поиск идёт на вашем компьютере: кнопка откроет окно «Антивор» и сразу запустит робота (Chrome может спросить разрешение). Найденное попадает в «Находки» → «Проверить».';
  $('#st-scan').addEventListener('click', () => {
    location.href = 'antivor://wbscan';
    toast('Запускаю поиск на Wildberries через приложение «Антивор» на компьютере. Если окно не открылось — разрешите ссылку в Chrome или обновите приложение.', 9000);
    // Робот сообщает серверу о начале не сразу — обновим страницу несколько раз, дальше она обновляется сама.
    for (const s of [15, 40, 90]) setTimeout(() => load().catch(() => {}), s * 1000);
  });
  $('#cl-keys-hint').textContent = 'Проверка по очереди с клавишами Y / Т — в окне «Антивор» на компьютере (ярлык на рабочем столе): там документы открываются подряд.';
  $('#st-review').insertAdjacentHTML('afterend', '<span class="hint">«Проверка глазами» — в окне «Антивор» на компьютере.</span>');
}
if (PC) {
  $('#st-scan').addEventListener('click', () => $('#wb-run').click());
  $('#st-review').addEventListener('click', async () => {
    const skus = wbNew().map((x) => x.sku);
    if (!skus.length) { toast('Новых находок ВБ для проверки нет.'); return; }
    $('#rv-skus').value = skus.join('\n');
    try {
      await api('pc/review/start', { method: 'POST', body: JSON.stringify({ skus: skus.join('\n'), mode: 'manual', interval: Number($('#rv-interval').value) || 2 }) });
      toast(`Открываю окно Chrome: ${skus.length} карточек, Y — копия, N — не копия.`, 6000);
      await rvRefresh();
    } catch (err) { toast(err.message, 6000); }
  });
}
// Подпись (файл — этап 1) и отправка (этап 6) в окне приложения: файл подписи, «подписывать сразу», режим отправки.
let signInfo = null;
const pcLink = (pth, q = {}) => `api/pc/${pth}?${new URLSearchParams({ k: KEY, ...q })}`;
async function loadSignBox() {
  const s = await api('pc/wb/claims/status');
  signInfo = s.sign || null;
  $('#cl-sign-box').hidden = false; $('#cl-send-box').hidden = false; $('#cl-sign-actions').hidden = false;
  const f = $('#cl-sign-form');
  if (!f.dataset.dirty) f.elements.signature.value = signInfo?.file || '';
  $('#cl-sign-auto').checked = Boolean(signInfo?.autoSign);
  const img = $('#cl-sign-img');
  if (signInfo?.ok) { if (img.dataset.file !== signInfo.file) { img.src = `${pcLink('wb/sign/preview')}&t=${Date.now()}`; img.dataset.file = signInfo.file; } img.hidden = false; $('#cl-sign-file').textContent = 'Так подпись ляжет на лист (поля обрезаны, фон убран).'; } else { img.hidden = true; $('#cl-sign-file').textContent = signInfo?.file ? 'Файл подписи не найден — проверьте путь.' : 'Файл подписи не указан.'; }
  const waitSign = (claims?.rows || []).filter((r) => r.status === 'checked').length;
  const waitSend = (claims?.rows || []).filter((r) => r.status === 'signed' || (r.status === 'filled' && r.signedAt)).length;
  $('#cl-sign-run').textContent = `Подписать проверенные (${waitSign})`; $('#cl-sign-run').disabled = !waitSign || !signInfo?.ok;
  for (const r of document.querySelectorAll('input[name="cl-send-mode"]')) r.checked = r.value === (s.wbSend || 'dry');
  $('#cl-send-run').textContent = `${s.wbSend === 'live' ? 'Отправить подписанные в ВБ' : 'Пробный прогон отправки'} (${waitSend})`;
  $('#cl-send-run').className = s.wbSend === 'live' ? 'red' : 'blue';
  $('#cl-send-run').disabled = !waitSend;
  renderStages();
}
if (PC) {
  const saveSign = (body) => api('pc/wb/sign/settings', { method: 'POST', body: JSON.stringify(body) });
  $('#cl-sign-form').addEventListener('input', (e) => { e.currentTarget.dataset.dirty = '1'; });
  $('#cl-sign-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    try { await saveSign({ signature: f.elements.signature.value.trim() }); delete f.dataset.dirty; $('#cl-sign-img').dataset.file = ''; toast('Файл подписи сохранён'); await loadSignBox(); } catch (err) { toast(err.message, 6000); }
  });
  $('#cl-sign-auto').addEventListener('change', (e) => saveSign({ autoSign: e.target.checked }).then(loadSignBox).catch((err) => toast(err.message)));
  for (const r of document.querySelectorAll('input[name="cl-send-mode"]')) {
    r.addEventListener('change', async (e) => {
      if (e.target.value === 'live' && !confirm('Включить отправку ПО-НАСТОЯЩЕМУ? Робот сам нажмёт «Отправить» в форме ВБ — обращение уйдёт продавцу и в ВБ, отменить его нельзя. Перед каждой отправкой робот всё равно спросит слово ОТПРАВИТЬ.')) { await loadSignBox(); return; }
      try { await saveSign({ wbSend: e.target.value }); toast(e.target.value === 'live' ? 'Режим: отправка по-настоящему' : 'Режим: пробный прогон (ничего не отправляется)'); } catch (err) { toast(err.message); }
      await loadSignBox();
    });
  }
  $('#cl-sign-run').addEventListener('click', async () => {
    try { await api('pc/wb/sign/run', { method: 'POST', body: '{}' }); toast('Робот подписи ставит факсимиле в проверенные документы…'); claimsWatch(); } catch (err) { toast(err.message, 6000); }
  });
  $('#cl-sign-stop').addEventListener('click', () => api('pc/wb/sign/run', { method: 'POST', body: JSON.stringify({ stop: true }) }).catch(() => {}));
  $('#cl-send-run').addEventListener('click', async () => {
    const live = document.querySelector('input[name="cl-send-mode"]:checked')?.value === 'live';
    const n = (claims?.rows || []).filter((r) => r.status === 'signed' || (r.status === 'filled' && r.signedAt)).length;
    let confirmWord = '';
    if (live) {
      const w = prompt(`Отправить в ВБ по-настоящему обращения на ${n} продавцов? Отменить отправку нельзя.\nВведите слово ОТПРАВИТЬ:`, '');
      if (w === null) return;
      if (w.trim().toUpperCase() !== 'ОТПРАВИТЬ') { toast('Не отправлено: слово не совпало'); return; }
      confirmWord = w;
    } else if (!confirm(`Пробный прогон: робот заполнит форму ВБ по ${n} продавцам и остановится перед «Отправить» у каждого. Ничего не отправится. Начать?`)) return;
    try { await api('pc/wb/claims/send', { method: 'POST', body: JSON.stringify({ mode: live ? 'live' : 'dry', confirm: confirmWord }) }); toast('Открываю форму ВБ в отдельном окне Chrome…', 6000); claimsWatch(); } catch (err) { toast(err.message, 6000); }
  });
  $('#cl-send-stop').addEventListener('click', () => api('pc/wb/claims/send', { method: 'POST', body: JSON.stringify({ stop: true }) }).catch(() => {}));
}

let wbFirst = true;
async function wbRefresh() {
  const s = await api('pc/wb/status');
  $('#wb-state').textContent = s.running ? 'Идёт поиск' : s.ozonRunning ? 'Идёт прогон Ozon — ВБ можно запустить после него' : 'Робот не работает';
  $('#wb-state').closest('.state').classList.toggle('on', s.running);
  $('#wb-run').disabled = s.running || s.ozonRunning;
  $('#wb-stop').hidden = !s.running;
  scanButton(s.running, s.ozonRunning);
  // Расписание ВБ — как у Ozon (02.12.2026).
  if (wbFirst && s.schedule) { $('#wb-sch-on').checked = s.schedule.enabled; $('#wb-sch-time').value = s.schedule.time; wbFirst = false; }
  const t = s.task || {};
  $('#wb-sch-info').textContent = t.error ? `Расписание недоступно: ${t.error}` : !t.exists ? 'Расписание выключено.' : `Расписание включено. Следующий запуск: ${t.next || '—'}${t.last ? ` · прошлый: ${t.last}` : ''}`;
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
    mp = tab.dataset.tab;
    document.body.dataset.mp = mp;
    for (const el of document.querySelectorAll('[data-mp-only]')) el.hidden = el.dataset.mpOnly !== mp;
    if (mp === 'wb' && ['shops', 'disputed'].includes(view)) view = 'todo';
    selected.clear(); query = ''; $('#q').value = ''; shown = PAGE;
    render();
    $('#mp-keys-msg').textContent = ''; showMpKeys();
    if (PC && tab.dataset.tab === 'wb') wbRefresh().catch(() => {});
    return;
  }
  const v = e.target.closest('[data-view], [data-go]');
  if (v) { view = v.dataset.view || v.dataset.go; selected.clear(); shown = PAGE; if (v.dataset.go && !findsOpen) { findsOpen = true; localStorage.setItem('antivor-finds', 'open'); } render(); if (v.dataset.go) $('.finds').scrollIntoView({ behavior: 'smooth' }); return; }
  const more = e.target.closest('[data-more]');
  if (more) { shown = more.dataset.more === 'all' ? Infinity : shown + PAGE; renderList(); return; }
  if (e.target.closest('#finds-toggle, [data-collapse]')) {
    findsOpen = e.target.closest('[data-collapse]') ? false : !findsOpen;
    localStorage.setItem('antivor-finds', findsOpen ? 'open' : 'closed');
    shown = PAGE; showFinds(); renderList();
    if (!findsOpen) $('.finds').scrollIntoView({ behavior: 'smooth' });
    return;
  }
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
// История прогонов: таблица последних 30 прогонов этого маркетплейса и кнопка «Очистить историю».
const RUN_COLS = {
  ozon: [['Страниц', 'pages'], ['Кандидатов', 'candidates'], ['Подробно', 'detailed'], ['Новых копий', 'found'], ['Удалено', 'removed']],
  wb: [['Поисков по фото', 'photos'], ['В выдаче', 'results'], ['Сверено', 'detailed'], ['Уже в списке', 'already'], ['Новых копий', 'found']],
};
function toggleRuns(box, kind) {
  if (!box.hidden) { box.hidden = true; return; }
  const rows = (state.runs || []).filter((r) => isWbRun(r) === (kind === 'wb'));
  const cols = RUN_COLS[kind];
  box.innerHTML = `${rows.length ? `<div class="table-wrap"><table class="shops"><thead><tr><th>Когда</th><th>Где</th>${cols.map(([t]) => `<th>${t}</th>`).join('')}<th></th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${dt(r.startedAt)}</td><td>${esc(r.where || '')}${r.version ? `<div class="hint">${esc(r.version)}</div>` : ''}</td>${cols.map(([, k]) => `<td>${k === 'found' ? `<b>${r[k] ?? ''}</b>` : r[k] ?? ''}</td>`).join('')}<td>${r.error ? `<span class="err">${esc(r.error)}</span>` : ''}</td></tr>`).join('')}
    </tbody></table></div>` : '<p class="hint">Истории прогонов нет.</p>'}
    <div class="row"><button class="red" data-runs-clear type="button">Очистить историю прогонов и журнал</button>
    <span class="hint">Очищается история обоих роботов. Находки, магазины и настройки не трогаются. Стереть всё найденное — «Начать заново» на вкладке Ozon.</span></div>`;
  box.hidden = false;
  box.querySelector('[data-runs-clear]').onclick = async () => {
    if (!confirm('Очистить историю прогонов и журнал? Найденные копии останутся.')) return;
    try {
      await api('ozon/runs/clear', { method: 'POST', body: '{}' });
      if (PC) await api('pc/clear-log', { method: 'POST', body: '{}' }).catch(() => {});
      box.hidden = true; $('#log').hidden = true;
      toast('История прогонов очищена'); await load();
    } catch (e) { toast(e.message); }
  };
}
$('#show-runs').addEventListener('click', () => toggleRuns($('#runs'), 'ozon'));
$('#wb-show-runs').addEventListener('click', () => toggleRuns($('#wb-runs'), 'wb'));
for (const id of ['#go-reset', '#wb-go-reset']) $(id).addEventListener('click', () => { const d = $('#reset-box'); d.open = true; d.scrollIntoView({ behavior: 'smooth' }); });

$('#show-log').addEventListener('click', async () => {
  const l = $('#log');
  if (!l.hidden) { l.hidden = true; return; }
  const { text } = PC ? { text: (await api('pc/status')).log } : await api('ozon/log');
  l.textContent = text || 'Журнал пуст.'; l.hidden = false; l.scrollTop = l.scrollHeight;
});

$('#settings').addEventListener('input', (e) => { e.currentTarget.dataset.dirty = '1'; });
$('#resetAll').addEventListener('click', async () => {
  // Сбрасывается только маркетплейс открытой вкладки (02.12.2026).
  const keepOriginals = mp === 'wb' || $('#resetKeepOriginals').checked;
  const what = mp === 'wb' ? 'все найденные копии Wildberries и историю поисков ВБ? Находки Ozon и настройки останутся.' : `все найденные копии Ozon, магазины, историю прогонов и журнал${keepOriginals ? '' : ' и свои карточки'}? Находки Wildberries и настройки останутся.`;
  if (!confirm(`Стереть ${what}`)) return;
  const word = prompt('Чтобы подтвердить, напишите слово СБРОС');
  if ((word || '').trim().toUpperCase() !== 'СБРОС') { toast('Сброс отменён'); return; }
  try {
    await api('ozon/reset', { method: 'POST', body: JSON.stringify({ confirm: 'СБРОС', keepOriginals, mp }) });
    toast(`${MP_NAME[mp]}: всё сброшено. Запустите поиск — робот начнёт с нуля.`);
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
    await api('ozon/suspects', { method: 'POST', body: JSON.stringify({ mp, sku: f.elements.sku.value.trim(), originalSku: f.elements.originalSku.value, title: f.elements.title.value }) });
    f.reset(); toast(mp === 'wb' ? 'Добавлено в «Подать жалобу».' : 'Добавлено. Робот проверит её при следующем прогоне.'); view = 'complain'; await load();
  } catch (err) { toast(err.message); }
});

// --- Робот на этом компьютере (только в приложении) ---
let pcFirst = true;
async function pcRefresh() {
  const s = await api('pc/status');
  $('#pc-state').textContent = s.running ? 'Идёт прогон' : 'Робот не работает';
  $('#pc-state').closest('.state').classList.toggle('on', s.running);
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
  // Робот Wildberries: те же кнопки, что у Ozon (02.12.2026).
  $('#wb-kill').addEventListener('click', async () => {
    if (!confirm('Завершить поиск принудительно? Робот и его окно Chrome закроются сразу. Уже найденное сохранится.')) return;
    try { await api('pc/force-stop', { method: 'POST', body: '{}' }); toast('Поиск завершён принудительно. Можно запускать заново.'); } catch (e) { toast(e.message); }
    setTimeout(() => wbRefresh().catch(() => {}), 1500);
  });
  $('#wb-check').addEventListener('click', async () => { $('#wb-msg').textContent = 'Проверяю…'; const r = await api('pc/check', { method: 'POST', body: '{}' }); $('#wb-msg').textContent = r.text; });
  $('#wb-sch-save').addEventListener('click', async () => {
    try { await api('pc/schedule', { method: 'POST', body: JSON.stringify({ kind: 'wb', enabled: $('#wb-sch-on').checked, time: $('#wb-sch-time').value }) }); toast('Расписание Wildberries сохранено'); await wbRefresh(); } catch (e) { $('#wb-sch-info').textContent = e.message; }
  });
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
    ? `Идёт проверка: ${r.n} из ${r.total} (SKU ${r.current})${r.paused ? ' — пауза' : ''} · копий: ${r.copies}, не копий: ${r.notCopies}${r.gone ? `, карточек уже нет (пропущены, отмечены «удалена»): ${r.gone}` : ''}`
    : r.finishedAt ? `Проверка закончена${r.error ? ` (${r.error})` : ''}: копий ${r.copies}, не копий ${r.notCopies}${r.gone ? `, карточек уже нет на сайте — ${r.gone} (перенесены в «Удалены»)` : ''}.` : '';
  $('#rv-results').innerHTML = r.results.map((x) => `<li class="${x.verdict === 'not' ? 'not' : x.verdict === 'gone' ? 'gone' : ''}" title="${esc(x.note || x.error || '')}">${esc(x.sku)} — ${x.verdict === 'not' ? 'не копия' : x.verdict === 'gone' ? 'карточки уже нет' : 'копия'}${x.fix ? ' (исправлено)' : ''}${x.error ? ' ⚠' : ''}</li>`).join('');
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
  // Окно открыто по кнопке с сайта (04.12.2026, Марк: «нажал "Только этого (проба)" — попадаю не туда»):
  // ?mp=wb — сразу вкладка Wildberries; &proba=<продавец> — блок жалоб и подготовка документов только на этого продавца.
  const sp = new URLSearchParams(location.search);
  const wantMp = sp.get('mp'); const proba = sp.get('proba') || '';
  if (wantMp === 'wb' || proba) {
    history.replaceState(null, '', `${location.pathname}?k=${encodeURIComponent(KEY)}`);
    document.querySelector('[data-tab="wb"]')?.click();
    try { await loadClaims(); } catch { /* покажет блок с ошибкой */ }
    if ($('#claims-body').hidden) { localStorage.setItem('antivor-claims', 'open'); showClaimsBody(); }
    $('#claims').scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (proba && PC) {
      const chip = [...document.querySelectorAll('#cl-ready-list [data-only]')].find((b) => b.dataset.only === proba);
      document.querySelector('#claims details.stage[data-stage="prepare"]').open = true;
      if (!chip) toast('Этого продавца нет среди готовых к жалобе — выберите продавца на этапе 4.', 8000);
      else {
        chip.closest('.cl-card')?.classList.add('picked');
        try { await api('pc/wb/claims/prepare', { method: 'POST', body: JSON.stringify({ only: proba }) }); toast(`Готовлю документы только на «${chip.dataset.name || 'продавца'}» — для пробы.`, 6000); claimsWatch(); } catch (err) { toast(err.message, 6000); }
      }
    }
  }
  if (PC) {
    let wasRunning = false;
    let rvWas = false;
    let wbWas = false;
    const tick = async () => {
      const rv = await rvRefresh().catch(() => ({}));
      if (rv.running || rvWas) await load();
      rvWas = Boolean(rv.running);
      const s = await pcRefresh();
      if (s.running || wasRunning) await load();
      if (wasRunning && !s.running) toast('Прогон Ozon закончен — итог в блоке «Робот Ozon».');
      wasRunning = s.running;
      // Wildberries — так же: пока идёт поиск, страница обновляет ход и счётчики.
      const w = await wbRefresh().catch(() => ({}));
      if (w.running || wbWas) await load();
      if (wbWas && !w.running) toast('Поиск на Wildberries закончен — итог в блоке «Робот Wildberries».');
      wbWas = Boolean(w.running);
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
// SKU не разрывается; ВБ — один файл, разбитый по продавцам), страница скачивает файлы по очереди.
$('#sku-txt').addEventListener('click', async (e) => {
  e.preventDefault();
  const view = e.currentTarget.dataset.view || 'all';
  try {
    const q = `view=${encodeURIComponent(view)}&mp=${mp}`;
    const { files, removed = [], ownCheck, sellers } = await api(`ozon/export-sku?${q}`);
    // Последняя проверка (03.12.2026): свои SKU в файл не попадают. Говорим, сколько убрано и откуда взят список своих.
    const name = mp === 'wb' ? 'Wildberries' : 'Ozon';
    const own = (removed.length ? `Убраны ваши ${mp === 'wb' ? 'артикулы' : 'SKU'} (${removed.length}): ${removed.map((r) => r.code).join(' ')}. ` : '')
      + (ownCheck && !ownCheck.configured ? `Внимание: ключ ${name} не введён — сверено только с вашими SKU из настроек (блок «Защита от жалобы на себя»). ` : '')
      + (ownCheck?.errors?.length ? `Внимание: ${ownCheck.errors.join('; ')} — взят прошлый список (${ownCheck.count}). ` : '');
    const ms = own ? 12000 : 3500;
    if (!files.length) return toast(own + (mp === 'wb' ? 'В этом списке нет артикулов копий Wildberries' : 'В этом списке нет SKU копий Ozon'), ms);
    for (let i = 0; i < files.length; i++) {
      const a = document.createElement('a');
      a.href = `api/ozon/export-sku?${q}&part=${i + 1}${PC ? `&k=${KEY}` : ''}`;
      a.download = files[i].name;
      document.body.append(a); a.click(); a.remove();
      if (i < files.length - 1) await new Promise((r) => setTimeout(r, 400));
    }
    const n = files.reduce((t, f) => t + f.count, 0);
    toast(mp === 'wb'
      ? `${own}Скачан один файл: продавцов с копиями ${sellers}, артикулов ${n}`
      : `${own}Скачано файлов: ${files.length} (SKU: ${n})`, ms);
  } catch (err) { toast(err.message); }
});
