// Обновить задачу расписания после переустановки: node pc/set-schedule.js 21:00
import { setSchedule } from './schedule.js';
setSchedule(process.argv[2] || '21:00').then(() => console.log('Расписание обновлено'), (e) => { console.error(`Расписание: ${e.message}`); });
