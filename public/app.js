// Интерфейс «Антивора». Обычный JS без сборки.
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SKU_RE = /^\d{5,12}$/;
let state = null;
let view = 'todo';

async function api(p, opt = {}) {
  const res = await fetch(`api/${p}`, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...opt });
  const body = res.headers.get('content-type')?.includes('json') ? await res.json() : {};
  if (!res.ok) throw Object.assign(new Error(body?.error?.message || `Ошибка ${res.status}`), { status: res.status });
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
}

function render() {
  const s = state.summary;
  $('#sum').innerHTML = [
    ['Проверить', s.new, 'Робот нашёл, нужно посмотреть глазами', 'todo'],
    ['Подать жалобу', s.confirmed, 'Копии, по которым жалобы ещё нет', 'complain'],
    ['Висят после жалобы', s.complainedActive, s.overdue ? `из них ${s.overdue} дольше 7 дней` : 'Ozon ещё не удалил', 'hanging', s.overdue > 0],
    ['Удалены', s.removed, s.removedToday ? `сегодня: ${s.removedToday}` : 'После жалоб или сами', 'removed'],
    ['Найдено сегодня', s.foundToday, 'Новые копии за сегодняшний прогон', 'todo'],
  ].map(([t, n, hint, v, warn]) => `<button class="card${warn ? ' warn' : ''}" data-go="${v}"><b>${n}</b><span>${t}</span><small>${esc(hint)}</small></button>`).join('');

  const r = state.run; const last = state.runs[0];
  let info = '';
  if (r.running) info = `<p class="live">Идёт прогон${r.where ? ` (${esc(r.where)})` : ''}: ${esc(r.step || '')} · страниц Ozon: ${r.pages ?? 0}</p>`;
  if (last) {
    info += `<p>Последний прогон${last.where ? ` (${esc(last.where)})` : ''}: ${dt(last.startedAt)}–${dt(last.finishedAt).slice(-5)} · страниц ${last.pages}, фото ${last.images}, кандидатов ${last.candidates}, подробно ${last.detailed}, <b>новых копий ${last.found}</b>, перепроверено ${last.rechecked}, удалено ${last.removed}${last.returned ? `, <b>вернулись ${last.returned}</b>` : ''}</p>`;
    if (last.error) info += `<p class="err">Прогон прервался: ${esc(last.error)}</p>`;
    for (const n of last.notes || []) info += `<p class="note">${esc(n)}</p>`;
  } else if (!r.running) info = state.runMode === 'pc' ? '<p>Робот ещё ни разу не запускался. Он работает с вашего компьютера: ярлык «Антивор» на рабочем столе.</p>' : '<p>Робот ещё ни разу не запускался. Он работает каждую ночь, около 3:00 по Москве, или по кнопке.</p>';
  $('#run-info').innerHTML = info;
  $('#run-now').disabled = !!r.running;
  $('#run-now').hidden = state.runMode === 'pc';
  $('#pc-hint').hidden = state.runMode !== 'pc';

  for (const b of document.querySelectorAll('#views button')) b.setAttribute('aria-pressed', String(b.dataset.view === view));
  $('#csv').href = `api/ozon/export.csv?view=${view === 'todo' || view === 'dismissed' ? 'all' : view}`;
  renderList();
  renderSettings();
  renderOriginals();
}

function inView(x) {
  const removed = x.state === 'removed';
  switch (view) {
    case 'todo': return !removed && x.status === 'new';
    case 'complain': return !removed && x.status === 'confirmed';
    case 'hanging': return !removed && x.status === 'complained';
    case 'removed': return removed && x.status !== 'dismissed';
    case 'dismissed': return x.status === 'dismissed';
    default: return x.status !== 'dismissed';
  }
}

function renderList() {
  const items = state.suspects.filter(inView);
  if (!items.length) { $('#list').innerHTML = '<p class="empty-list">Здесь пусто.</p>'; return; }
  $('#list').innerHTML = items.map((x) => {
    const st = Object.entries(state.statuses).map(([k, v]) => `<option value="${k}"${k === x.status ? ' selected' : ''}>${esc(v)}</option>`).join('');
    const days = x.complaintDate && x.state !== 'removed' ? daysSince(x.complaintDate) : null;
    const badge = x.state === 'removed' ? `<span class="tag ok">Удалена ${fmtDate(x.removedAt)}</span>`
      : days !== null ? `<span class="tag${days > 7 ? ' bad' : ''}">Висит ${days} дн. после жалобы</span>` : '';
    const pair = x.pair || {};
    return `<article class="item" data-sku="${esc(x.sku)}">
      <div class="pics">
        <figure>${pic(pair.mine)}<figcaption>Моё (${esc(x.originalSku)})</figcaption></figure>
        <figure>${pic(pair.theirs || x.image)}<figcaption>Копия</figcaption></figure>
      </div>
      <div class="info">
        <div class="ttl"><a href="${esc(x.url)}" target="_blank" rel="noopener">SKU ${esc(x.sku)}</a> ${badge}</div>
        <div class="name">${esc(x.title || '—')}</div>
        <div class="meta">Продавец: ${x.sellerUrl ? `<a href="${esc(x.sellerUrl)}" target="_blank" rel="noopener">${esc(x.seller || '—')}</a>` : esc(x.seller || '—')}</div>
        <div class="meta">Фото: <b>${x.photoPercent} %</b>${x.photoNow !== undefined && x.photoNow !== x.photoPercent ? ` (сейчас ${x.photoNow} %)` : ''} · описание: <b>${x.textPercent} %</b> · найдена ${fmtDate(x.foundAt)} (${esc(x.source)})</div>
        <div class="meta">Проверена ${fmtDate(x.lastCheckAt)}${x.lastCheckError ? ` · <span class="err">ошибка: ${esc(x.lastCheckError)}</span>` : ''}</div>
        <details class="hist"><summary>История</summary><ul>${(x.history || []).map((h) => `<li>${fmtDate(h.at)} — ${esc(h.text)}</li>`).join('')}</ul></details>
      </div>
      <div class="acts">
        <label>Статус<select data-f="status">${st}</select></label>
        <label>Дата жалобы<input type="date" data-f="complaintDate" value="${esc(x.complaintDate)}"></label>
        <label>№ обращения<input data-f="ticket" value="${esc(x.ticket)}" maxlength="80"></label>
        <label>Заметка<input data-f="note" value="${esc(x.note)}" maxlength="500"></label>
        <button class="ghost" data-copy>Скопировать текст жалобы</button>
      </div>
    </article>`;
  }).join('');
}

function renderSettings() {
  const f = $('#settings'); const s = state.settings;
  if (f.dataset.dirty) return;
  for (const k of ['mySkus', 'mySellers', 'queries']) f.elements[k].value = s[k].join('\n');
  for (const k of ['topPages', 'deepPagesPerDay', 'cycleDays', 'minPhoto', 'minText', 'maxPagesPerRun', 'delayMinSec', 'delayMaxSec']) f.elements[k].value = s[k];
  f.elements.similarBlocks.checked = s.similarBlocks;
  f.elements.photoSearch.checked = s.photoSearch;
  const pl = state.plan;
  $('#plan').textContent = `Сегодня робот смотрит страницы ${pl.top.join(', ')}${pl.deep.length ? ` и глубокую порцию ${pl.deep[0]}–${pl.deep.at(-1)} (день ${pl.dayIndex + 1} из ${s.cycleDays})` : ''} по каждому из ${s.queries.length} запросов.`;
  $('#add-orig').innerHTML = s.mySkus.map((k) => `<option>${esc(k)}</option>`).join('');
}

function renderOriginals() {
  const o = state.originals;
  $('#originals').innerHTML = o.length ? o.map((x) => `<a class="orig" href="https://www.ozon.ru/product/${esc(x.sku)}/" target="_blank" rel="noopener">
    ${pic(x.image)}<b>${esc(x.sku)}</b><span>${esc(x.title)}</span><small>${x.photos} фото · ${dt(x.updatedAt)}</small></a>`).join('')
    : '<p class="hint">Появятся после первого прогона робота.</p>';
}

// --- События ---
document.addEventListener('click', async (e) => {
  const tab = e.target.closest('[data-tab]');
  if (tab) {
    for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', String(b === tab));
    $('#ozon').hidden = tab.dataset.tab !== 'ozon';
    $('#wb').hidden = tab.dataset.tab !== 'wb';
    return;
  }
  const v = e.target.closest('[data-view], [data-go]');
  if (v) { view = v.dataset.view || v.dataset.go; render(); return; }
  if (e.target.closest('[data-copy]')) {
    const sku = e.target.closest('.item').dataset.sku;
    const x = state.suspects.find((y) => y.sku === sku);
    try { await navigator.clipboard.writeText(x.complaint); toast('Текст жалобы скопирован'); } catch { prompt('Скопируйте текст жалобы:', x.complaint); }
  }
});

document.addEventListener('change', async (e) => {
  const f = e.target.dataset?.f;
  if (!f) return;
  const sku = e.target.closest('.item').dataset.sku;
  try {
    await api(`ozon/suspects/${sku}`, { method: 'PATCH', body: JSON.stringify({ [f]: e.target.value }) });
    toast('Сохранено');
    await load();
  } catch (err) { toast(err.message); }
});

$('#run-now').addEventListener('click', async () => {
  try { await api('ozon/run', { method: 'POST', body: '{}' }); toast('Робот запущен. Прогон занимает около часа.'); setTimeout(load, 3000); } catch (e) { toast(e.message); }
});
$('#show-log').addEventListener('click', async () => {
  const l = $('#log');
  if (!l.hidden) { l.hidden = true; return; }
  const { text } = await api('ozon/log');
  l.textContent = text || 'Журнал пуст.'; l.hidden = false; l.scrollTop = l.scrollHeight;
});

$('#settings').addEventListener('input', (e) => { e.currentTarget.dataset.dirty = '1'; });
$('#settings').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget; const body = {};
  for (const k of ['mySkus', 'mySellers', 'queries']) body[k] = f.elements[k].value.split('\n');
  for (const k of ['topPages', 'deepPagesPerDay', 'cycleDays', 'minPhoto', 'minText', 'maxPagesPerRun', 'delayMinSec', 'delayMaxSec']) body[k] = Number(f.elements[k].value);
  body.similarBlocks = f.elements.similarBlocks.checked;
  body.photoSearch = f.elements.photoSearch.checked;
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

if (await login()) setInterval(() => { if (state?.run?.running) load().catch(() => {}); }, 20_000);
