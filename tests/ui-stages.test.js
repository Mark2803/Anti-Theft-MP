// Проверка страницы (06.12.2026, шесть плашек этапов жалоб ВБ): разметка и app.js не разошлись.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('каждый #id, который ищет app.js, есть в index.html', () => {
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  // id, которые app.js создаёт сам (в innerHTML)
  const made = new Set([...js.matchAll(/id="([^"$]+)"/g)].map((m) => m[1]));
  const missing = [...new Set([...js.matchAll(/\$\('#([\w-]+)/g)].map((m) => m[1]))].filter((id) => !ids.has(id) && !made.has(id));
  assert.deepEqual(missing, []);
});

test('жалобы ВБ: шесть сворачиваемых этапов по порядку, проверка документов — на этапе 4 (открыт сразу)', () => {
  const block = html.slice(html.indexOf('id="claims"'), html.indexOf('box finds'));
  const stages = [...block.matchAll(/<details class="stage" data-stage="(\w+)"( open)?>\s*<summary><span class="n">(\d)<\/span><span class="s-title">([^<]+)</g)];
  assert.deepEqual(stages.map((m) => m[1]), ['setup', 'search', 'review', 'prepare', 'sign', 'send']);
  assert.deepEqual(stages.map((m) => m[3]), ['1', '2', '3', '4', '5', '6']);
  assert.equal(stages[0][4], 'Настройка');
  assert.ok(stages[3][2], 'этап 4 открыт по умолчанию');
  assert.match(block.slice(block.indexOf('data-stage="prepare"'), block.indexOf('data-stage="sign"')), /id="cl-ready-list"/);
  // Окно просмотра: внизу ровно два исхода — «Ошибки» и «Проверено ✓».
  const viewer = block.slice(block.indexOf('id="cl-viewer"'), block.indexOf('</dialog>'));
  const acts = viewer.slice(viewer.indexOf('id="cv-acts"'));
  assert.deepEqual([...acts.matchAll(/<button[^>]*>([^<]+)</g)].map((m) => m[1]), ['Ошибки', 'Проверено ✓']);
  // Все поля настройки — на этапе 1: данные претензии, папка исходников, файл подписи.
  const setup = block.slice(block.indexOf('data-stage="setup"'), block.indexOf('data-stage="search"'));
  for (const id of ['cl-profile', 'cl-sign-form', 'cl-sign-auto']) assert.match(setup, new RegExp(`id="${id}"`));
  assert.match(setup, /name="sourcesDir"/);
  // Подпись и отправка — на этапе 6, «пробный прогон» и «по-настоящему» на месте.
  const send = block.slice(block.indexOf('data-stage="send"'), block.indexOf('id="cl-viewer"'));
  for (const id of ['cl-sign-run', 'cl-send-run']) assert.match(block.slice(block.indexOf('data-stage="sign"')), new RegExp(`id="${id}"`));
  assert.match(send, /value="dry"/); assert.match(send, /value="live"/);
  assert.match(js, /'Открыть и проверить', 'blue big'/);
});

test('окно просмотра: документ продавца разрешено показывать в рамке страницы', () => {
  const agent = readFileSync(new URL('../pc/agent.js', import.meta.url), 'utf8');
  const blk = agent.slice(agent.indexOf("p === '/api/pc/wb/claims/file'"), agent.indexOf("p === '/api/pc/wb/claims/recheck'"));
  assert.match(blk, /'X-Frame-Options': 'SAMEORIGIN'/);
  assert.match(blk, /'application\/pdf', inFrame/);
});

test('этап 2: кнопка запуска поиска ВБ есть и на сайте, приложение понимает её ссылку', () => {
  const agent = readFileSync(new URL('../pc/agent.js', import.meta.url), 'utf8');
  assert.doesNotMatch(js, /\$\('#st-scan'\)\.hidden/);
  const link = js.match(/'(antivor:\/\/wb[^']*)'/)[1];
  const re = (name) => { const m = agent.match(new RegExp(`const ${name} = /(.+)/i\\.test`)); return new RegExp(m[1], 'i'); };
  assert.ok(re('WANT_WB').test(link));
  for (const other of ['WANT_RUN', 'WANT_CLAIMS']) assert.ok(!re(other).test(link), `${other} не должен срабатывать`);
  assert.ok(!re('WANT_WB').test('antivor://run'));
});

test('ключи API: поля Ozon — только на вкладке Ozon, токен WB — только на вкладке ВБ', () => {
  const box = html.slice(html.indexOf('id="mp-keys-box"'), html.indexOf('id="mp-keys-msg"'));
  const owner = (id) => [...box.slice(0, box.indexOf(`id="${id}"`)).matchAll(/<(?:div|span)[^>]*data-mp-only="(\w+)"/g)].pop()?.[1];
  for (const id of ['mp-ozon-id', 'mp-ozon-key', 'mp-ozon-del']) assert.equal(owner(id), 'ozon', id);
  for (const id of ['mp-wb-token', 'mp-wb-del']) assert.equal(owner(id), 'wb', id);
});
