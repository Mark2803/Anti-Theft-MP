// ИИ-помощник (идея Марка 30.11.2026): дешёвая модель Claude Haiku смотрит только на СПОРНЫЕ пары
// «моё фото — их фото», где сверка картинок сказала «похоже, но не уверен». Уверенные копии и явные
// «не копии» решает алгоритм сам — на них токены не тратятся.
// Экономия: картинки уменьшены до 384 точек (~200 токенов каждая), ответ — одно короткое JSON,
// без «размышлений», не больше aiMaxPerRun вызовов за прогон, одна и та же пара — один раз.
// Цена (Haiku 5.5: $0,10 за 1 млн входных токенов): ~600 токенов на пару ≈ $0,00006, 40 пар ≈ $0,003.
//
// Ключ: переменная окружения ANTHROPIC_API_KEY (или поле aiKey в config.json приложения на компьютере).
// Нет ключа или библиотеки @anthropic-ai/sdk — робот работает как раньше, без ИИ.

export const AI_MODEL = 'claude-haiku-5-5';

const PROMPT = `Image 1 is a photo from our own product card on a marketplace. Image 2 is a photo from another seller's product card.
Decide if image 2 is a COPY of image 1: the same photo or infographic reused (possibly cropped, resized, recompressed, mirrored, with a different logo, sticker, price badge, frame or small text changes).
A different photograph of a similar or even identical product is NOT a copy. Similar layout or style alone is NOT a copy.
Answer with JSON only.`;

const SCHEMA = {
  type: 'object',
  properties: {
    copy: { type: 'boolean' },
    confidence: { type: 'integer', description: '0-100' },
  },
  required: ['copy', 'confidence'],
  additionalProperties: false,
};

// apiKey — ключ; maxCalls — предел вызовов за прогон; log — журнал.
// Ответ: функция judge(mineJpegB64, theirsJpegB64, pairKey) → { copy, confidence } или null (ИИ недоступен/предел).
export async function makeAiJudge({ apiKey = '', maxCalls = 40, log = console.log } = {}) {
  if (!apiKey || maxCalls <= 0) return null;
  let Anthropic;
  try { ({ default: Anthropic } = await import('@anthropic-ai/sdk')); } catch {
    log('ИИ-проверка выключена: не установлена библиотека @anthropic-ai/sdk (переустановите приложение).');
    return null;
  }
  const client = new Anthropic({ apiKey, maxRetries: 2, timeout: 60_000 });
  const cache = new Map();
  let calls = 0; let inTok = 0; let outTok = 0; let failed = false;
  const judge = async (mineB64, theirsB64, key = '') => {
    if (key && cache.has(key)) return cache.get(key);
    if (failed || calls >= maxCalls) return null;
    calls++;
    try {
      const res = await client.messages.create({
        model: AI_MODEL,
        max_tokens: 256,
        thinking: { type: 'disabled' },
        output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: 'Image 1 (ours):' },
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: mineB64 } },
            { type: 'text', text: 'Image 2 (other seller):' },
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: theirsB64 } },
            { type: 'text', text: PROMPT },
          ],
        }],
      });
      inTok += res.usage?.input_tokens || 0; outTok += res.usage?.output_tokens || 0;
      if (res.stop_reason === 'refusal') { cache.set(key, null); return null; }
      const text = res.content.find((b) => b.type === 'text')?.text || '';
      const v = JSON.parse(text);
      const out = { copy: Boolean(v.copy), confidence: Math.max(0, Math.min(100, Number(v.confidence) || 0)) };
      if (key) cache.set(key, out);
      return out;
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
        failed = true; log('ИИ-проверка выключена до конца прогона: ключ ANTHROPIC_API_KEY не принят.');
      } else if (e instanceof Anthropic.RateLimitError) {
        log('ИИ-проверка: превышен лимит запросов, пара оставлена на проверку глазами.');
      } else {
        log(`ИИ-проверка: ошибка (${String(e.message || e).slice(0, 120)}), пара оставлена на проверку глазами.`);
      }
      return null;
    }
  };
  judge.stats = () => ({ calls, inTok, outTok, model: AI_MODEL });
  return judge;
}

// ИИ-агент по выдаче поиска по фото (идея Марка 01.12.2026: «робот вставляет картинку, агент сравнивает,
// робот заходит в карточку и выписывает SKU»). За один запрос агент видит наше фото и до 12 плиток
// одной страницы выдачи и про каждую говорит: copy (наше фото/инфографика переиспользованы),
// unsure (не уверен — на проверку глазами) или no (другой товар или своё фото чужого товара).
// Цена (Haiku 5.5: $0,10 / $0,50 за 1 млн токенов): наше фото 256 точек (~90 токенов) + 12 плиток по
// 200 точек (~55 токенов) + текст ≈ 1 000 токенов на страницу ≈ $0,00015; 400 страниц ≈ $0,06.
const TILE_PROMPT = `Image 0 is a photo from OUR product card on a marketplace. Images 1..N are product tiles from the marketplace's search-by-image results.
For each tile decide if it reuses OUR photo or infographic: the same picture, possibly cropped, resized, recompressed, mirrored, with another logo, sticker, price badge, frame, background or small text changes. Same packaging photographed the same way with our layout also counts.
"copy" = clearly our photo/infographic reused. "unsure" = looks very close but you cannot be sure at this size. "no" = a different photograph, a different product, or only a similar style/category.
Answer with JSON only: one entry per tile, i = tile number.`;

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

// Ответ: функция agent(mineJpegB64, tilesJpegB64[]) → массив 'copy'|'unsure'|'no' той же длины,
// или null (нет ключа, предел, ошибка — тогда робот решает алгоритмом, как без ИИ).
export async function makeTileAgent({ apiKey = '', maxCalls = 400, log = console.log } = {}) {
  if (!apiKey || maxCalls <= 0) return null;
  let Anthropic;
  try { ({ default: Anthropic } = await import('@anthropic-ai/sdk')); } catch {
    log('ИИ-агент выключен: не установлена библиотека @anthropic-ai/sdk (переустановите приложение).');
    return null;
  }
  const client = new Anthropic({ apiKey, maxRetries: 2, timeout: 90_000 });
  let calls = 0; let inTok = 0; let outTok = 0; let failed = false;
  const agent = async (mineB64, tiles) => {
    if (failed || calls >= maxCalls || !tiles.length) return null;
    calls++;
    const content = [{ type: 'text', text: 'Image 0 (ours):' }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: mineB64 } }];
    tiles.forEach((t, k) => {
      content.push({ type: 'text', text: `Tile ${k + 1}:` });
      content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: t } });
    });
    content.push({ type: 'text', text: TILE_PROMPT });
    try {
      const res = await client.messages.create({
        model: AI_MODEL,
        max_tokens: 1024,
        thinking: { type: 'disabled' },
        output_config: { effort: 'low', format: { type: 'json_schema', schema: TILE_SCHEMA } },
        messages: [{ role: 'user', content }],
      });
      inTok += res.usage?.input_tokens || 0; outTok += res.usage?.output_tokens || 0;
      if (res.stop_reason !== 'end_turn') return null;
      const text = res.content.find((b) => b.type === 'text')?.text || '';
      const out = tiles.map(() => 'no');
      for (const x of JSON.parse(text).tiles || []) if (x.i >= 1 && x.i <= tiles.length) out[x.i - 1] = x.v;
      return out;
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
        failed = true; log('ИИ-агент выключен до конца прогона: ключ ANTHROPIC_API_KEY не принят.');
      } else {
        log(`ИИ-агент: ошибка (${String(e.message || e).slice(0, 120)}), страница решена алгоритмом.`);
      }
      return null;
    }
  };
  // Цена по тарифу Haiku 5.5 ($0,10 / $0,50 за 1 млн токенов).
  agent.stats = () => ({ calls, inTok, outTok, model: AI_MODEL, usd: (inTok * 0.10 + outTok * 0.50) / 1e6 });
  return agent;
}

// Кнопка «Проверить ключ»: самый дешёвый запрос (сведения о модели, без токенов).
export async function testAiKey(apiKey) {
  if (!apiKey) return { ok: false, text: 'Ключ не введён' };
  let Anthropic;
  try { ({ default: Anthropic } = await import('@anthropic-ai/sdk')); } catch { return { ok: false, text: 'На сервере не установлена библиотека @anthropic-ai/sdk — переустановите (deploy/install.sh)' }; }
  try {
    const m = await new Anthropic({ apiKey, maxRetries: 1, timeout: 20_000 }).models.retrieve(AI_MODEL);
    return { ok: true, text: `Ключ работает: модель ${m.display_name || AI_MODEL} доступна` };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return { ok: false, text: 'Ключ не принят (неверный или отозван)' };
    if (e instanceof Anthropic.PermissionDeniedError) return { ok: false, text: 'У ключа нет доступа к модели Haiku' };
    return { ok: false, text: `Не удалось проверить: ${String(e.message || e).slice(0, 160)}` };
  }
}
