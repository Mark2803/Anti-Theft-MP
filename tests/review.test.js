// «Проверка глазами»: карточки, которых больше нет на сайте, не показываются на «копия / не копия» (02.12.2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Review, pageState } from '../pc/review.js';

test('pageState: «ничего не найдено» ВБ и «страницы не существует» Ozon — карточки нет', () => {
  assert.equal(pageState('Лови лучшие цены\nПо Вашему запросу ничего не найдено\nНа главную\nХит продаж', true), 'gone');
  assert.equal(pageState('Такой страницы не существует', false), 'gone');
  assert.equal(pageState('Смола ГАБА чайная паста, 50 г\nВ корзину', true), 'card');
  assert.equal(pageState('', false), 'wait');
  // Текст далеко внизу (чужие блоки) — не считается
  assert.equal(pageState(`${'x'.repeat(4000)} ничего не найдено по вашему запросу`, true), 'card');
});

test('проверка глазами: удалённые карточки пропускаются и отмечаются «удалена», остальные ждут Y/N', async () => {
  const pages = { 'wb111': 'Смола ГАБА\nВ корзину', 'wb222': 'По Вашему запросу ничего не найдено', 'wb333': 'Смола\nВ корзину' };
  let cur = '';
  const page = {
    goto: async (url) => { cur = Object.keys(pages).find((k) => url.includes(k.slice(2))); },
    evaluate: async (fn) => (String(fn).includes('innerText') ? { text: pages[cur], title: true } : undefined),
    url: () => `https://www.wildberries.ru/catalog/${cur.slice(2)}/detail.aspx`,
  };
  const saved = [];
  const rv = new Review({ setVerdict: async (sku, v) => { saved.push([sku, v]); }, log: () => {} });
  rv.page = page;
  const info = Object.fromEntries(Object.keys(pages).map((k) => [k, { sku: k, url: `https://www.wildberries.ru/catalog/${k.slice(2)}/detail.aspx` }]));
  Object.assign(rv.state, { running: true, queue: Object.keys(pages) });
  rv.info = info;
  const done = rv.loop();
  // Отвечаем Y на каждую карточку, которую робот показал
  const asked = [];
  while (rv.state.running) {
    if (rv.waiter) { asked.push(rv.state.queue[rv.state.i]); rv.onKey('KeyY'); }
    await new Promise((r) => setTimeout(r, 20));
  }
  await done;
  assert.deepEqual(asked, ['wb111', 'wb333']);
  assert.deepEqual(saved, [['wb111', 'copy'], ['wb222', 'gone'], ['wb333', 'copy']]);
  assert.equal(rv.status().gone, 1);
});

test('проверка глазами: вопрос «копия / не копия» появляется сразу, не дожидаясь, пока сайт дорисует карточку', async () => {
  let overlayAt = 0;
  const t0 = Date.now();
  const page = {
    goto: async () => {},
    // Сайт долго рисует карточку (3 с) — полоса с вопросом должна появиться раньше
    evaluate: async (fn) => {
      if (String(fn).includes('innerText')) { await new Promise((r) => setTimeout(r, 3000)); return { text: 'Смола\nВ корзину', title: true }; }
      if (!overlayAt) overlayAt = Date.now() - t0;
      return undefined;
    },
    url: () => 'https://www.wildberries.ru/catalog/111/detail.aspx',
  };
  const rv = new Review({ setVerdict: async () => {}, log: () => {} });
  rv.page = page;
  Object.assign(rv.state, { running: true, queue: ['wb111'] });
  rv.info = { wb111: { sku: 'wb111' } };
  const done = rv.loop();
  let askedAt = 0;
  while (rv.state.running) {
    if (rv.waiter && !askedAt) { askedAt = Date.now() - t0; rv.onKey('KeyN'); }
    await new Promise((r) => setTimeout(r, 10));
  }
  await done;
  assert.ok(overlayAt < 300, `полоса появилась через ${overlayAt} мс`);
  assert.ok(askedAt < 300, `вопрос ждал ответа через ${askedAt} мс`);
  assert.equal(rv.status().notCopies, 1);
});
