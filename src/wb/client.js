// Работа с Wildberries через настоящий браузер — то же окно Chrome, что у Ozon (OzonClient):
// запуск обычного Chrome со своим профилем, уменьшение картинок, ожидание человека при проверке «я не робот».
// Отличается только сайт: главная ВБ, поиск по фото с загрузкой ФАЙЛА и выдача /search/image/….
import { OzonClient, BlockedError } from '../ozon/client.js';
import { WB, collectResults, nmsFromUrl, basketCandidates, basketFromSrc, imageUrl, vol } from './parse.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.random() * (b - a);

export class WbClient extends OzonClient {
  constructor(opts = {}) {
    super(opts);
    this.baskets = new Map(); // vol → номер корзины с фото
  }

  // ВБ открыт как следует — есть строка поиска (страница проверки антибота её не показывает).
  async hasProducts() {
    return this.page.locator('#searchInput').first().isVisible().catch(() => false);
  }

  async warmUp() {
    await this.page.goto(`${WB}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch((e) => this.log(`  главная ВБ не открылась: ${e.message.split('\n')[0]}`));
    // Проверка антибота ВБ («__wbaas/challenges») обычно проходит сама за несколько секунд.
    for (let i = 0; i < (this.interactive ? 6 : 10); i++) {
      await sleep(rnd(2500, 4000));
      if (await this.hasProducts()) return;
    }
    if (this.interactive && await this.askHuman()) return;
    await this.saveDebug('wb-home');
    throw new BlockedError(`Wildberries не пустил на главную страницу (заголовок: «${(await this.page.title().catch(() => '')).slice(0, 80)}»)`);
  }

  async askHuman() {
    this.humanAsks++;
    if (this.humanAsks > 5) return false;
    this.log(`Wildberries просит проверку «я не робот». Пройдите её в окне Chrome — робот ждёт до ${this.humanWaitMin} минут.`);
    await this.page.bringToFront().catch(() => {});
    await this.onHuman?.();
    await this.onWait?.('Ждёт: пройдите проверку Wildberries в окне Chrome');
    const until = Date.now() + this.humanWaitMin * 60_000;
    while (Date.now() < until) {
      await sleep(3000);
      if (await this.hasProducts()) { this.log('Проверка пройдена — продолжаю.'); await sleep(rnd(2000, 4000)); this.lastAt = Date.now(); return true; }
    }
    this.log('Проверку никто не прошёл — прогон остановлен.');
    return false;
  }

  // Картинка с CDN Wildberries.
  async imageBytes(url) {
    await sleep(rnd(150, 300));
    this.images++;
    const res = await this.context.request.get(url, { headers: { referer: `${WB}/` }, timeout: 30_000 });
    if (!res.ok()) throw new Error(`картинка ${res.status()}`);
    return res.body();
  }

  // Номер корзины с фото для артикула: из уже виденных адресов или проверкой соседних корзин.
  async basketFor(nm) {
    const v = vol(nm);
    if (this.baskets.has(v)) return this.baskets.get(v);
    for (const b of basketCandidates(v)) {
      const res = await this.context.request.get(imageUrl(nm, b, 1, 'c246x328'), { headers: { referer: `${WB}/` }, timeout: 15_000 }).catch(() => null);
      if (res?.ok()) { this.baskets.set(v, b); return b; }
    }
    return 0;
  }

  async photoUrl(nm, k = 1) {
    const b = await this.basketFor(nm);
    return b ? imageUrl(nm, b, k) : '';
  }

  // Поиск по фото: загрузить файл с компьютера → (рамка на всё фото) → «Найти товар» → товары выдачи.
  // Ответ: { id, url, items: [{ nm, title, supplier, supplierId, pics, rank, image }] }.
  async photoSearch(file, { wholeImage = true } = {}) {
    if (this.pages >= this.maxPages) throw new Error(`Достигнут предел ${this.maxPages} страниц за прогон`);
    await this.pace();
    this.pages++;
    const page = this.page;
    await page.goto(`${WB}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
    if (!(await this.waitReady())) throw new BlockedError('Wildberries ограничил доступ, проверка не пройдена — прогон остановлен');

    // Ответы с данными товаров выдачи (по 100 артикулов) — в порядке запросов.
    let batches = [];
    let listen = false;
    const order = [];
    const onReq = (r) => { if (listen && r.url().includes('/cards/v4/list')) order.push(r.url()); };
    const onResp = async (r) => {
      const u = r.url();
      if (!listen || !u.includes('/cards/v4/list')) return;
      try { batches.push({ url: u, nms: nmsFromUrl(u), products: (await r.json())?.products || [] }); } catch { /* не JSON */ }
    };
    page.on('request', onReq);
    page.on('response', onResp);
    try {
      // 1. Окно «Найти товары по фото».
      const cam = page.locator('#searchByImageFormAbNew, [data-wba-header-name="Search_photo"]:not(.hide)').first();
      await cam.waitFor({ state: 'visible', timeout: 20_000 }).catch(() => {});
      await cam.click({ timeout: 10_000 }).catch(() => page.evaluate(() => document.querySelector('#searchByImageFormAbNew')?.click()).catch(() => {}));
      const input = page.locator('#popUpFileInput');
      const popup = await input.waitFor({ state: 'attached', timeout: 15_000 }).then(() => true).catch(() => false);
      // 2. Файл с компьютера. Запасной путь — старое поле выбора файла в строке поиска.
      if (popup) await input.setInputFiles(file);
      else await page.locator('input[type=file][name=photo]').first().setInputFiles(file);
      // 3. Окно «Выберите область с товаром» (cropper.js). Ждём, пока ВБ разберёт фото.
      const crop = await page.waitForFunction(() => Boolean(document.querySelector('.popup-crop-search-image__cropper-container img.cropper-hidden')?.cropper), null, { timeout: 60_000 }).then(() => true).catch(() => false);
      if (crop) {
        await sleep(rnd(800, 1500));
        if (wholeImage) {
          await page.evaluate(() => {
            const c = document.querySelector('.popup-crop-search-image__cropper-container img.cropper-hidden').cropper;
            const d = c.getImageData();
            c.setData({ x: 0, y: 0, width: d.naturalWidth, height: d.naturalHeight });
          });
        }
        batches = []; listen = true;
        await page.locator('#searchGoodsButton').click({ timeout: 10_000 });
      } else {
        // Окна выбора области не было — может, ВБ сразу открыл выдачу.
        listen = true;
        if (!/\/search\/image\//.test(page.url())) { await this.saveDebug('wb-photo-search'); throw new Error('ВБ не показал окно выбора области на фото (снимок — debug/wb-photo-search.png)'); }
      }
      // 4. Выдача.
      const ok = await page.waitForURL(/\/search\/image\//, { timeout: 60_000 }).then(() => true).catch(() => false);
      if (!ok) { await this.saveDebug('wb-photo-search'); throw new Error('выдача поиска по фото не открылась (снимок — debug/wb-photo-search.png)'); }
      // Ждём, пока придут данные товаров (обычно 3 запроса по 100 артикулов), и пролистываем плитки ради адресов фото.
      let last = -1; let still = 0;
      for (let i = 0; i < 40 && still < 3; i++) {
        await sleep(1000);
        if (batches.length && batches.length === last) still++; else still = 0;
        last = batches.length;
      }
      for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, 5000).catch(() => {}); await sleep(rnd(1000, 1600)); }
      const dom = await page.evaluate(() => [...document.querySelectorAll('article[data-nm-id]')].map((a) => [a.dataset.nmId, a.querySelector('img')?.src || ''])).catch(() => []);
      for (const [, src] of dom) { const b = basketFromSrc(src); if (b) this.baskets.set(b[0], b[1]); }
      const pos = (u) => { const i = order.indexOf(u); return i < 0 ? 999 : i; };
      batches.sort((a, b) => pos(a.url) - pos(b.url));
      const items = collectResults(batches, dom);
      const url = page.url();
      return { id: (url.match(/\/search\/image\/([^/?#]+)/) || [])[1] || '', url, items };
    } finally {
      page.off('request', onReq);
      page.off('response', onResp);
    }
  }

  async waitReady() {
    for (let i = 0; i < 8; i++) {
      if (await this.hasProducts()) return true;
      await sleep(rnd(2000, 3000));
    }
    return this.interactive ? this.askHuman() : false;
  }
}

export { BlockedError };
