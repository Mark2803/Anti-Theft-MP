// Выгрузка в CSV, который Excel открывает без «кракозябр» (UTF-8 с BOM, разделитель «;»).
import { STATUSES } from './lifecycle.js';
import { mskDate, daysBetween } from './env.js';

const cell = (v) => {
  const s = String(v ?? '');
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function suspectsCsv(list, now = new Date()) {
  const today = mskDate(now);
  const head = ['SKU копии', 'Ссылка на копию', 'Название', 'Продавец', 'SKU оригинала', 'Ссылка на оригинал',
    'Фото, %', 'Текст, %', 'Найдена', 'Статус', 'Дата жалобы', '№ обращения', 'Дней после жалобы',
    'Последняя проверка', 'Состояние', 'Удалена', 'В архиве с', 'Заметка'];
  const rows = list.map((s) => [
    s.sku, s.url, s.title, s.seller, s.originalSku, `https://www.ozon.ru/product/${s.originalSku}/`,
    s.photoPercent, s.textPercent, s.foundAt, STATUSES[s.status] || s.status, s.complaintDate, s.ticket,
    s.complaintDate && s.state !== 'removed' ? daysBetween(s.complaintDate, today) : '',
    s.lastCheckAt, s.state === 'removed' ? 'Удалена' : 'Висит', s.removedAt, s.archived || '', s.note,
  ]);
  return '﻿' + [head, ...rows].map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n';
}
