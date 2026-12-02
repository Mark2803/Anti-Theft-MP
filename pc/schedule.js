// Расписание через Планировщик заданий Windows: задача «Antivor-Ozon» (робот Ozon) и «Antivor-WB» (робот Wildberries, 02.12.2026).
// Задача запускается от имени Марка и только когда он вошёл в Windows — иначе окна Chrome не будет видно.
// Если в назначенное время компьютер был выключен, робот запустится, как только его включат.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { HOME } from './config.js';

export const TASK = 'Antivor-Ozon';
// kind: 'ozon' | 'wb' — какой робот запускать по расписанию.
const TASKS = { ozon: TASK, wb: 'Antivor-WB' };
const RUN = { ozon: ['run-scan.vbs', 'scan-pc.js'], wb: ['run-wb.vbs', 'scan-wb-pc.js'] };
const taskOf = (kind) => TASKS[kind] || TASK;
const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Полный путь к PowerShell: при запуске с ярлыка в PATH его может не быть (ошибка «spawn powershell ENOENT»).
export const POWERSHELL = process.platform === 'win32'
  ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  : 'powershell';
const q = (s) => `'${String(s).replace(/'/g, "''")}'`; // строка для PowerShell

function ps(script) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') return reject(new Error('Расписание работает только в Windows'));
    execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${script}`],
      { windowsHide: true, timeout: 30_000 }, (err, out, errOut) => (err ? reject(new Error((errOut || err.message).trim().split('\n')[0])) : resolve(out.trim())));
  });
}

export async function setSchedule(time, kind = 'ozon') {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Время — в виде ЧЧ:ММ');
  // Через run-scan.vbs (его создаёт установщик) — без чёрного окна-терминала; если его нет — напрямую.
  const [vbsName, script] = RUN[kind] || RUN.ozon;
  const vbs = path.join(HOME, vbsName);
  const action = existsSync(vbs)
    ? `$a = New-ScheduledTaskAction -Execute ${q(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe'))} -Argument ${q('"' + vbs + '"')} -WorkingDirectory ${q(APP)}`
    : `$a = New-ScheduledTaskAction -Execute ${q(process.execPath)} -Argument ${q('"' + path.join(APP, 'pc', script) + '"')} -WorkingDirectory ${q(APP)}`;
  await ps([
    action,
    `$t = New-ScheduledTaskTrigger -Daily -At ${q(time)}`,
    '$s = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 5) -MultipleInstances IgnoreNew',
    `Register-ScheduledTask -TaskName ${q(taskOf(kind))} -Action $a -Trigger $t -Settings $s -Description ${q(`Antivor: poisk kopiy kartochek ${kind === 'wb' ? 'Wildberries' : 'Ozon'}`)} -Force | Out-Null`,
  ].join('; '));
}

export async function removeSchedule(kind = 'ozon') {
  await ps(`Unregister-ScheduledTask -TaskName ${q(taskOf(kind))} -Confirm:$false -ErrorAction SilentlyContinue`);
}

// { exists, next, last, lastResult }
export async function scheduleInfo(kind = 'ozon') {
  try {
    const out = await ps(`$t = Get-ScheduledTask -TaskName ${q(taskOf(kind))} -ErrorAction SilentlyContinue; if ($t) { $i = $t | Get-ScheduledTaskInfo; @{ exists = $true; next = if ($i.NextRunTime) { $i.NextRunTime.ToString('dd.MM.yyyy HH:mm') } else { '' }; last = if ($i.LastRunTime -and $i.LastRunTime.Year -gt 2000) { $i.LastRunTime.ToString('dd.MM.yyyy HH:mm') } else { '' } } | ConvertTo-Json -Compress } else { '{"exists":false}' }`);
    return JSON.parse(out || '{"exists":false}');
  } catch (e) { return { exists: false, error: e.message }; }
}
