// Файлы данных робота Ozon (папка data/ozon/). Отдельно от сканера, чтобы сайт
// мог их читать, не загружая браузер.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DATA } from '../common/env.js';

export const DIR = path.join(DATA, 'ozon');
export const FILES = {
  settings: path.join(DIR, 'settings.json'),
  suspects: path.join(DIR, 'suspects.json'),
  originals: path.join(DIR, 'originals.json'),
  seen: path.join(DIR, 'seen.json'),
  sellers: path.join(DIR, 'sellers.json'),
  runs: path.join(DIR, 'runs.json'),
  run: path.join(DIR, 'run.json'),
  lock: path.join(DIR, 'scan.lock'),
  log: path.join(DIR, 'last-run.log'),
  aiKey: path.join(DIR, 'ai-key.json'),   // старый файл: ключ Claude (переносится в ai-keys.json)
  aiKeys: path.join(DIR, 'ai-keys.json'), // ключи ИИ по провайдерам { deepseek: { key, folder, at }, … }; наружу — только последние 4 знака
};

// Номер процесса идущего прогона или 0.
export function scanRunning(lockFile = FILES.lock) {
  try {
    const pid = Number(readFileSync(lockFile, 'utf8'));
    if (!pid) return 0;
    process.kill(pid, 0);
    return pid;
  } catch { return 0; }
}
