// Хранилище в JSON-файлах (папка data/). Сканер и сайт — разные процессы,
// поэтому каждое изменение делается под блокировкой: прочитать свежую версию,
// поменять, записать целиком (через временный файл, чтобы файл не побился).
import { readFile, writeFile, rename, mkdir, rmdir, stat } from 'node:fs/promises';
import path from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function lock(file) {
  const dir = `${file}.lock`;
  for (let i = 0; i < 400; i++) {
    try { await mkdir(dir); return dir; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      // Блокировка старше 30 секунд — процесс упал, снимаем.
      try { const s = await stat(dir); if (Date.now() - s.mtimeMs > 30_000) await rmdir(dir).catch(() => {}); } catch { /* уже сняли */ }
      await sleep(25 + Math.random() * 50);
    }
  }
  throw new Error(`Не удалось занять файл ${path.basename(file)}`);
}

export async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch (e) {
    if (e.code === 'ENOENT') return structuredClone(fallback);
    throw e;
  }
}

async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 1));
  await rename(tmp, file);
}

// fn получает свежие данные, меняет их на месте или возвращает новые.
export async function update(file, fallback, fn) {
  await mkdir(path.dirname(file), { recursive: true });
  const l = await lock(file);
  try {
    const cur = await readJson(file, fallback);
    const next = (await fn(cur)) ?? cur;
    await writeJson(file, next);
    return next;
  } finally {
    await rmdir(l).catch(() => {});
  }
}
