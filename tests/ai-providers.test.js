// Выбор ИИ (решение Марка 01.12.2026): один запрос «картинки → JSON» к DeepSeek, Яндексу, OpenAI, Gemini.
// Сеть не нужна — подставной fetch проверяет, что уходит провайдеру и как читаются ответ и ошибки.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeVision, testVision, classify, parseJson } from '../src/common/ai-providers.js';

const okFetch = (reply, seen) => async (url, init) => {
  seen.push({ url, init, body: JSON.parse(init.body) });
  return { ok: true, status: 200, json: async () => reply, text: async () => JSON.stringify(reply) };
};

test('DeepSeek и Яндекс: запрос как у OpenAI, картинка — data:image/jpeg', async () => {
  const seen = [];
  const v = await makeVision({ provider: 'deepseek', key: 'sk-1234567890' }, { fetchImpl: okFetch({ choices: [{ message: { content: '```json\n{"tiles":[{"i":1,"v":"copy"}]}\n```' } }], usage: { prompt_tokens: 900, completion_tokens: 20 } }, seen) });
  const r = await v.ask([{ jpeg: 'AAA' }, { text: 'hi' }]);
  assert.equal(seen[0].url, 'https://api.deepseek.com/chat/completions');
  assert.equal(seen[0].body.model, 'deepseek-flash');
  assert.equal(seen[0].init.headers.authorization, 'Bearer sk-1234567890');
  assert.equal(seen[0].body.messages[0].content[0].image_url.url, 'data:image/jpeg;base64,AAA');
  assert.deepEqual(parseJson(r.text), { tiles: [{ i: 1, v: 'copy' }] });
  assert.equal(r.inTok, 900);

  const ys = [];
  const y = await makeVision({ provider: 'yandex', key: 'AQVN1234567890', folder: 'b1gabcdefghij' }, { fetchImpl: okFetch({ choices: [{ message: { content: '{}' } }] }, ys) });
  await y.ask([{ text: 'x' }]);
  assert.equal(ys[0].url, 'https://ai.api.cloud.yandex.net/v1/chat/completions');
  assert.equal(ys[0].body.model, 'gpt://b1gabcdefghij/qwen3.6-35b-a3b');
  assert.equal(ys[0].init.headers.authorization, 'Api-Key AQVN1234567890');
  await assert.rejects(makeVision({ provider: 'yandex', key: 'AQVN1234567890' }), /ID каталога/);
});

test('Gemini: inline_data и ответ из candidates', async () => {
  const seen = [];
  const v = await makeVision({ provider: 'gemini', key: 'AIza1234567890' }, { fetchImpl: okFetch({ candidates: [{ content: { parts: [{ text: '{"color":"red"}' }] } }], usageMetadata: { promptTokenCount: 300, candidatesTokenCount: 5 } }, seen) });
  const r = await v.ask([{ jpeg: 'BBB' }, { text: 'q' }]);
  assert.match(seen[0].url, /models\/gemini-2\.5-flash-lite:generateContent$/);
  assert.equal(seen[0].body.contents[0].parts[0].inline_data.data, 'BBB');
  assert.equal(parseJson(r.text).color, 'red');
});

test('«Проверить»: понятная причина ошибки', async () => {
  const fail = (status, message) => async () => ({ ok: false, status, text: async () => JSON.stringify({ error: { message } }) });
  const r1 = await testVision({ provider: 'openai', key: 'sk-1234567890' }, { fetchImpl: fail(403, 'Country, region, or territory not supported') });
  assert.equal(r1.ok, false); assert.match(r1.text, /из вашей страны/);
  const r2 = await testVision({ provider: 'deepseek', key: 'sk-1234567890' }, { fetchImpl: fail(402, 'Insufficient Balance') });
  assert.match(r2.text, /нет денег/);
  const r3 = await testVision({ provider: 'deepseek', key: 'sk-1234567890', model: 'deepseek-zzz' }, { fetchImpl: fail(404, 'Model Not Exist') });
  assert.match(r3.text, /модель deepseek-zzz не найдена/);
  assert.match(classify(401, 'invalid api key').why, /ключ не принят/);
  const ok = await testVision({ provider: 'deepseek', key: 'sk-1234567890' }, { fetchImpl: okFetch({ choices: [{ message: { content: '{"color":"red"}' } }], usage: { prompt_tokens: 80, completion_tokens: 6 } }, []) });
  assert.equal(ok.ok, true); assert.match(ok.text, /картинку видит/);
});

test('Яндекс: пустой ответ из-за «размышлений» — понятная ошибка; JSON только в размышлениях — берём оттуда', async () => {
  const reply = (message, finish = 'stop') => async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message, finish_reason: finish }], usage: { prompt_tokens: 5000, completion_tokens: 6000 } }) });
  const y = (f) => makeVision({ provider: 'yandex', key: 'AQVN1234567890', folder: 'b1gabcdefghij' }, { fetchImpl: f });
  await assert.rejects((await y(reply({ content: '' }, 'length'))).ask([{ text: 'x' }]), /пустой ответ — модель исчерпала лимит/);
  const r = await (await y(reply({ content: '', reasoning_content: 'tile 1 is ours... {"tiles":[{"i":1,"v":"copy"}]}' }))).ask([{ text: 'x' }]);
  assert.deepEqual(parseJson(r.text), { tiles: [{ i: 1, v: 'copy' }] });
  const seen = [];
  await (await y(async (url, init) => { seen.push(JSON.parse(init.body)); return { ok: true, status: 200, text: async () => '{"choices":[{"message":{"content":"{}"}}]}' }; })).ask([{ text: 'x' }]);
  assert.ok(seen[0].max_tokens >= 6000, 'лимит с запасом на размышления');
  assert.match(JSON.stringify(seen[0].messages), /no_think/);
});
