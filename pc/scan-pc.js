// Прогон робота Ozon с компьютера Марка: видимое окно Chrome, данные — на сервере «Антивора».
// Запуск: ярлык «Антивор» → «Запустить сейчас», или Планировщик Windows по расписанию.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { main } from '../src/ozon/scan.js';
import { remoteRepo } from '../src/ozon/repo.js';
import { loadConfig, PATHS, HOME } from './config.js';
import { POWERSHELL } from './schedule.js';

// Звук и мигание, когда нужен человек (проверка «я не робот»).
function beep() {
  if (process.platform !== 'win32') { process.stdout.write('\x07'); return; }
  spawn(POWERSHELL, ['-NoProfile', '-Command', '1..3 | % { [System.Media.SystemSounds]::Exclamation.Play(); Start-Sleep -Milliseconds 700 }'], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
}

const cfg = loadConfig();
mkdirSync(HOME, { recursive: true });
if (!cfg.token) {
  console.error('Не задан ключ робота. Переустановите приложение «Антивор» и вставьте ключ с сервера.');
  process.exit(1);
}
const res = await main({
  repo: remoteRepo(cfg.server, cfg.token),
  clientOptions: { interactive: true, userDataDir: PATHS.profile, chromePath: cfg.browser, onHuman: beep, proxy: '' },
  lockFile: PATHS.lock,
  logFile: PATHS.log,
  where: 'компьютер',
  aiKey: cfg.aiKey || process.env.ANTHROPIC_API_KEY || '',
});
// Окошко «прогон завершён» — чтобы было видно, что всё закончилось.
if (process.platform === 'win32' && res?.error !== 'уже идёт') {
  const st = res?.stats || {};
  const text = res?.error
    ? `Прогон прервался: ${res.error}\nПодробности — «Журнал прогона» в окне «Антивор».`
    : `Прогон завершён.\nНовых копий: ${st.found ?? 0}\nПерепроверено: ${st.rechecked ?? 0}, удалено: ${st.removed ?? 0}\nСписок — в окне «Антивор».`;
  await new Promise((done) => {
    const p = spawn(POWERSHELL, ['-NoProfile', '-Command', `(New-Object -ComObject WScript.Shell).Popup($env:ANTIVOR_MSG, 0, 'Антивор', ${res?.error ? 48 : 64}) | Out-Null`],
      { stdio: 'ignore', windowsHide: true, env: { ...process.env, ANTIVOR_MSG: text } });
    p.on('exit', done); p.on('error', done);
  });
}
process.exit(res?.error ? 1 : 0);
