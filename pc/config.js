// Настройки приложения «Антивор» на компьютере Марка.
// Всё лежит в %LOCALAPPDATA%\Antivor\ (на других системах — ~/.antivor/):
//   config.json — адрес сервера, ключ робота, путь к браузеру, расписание;
//   chrome-profile\ — отдельный профиль Chrome для робота (Ozon запоминает пройденную проверку);
//   last-run.log, scan.lock — журнал и признак идущего прогона.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HOME = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Antivor') : path.join(os.homedir(), '.antivor');
export const PATHS = {
  config: path.join(HOME, 'config.json'),
  // Новый профиль (v2): в старом остались отметки Ozon от запуска с «роботными» флагами.
  profile: path.join(HOME, 'chrome-profile-v2'),
  log: path.join(HOME, 'last-run.log'),
  lock: path.join(HOME, 'scan.lock'),
  // Wildberries (02.12.2026): свой профиль Chrome, журнал, признак прогона и папка своих фото для загрузки.
  profileWb: path.join(HOME, 'chrome-profile-wb'),
  logWb: path.join(HOME, 'last-run-wb.log'),
  lockWb: path.join(HOME, 'scan-wb.lock'),
  wbPhotos: path.join(HOME, 'wb-photos'),
  models: path.join(HOME, 'models'),
};

export function loadConfig() {
  let c = {};
  try { c = JSON.parse(readFileSync(PATHS.config, 'utf8').replace(/^﻿/, '')); } catch { /* ещё нет */ }
  return {
    server: c.server || 'https://tea-master-team.ru/management/anti-theft',
    token: c.token || '',
    browser: c.browser || '',
    // Ключ Claude API для ИИ-проверки спорных фото (необязательно). Можно и переменной ANTHROPIC_API_KEY.
    aiKey: c.aiKey || '',
    schedule: { enabled: Boolean(c.schedule?.enabled), time: /^\d{2}:\d{2}$/.test(c.schedule?.time || '') ? c.schedule.time : '21:00' },
    // Расписание робота Wildberries (02.12.2026) — отдельное, по умолчанию через 3 часа после Ozon.
    scheduleWb: { enabled: Boolean(c.scheduleWb?.enabled), time: /^\d{2}:\d{2}$/.test(c.scheduleWb?.time || '') ? c.scheduleWb.time : '00:00' },
    // Жалобы ВБ, этапы 5–6 (06.12.2026): файл факсимильной подписи, подписывать ли сразу после «Проверено»,
    // и режим отправки в форму ВБ: dry — пробный прогон (не нажимает «Отправить»), live — по-настоящему.
    signature: typeof c.signature === 'string' ? c.signature : '',
    autoSign: c.autoSign !== false,
    wbSend: c.wbSend === 'live' ? 'live' : 'dry',
  };
}

export function saveConfig(c) {
  mkdirSync(HOME, { recursive: true });
  writeFileSync(PATHS.config, JSON.stringify(c, null, 2));
}
