// Работа с сайтом Ozon через настоящий браузер (Playwright + Chromium).
// У Ozon нет открытого API для покупателей, а сайт закрыт антиботом. Поэтому:
//  1) открываем главную страницу, как обычный покупатель, — браузер проходит проверку;
//  2) дальше берём данные JSON-ом из того же окна (тот же адрес, которым пользуется сам сайт);
//  3) между страницами — случайная пауза; при блокировке — долгая пауза, повтор один раз, потом стоп.
// Капчу робот не решает: это прямой путь к постоянной блокировке.
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { looksBlocked, nextPage, extractProducts, fullImage, isProductPage } from './parse.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.random() * (b - a);

export class BlockedError extends Error {}

// Уменьшить картинку до серых квадратиков для отпечатков (это делает сам браузер:
// он умеет jpg/png/webp, библиотеки не нужны).
export function pagePixels(page, bytes) {
  return page.evaluate(async (b64) => {
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bin]));
      const gray = (w, h, crop) => {
        const c = new OffscreenCanvas(w, h);
        const x = c.getContext('2d', { willReadFrequently: true });
        x.fillStyle = '#fff'; x.fillRect(0, 0, w, h);
        const sx = bmp.width * crop; const sy = bmp.height * crop;
        x.drawImage(bmp, sx, sy, bmp.width - 2 * sx, bmp.height - 2 * sy, 0, 0, w, h);
        const d = x.getImageData(0, 0, w, h).data;
        const out = new Array(w * h);
        for (let i = 0; i < w * h; i++) out[i] = Math.round(0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]);
        return out;
      };
      // Средние цвета сетки 4×4 (по 3 числа на клетку) — чтобы не путать товары разного цвета.
      const rgb4 = (() => {
        const c = new OffscreenCanvas(32, 32);
        const x = c.getContext('2d', { willReadFrequently: true });
        x.fillStyle = '#fff'; x.fillRect(0, 0, 32, 32);
        x.drawImage(bmp, 0, 0, 32, 32);
        const d = x.getImageData(0, 0, 32, 32).data;
        const out = new Array(48).fill(0);
        for (let y = 0; y < 32; y++) for (let xx = 0; xx < 32; xx++) {
          const cell = (Math.floor(y / 8) * 4 + Math.floor(xx / 8)) * 3; const i = (y * 32 + xx) * 4;
          out[cell] += d[i] / 64; out[cell + 1] += d[i + 1] / 64; out[cell + 2] += d[i + 2] / 64;
        }
        return out.map(Math.round);
      })();
      return { g32: gray(32, 32, 0), g32m: gray(32, 32, 0.05), g32c: gray(32, 32, 0.1), g9: gray(9, 8, 0), rgb4, w: bmp.width, h: bmp.height };
    }, Buffer.from(bytes).toString('base64'));
}

export class OzonClient {
  // interactive — видимое окно Chrome на компьютере Марка: при проверке «я не робот»
  // робот ждёт, пока человек пройдёт её сам. userDataDir — свой профиль браузера
  // (Ozon запоминает пройденную проверку). chromePath — путь к Chrome/Edge.
  constructor({ delayMinSec = 8, delayMaxSec = 15, maxPages = 260, blockPauseMin = 40, proxy = '', log = console.log, debugDir = '',
    chromePath = '', interactive = false, userDataDir = '', humanWaitMin = 15, onWait = null, onHuman = null } = {}) {
    Object.assign(this, { delayMinSec, delayMaxSec, maxPages, blockPauseMin, proxy, log, debugDir, chromePath, interactive, userDataDir, humanWaitMin, onWait, onHuman });
    this.pages = 0;
    this.images = 0;
    this.lastAt = 0;
    this.blockedOnce = false;
    this.humanAsks = 0;
  }

  async start() {
    const args = ['--disable-blink-features=AutomationControlled'];
    const opts = { locale: 'ru-RU', timezoneId: 'Europe/Moscow', extraHTTPHeaders: { 'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.5' } };
    let proxy;
    if (this.proxy) {
      const u = new URL(this.proxy);
      proxy = { server: `${u.protocol}//${u.host}`, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
    }
    if (this.interactive && this.chromePath) {
      // Компьютер Марка: запускаем обычный Chrome сами — как с ярлыка, без «роботных» флагов
      // (--enable-automation, --no-sandbox и т. п.: по ним Ozon узнаёт робота и не пускает),
      // со своим профилем, и только потом подключаемся к нему.
      await this.launchRealChrome();
    } else if (this.interactive) {
      // Запасной путь, если путь к Chrome неизвестен.
      this.context = await chromium.launchPersistentContext(this.userDataDir, {
        headless: false, executablePath: undefined, args, proxy, viewport: null, ...opts,
        ignoreDefaultArgs: ['--enable-automation', '--no-sandbox'], chromiumSandbox: true,
      });
      this.browser = null;
      this.page = this.context.pages()[0] || await this.context.newPage();
    } else {
      // На сервере — без окна.
      this.browser = await chromium.launch({ headless: true, executablePath: this.chromePath || undefined, args: [...args, '--no-sandbox'], proxy });
      // Обычная строка браузера с той же версией, что у настоящего Chrome (без «HeadlessChrome»).
      const major = String(this.browser.version()).split('.')[0] || '142';
      this.context = await this.browser.newContext({
        ...opts,
        viewport: { width: 1366, height: 860 },
        userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`,
      });
      this.page = await this.context.newPage();
    }
    if (!this.interactive) await this.context.addInitScript(() => { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); });
    // Для разбора неудач: какие запросы не прошли и куда перенаправляли.
    this.netLog = [];
    this.page.on('requestfailed', (r) => this.netLog.push(`не прошёл: ${r.url().slice(0, 120)} — ${r.failure()?.errorText}`));
    this.page.on('response', (r) => { if (r.status() >= 300 && r.status() < 400) this.netLog.push(`перенаправление ${r.status()}: ${r.url().slice(0, 100)} → ${(r.headers().location || '').slice(0, 120)}`); });
    // Отдельная вкладка — только чтобы браузер уменьшал картинки для сравнения.
    this.imgPage = await this.context.newPage();
    await this.page.bringToFront().catch(() => {});
    await this.warmUp();
  }

  async hasProducts() {
    return (await this.page.locator('a[href*="/product/"]').count().catch(() => 0)) > 0;
  }

  async warmUp() {
    await this.page.goto('https://www.ozon.ru/', { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch((e) => this.log(`  главная не открылась: ${e.message.split('\n')[0]}`));
    // Проверка антибота обычно проходит сама за несколько секунд. Ждём, пока на странице
    // появятся ссылки на товары.
    for (let i = 0; i < (this.interactive ? 4 : 8); i++) {
      await sleep(rnd(4000, 6000));
      if (await this.hasProducts()) return;
    }
    if (this.interactive && await this.askHuman()) return;
    await this.saveDebug('home');
    throw new BlockedError(`Ozon не пустил на главную страницу (заголовок: «${(await this.page.title().catch(() => '')).slice(0, 80)}»)`);
  }

  // Видимое окно: просим человека пройти проверку и ждём, пока на странице появятся товары.
  async askHuman() {
    this.humanAsks++;
    if (this.humanAsks > 5) return false;
    this.log(`Ozon просит проверку «я не робот». Пройдите её в окне Chrome — робот ждёт до ${this.humanWaitMin} минут.`);
    await this.page.bringToFront().catch(() => {});
    await this.onHuman?.();
    await this.onWait?.('Ждёт: пройдите проверку Ozon в окне Chrome');
    const until = Date.now() + this.humanWaitMin * 60_000;
    let reminded = Date.now();
    while (Date.now() < until) {
      await sleep(3000);
      if (await this.hasProducts()) { this.log('Проверка пройдена — продолжаю.'); await sleep(rnd(3000, 5000)); this.lastAt = Date.now(); return true; }
      // Проверку прошли, но Ozon оставил не главную страницу — откроем главную сами.
      if (!/ozon\.ru\/?$/.test(this.page.url()) && Date.now() - reminded > 60_000) {
        reminded = Date.now();
        await this.onHuman?.();
      }
    }
    this.log('Проверку никто не прошёл — прогон остановлен.');
    return false;
  }

  // Записать в журнал, что видел браузер, и сохранить снимок экрана и страницу в data/ozon/debug/.
  async saveDebug(name) {
    try {
      this.log(`  адрес страницы: ${this.page.url().slice(0, 200)}`);
      for (const l of this.netLog.slice(-12)) this.log(`  ${l}`);
      const text = (await this.page.evaluate(() => document.body?.innerText || '').catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
      this.log(`  текст на странице: ${text || '(пусто)'}`);
      if (this.debugDir) {
        await mkdir(this.debugDir, { recursive: true });
        await this.page.screenshot({ path: path.join(this.debugDir, `${name}.png`) }).catch(() => {});
        await writeFile(path.join(this.debugDir, `${name}.html`), await this.page.content().catch(() => '')).catch(() => {});
        this.log(`  снимок экрана: ${path.join(this.debugDir, `${name}.png`)}`);
      }
    } catch (e) { this.log(`  (не удалось сохранить подробности: ${e.message})`); }
  }

  // Обычный Chrome с отдельным профилем робота и «служебным входом» для подключения.
  async launchRealChrome() {
    const port = 9300 + Math.floor(Math.random() * 600);
    this.chromeProc = spawn(this.chromePath, [
      `--user-data-dir=${this.userDataDir}`,
      `--remote-debugging-port=${port}`,
      '--no-first-run', '--no-default-browser-check', '--lang=ru-RU',
      ...(this.proxy ? [`--proxy-server=${new URL(this.proxy).host}`] : []),
      // Только для проверки программы на сервере разработчика (там Chrome запускается от root).
      ...(process.env.CHROME_EXTRA_ARGS ? process.env.CHROME_EXTRA_ARGS.split(' ') : []),
      'about:blank',
    ], { stdio: 'ignore' });
    this.chromeProc.on('error', (e) => this.log(`Chrome не запустился: ${e.message}`));
    let lastErr;
    for (let i = 0; i < 40; i++) {
      await sleep(500);
      try { this.browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 5000 }); break; } catch (e) { lastErr = e; }
    }
    if (!this.browser) throw new Error(`Не удалось подключиться к Chrome: ${lastErr?.message?.split('\n')[0]}`);
    this.ownChrome = true;
    this.context = this.browser.contexts()[0];
    this.page = this.context.pages()[0] || await this.context.newPage();
  }

  async close() {
    if (this.ownChrome) {
      // Закрываем своё окно Chrome целиком.
      await this.browser?.close().catch(() => {});
      const pid = this.chromeProc?.pid;
      if (pid) {
        if (process.platform === 'win32') spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
        else try { process.kill(pid); } catch { /* уже закрыт */ }
      }
      return;
    }
    if (this.browser) await this.browser.close().catch(() => {});
    else await this.context?.close().catch(() => {});
  }

  async pace() {
    const wait = this.lastAt + rnd(this.delayMinSec, this.delayMaxSec) * 1000 - Date.now();
    if (wait > 0) await sleep(wait);
    this.lastAt = Date.now();
  }

  // JSON страницы Ozon по её адресу на сайте (например /search/?text=…&page=2).
  async pageJson(sitePath, isRetry = false) {
    if (this.pages >= this.maxPages) throw new Error(`Достигнут предел ${this.maxPages} страниц за прогон`);
    await this.pace();
    this.pages++;
    const api = `/api/entrypoint-api.bx/page/json/v2?url=${encodeURIComponent(sitePath)}`;
    const r = await this.page.evaluate(async (u) => {
      try {
        const res = await fetch(u, { credentials: 'include', headers: { accept: 'application/json' } });
        return { status: res.status, text: await res.text() };
      } catch (e) { return { status: 0, text: String(e) }; }
    }, api);
    if (looksBlocked(r.status, r.text)) { if (isRetry) throw new BlockedError('Ozon ограничил доступ сразу после повтора — прогон остановлен'); return this.onBlocked(sitePath); }
    if (r.status === 404) return { notFound: true };
    if (r.status !== 200) throw new Error(`Ozon ответил ${r.status} на ${sitePath}`);
    try { return JSON.parse(r.text); } catch { if (isRetry) throw new BlockedError('Ozon вместо данных отдал страницу проверки'); return this.onBlocked(sitePath); }
  }

  async onBlocked(sitePath) {
    if (this.interactive) {
      // На компьютере: открыть главную, при необходимости попросить человека, повторить.
      this.log('Ozon ограничил доступ — открываю главную страницу.');
      await this.page.goto('https://www.ozon.ru/', { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
      await sleep(rnd(4000, 6000));
      if (!(await this.hasProducts()) && !(await this.askHuman())) throw new BlockedError('Ozon ограничил доступ, проверка не пройдена — прогон остановлен');
      this.lastAt = Date.now();
      return this.pageJson(sitePath, true);
    }
    if (this.blockedOnce) throw new BlockedError('Ozon снова ограничил доступ — прогон остановлен до следующего раза');
    this.blockedOnce = true;
    const min = Math.round(rnd(this.blockPauseMin * 0.75, this.blockPauseMin * 1.5));
    this.log(`Ozon ограничил доступ. Пауза ${min} мин и одна повторная попытка.`);
    await this.onWait?.(`Пауза ${min} мин после блокировки Ozon`);
    await sleep(min * 60_000);
    await this.warmUp();
    this.lastAt = Date.now();
    return this.pageJson(sitePath, true);
  }

  // Страница целиком, вместе с продолжениями (не больше extra штук).
  async pageWithNext(sitePath, extra = 2) {
    const first = await this.pageJson(sitePath);
    const pages = [first];
    let next = nextPage(first);
    for (let i = 0; i < extra && next; i++) {
      const j = await this.pageJson(next);
      pages.push(j);
      next = nextPage(j);
    }
    return pages;
  }

  // Страницы карточки товара по SKU. Короткую ссылку /product/SKU/ Ozon перекидывает в поиск,
  // поэтому, если пришла выдача, находим в ней настоящую ссылку на карточку и открываем её.
  // Ответ: { pages, path } (path — настоящий адрес карточки или '' если товара нет).
  async productPages(sku, extra = 0, knownPath = '') {
    sku = String(sku);
    // Настоящий адрес уже известен (из выдачи или магазина) — сразу по нему.
    if (knownPath && knownPath.includes(sku)) {
      const pages = await this.pageWithNext(knownPath, extra);
      if (isProductPage(pages[0])) return { pages, path: knownPath };
    }
    const first = await this.pageJson(`/product/${sku}/`);
    if (first.notFound) return { pages: [first], path: '' };
    if (isProductPage(first)) {
      const pages = [first];
      let next = nextPage(first);
      for (let i = 0; i < extra && next; i++) { const j = await this.pageJson(next); pages.push(j); next = nextPage(j); }
      return { pages, path: `/product/${sku}/` };
    }
    let hit = extractProducts(first).find((p) => p.sku === sku && p.path);
    if (!hit) {
      const j = await this.pageJson(`/search/?text=${sku}`);
      hit = j.notFound ? null : extractProducts(j).find((p) => p.sku === sku && p.path);
    }
    if (!hit) return { pages: [{ notFound: true }], path: '' };
    const pages = await this.pageWithNext(hit.path, extra);
    return { pages, path: hit.path };
  }

  // Рекомендации Ozon в карточке своего товара (идея Марка 01.12.2026): «Похожие», «Аналоги»,
  // лента внизу страницы. Ozon подгружает их отдельными частями страницы (layout_container), а не
  // через nextPage — поэтому раньше «Похожие» почти ничего не давали. Ответ: [{ sku, title, images, path }].
  // Фото отсюда — только кандидаты для сверки, в отпечатки своей карточки они не попадают.
  async recommendations(sku, parts = 4) {
    const plan = [['pdpPage2column', 2], ['pdp-web-second-analogs-shelf', 3], ['BottomShelfs', 3], ['BottomShelfs', 4], ['BottomShelfs', 5], ['BottomShelfs', 6]].slice(0, parts);
    const out = new Map();
    for (const [c, i] of plan) {
      const j = await this.pageJson(`/product/${sku}/?layout_container=${c}&layout_page_index=${i}`);
      if (j.notFound) continue;
      let fresh = 0;
      for (const x of extractProducts(j)) if (x.sku !== String(sku) && !out.has(x.sku)) { out.set(x.sku, x); fresh++; }
      if (c === 'BottomShelfs' && !fresh) break; // лента кончилась
    }
    return [...out.values()];
  }

  // Скачать картинку (с CDN Ozon) — не быстрее ~3 штук в секунду.
  async imageBytes(url) {
    await sleep(rnd(250, 450));
    this.images++;
    const res = await this.context.request.get(url, { headers: { referer: 'https://www.ozon.ru/' }, timeout: 30_000 });
    if (!res.ok()) throw new Error(`картинка ${res.status()}`);
    return res.body();
  }

  async imagePixels(bytes) { return pagePixels(this.imgPage, bytes); }

  // Картинка → квадрат size×size в цвете (RGB, по 3 байта на точку) — вход нейросети SSCD.
  async imageRgb(bytes, size = 288) {
    const b64 = await this.imgPage.evaluate(async ([src, n]) => {
      const bin = Uint8Array.from(atob(src), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bin]));
      const c = new OffscreenCanvas(n, n);
      const x = c.getContext('2d', { willReadFrequently: true });
      x.fillStyle = '#fff'; x.fillRect(0, 0, n, n);
      x.drawImage(bmp, 0, 0, n, n);
      const d = x.getImageData(0, 0, n, n).data;
      const out = new Uint8Array(n * n * 3);
      for (let i = 0; i < n * n; i++) { out[i * 3] = d[i * 4]; out[i * 3 + 1] = d[i * 4 + 1]; out[i * 3 + 2] = d[i * 4 + 2]; }
      let s = ''; for (let i = 0; i < out.length; i += 0x8000) s += String.fromCharCode(...out.subarray(i, i + 0x8000));
      return btoa(s);
    }, [Buffer.from(bytes).toString('base64'), size]);
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }

  // Перевести любую картинку (webp/png/jpg с CDN Ozon) в обычный JPEG — его поиск по фото примет точно.
  async toJpeg(bytes) {
    const b64 = await this.imgPage.evaluate(async (src) => {
      const bin = Uint8Array.from(atob(src), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bin]));
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(bmp, 0, 0);
      const out = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.92 })).arrayBuffer());
      let s = ''; for (let i = 0; i < out.length; i += 0x8000) s += String.fromCharCode(...out.subarray(i, i + 0x8000));
      return btoa(s);
    }, Buffer.from(bytes).toString('base64'));
    return Buffer.from(b64, 'base64');
  }

  // Уменьшенная копия картинки в JPEG (длинная сторона не больше max точек) — для ИИ-проверки:
  // маленькая картинка = мало токенов.
  async thumbJpeg(bytes, max = 384) {
    const b64 = await this.imgPage.evaluate(async ({ src, max }) => {
      const bin = Uint8Array.from(atob(src), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bin]));
      const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
      const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)));
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      x.imageSmoothingQuality = 'high'; x.drawImage(bmp, 0, 0, c.width, c.height);
      const out = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.85 })).arrayBuffer());
      let s = ''; for (let i = 0; i < out.length; i += 0x8000) s += String.fromCharCode(...out.subarray(i, i + 0x8000));
      return btoa(s);
    }, { src: Buffer.from(bytes).toString('base64'), max });
    return b64;
  }

  // Товары со страницы прямо из её содержимого (если данных JSON нет): ссылки /product/… и картинки рядом.
  async productsFromDom() {
    const raw = await this.page.evaluate(() => [...document.querySelectorAll('a[href*="/product/"]')].map((a) => {
      const box = a.closest('[class*="tile"], [data-index], article, li') || a.parentElement;
      const img = a.querySelector('img') || box?.querySelector('img');
      return { href: a.getAttribute('href') || '', img: img?.currentSrc || img?.src || '', title: (a.innerText || '').trim().slice(0, 200) };
    })).catch(() => []);
    const seen = new Map();
    for (const r of raw) {
      const m = r.href.match(/\/product\/(?:[^/?#"]*?-)?(\d{5,12})\/?/);
      if (!m) continue;
      const p = seen.get(m[1]) || { sku: m[1], title: '', images: [], widget: 'dom' };
      if (r.title.length > p.title.length) p.title = r.title;
      if (r.img && /ozone\.ru/.test(r.img) && !p.images.length) p.images.push(fullImage(r.img));
      seen.set(m[1], p);
    }
    return [...seen.values()];
  }

  // «Поиск по фото» Ozon: загрузить картинку и забрать выдачу похожих товаров.
  // Как у Ozon (проверено по журналу Марка 28.11.2026): в строке поиска справа — значок камеры
  // без подписи; по нажатию открывается окошко «Перетащите или загрузите фото» с полем
  // «Вставьте изображение или URL-ссылку». Робот нажимает на значок (по его месту в строке поиска)
  // и вставляет в поле адрес фото своей карточки; запасной путь — «загрузите фото» (выбор файла).
  // Ответ: [{ sku, title, images, path }] или null, если не получилось (тогда в журнал — что
  // робот видел, и снимок экрана).
  // opts.onPage(items, n) — вызывается на каждой странице выдачи, отвечает true, если на странице
  // есть что-то похожее; opts.stopAfter — после стольких страниц подряд без похожего листать хватит.
  async photoSearch(bytes, imageUrl = '', resultPages = 1, opts = {}) {
    // Главный путь (01.12.2026): тот же запрос, что делает сам сайт, без нажатий в окне —
    // фото отправляется в /api/composer-api.bx/_action/searchByImageUpload (поле file), Ozon отвечает
    // imageId, выдача — /search/?image_id=ID (по ~8 товаров на страницу, листаем, пока есть новые).
    // Проверено в браузере: по обложке «Смола шу пуэра» первые 4 страницы — почти одни копии.
    try {
      const viaApi = await this.photoSearchApi(bytes, resultPages, opts);
      if (viaApi) return viaApi;
    } catch (e) { if (e instanceof BlockedError) throw e; this.log(`  поиск по фото через запрос не сработал (${e.message}) — пробую через окошко`); }
    return this.photoSearchUi(bytes, imageUrl, resultPages);
  }

  async photoSearchApi(bytes, resultPages, opts = {}) {
    await this.pace();
    this.pages++;
    const b64 = Buffer.from(await this.toJpeg(bytes).catch(() => Buffer.from(bytes))).toString('base64');
    const r = await this.page.evaluate(async (data) => {
      try {
        const bin = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const fd = new FormData();
        fd.append('file', new Blob([bin], { type: 'image/jpeg' }), 'photo.jpg');
        const res = await fetch('/api/composer-api.bx/_action/searchByImageUpload', { method: 'POST', credentials: 'include', body: fd });
        return { status: res.status, text: await res.text() };
      } catch (e) { return { status: 0, text: String(e) }; }
    }, b64);
    if (looksBlocked(r.status, r.text) && r.status !== 0) throw new BlockedError('Ozon ограничил доступ во время поиска по фото');
    let id = '';
    try { id = JSON.parse(r.text).imageId || ''; } catch { /* не JSON */ }
    if (!id) { this.log(`  поиск по фото: Ozon не принял фото (${r.status}: ${String(r.text).slice(0, 120)})`); return null; }
    return this.imageFeed(id, resultPages, opts);
  }

  // Выдача поиска по фото по номеру картинки (image_id — из загрузки фото или из ссылки Марка).
  // Выдача «как на сайте» (01.12.2026): /search-by-image?image_id=… — по 12 товаров на страницу и
  // глубокая лента (у Марка по обложке 40 страниц, копии встречаются до 33-й). Старый адрес
  // /search/?image_id=… даёт по 8 — запасной.
  async imageFeed(id, resultPages, opts = {}) {
    const products = [];
    const seen = new Set();
    let base = `/search-by-image?image_id=${id}`;
    let dull = 0;
    for (let n = 1; n <= resultPages; n++) {
      let j = await this.pageJson(`${base}${n > 1 ? `&page=${n}` : ''}`);
      if (n === 1 && (j.notFound || !extractProducts(j).length)) { base = `/search/?image_id=${id}`; j = await this.pageJson(base); }
      const more = j.notFound ? [] : extractProducts(j).filter((x) => !seen.has(x.sku));
      more.forEach((x) => { seen.add(x.sku); x.rank = products.length + 1; x.page = n; products.push(x); });
      if (!more.length) break;
      if (opts.onPage) {
        const hit = await opts.onPage(more, n);
        dull = hit ? 0 : dull + 1;
        if (opts.stopAfter && dull >= opts.stopAfter) { this.log(`  поиск по фото: ${dull} страниц подряд без похожих — дальше не листаю (страница ${n})`); break; }
      }
    }
    this.log(`  поиск по фото: товаров ${products.length}`);
    return products;
  }

  async photoSearchUi(bytes, imageUrl = '', resultPages = 1) {
    await this.pace();
    this.pages++;
    const page = this.page;
    await page.goto('https://www.ozon.ru/', { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
    await sleep(rnd(2500, 4000));
    if (!(await this.hasProducts()) && this.interactive && !(await this.askHuman())) throw new BlockedError('Ozon не пустил на главную для поиска по фото');
    const before = page.url();
    const seenLabels = [];

    // Окошко поиска по фото открыто?
    // У поля нет подсказки внутри: надпись «Вставьте изображение или URL-ссылку» стоит рядом (01.12.2026).
    const urlField = () => page.locator('input[placeholder*="URL" i], input[placeholder*="изображени" i], textarea[placeholder*="URL" i], input[type="text"]:not([name="text"])').first();
    const popupOpen = async () => (await urlField().isVisible().catch(() => false)) || (await page.getByText(/загрузите фото|перетащите/i).first().isVisible().catch(() => false));

    // 1) Найти значок камеры: маленький элемент в правой части строки поиска, левее синей кнопки «Найти».
    const search = page.locator('input[placeholder*="Искать" i], input[name="text"], input[type="search"]').first();
    let opened = false;
    if (await search.isVisible().catch(() => false)) {
      const spots = await search.evaluate((inp) => {
        const ir = inp.getBoundingClientRect();
        let box = inp;
        for (let i = 0; i < 6 && box.parentElement; i++) {
          box = box.parentElement;
          if (box.getBoundingClientRect().width > ir.width + 40) break;
        }
        const br = box.getBoundingClientRect();
        const submit = box.querySelector('button[type="submit"]');
        const sr = submit?.getBoundingClientRect();
        const out = [];
        for (const e of box.querySelectorAll('button, [role="button"], svg, img, span, div, label')) {
          const r = e.getBoundingClientRect();
          if (r.width < 10 || r.width > 56 || r.height < 10 || r.height > 56) continue;
          if (r.left < ir.left + ir.width * 0.5) continue;
          if (sr && r.left >= sr.left - 2) continue;          // это кнопка «Найти»
          if (r.top < br.top - 4 || r.bottom > br.bottom + 4) continue;
          out.push({ x: r.left + r.width / 2, y: r.top + r.height / 2, tag: e.tagName.toLowerCase(), cls: String(e.className?.baseVal ?? e.className ?? '').slice(0, 40) });
        }
        out.sort((a, b) => b.x - a.x);
        // Запасные точки: правый край самого поля ввода (значок часто нарисован внутри него).
        out.push({ x: ir.right - 18, y: ir.top + ir.height / 2, tag: 'край поля' }, { x: ir.right + 16, y: ir.top + ir.height / 2, tag: 'за полем' });
        return out.slice(0, 8);
      }).catch(() => []);
      for (const sp of spots) {
        seenLabels.push(`${sp.tag}${sp.cls ? `.${sp.cls}` : ''} @${Math.round(sp.x)},${Math.round(sp.y)}`);
        await page.mouse.click(sp.x, sp.y).catch(() => {});
        await sleep(1200);
        if (await popupOpen()) { opened = true; break; }
        await page.keyboard.press('Escape').catch(() => {});
      }
    }

    // 2) Вставить адрес фото в поле окошка (так же, как Марк вставляет картинку руками).
    let ok = false;
    if (opened && imageUrl && await urlField().isVisible().catch(() => false)) {
      const f = urlField();
      await f.click().catch(() => {});
      await f.fill(imageUrl).catch(() => {});
      await sleep(500);
      await f.press('Enter').catch(() => {});
      ok = await page.waitForURL((u) => u.toString() !== before, { timeout: 15_000 }).then(() => true, () => false);
      if (!ok) this.log('  поиск по фото: адрес картинки вставлен, но выдача не открылась — пробую загрузить файл');
    }
    // 3) Запасной путь: «загрузите фото» → выбор файла.
    if (!ok && opened) {
      const file = { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: await this.toJpeg(bytes).catch(() => Buffer.from(bytes)) };
      const inp = page.locator('input[type=file]');
      if (await inp.count()) { await inp.first().setInputFiles(file).catch(() => {}); ok = true; }
      else {
        const link = page.getByText(/загрузите фото|загрузить фото|выберите/i).first();
        const chooser = page.waitForEvent('filechooser', { timeout: 6000 }).catch(() => null);
        await link.click({ timeout: 3000 }).catch(() => {});
        const fc = await chooser;
        if (fc) { await fc.setFiles(file); ok = true; }
      }
    }
    if (!ok) {
      this.log(`  Поиск по фото: ${opened ? 'окошко открылось, но загрузить фото не удалось' : 'не открылось окошко поиска по фото'}. Куда робот нажимал:`);
      for (const l of seenLabels.slice(0, 10)) this.log(`    · ${l}`);
      await this.saveDebug('photo-search');
      return null;
    }

    // Ждём выдачу: новый адрес страницы или появление товаров.
    await page.waitForURL((u) => u.toString() !== before, { timeout: 30_000 }).catch(() => {});
    await sleep(rnd(3500, 5500));
    let products = [];
    const u = new URL(page.url());
    if (u.toString() !== before) {
      const r = await page.evaluate(async (p) => {
        try {
          const res = await fetch(`/api/entrypoint-api.bx/page/json/v2?url=${encodeURIComponent(p)}`, { credentials: 'include' });
          return { status: res.status, text: await res.text() };
        } catch (e) { return { status: 0, text: String(e) }; }
      }, u.pathname + u.search);
      if (looksBlocked(r.status, r.text) && r.status !== 0) throw new BlockedError('Ozon ограничил доступ во время поиска по фото');
      try { products = extractProducts(JSON.parse(r.text)); } catch { /* возьмём со страницы */ }
    }
    if (!products.length) products = await this.productsFromDom();
    // Следующие страницы выдачи: Ozon сортирует по похожести, но копия с рамкой или логотипом
    // бывает и на второй странице.
    if (u.toString() !== before && products.length >= 10) {
      const seen = new Set(products.map((x) => x.sku));
      for (let n = 2; n <= resultPages; n++) {
        const j = await this.pageJson(`${u.pathname}${u.search}${u.search ? '&' : '?'}page=${n}`).catch((e) => { if (e instanceof BlockedError) throw e; return { notFound: true }; });
        const more = j.notFound ? [] : extractProducts(j).filter((x) => !seen.has(x.sku));
        more.forEach((x) => { seen.add(x.sku); products.push(x); });
        if (more.length < 5) break;
      }
    }
    products.forEach((x, i) => { x.rank = i + 1; });
    this.log(`  поиск по фото: адрес выдачи ${u.pathname}${u.search.slice(0, 80)}, товаров ${products.length}`);
    if (!products.length) await this.saveDebug('photo-search-result');
    return products;
  }
}
