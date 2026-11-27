// Работа с сайтом Ozon через настоящий браузер (Playwright + Chromium).
// У Ozon нет открытого API для покупателей, а сайт закрыт антиботом. Поэтому:
//  1) открываем главную страницу, как обычный покупатель, — браузер проходит проверку;
//  2) дальше берём данные JSON-ом из того же окна (тот же адрес, которым пользуется сам сайт);
//  3) между страницами — случайная пауза; при блокировке — долгая пауза, повтор один раз, потом стоп.
// Капчу робот не решает: это прямой путь к постоянной блокировке.
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { looksBlocked, nextPage } from './parse.js';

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
      return { g32: gray(32, 32, 0), g32c: gray(32, 32, 0.1), g9: gray(9, 8, 0), w: bmp.width, h: bmp.height };
    }, Buffer.from(bytes).toString('base64'));
}

export class OzonClient {
  constructor({ delayMinSec = 8, delayMaxSec = 15, maxPages = 260, blockPauseMin = 40, proxy = '', log = console.log, debugDir = '' } = {}) {
    Object.assign(this, { delayMinSec, delayMaxSec, maxPages, blockPauseMin, proxy, log, debugDir });
    this.pages = 0;
    this.images = 0;
    this.lastAt = 0;
    this.blockedOnce = false;
  }

  async start() {
    const launch = { headless: true, args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'] };
    // Если на сервере уже есть свой Chrome — можно указать его вместо скачанного Playwright.
    if (process.env.CHROME_PATH) launch.executablePath = process.env.CHROME_PATH;
    if (this.proxy) {
      const u = new URL(this.proxy);
      launch.proxy = { server: `${u.protocol}//${u.host}`, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
    }
    this.browser = await chromium.launch(launch);
    // Обычная строка браузера с той же версией, что у настоящего Chrome (без «HeadlessChrome»).
    const major = String(this.browser.version()).split('.')[0] || '142';
    this.context = await this.browser.newContext({
      locale: 'ru-RU',
      timezoneId: 'Europe/Moscow',
      viewport: { width: 1366, height: 860 },
      userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`,
      extraHTTPHeaders: { 'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.5' },
    });
    await this.context.addInitScript(() => { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); });
    this.page = await this.context.newPage();
    // Для разбора неудач: какие запросы не прошли и куда перенаправляли.
    this.netLog = [];
    this.page.on('requestfailed', (r) => this.netLog.push(`не прошёл: ${r.url().slice(0, 120)} — ${r.failure()?.errorText}`));
    this.page.on('response', (r) => { if (r.status() >= 300 && r.status() < 400) this.netLog.push(`перенаправление ${r.status()}: ${r.url().slice(0, 100)} → ${(r.headers().location || '').slice(0, 120)}`); });
    // Отдельная пустая вкладка — только чтобы браузер уменьшал картинки для сравнения.
    this.imgPage = await this.context.newPage();
    await this.warmUp();
  }

  async warmUp() {
    await this.page.goto('https://www.ozon.ru/', { waitUntil: 'domcontentloaded', timeout: 60_000 });
    // Проверка антибота обычно проходит сама за несколько секунд. Ждём, пока на странице
    // появятся ссылки на товары; не появились за ~40 секунд — значит, нас не пустили.
    for (let i = 0; i < 8; i++) {
      await sleep(rnd(4000, 6000));
      const ok = await this.page.locator('a[href*="/product/"]').count().catch(() => 0);
      if (ok > 0) return;
    }
    await this.saveDebug('home');
    throw new BlockedError(`Ozon не пустил на главную страницу (заголовок: «${(await this.page.title().catch(() => '')).slice(0, 80)}»)`);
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

  async close() { await this.browser?.close().catch(() => {}); }

  async pace() {
    const wait = this.lastAt + rnd(this.delayMinSec, this.delayMaxSec) * 1000 - Date.now();
    if (wait > 0) await sleep(wait);
    this.lastAt = Date.now();
  }

  // JSON страницы Ozon по её адресу на сайте (например /search/?text=…&page=2).
  async pageJson(sitePath) {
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
    if (looksBlocked(r.status, r.text)) return this.onBlocked(sitePath);
    if (r.status === 404) return { notFound: true };
    if (r.status !== 200) throw new Error(`Ozon ответил ${r.status} на ${sitePath}`);
    try { return JSON.parse(r.text); } catch { return this.onBlocked(sitePath); }
  }

  async onBlocked(sitePath) {
    if (this.blockedOnce) throw new BlockedError('Ozon снова ограничил доступ — прогон остановлен до следующего раза');
    this.blockedOnce = true;
    const min = Math.round(rnd(this.blockPauseMin * 0.75, this.blockPauseMin * 1.5));
    this.log(`Ozon ограничил доступ. Пауза ${min} мин и одна повторная попытка.`);
    await sleep(min * 60_000);
    await this.warmUp();
    this.lastAt = Date.now();
    return this.pageJson(sitePath);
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

  // Скачать картинку (с CDN Ozon) — не быстрее ~3 штук в секунду.
  async imageBytes(url) {
    await sleep(rnd(250, 450));
    this.images++;
    const res = await this.context.request.get(url, { headers: { referer: 'https://www.ozon.ru/' }, timeout: 30_000 });
    if (!res.ok()) throw new Error(`картинка ${res.status()}`);
    return res.body();
  }

  async imagePixels(bytes) { return pagePixels(this.imgPage, bytes); }

  // «Поиск по фото» Ozon: загрузить картинку в поиск и забрать выдачу.
  // Кнопка поиска по фото не описана Ozon для роботов, поэтому всё — «как получится»:
  // если не нашли поле загрузки, возвращаем null и продолжаем без этого источника.
  async photoSearch(bytes) {
    await this.pace();
    this.pages++;
    const page = this.page;
    await page.goto('https://www.ozon.ru/', { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await sleep(rnd(2500, 4000));
    let input = page.locator('input[type=file]');
    if (!(await input.count())) {
      const btn = page.locator('header [aria-label*="фото" i], header [title*="фото" i], header [aria-label*="камер" i], form [aria-label*="фото" i]').first();
      if (await btn.count()) { await btn.click().catch(() => {}); await sleep(1500); }
      input = page.locator('input[type=file]');
    }
    if (!(await input.count())) return null;
    const before = page.url();
    await input.first().setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(bytes) });
    try { await page.waitForURL((u) => u.toString() !== before, { timeout: 30_000 }); } catch { return null; }
    await sleep(rnd(3000, 5000));
    const u = new URL(page.url());
    const sitePath = u.pathname + u.search;
    const r = await page.evaluate(async (p) => {
      const res = await fetch(`/api/entrypoint-api.bx/page/json/v2?url=${encodeURIComponent(p)}`, { credentials: 'include' });
      return { status: res.status, text: await res.text() };
    }, sitePath);
    if (looksBlocked(r.status, r.text)) throw new BlockedError('Ozon ограничил доступ во время поиска по фото');
    try { return JSON.parse(r.text); } catch { return null; }
  }
}
