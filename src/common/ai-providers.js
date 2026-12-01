// Выбор ИИ для проверки копий (решение Марка 01.12.2026: «чтобы я мог выбирать, с каким ИИ прогонять»).
// Один и тот же запрос «текст + картинки → короткий JSON» к разным провайдерам.
// Без новых библиотек: DeepSeek, Яндекс, OpenAI и Gemini — обычный fetch; Claude — через уже
// подключённую @anthropic-ai/sdk.
//
// Что умеет смотреть картинки (проверено по документации 01.12.2026):
//  DeepSeek — модель deepseek-flash, адрес api.deepseek.com (как у OpenAI); из России работает.
//  Яндекс AI Studio (облако Яндекса, «Алиса AI») — модель qwen3.6-35b-a3b, адрес ai.api.cloud.yandex.net/v1,
//    нужен ID каталога (folder ID) и API-ключ с правом ai.languageModels.user; из России работает.
//  OpenAI (ChatGPT) и Google Gemini — умеют, но из России API обычно не пускает (нужен ключ и зарубежный адрес).
//  Anthropic (Claude) — умеет, Россию тоже не пускает.
//  GigaChat — по одной картинке на сообщение и до 10 за разговор: для 12 плиток на странице не годится.

export const PROVIDERS = {
  deepseek: { name: 'DeepSeek', model: 'deepseek-flash', base: 'https://api.deepseek.com', russia: true },
  yandex: { name: 'Яндекс AI Studio (Алиса)', model: 'qwen3.6-35b-a3b', base: 'https://ai.api.cloud.yandex.net/v1', folder: true, russia: true },
  openai: { name: 'ChatGPT (OpenAI)', model: 'gpt-5-mini', base: 'https://api.openai.com/v1' },
  gemini: { name: 'Gemini (Google)', model: 'gemini-2.5-flash-lite' },
  anthropic: { name: 'Claude (Anthropic)', model: 'claude-haiku-5-5' },
};
export const PROVIDER_IDS = Object.keys(PROVIDERS);

// Крошечная картинка 64×64 для кнопки «Проверить»: запрос с картинкой стоит доли копейки.
export const TEST_JPEG = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCABAAEADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDn6KKK8k/QAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigD//Z';

// Ошибка ИИ с понятной причиной по-русски (why) и сырым ответом провайдера (raw).
export class AiError extends Error {
  constructor(why, raw = '', status = 0, fatal = false) { super(`${why}${raw ? `. Ответ: ${raw}` : ''}`); this.why = why; this.raw = raw; this.status = status; this.fatal = fatal; }
}

// Причина по коду ответа и тексту. fatal — дальше в этом прогоне не пытаться (ключ, деньги, страна, модель).
export function classify(status, raw, model = '') {
  const t = String(raw);
  if (/region|country|location|territory|unsupported_country|not available in your/i.test(t)) return new AiError('этот ИИ не работает из вашей страны (Россия): нужен зарубежный адрес — выберите DeepSeek или Яндекс', t, status, true);
  if (/credit|balance|billing|insufficient_quota|payment|Insufficient Balance|quota exceeded/i.test(t) || status === 402) return new AiError('на счёте нет денег (или платёж ещё не прошёл)', t, status, true);
  if (status === 401 || /invalid.*(api.?key|x-api-key)|API key not valid|unauthenticated/i.test(t)) return new AiError('ключ не принят: неверный или отозван', t, status, true);
  if (status === 404 || /model.*(not found|does not exist|not exist)|unknown model/i.test(t)) return new AiError(`модель ${model} не найдена — впишите другую в поле «Модель»`, t, status, true);
  if (status === 403) return new AiError('нет доступа (права ключа, модель или страна)', t, status, true);
  if (status === 429) return new AiError('превышен лимит запросов — подождите минуту', t, status);
  if (status === 400 && /image|vision|multimodal/i.test(t)) return new AiError(`модель ${model} не принимает картинки — выберите другую`, t, status, true);
  return new AiError(`ошибка ИИ${status ? ` (${status})` : ''}`, t, status);
}

// JSON из ответа модели: бывает обёрнут в ```json … ``` или с текстом вокруг.
export function parseJson(text) {
  const s = String(text || '').replace(/```(?:json)?/gi, '');
  const a = s.indexOf('{'); const b = s.lastIndexOf('}');
  return JSON.parse(a >= 0 && b > a ? s.slice(a, b + 1) : s);
}

const readErr = async (res) => {
  const body = await res.text().catch(() => '');
  try { const j = JSON.parse(body); return String(j.error?.message || j.message || j.error || body).slice(0, 300); } catch { return body.slice(0, 300); }
};

// cfg: { provider, key, model, folder }. Ответ: { provider, model, ask(parts, { maxTokens, schema }) },
// parts — [{ text } | { jpeg: base64 }]; ask → { text, inTok, outTok } или бросает AiError.
export async function makeVision(cfg = {}, { fetchImpl = globalThis.fetch } = {}) {
  const id = cfg.provider;
  const p = PROVIDERS[id];
  if (!p) throw new AiError('ИИ не выбран');
  if (!cfg.key) throw new AiError(`не введён ключ ${p.name}`);
  if (p.folder && !cfg.folder) throw new AiError('для Яндекса нужен ID каталога (folder ID)');
  const model = String(cfg.model || p.model).trim();

  if (id === 'anthropic') {
    let Anthropic;
    try { ({ default: Anthropic } = await import('@anthropic-ai/sdk')); } catch { throw new AiError('не установлена библиотека @anthropic-ai/sdk — переустановите приложение'); }
    const client = new Anthropic({ apiKey: cfg.key, maxRetries: 2, timeout: 90_000 });
    const noEffort = /haiku-4-5/.test(model);
    return {
      provider: id, model,
      async ask(parts, { maxTokens = 512, schema } = {}) {
        const content = parts.map((x) => (x.jpeg ? { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: x.jpeg } } : { type: 'text', text: x.text }));
        try {
          const res = await client.messages.create({
            model, max_tokens: maxTokens, thinking: { type: 'disabled' },
            ...(schema ? { output_config: { ...(noEffort ? {} : { effort: 'low' }), format: { type: 'json_schema', schema } } } : (noEffort ? {} : { output_config: { effort: 'low' } })),
            messages: [{ role: 'user', content }],
          });
          if (res.stop_reason === 'refusal') throw new AiError('ИИ отказался отвечать');
          return { text: res.content.find((b) => b.type === 'text')?.text || '', inTok: res.usage?.input_tokens || 0, outTok: res.usage?.output_tokens || 0 };
        } catch (e) {
          if (e instanceof AiError) throw e;
          throw classify(e?.status || 0, String(e?.error?.error?.message || e?.message || e), model);
        }
      },
    };
  }

  if (id === 'gemini') {
    return {
      provider: id, model,
      async ask(parts, { maxTokens = 512 } = {}) {
        const body = {
          contents: [{ role: 'user', parts: parts.map((x) => (x.jpeg ? { inline_data: { mime_type: 'image/jpeg', data: x.jpeg } } : { text: x.text })) }],
          generationConfig: { responseMimeType: 'application/json', maxOutputTokens: maxTokens, temperature: 0 },
        };
        let res;
        try {
          res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
            method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': cfg.key }, body: JSON.stringify(body), signal: AbortSignal.timeout(90_000),
          });
        } catch (e) { throw new AiError('нет связи с Google', String(e.message || e)); }
        if (!res.ok) throw classify(res.status, await readErr(res), model);
        const j = await res.json();
        const text = (j.candidates?.[0]?.content?.parts || []).map((x) => x.text || '').join('');
        return { text, inTok: j.usageMetadata?.promptTokenCount || 0, outTok: j.usageMetadata?.candidatesTokenCount || 0 };
      },
    };
  }

  // Как у OpenAI: DeepSeek, Яндекс, OpenAI.
  const headers = { 'content-type': 'application/json' };
  if (id === 'yandex') { headers.authorization = `Api-Key ${cfg.key}`; headers['OpenAI-Project'] = cfg.folder; } else headers.authorization = `Bearer ${cfg.key}`;
  const wire = id === 'yandex' && !model.startsWith('gpt://') ? `gpt://${cfg.folder}/${model}` : model;
  return {
    provider: id, model,
    async ask(parts, { maxTokens = 512 } = {}) {
      const content = parts.map((x) => (x.jpeg ? { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${x.jpeg}` } } : { type: 'text', text: x.text }));
      const body = { model: wire, messages: [{ role: 'user', content }] };
      // У новых моделей OpenAI — max_completion_tokens (в него входят и «размышления»).
      // Qwen у Яндекса и новые модели DeepSeek сначала «размышляют», и размышления съедают лимит ответа —
      // ответ приходил пустым («Unexpected end of JSON input», 01.12.2026). Лимит с запасом + просьба не размышлять.
      if (id === 'openai') body.max_completion_tokens = Math.max(maxTokens, 2000); else { body.max_tokens = Math.max(maxTokens, 6000); body.temperature = 0; }
      if (id === 'yandex' || id === 'deepseek') content.push({ type: 'text', text: 'Reply immediately with the JSON only, no reasoning. /no_think' });
      let res;
      try {
        res = await fetchImpl(`${p.base}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(90_000) });
      } catch (e) { throw new AiError(`нет связи с ${p.name}`, String(e.message || e)); }
      if (!res.ok) throw classify(res.status, await readErr(res), model);
      const raw = await res.text();
      let j;
      try { j = JSON.parse(raw); } catch { throw new AiError(`${p.name} ответил не JSON`, `${res.status}: ${raw.slice(0, 200)}`); }
      const ch = j.choices?.[0] || {};
      const m = ch.message?.content;
      let text = Array.isArray(m) ? m.map((x) => x.text || '').join('') : String(m || '');
      // Ответ только в «размышлениях» — берём JSON оттуда.
      const thoughts = String(ch.message?.reasoning_content || ch.message?.reasoning || '');
      if (!text.includes('{') && thoughts.includes('{')) text = thoughts.slice(thoughts.lastIndexOf('{', thoughts.lastIndexOf('{"tiles"') >= 0 ? thoughts.lastIndexOf('{"tiles"') : thoughts.length));
      if (!text.trim()) throw new AiError(`${p.name} прислал пустой ответ${ch.finish_reason === 'length' ? ' — модель исчерпала лимит на «размышления»' : ''}`, `finish_reason=${ch.finish_reason || '?'}, токенов ${j.usage?.prompt_tokens || 0}+${j.usage?.completion_tokens || 0}; ${raw.slice(0, 200)}`);
      return { text, inTok: j.usage?.prompt_tokens || 0, outTok: j.usage?.completion_tokens || 0 };
    },
  };
}

// Кнопка «Проверить»: настоящий крошечный запрос с картинкой — видно ключ, страну, деньги, модель и картинки.
export async function testVision(cfg, deps) {
  try {
    const v = await makeVision(cfg, deps);
    const r = await v.ask([{ jpeg: TEST_JPEG }, { text: 'What is the main color of this image? Answer with JSON only: {"color":"..."}' }], { maxTokens: 50 });
    let color = '';
    try { color = parseJson(r.text).color || ''; } catch { return { ok: false, text: `${PROVIDERS[cfg.provider].name} отвечает, но не в нужном виде (нужен JSON): «${String(r.text).slice(0, 150)}»` }; }
    return { ok: true, model: v.model, text: `Работает: ${PROVIDERS[cfg.provider].name}, модель ${v.model}, картинку видит${color ? ` (цвет: «${color}»)` : ''}. Запрос: ${r.inTok} + ${r.outTok} токенов` };
  } catch (e) {
    return { ok: false, text: e instanceof AiError ? e.message : String(e.message || e) };
  }
}
