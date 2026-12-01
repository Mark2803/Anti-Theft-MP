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
// Запасные модели (01.12.2026: у Марка «нет доступа к Haiku»): по порядку цены. Робот берёт первую,
// которая есть в списке моделей, доступных ключу (models.list).
export const AI_MODELS = ['claude-haiku-5-5', 'claude-haiku-4-5', 'claude-sonnet-5-5'];
const PRICE = { 'claude-haiku-5-5': [0.10, 0.50], 'claude-haiku-4-5': [1, 5], 'claude-sonnet-5-5': [2, 10] };

// Параметры запроса под модель: у Haiku 4.5 нет «effort».
const opts = (model, schema) => (model === 'claude-haiku-4-5'
  ? { thinking: { type: 'disabled' }, output_config: { format: { type: 'json_schema', schema } } }
  : { thinking: { type: 'disabled' }, output_config: { effort: 'low', format: { type: 'json_schema', schema } } });

// Какая из моделей доступна ключу. Ответ: { model, ids } или бросает ошибку API (неверный ключ и т. п.).
export async function pickModel(client) {
  const ids = [];
  for await (const m of client.models.list()) ids.push(m.id);
  return { model: AI_MODELS.find((x) => ids.includes(x)) || '', ids };
}

// Понятная причина ошибки API: код, текст Anthropic и что делать.
export function explainAiError(e, Anthropic, model = '') {
  const raw = `${e?.status || ''} ${String(e?.error?.error?.message || e?.message || e).slice(0, 200)}`.trim();
  let why = 'ошибка API';
  if (e instanceof Anthropic.AuthenticationError) why = 'ключ не принят: неверный или отозван — создайте новый в console.anthropic.com → API Keys';
  else if (e instanceof Anthropic.PermissionDeniedError) why = `у ключа нет доступа${model ? ` к модели ${model}` : ''} — проверьте ограничения ключа/рабочего пространства в console.anthropic.com`;
  else if (e instanceof Anthropic.NotFoundError) why = `модель ${model} не найдена для этого ключа`;
  else if (e instanceof Anthropic.RateLimitError) why = 'превышен лимит запросов — подождите минуту';
  else if (/credit|balance|billing/i.test(raw)) why = 'на счёте нет денег (или платёж ещё не прошёл) — console.anthropic.com → Billing';
  return `${why}. Ответ Anthropic: ${raw}`;
}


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
  const model = (await pickModel(client).catch(() => ({ model: '' }))).model || AI_MODEL;
  const cache = new Map();
  let calls = 0; let inTok = 0; let outTok = 0; let failed = false;
  const judge = async (mineB64, theirsB64, key = '') => {
    if (key && cache.has(key)) return cache.get(key);
    if (failed || calls >= maxCalls) return null;
    calls++;
    try {
      const res = await client.messages.create({
        model,
        max_tokens: 256,
        ...opts(model, SCHEMA),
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
  judge.stats = () => ({ calls, inTok, outTok, model });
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
  let model = AI_MODEL;
  try {
    const p = await pickModel(client);
    if (!p.model) { log(`ИИ-агент выключен: ключу не доступна ни одна из моделей ${AI_MODELS.join(', ')}`); return null; }
    model = p.model;
  } catch (e) { log(`ИИ-агент выключен: ${explainAiError(e, Anthropic)}`); return null; }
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
        model,
        max_tokens: 1024,
        ...opts(model, TILE_SCHEMA),
        messages: [{ role: 'user', content }],
      });
      inTok += res.usage?.input_tokens || 0; outTok += res.usage?.output_tokens || 0;
      if (res.stop_reason !== 'end_turn') return null;
      const text = res.content.find((b) => b.type === 'text')?.text || '';
      const out = tiles.map(() => 'no');
      for (const x of JSON.parse(text).tiles || []) if (x.i >= 1 && x.i <= tiles.length) out[x.i - 1] = x.v;
      return out;
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError || /credit|balance/i.test(String(e?.message))) {
        failed = true; log(`ИИ-агент выключен до конца прогона: ${explainAiError(e, Anthropic, model)}`);
      } else {
        log(`ИИ-агент: ${explainAiError(e, Anthropic, model)} — страница решена алгоритмом.`);
      }
      return null;
    }
  };
  // Цена по тарифу Haiku 5.5 ($0,10 / $0,50 за 1 млн токенов).
  agent.stats = () => ({ calls, inTok, outTok, model, usd: (inTok * PRICE[model][0] + outTok * PRICE[model][1]) / 1e6 });
  agent.model = model;
  return agent;
}

// Кнопка «Проверить ключ»: список моделей ключа → выбор модели → крошечный настоящий запрос
// (≈ 20 токенов, доли копейки): так видно и доступ к модели, и есть ли деньги на счёте.
export async function testAiKey(apiKey) {
  if (!apiKey) return { ok: false, text: 'Ключ не введён' };
  let Anthropic;
  try { ({ default: Anthropic } = await import('@anthropic-ai/sdk')); } catch { return { ok: false, text: 'На сервере не установлена библиотека @anthropic-ai/sdk — переустановите (deploy/install.sh)' }; }
  const client = new Anthropic({ apiKey, maxRetries: 1, timeout: 30_000 });
  let picked;
  try { picked = await pickModel(client); } catch (e) { return { ok: false, text: explainAiError(e, Anthropic) }; }
  if (!picked.model) return { ok: false, text: `Ключу не доступна ни одна из моделей ${AI_MODELS.join(', ')}. Доступны: ${picked.ids.slice(0, 12).join(', ') || 'ничего'}` };
  try {
    await client.messages.create({ model: picked.model, max_tokens: 16, messages: [{ role: 'user', content: 'Say ok' }] });
  } catch (e) { return { ok: false, model: picked.model, text: explainAiError(e, Anthropic, picked.model) }; }
  const note = picked.model === AI_MODEL ? '' : ` (основная ${AI_MODEL} недоступна — робот возьмёт эту запасную, она дороже)`;
  return { ok: true, model: picked.model, text: `Ключ работает: модель ${picked.model}${note}, запрос прошёл, деньги на счёте есть` };
}
