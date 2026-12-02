// Поиск копий на Wildberries с компьютера Марка: видимое окно Chrome (свой профиль робота ВБ),
// ваши фото загружаются в «поиск по фото» ВБ с диска, находки — в общий список «Проверить» на сервере.
// Запуск: окно «Антивор» → вкладка «Wildberries» → «Искать на Wildberries».
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { main } from '../src/wb/scan.js';
import { remoteRepo } from '../src/ozon/repo.js';
import { loadConfig, PATHS, HOME } from './config.js';
import { POWERSHELL } from './schedule.js';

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
  clientOptions: { interactive: true, userDataDir: PATHS.profileWb, chromePath: cfg.browser, onHuman: beep, proxy: '' },
  lockFile: PATHS.lockWb,
  otherLock: PATHS.lock,
  logFile: PATHS.logWb,
  cacheDir: PATHS.wbPhotos,
  modelDir: PATHS.models,
});
if (process.platform === 'win32' && res?.error !== 'уже идёт') {
  const st = res?.stats || {};
  const text = res?.error
    ? `Поиск на Wildberries прервался: ${res.error}\nПодробности — журнал во вкладке «Wildberries».`
    : `Поиск на Wildberries завершён.\nПоисков по фото: ${st.photos ?? 0}\nНовых копий: ${st.found ?? 0}\nСписок — «Проверить» в окне «Антивор».`;
  await new Promise((done) => {
    const p = spawn(POWERSHELL, ['-NoProfile', '-Command', `(New-Object -ComObject WScript.Shell).Popup($env:ANTIVOR_MSG, 0, 'Антивор', ${res?.error ? 48 : 64}) | Out-Null`],
      { stdio: 'ignore', windowsHide: true, env: { ...process.env, ANTIVOR_MSG: text } });
    p.on('exit', done); p.on('error', done);
  });
}
process.exit(res?.error ? 1 : 0);
