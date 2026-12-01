// Нейросеть SSCD (Meta, лицензия MIT) — «поиск копий изображений»: обучена узнавать ту же картинку
// после обрезки, надписей, сжатия, смены цвета. Каждое фото → 512 чисел («отпечаток»); похожесть двух
// фото — косинус отпечатков (0…1). По статье авторов: > 0,75 — копия с точностью ~90 %.
//
// Проверочный режим (решение Марка 01.12.2026): нейросеть только СРАВНИВАЕТСЯ с нынешней сверкой на
// выдачах по ссылкам Марка, находки робота не меняет.
// Библиотека onnxruntime-node — необязательная (optionalDependencies); модель скачивается один раз
// (~98 МБ) с huggingface.co в папку моделей (на ПК — %LOCALAPPDATA%\Antivor\models).
import { existsSync, statSync, mkdirSync, createWriteStream, renameSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const SSCD_MODEL = {
  file: 'sscd_disc_mixup.onnx',
  url: 'https://huggingface.co/nutszebra/sscd_onnx/resolve/main/sscd_disc_mixup.onnx',
  bytes: 98_156_202,
  size: 288, // сторона картинки на входе
};
// Порог «копия» по статье SSCD и запасные ступени для сравнения.
export const SSCD_COPY = 0.75;

const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

// Скачать модель, если её ещё нет (или файл недокачан). Ответ — путь к файлу.
export async function ensureModel(dir, { model = SSCD_MODEL, fetchImpl = fetch, log = () => {} } = {}) {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, model.file);
  if (existsSync(file) && (!model.bytes || statSync(file).size === model.bytes)) return file;
  log(`Нейросеть: скачиваю модель (${Math.round((model.bytes || 0) / 1e6)} МБ, один раз)…`);
  const res = await fetchImpl(model.url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`модель не скачалась (ответ ${res.status})`);
  const part = `${file}.part`;
  try {
    await pipeline(Readable.fromWeb(res.body), createWriteStream(part));
    const got = statSync(part).size;
    if (model.bytes && got !== model.bytes) throw new Error(`модель скачалась не полностью (${got} из ${model.bytes} байт)`);
    renameSync(part, file);
  } catch (e) { try { unlinkSync(part); } catch { /* нет файла */ } throw e; }
  log('Нейросеть: модель скачана');
  return file;
}

// RGB-байты квадрата size×size (по 3 на точку, строка за строкой) → вход сети [1,3,size,size].
export function toTensorData(rgb, size) {
  const n = size * size;
  const out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) out[c * n + i] = (rgb[i * 3 + c] / 255 - MEAN[c]) / STD[c];
  return out;
}

export function normalize(v) {
  let s = 0;
  for (const x of v) s += x * x;
  const k = s > 0 ? 1 / Math.sqrt(s) : 0;
  return Float32Array.from(v, (x) => x * k);
}

// Косинус двух нормированных отпечатков.
export function cosine(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

// Загрузить сеть. Ответ — { size, embed(rgb) → Float32Array } или ошибка с понятной причиной.
// modelFile — готовый файл модели (для тестов); иначе модель берётся/скачивается в dir.
export async function loadSscd({ dir, modelFile = '', size = SSCD_MODEL.size, log = () => {}, fetchImpl } = {}) {
  let ort;
  try { ort = await import('onnxruntime-node'); } catch {
    throw new Error('не установлена библиотека onnxruntime-node — обновите приложение (команда установки)');
  }
  ort = ort.default?.InferenceSession ? ort.default : ort;
  const file = modelFile || await ensureModel(dir, { log, fetchImpl });
  const session = await ort.InferenceSession.create(file, { graphOptimizationLevel: 'all' });
  const input = session.inputNames[0];
  const output = session.outputNames[0];
  // Если в модели размер входа зашит — берём его.
  const dims = session.inputMetadata?.[0]?.shape;
  if (Array.isArray(dims) && Number.isInteger(dims[2]) && dims[2] > 0) size = dims[2];
  return {
    size,
    async embed(rgb) {
      const t = new ort.Tensor('float32', toTensorData(rgb, size), [1, 3, size, size]);
      const r = await session.run({ [input]: t });
      return normalize(r[output].data);
    },
  };
}
