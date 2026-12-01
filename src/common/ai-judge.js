// ИИ-помощник робота. Какой ИИ — выбирает Марк в настройках (ai-providers.js: DeepSeek, Яндекс,
// ChatGPT, Gemini, Claude или «без ИИ»).
//  makeTileAgent — ИИ-агент по выдаче поиска по фото: одна страница (наше фото + до 12 плиток) — один запрос,
//                  по каждой плитке «copy / unsure / no». Решение Марка 01.12.2026.
//  makeAiJudge   — спорная пара «моё фото — их фото» (сверка сказала «похоже, но не уверен»).
// Без ключа ИИ робот работает алгоритмом, как раньше.
import { makeVision, parseJson, AiError, PROVIDERS } from './ai-providers.js';

export const AI_MODEL = PROVIDERS.anthropic.model; // для старых мест, где модель печатается по умолчанию

// Цена за 1 млн токенов (вход / выход), если известна — для итогов прогона. Остальным — только токены.
const PRICE = { 'claude-haiku-5-5': [0.10, 0.50], 'claude-haiku-4-5': [1, 5], 'claude-sonnet-5-5': [2, 10] };
const usd = (model, inTok, outTok) => (PRICE[model] ? (inTok * PRICE[model][0] + outTok * PRICE[model][1]) / 1e6 : null);

const PAIR_PROMPT = `Image 1 is a photo from our own product card on a marketplace. Image 2 is a photo from another seller's product card.
Decide if image 2 is a COPY of image 1: the same photo or infographic reused (possibly cropped, resized, recompressed, mirrored, with a different logo, sticker, price badge, frame or small text changes).
A different photograph of a similar or even identical product is NOT a copy. Similar layout or style alone is NOT a copy.
Answer with JSON only: {"copy": true|false, "confidence": 0-100}`;
const PAIR_SCHEMA = {
  type: 'object',
  properties: { copy: { type: 'boolean' }, confidence: { type: 'integer', description: '0-100' } },
  required: ['copy', 'confidence'],
  additionalProperties: false,
};

const TILE_PROMPT = `Image 0 is a photo from OUR product card on a marketplace. Images 1..N are product tiles from the marketplace's search-by-image results.
For each tile decide if it reuses OUR photo or infographic: the same picture, possibly cropped, resized, recompressed, mirrored, with another logo, sticker, price badge, frame, background or small text changes. Same packaging photographed the same way with our layout also counts.
"copy" = clearly our photo/infographic reused. "unsure" = looks very close but you cannot be sure at this size. "no" = a different photograph, a different product, or only a similar style/category.
Answer with JSON only, one entry per tile: {"tiles":[{"i":1,"v":"copy"},{"i":2,"v":"no"}]}`;
const TILE_SCHEMA = {
  type: 'object',
  properties: {
    tiles: {
      type: 'array',
      items: {
        type: 'object',
        properties: { i: { type: 'integer' }, v: { type: 'string', enum: ['copy', 'unsure', 'no'] } },
        required: ['i', 'v'],
        additionalProperties: false,
      },
    },
  },
  required: ['tiles'],
  additionalProperties: false,
};

// ai — { provider, key, model, folder } из настроек; null/без ключа — ИИ нет.
async function vision(ai, log, who) {
  if (!ai?.provider || !ai.key) return null;
  try { return await makeVision(ai); } catch (e) { log(`${who} выключен: ${e.message}`); return null; }
}

// Счётчик и общая обработка ошибок. Фатальная ошибка (ключ, деньги, страна, модель) выключает ИИ до конца прогона.
function meter(v, maxCalls, log, who) {
  let calls = 0; let inTok = 0; let outTok = 0; let failed = false;
  const call = async (parts, opts) => {
    if (failed || calls >= maxCalls) return null;
    calls++;
    try {
      const r = await v.ask(parts, opts);
      inTok += r.inTok; outTok += r.outTok;
      try { return parseJson(r.text); } catch { throw new AiError('ответ не похож на JSON', String(r.text).slice(0, 200)); }
    } catch (e) {
      if (e instanceof AiError && e.fatal) { failed = true; log(`${who} выключен до конца прогона: ${e.message}`); } else log(`${who}: ${e.message || e} — решаю алгоритмом`);
      return null;
    }
  };
  call.stats = () => ({ calls, inTok, outTok, provider: v.provider, model: v.model, usd: usd(v.model, inTok, outTok) });
  return call;
}

// Спорная пара. Ответ: judge(mineB64, theirsB64, key) → { copy, confidence } или null.
export async function makeAiJudge({ ai, maxCalls = 40, log = console.log } = {}) {
  const v = maxCalls > 0 ? await vision(ai, log, 'ИИ-проверка') : null;
  if (!v) return null;
  const call = meter(v, maxCalls, log, 'ИИ-проверка');
  const cache = new Map();
  const judge = async (mineB64, theirsB64, key = '') => {
    if (key && cache.has(key)) return cache.get(key);
    const j = await call([{ text: 'Image 1 (ours):' }, { jpeg: mineB64 }, { text: 'Image 2 (other seller):' }, { jpeg: theirsB64 }, { text: PAIR_PROMPT }], { maxTokens: 256, schema: PAIR_SCHEMA });
    const out = j ? { copy: Boolean(j.copy), confidence: Math.max(0, Math.min(100, Number(j.confidence) || 0)) } : null;
    if (key && out) cache.set(key, out);
    return out;
  };
  judge.stats = call.stats;
  judge.model = v.model;
  return judge;
}

// Страница выдачи. Ответ: agent(mineB64, tilesB64[]) → массив 'copy'|'unsure'|'no' той же длины или null.
export async function makeTileAgent({ ai, maxCalls = 400, log = console.log } = {}) {
  const v = maxCalls > 0 ? await vision(ai, log, 'ИИ-агент') : null;
  if (!v) return null;
  const call = meter(v, maxCalls, log, 'ИИ-агент');
  const agent = async (mineB64, tiles) => {
    if (!tiles.length) return null;
    const parts = [{ text: 'Image 0 (ours):' }, { jpeg: mineB64 }];
    tiles.forEach((t, k) => { parts.push({ text: `Tile ${k + 1}:` }, { jpeg: t }); });
    parts.push({ text: TILE_PROMPT });
    const j = await call(parts, { maxTokens: 1024, schema: TILE_SCHEMA });
    if (!j) return null;
    const out = tiles.map(() => 'no');
    for (const x of j.tiles || []) {
      const i = Number(x.i); const vv = String(x.v || '').toLowerCase();
      if (i >= 1 && i <= tiles.length && ['copy', 'unsure', 'no'].includes(vv)) out[i - 1] = vv;
    }
    return out;
  };
  agent.stats = call.stats;
  agent.model = `${PROVIDERS[v.provider].name}, ${v.model}`;
  return agent;
}
