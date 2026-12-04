// «Проверка глазами»: робот по очереди открывает карточки Ozon и Wildberries (02.12.2026) в отдельном окне Chrome,
// а сверху на карточке показывает полосу: проверяемый SKU (крупно), чей это оригинал,
// совпадение, мини-фото «моё — копия» и клавиши. Марк решает, копия это или нет.
//
// Клавиши (в окне Chrome с карточкой):
//   Y — да, копия;  N — не копия;  ← — вернуться к предыдущей;  пробел — пауза / дальше;  Esc — закончить.
// Ручной режим: ждёт Y или N на каждой карточке.
// Автоматический: листает сам через заданный интервал; пролистанные считаются копиями.
//   Пробел — пауза: показывается список последних пролистанных с кнопкой «Не копия (ошибочно)».
// Каждое решение сразу сохраняется на сервере (статус «Копия, жалобы нет» или «Не копия»).
import { spawn } from 'node:child_process';
import path from 'node:path';
import { chromium } from 'playwright';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Карточки больше нет на сайте (просьба Марка 02.12.2026: «много раз — „по вашему запросу ничего не найдено“»):
// Wildberries пишет «По Вашему запросу ничего не найдено», Ozon — «Такой страницы не существует».
// Такую карточку не показываем на «копия / не копия»: отмечаем «удалена» и идём дальше.
export const GONE_RE = /По Вашему запросу ничего не найдено|Такой страницы не существует|Страница не найдена|Товар не найден/i;
// Смотрим верх страницы (там заголовок), а не всю: ниже бывают чужие блоки «Хит продаж» с любым текстом.
export function pageState(text, hasTitle) {
  const top = String(text || '').slice(0, 3000);
  if (GONE_RE.test(top)) return 'gone';
  return hasTitle ? 'card' : 'wait';
}

// Полоса поверх карточки Ozon или Wildberries. Выполняется внутри страницы маркетплейса.
function renderOverlay(d) {
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let el = document.getElementById('antivor-ov');
  if (!el) {
    el = document.createElement('div');
    el.id = 'antivor-ov';
    document.documentElement.appendChild(el);
    window.addEventListener('keydown', (e) => {
      if (['KeyY', 'KeyN', 'Space', 'Escape', 'ArrowLeft'].includes(e.code)) {
        e.preventDefault(); e.stopPropagation();
        window.antivorKey?.(e.code);
      }
    }, true);
    el.addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (b) window.antivorKey?.(b.dataset.k); });
  }
  const wrong = !d.gone && !location.pathname.includes(d.id);
  const img = (u, t) => (u ? `<figure style="margin:0;text-align:center"><img src="${esc(u)}" style="height:74px;width:56px;object-fit:cover;border-radius:6px;background:#fff"><figcaption style="font-size:11px;opacity:.8">${t}</figcaption></figure>` : '');
  const btn = (k, t, bg) => `<button data-k="${k}" style="font:600 14px system-ui;border:0;border-radius:8px;padding:8px 12px;cursor:pointer;background:${bg};color:#fff">${t}</button>`;
  const recent = d.paused && d.recent?.length
    ? `<div style="flex-basis:100%;background:#0b2a4a;border-radius:8px;padding:8px 10px;margin-top:4px">
        <b>Пауза.</b> Пролистанные как «копия» — отметьте ошибочные:
        ${d.recent.map((r) => `<span style="display:inline-flex;gap:6px;align-items:center;margin:4px 10px 0 0;padding:4px 8px;border-radius:6px;background:${r.verdict === 'not' ? '#3a1d24' : '#123a2a'}">${/^wb/.test(r.sku) ? `ВБ ${esc(r.sku.slice(2))}` : `SKU ${esc(r.sku)}`} — ${r.verdict === 'not' ? 'не копия' : 'копия'}${r.verdict === 'not' ? '' : ` <button data-k="undo:${esc(r.sku)}" style="font:12px system-ui;border:0;border-radius:6px;padding:3px 8px;cursor:pointer;background:#d6243a;color:#fff">Не копия (ошибочно)</button>`}</span>`).join('')}
      </div>`
    : '';
  el.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647;background:#001a34;color:#fff;font:15px/1.35 system-ui,sans-serif;padding:10px 16px;box-shadow:0 4px 18px rgba(0,0,0,.45);display:flex;gap:14px;align-items:center;flex-wrap:wrap';
  el.innerHTML = `
    <div style="font:700 13px system-ui;opacity:.85">АНТИВОР · проверка ${d.n} из ${d.total}${d.mode === 'auto' ? ` · авто, ${d.interval} с` : ' · ручная'}</div>
    <div style="background:#ffd400;color:#001a34;font:800 26px system-ui;padding:4px 14px;border-radius:10px;letter-spacing:.5px">${d.wb ? `ВБ ${esc(d.id)}` : `SKU ${esc(d.sku)}`}</div>
    ${wrong ? `<div style="background:#d6243a;padding:4px 10px;border-radius:8px;font-weight:700">⚠ ${d.wb ? 'Wildberries' : 'Ozon'} открыл другую карточку — проверьте адрес</div>` : ''}
    <div style="display:flex;gap:6px">${img(d.mine, 'моё')}${img(d.theirs, 'копия')}</div>
    <div style="min-width:220px;max-width:420px">
      <div>${d.known ? `Оригинал: <b>${esc(d.originalSku)}</b> · фото <b>${d.photo} %</b> · текст <b>${d.text} %</b>` : '<b>Этого SKU нет в списке найденных</b>'}</div>
      <div style="opacity:.8;font-size:13px">${esc(d.seller ? `Продавец: ${d.seller}` : '')}${d.status ? ` · сейчас: ${esc(d.status)}` : ''}</div>
    </div>
    <div style="display:flex;gap:8px;margin-left:auto;align-items:center">
      ${btn('KeyY', 'Y — копия', '#12a150')}${btn('KeyN', 'N — не копия', '#d6243a')}
      ${btn('ArrowLeft', '← назад', '#2b4763')}${d.mode === 'auto' ? btn('Space', d.paused ? 'Пробел — дальше' : 'Пробел — пауза', '#005bff') : ''}${btn('Escape', 'Esc — закончить', '#2b4763')}
    </div>
    ${d.gone ? '<div style="flex-basis:100%;background:#2b4763;border-radius:8px;padding:8px 12px;font-weight:700">Этой карточки больше нет на сайте — отмечаю «удалена» и показываю следующую…</div>' : ''}
    ${d.mode === 'auto' && !d.paused ? `<div style="flex-basis:100%;height:4px;background:#ffffff22;border-radius:4px;overflow:hidden"><i style="display:block;height:100%;width:100%;background:#ffd400;transform-origin:left;animation:antivorBar ${d.interval}s linear forwards"></i></div><style>@keyframes antivorBar{from{transform:scaleX(1)}to{transform:scaleX(0)}}</style>` : ''}
    ${recent}`;
  // Сдвигаем страницу вниз, чтобы полоса не закрывала верх карточки.
  if (document.body) document.body.style.paddingTop = `${el.offsetHeight}px`;
}

export class Review {
  // setVerdict(sku, verdict) — сохранить решение на сервере ('copy' | 'not'); log — журнал.
  constructor({ chromePath, profileDir, setVerdict, log = console.log }) {
    Object.assign(this, { chromePath, profileDir, setVerdict, log });
    this.reset();
  }

  reset() {
    this.state = { running: false, paused: false, mode: 'manual', interval: 2, queue: [], i: 0, results: [], error: '', finishedAt: '' };
    this.info = {};
    this.waiter = null;
  }

  status() {
    const s = this.state;
    return {
      running: s.running, paused: s.paused, mode: s.mode, interval: s.interval, total: s.queue.length,
      n: Math.min(s.i + 1, s.queue.length), current: s.queue[s.i] || '', error: s.error, finishedAt: s.finishedAt,
      copies: s.results.filter((r) => r.verdict === 'copy').length,
      gone: s.results.filter((r) => r.verdict === 'gone').length,
      notCopies: s.results.filter((r) => r.verdict === 'not').length,
      results: s.results.slice(-200),
    };
  }

  // Своё окно Chrome для проверки (отдельный профиль), подключение к нему.
  async ensureBrowser() {
    if (this.page && !this.page.isClosed()) return;
    if (!this.chromePath) throw new Error('Не найден Chrome — переустановите приложение');
    const port = 9900 + Math.floor(Math.random() * 90);
    this.proc = spawn(this.chromePath, [`--user-data-dir=${this.profileDir}`, `--remote-debugging-port=${port}`, '--no-first-run', '--no-default-browser-check', '--lang=ru-RU',
      ...(process.env.CHROME_EXTRA_ARGS ? process.env.CHROME_EXTRA_ARGS.split(' ') : []), 'about:blank'], { stdio: 'ignore' });
    for (let i = 0; i < 40 && !this.browser; i++) {
      await sleep(500);
      try { this.browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 5000 }); } catch { /* ещё запускается */ }
    }
    if (!this.browser) throw new Error('Не удалось открыть окно Chrome для проверки');
    const ctx = this.browser.contexts()[0];
    this.page = ctx.pages()[0] || await ctx.newPage();
    await this.page.exposeBinding('antivorKey', (_src, key) => this.onKey(String(key)));
    this.page.on('close', () => { if (this.state.running) this.stop('окно проверки закрыто'); });
    this.browser.on('disconnected', () => { this.browser = null; this.page = null; if (this.state.running) this.stop('окно проверки закрыто'); });
  }

  async start({ skus, mode = 'manual', interval = 2, info = {} }) {
    if (this.state.running) throw new Error('Проверка уже идёт');
    const queue = [...new Set((skus || []).map((x) => String(x).trim()).filter((x) => /^(?:wb)?\d{5,12}$/.test(x)))];
    if (!queue.length) throw new Error('Нет SKU для проверки (только цифры, по одному в строке; артикул ВБ — с приставкой wb)');
    this.reset();
    Object.assign(this.state, { running: true, mode: mode === 'auto' ? 'auto' : 'manual', interval: Math.min(30, Math.max(0.5, Number(interval) || 2)), queue });
    this.info = info;
    await this.ensureBrowser();
    this.page.bringToFront().catch(() => {});
    this.loop().catch((e) => { this.state.error = e.message; this.log(`Проверка: ${e.message}`); this.finish(); });
  }

  data() {
    const s = this.state; const sku = s.queue[s.i]; const x = this.info[sku] || {};
    const done = new Map(s.results.map((r) => [r.sku, r.verdict]));
    return {
      sku, wb: /^wb/.test(sku), id: sku.replace(/^wb/, ''), n: s.i + 1, total: s.queue.length, mode: s.mode, interval: s.interval, paused: s.paused,
      known: Boolean(this.info[sku]), originalSku: x.originalSku, photo: x.photoPercent ?? 0, text: x.textPercent ?? 0,
      seller: x.seller, mine: x.pair?.mine, theirs: x.pair?.theirs || x.image, status: done.has(sku) ? (done.get(sku) === 'copy' ? 'отмечена: копия' : 'отмечена: не копия') : x.statusText,
      recent: s.results.slice(-8).reverse().filter((r) => r.verdict !== 'gone'), gone: this.goneNow,
    };
  }

  async overlay() {
    try { await this.page.evaluate(renderOverlay, this.data()); } catch { /* страница ещё грузится */ }
  }

  async show() {
    const sku = this.state.queue[this.state.i];
    // Wildberries: карточка открывается прямо по артикулу.
    if (/^wb/.test(sku)) {
      const nm = sku.slice(2);
      await this.page.goto(this.info[sku]?.url || `https://www.wildberries.ru/catalog/${nm}/detail.aspx`, { waitUntil: 'domcontentloaded', timeout: 45_000 }).catch(() => {});
      return this.afterOpen();
    }
    // Настоящая ссылка на карточку, если известна; короткую /product/SKU/ Ozon перекидывает в поиск —
    // тогда находим карточку в выдаче и открываем её.
    const known = this.info[sku]?.url;
    const start = known && !known.endsWith(`/product/${sku}/`) ? known : `https://www.ozon.ru/product/${sku}/`;
    await this.page.goto(start, { waitUntil: 'domcontentloaded', timeout: 45_000 }).catch(() => {});
    const onCard = () => /\/product\//.test(new URL(this.page.url()).pathname) && this.page.url().includes(sku);
    if (!onCard()) {
      await sleep(1500);
      const href = await this.page.evaluate((s) => [...document.querySelectorAll('a[href*="/product/"]')].map((a) => a.getAttribute('href'))
        .find((h) => new RegExp(`[-/]${s}/?(\\?|$)`).test(h.split('?')[0] + (h.includes('?') ? '?' : ''))), sku).catch(() => null);
      if (href) await this.page.goto(new URL(href, 'https://www.ozon.ru').href, { waitUntil: 'domcontentloaded', timeout: 45_000 }).catch(() => {});
    }
    return this.afterOpen();
  }

  // Полоса с вопросом — сразу, как открылась страница (02.12.2026: раньше робот ждал до ~8 с заголовок карточки,
  // и Марк по 5 с ждал вопроса). Есть ли карточка на сайте, робот смотрит параллельно: увидел «ничего не найдено» —
  // сам пропускает её (ответ 'gone'), даже если вопрос уже на экране.
  afterOpen() {
    this.goneNow = false;
    const id = (this.showId = (this.showId || 0) + 1);
    this.overlay().catch(() => {});
    setTimeout(() => { if (this.showId === id && !this.goneNow) this.overlay().catch(() => {}); }, 1500); // сайт дорисовывает страницу
    this.stateP = (async () => {
      let st = 'wait';
      for (let i = 0; i < 16 && st === 'wait' && this.showId === id; i++) {
        const r = await this.page.evaluate(() => ({ text: document.body?.innerText || '', title: Boolean(document.querySelector('h1')) })).catch(() => null);
        if (r) st = pageState(r.text, r.title);
        if (st === 'wait') await sleep(500);
      }
      if (st === 'gone' && this.showId === id) {
        this.goneNow = true;
        await this.overlay().catch(() => {});
        this.answer('gone');
      }
      return st;
    })();
    return false;
  }

  // Ждём клавишу (ручной режим) или интервал (авто). Возвращает 'copy' | 'not' | 'back' | 'stop' | 'auto' | 'gone'.
  // В автоматическом режиме отсчёт начинается, когда понятно, что карточка есть (чтобы удалённую не отметить «копией»).
  wait() {
    return new Promise((resolve) => {
      if (this.goneNow) { resolve('gone'); return; }
      this.waiter = resolve;
      if (this.state.mode === 'auto' && !this.state.paused) {
        Promise.resolve(this.stateP).then(() => {
          if (this.waiter !== resolve) return;
          this.timer = setTimeout(() => { if (this.waiter === resolve) { this.waiter = null; resolve('auto'); } }, this.state.interval * 1000);
        });
      }
    });
  }

  answer(v) {
    clearTimeout(this.timer);
    const w = this.waiter; this.waiter = null;
    w?.(v);
  }

  async onKey(k) {
    const s = this.state;
    if (!s.running) return;
    if (k.startsWith('undo:')) { await this.record(k.slice(5), 'not', true); await this.overlay(); return; }
    if (k === 'KeyY') return this.answer('copy');
    if (k === 'KeyN') return this.answer('not');
    if (k === 'ArrowLeft') return this.answer('back');
    if (k === 'Escape') return this.answer('stop');
    if (k === 'Space' && s.mode === 'auto') {
      s.paused = !s.paused;
      clearTimeout(this.timer);
      if (!s.paused) return this.answer('resume');
      await this.overlay();
    }
  }

  async record(sku, verdict, fix = false) {
    const r = { sku, verdict, at: new Date().toISOString(), fix };
    this.state.results = this.state.results.filter((x) => x.sku !== sku).concat(r);
    if (this.info[sku]) {
      try { await this.setVerdict(sku, verdict); } catch (e) { r.error = e.message; this.log(`Не сохранилось решение по ${sku}: ${e.message}`); }
    } else r.note = 'нет в списке найденных';
  }

  async loop() {
    const s = this.state;
    let dir = 1; // куда идём: вперёд или назад (← пропускает удалённые и назад)
    while (s.running && s.i < s.queue.length) {
      await this.show();
      const v = await this.wait();
      if (v === 'gone') {
        // Карточки нет: «удалена», без вопроса. Решения Марка по ней не нужны.
        if (!s.results.some((r) => r.sku === s.queue[s.i] && r.verdict === 'gone')) await this.record(s.queue[s.i], 'gone');
        await sleep(1200);
        if (dir < 0 && s.i > 0) s.i--; else { dir = 1; s.i++; }
        continue;
      }
      dir = v === 'back' ? -1 : 1;
      if (!s.running || v === 'stop') break;
      if (v === 'resume') continue; // после паузы — та же карточка ещё раз
      if (v === 'back') { s.i = Math.max(0, s.i - 1); continue; }
      await this.record(s.queue[s.i], v === 'not' ? 'not' : 'copy');
      s.i++;
    }
    this.finish();
  }

  finish() {
    const s = this.state;
    if (!s.running) return;
    this.showId = (this.showId || 0) + 1; // проверка «есть ли карточка» для последней страницы больше не нужна
    s.running = false; s.paused = false;
    s.finishedAt = new Date().toISOString();
    this.page?.evaluate(() => document.getElementById('antivor-ov')?.remove()).catch(() => {});
    // После проверки (04.12.2026): приложение само готовит документы для жалоб на продавцов ВБ.
    try { this.onFinish?.(s); } catch { /* не мешаем проверке */ }
  }

  stop(reason = '') {
    if (reason) this.state.error = reason;
    this.answer('stop');
    this.finish();
  }
}
