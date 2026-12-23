// Жалобы на продавцов ВБ: кто попадает, текст претензии, журнал сроков (10 дней), поля формы.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  claimGroups, claimBody, evidenceBody, markClaim, resetChecks, clearStage, restoreCleared, claimStages, claimRows, addDays, normalizeProfile, profileGaps,
  safeName, folderName, docSlot, claimKey, CLAIM_DAYS, WB_FORM, readmeText, rightsBody,
} from '../src/common/wb-claims.js';

const wb = (nm, extra = {}) => ({
  sku: `wb${nm}`, mp: 'wb', nm: String(nm), status: 'confirmed', state: 'active', archived: '',
  seller: 'Магазин А', sellerId: '111', url: `https://www.wildberries.ru/catalog/${nm}/detail.aspx`,
  pair: { mine: 'https://x/mine.jpg', theirs: 'https://x/theirs.webp' }, originalSku: '5001', photoPercent: 91, ...extra,
});

test('в жалобы — только подтверждённые копии ВБ, по продавцам, больше копий — выше', () => {
  const list = {
    a: wb(100001), b: wb(100002), c: wb(100003, { seller: 'Магазин Б', sellerId: '222' }),
    d: wb(100004, { status: 'new' }),            // не проверено глазами
    e: wb(100005, { status: 'complained' }),     // уже подано
    f: wb(100006, { state: 'removed' }),         // карточки нет
    g: wb(100007, { archived: '2026-12-01' }),   // в архиве
    h: { sku: '123456789', status: 'confirmed', seller: 'Ozon' }, // Ozon
    i: wb(100008, { seller: '', sellerId: '', sellerUrl: '' }), // без продавца
    j: wb(100009, { sellerId: '', sellerUrl: 'https://www.wildberries.ru/seller/333' , seller: 'В' }),
  };
  const { groups, noSeller } = claimGroups(list, new Set(['100009']));
  assert.deepEqual(groups.map((g) => [g.key, g.items.map((x) => x.nm)]), [['111', ['100001', '100002']], ['222', ['100003']]]);
  assert.deepEqual(noSeller, ['100008']);
  // номер продавца из ссылки
  assert.equal(claimGroups({ j: list.j }).groups[0].key, '333');
  assert.equal(claimKey('', 'Магазин'), 'name:магазин');
});

test('претензия адресована продавцу, все артикулы, подпись — пустая линия, без картинки подписи', () => {
  const g = claimGroups({ a: wb(100001), b: wb(100002) }).groups[0];
  const p = normalizeProfile({ holder: 'ИП Петров П. П.', email: 'a@b.ru', signer: 'Петров П. П.', rightDoc: 'договор № 1 от 01.01.2026' });
  const html = claimBody(g, p, '2026-12-04');
  assert.match(html, /Магазин А/);
  assert.match(html, /номер продавца на Wildberries: 111/);
  assert.match(html, /100001 100002/);
  assert.match(html, /договор № 1 от 01\.01\.2026/);
  assert.match(html, /«04» декабря 2026 г\./);
  assert.match(html, /Печать отсутствует/);
  assert.doesNotMatch(html, /<img/); // никакой картинки подписи / факсимиле
  // незаполненное — линия для ручки
  const empty = claimBody(g, normalizeProfile({}), '');
  assert.match(empty, /class="line"/);
  assert.match(empty, /«___»/);
  // в тексте нет внедрённого HTML из названия продавца
  const bad = claimBody({ ...g, name: '<script>x</script>' }, p, '2026-12-04');
  assert.doesNotMatch(bad, /<script>/);
});

test('доказательства: их фото и наше, ссылка, без процента сходства', () => {
  const g = claimGroups({ a: wb(100001) }).groups[0];
  const html = evidenceBody(g, normalizeProfile({}), '2026-12-04');
  assert.match(html, /theirs\.webp/);
  assert.match(html, /mine\.jpg/);
  assert.doesNotMatch(html, /91 %/); // 06.12.2026, Марк: процент сходства для ВБ ничего не значит
  assert.match(html, /04\.12\.2026/);
  assert.match(readmeText(g, normalizeProfile({ email: 'a@b.ru' }), '2026-12-04'), /остановится перед «Отправить»/);
});

test('данные правообладателя: чистка и чего не хватает', () => {
  const p = normalizeProfile({ inn: '77 01-234', object: '', noSeal: false });
  assert.equal(p.inn, '7701234');
  assert.ok(p.object.length > 0); // пустое — текст по умолчанию
  assert.equal(p.noSeal, false);
  assert.deepEqual(profileGaps(p), ['правообладатель', 'адрес', 'e-mail', 'кто подписывает', 'документ о праве']);
});

test('журнал: подано → срок 10 дней, просрочка, закрыто', () => {
  assert.equal(CLAIM_DAYS, 10);
  assert.equal(addDays('2026-12-25', 10), '2027-01-04');
  let log = markClaim({}, '111', 'prepared', { day: '2026-12-04', id: '111', name: 'Магазин А', nms: ['100001'], folder: 'C:\\x' });
  assert.equal(log['111'].status, 'prepared');
  log = markClaim(log, '111', 'filled', { day: '2026-12-04' });
  assert.equal(claimRows(log, '2026-12-04')[0].phase, 'filled');
  log = markClaim(log, '111', 'filed', { day: '2026-12-05', date: '2026-12-04', ticket: 'A-1' });
  assert.equal(log['111'].deadline, '2026-12-14');
  let r = claimRows(log, '2026-12-10')[0];
  assert.equal(r.phase, 'filed'); assert.equal(r.left, 4); assert.match(r.hint, /14\.12\.2026/);
  r = claimRows(log, '2026-12-15')[0];
  assert.equal(r.phase, 'overdue'); assert.match(r.hint, /Ответ некорректен/);
  log = markClaim(log, '111', 'closed', { day: '2026-12-16', note: 'убрали фото' });
  assert.equal(claimRows(log, '2026-12-20')[0].phase, 'closed');
  assert.throws(() => markClaim(log, '111', 'нечто', { day: '2026-12-16' }));
});

test('«Начать проверку заново»: снимает проверку, подпись и ошибки, отправленное не трогает', () => {
  const day = '2026-12-23'; let log = {};
  const go = (key, ...acts) => { for (const a of ['prepared', ...acts]) log = markClaim(log, key, a, { day, name: key, nms: ['100001'], folder: `C:\\${key}`, ...(a === 'rejected' ? { note: 'не тот ИНН' } : {}) }); };
  go('new'); go('checked', 'checked'); go('signed', 'checked', 'signed'); go('bad', 'rejected');
  go('filled', 'checked', 'signed', 'filled'); go('filed', 'checked', 'signed', 'filed'); go('closed', 'filed', 'closed');
  const r = resetChecks(log, day);
  assert.equal(r.count, 3);
  for (const k of ['checked', 'signed', 'bad']) {
    const e = r.log[k];
    assert.deepEqual([e.status, e.checkedAt, e.signedAt, e.problem, e.folder], ['prepared', '', '', '', `C:\\${k}`]);
    assert.equal(markClaim(r.log, k, 'checked', { day })[k].status, 'checked');
  }
  for (const k of ['new', 'filled', 'filed', 'closed']) assert.equal(r.log[k], log[k]);
  assert.equal(log.checked.status, 'checked', 'исходный журнал не изменён');
});

test('«Очистить раздел»: этап пустеет, отправленное на месте, можно вернуть, новые копии приходят сами', () => {
  const day = '2026-12-23'; let log = {};
  const go = (key, ...acts) => { for (const a of ['prepared', ...acts]) log = markClaim(log, key, a, { day, name: key, nms: ['100001'], folder: `C:\\${key}`, ...(a === 'rejected' ? { note: 'x' } : {}) }); };
  go('new'); go('bad', 'rejected'); go('checked', 'checked'); go('signed', 'checked', 'signed'); go('filed', 'filed');
  const g = (key, ...nms) => ({ key, name: key, items: nms.map((nm) => ({ nm })) });
  const ready = [g('new', '100001'), g('bad', '100001'), g('checked', '100001'), g('nodocs', '100005')];
  const wait = (l, r = ready) => Object.fromEntries(claimStages({}, l, r).map((x) => [x.id, x.wait]));
  assert.equal(wait(log).prepare, 3);
  const c = clearStage(log, 'prepare', day, ready);
  assert.equal(c.count, 3);
  assert.deepEqual([wait(c.log).prepare, wait(c.log).sign, wait(c.log).send], [0, 1, 1]);
  assert.equal(c.log.new.folder, 'C:\\new');
  for (const k of ['checked', 'signed', 'filed']) assert.equal(c.log[k], log[k]);
  assert.equal(clearStage(c.log, 'prepare', day, ready).count, 0);
  // Новая копия у убранного продавца — он снова на этапе 4; подготовка документов тоже возвращает.
  assert.equal(wait(c.log, [g('new', '100001', '100009')]).prepare, 1);
  assert.equal(markClaim(c.log, 'new', 'prepared', { day, nms: ['100001'] }).new.status, 'prepared');
  const five = clearStage(c.log, 'sign', day, ready);
  assert.deepEqual([five.count, wait(five.log).sign], [1, 0]);
  const back = restoreCleared(five.log, day);
  assert.equal(back.count, 4);
  assert.deepEqual(wait(back.log), wait(log));
  assert.deepEqual([back.log.bad.problem, back.log.checked.status, back.log.nodocs, back.log.new.clearedFrom], ['x', 'checked', undefined, undefined]);
});

test('просроченные — первыми', () => {
  let log = markClaim({}, '1', 'prepared', { day: '2026-12-01', name: 'A', nms: ['100001'] });
  log = markClaim(log, '2', 'prepared', { day: '2026-12-01', name: 'B', nms: ['100002'] });
  log = markClaim(log, '2', 'filed', { day: '2026-12-01', date: '2026-12-01' });
  assert.deepEqual(claimRows(log, '2026-12-20').map((r) => r.key), ['2', '1']);
});

test('имена папок для Windows', () => {
  assert.equal(safeName('ООО "Рога/Копыта": лучшее?'), 'ООО Рога Копыта лучшее');
  assert.equal(folderName(0, { name: 'Магазин А', id: '111' }), '01 Магазин А (111)');
});

test('форма ВБ: робот не нажимает отправку; файлы по подписям полей', () => {
  assert.ok(WB_FORM.forbidden.test('Отправить'));
  assert.ok(!WB_FORM.forbidden.test('Продолжить'));
  assert.equal(docSlot('Доверенность на представителя'), 'authority');
  assert.equal(docSlot('Выписка из ЕГРЮЛ'), 'authority');
  assert.equal(docSlot('Жалоба или претензия'), 'claim');
  assert.equal(docSlot('Фиксация нарушения'), 'evidence');
  assert.equal(docSlot('Фиксация нарушения (жалоба или претензия)'), 'claim');
  assert.equal(docSlot('Документы, подтверждающие права'), 'rights');
  assert.equal(docSlot('Что-то ещё'), null);
});

test('статистика: по продавцу и артикулу — подано, удалено', async () => {
  const { claimStats, statsCsv, recheckTargets } = await import('../src/common/wb-claims.js');
  let log = markClaim({}, '111', 'prepared', { day: '2026-12-04', id: '111', name: 'Магазин А', nms: ['100001', '100002'] });
  log = markClaim(log, '111', 'filed', { day: '2026-12-04', date: '2026-12-04' });
  const suspects = {
    wb100001: wb(100001, { status: 'complained', complaintDate: '2026-12-04', state: 'removed', removedAt: '2026-12-09' }),
    wb100002: wb(100002, { status: 'complained', complaintDate: '2026-12-04' }),
    wb100003: wb(100003),
    wb100004: wb(100004, { status: 'new' }),
  };
  const st = claimStats(log, suspects);
  assert.equal(st[0].total, 2); assert.equal(st[0].removed, 1);
  assert.equal(st[0].skus[0].removedAt, '2026-12-09');
  const csv = statsCsv(st);
  assert.ok(csv.startsWith('﻿'));
  assert.match(csv, /"100001";"";"удалена \/ фото заменили";"09\.12\.2026"/);
  // перепроверка: поданные и подтверждённые, на месте; удалённые и новые — нет
  assert.deepEqual(recheckTargets(suspects).map((x) => x.nm).sort(), ['100002', '100003']);
  assert.deepEqual(recheckTargets(suspects, { onlyComplained: true }).map((x) => x.nm), ['100002']);
});

test('архив ZIP: читается стандартным распаковщиком', async () => {
  const { zipStore } = await import('../src/common/zip.js');
  const { execFileSync } = await import('node:child_process');
  const { writeFileSync, mkdtempSync } = await import('node:fs');
  const os = await import('node:os'); const path = await import('node:path');
  const buf = zipStore([{ name: '01 Магазин/претензия.txt', data: Buffer.from('привет') }, { name: 'b.txt', data: 'x' }]);
  assert.equal(buf.readUInt32LE(0), 0x04034b50);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'zip-'));
  const f = path.join(dir, 'a.zip'); writeFileSync(f, buf);
  try {
    const out = execFileSync('python3', ['-c', 'import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); z.testzip(); print("|".join(z.namelist())); print(z.read(z.namelist()[0]).decode())', f]).toString();
    assert.match(out, /01 Магазин\/претензия\.txt\|b\.txt/);
    assert.match(out, /привет/);
  } catch (e) { if (e.code === 'ENOENT') return; throw e; } // нет python — проверили только заголовок
});

test('доказательства: колонка «Исходник» с файлом и датой, без процента', () => {
  const { groups } = claimGroups({ a: wb(123456), b: wb(234567) }, new Set(), (sku) => (sku === 'wb123456' ? { rel: 'Пуэр\\Обложки\\обложка.psd', score: 88, date: '2023-11-02 09:15', camera: 'Canon EOS R6', img: 'data:image/jpeg;base64,AAA' } : null));
  const html = evidenceBody(groups[0], normalizeProfile({ holder: 'ИП Тест' }), '2026-12-04');
  assert.match(html, /<th>Исходник<\/th>/);
  assert.match(html, /файл «обложка\.psd»/);
  assert.match(html, /создан 02\.11\.2023 09:15, Canon EOS R6/);
  assert.doesNotMatch(html, /88 %/);
  assert.match(html, /class="ev src"/);
  // Без исходников — прежняя таблица.
  const plain = evidenceBody(claimGroups({ a: wb(123456) }).groups[0], normalizeProfile({}), '2026-12-04');
  assert.doesNotMatch(plain, /Исходник/);
  assert.equal(normalizeProfile({}).sourcesDir, 'G:\\Мой диск\\Чайный Мастер\\Фирменый стиль');
});

test('права по исходникам: элементы из «Исходников» товара рядом с фото продавца; без процента, SHA-256 и пути', () => {
  const src = { rel: 'Пуэр\\Обложки\\обложка.psd', score: 88, date: '2023-11-02 09:15', modified: '2024-01-10T10:00:00Z', sha256: 'ab'.repeat(32), img: 'data:image/jpeg;base64,AAA',
    versions: [{ rel: 'Пуэр\\Обложки\\обложка v2.psd', date: '2023-10-30 18:00' }] };
  const tea = { name: 'Смола ГАБА', elements: [{ rel: 'Чай\\Смола ГАБА\\Исходники\\Китай.png', date: '2025-07-01 10:00', img: 'data:image/jpeg;base64,BBB' }, { rel: 'Чай\\Смола ГАБА\\Исходники\\Smola GABA 1.png', date: '', img: 'data:image/jpeg;base64,CCC' }] };
  const { groups } = claimGroups({ a: wb(123456), b: wb(234567), c: wb(345678) }, new Set(), (sku) => (sku === 'wb234567' ? null : src));
  for (const x of groups[0].items) if (x.source) x.tea = tea;
  const html = rightsBody(groups[0], normalizeProfile({ holder: 'ИП Тест', signer: 'Тест Т.Т.', rightDoc: 'договор № 5' }), '2026-12-05');
  assert.match(html, /Подтверждение исключительного права/);
  // Один товар у двух артикулов — один блок с элементами.
  assert.equal((html.match(/class="src-block"/g) || []).length, 1);
  assert.match(html, /«Смола ГАБА» — исходные элементы дизайна/);
  assert.match(html, /элемент 1, создан 01\.07\.2025 10:00/);
  assert.match(html, /элемент 2</);
  assert.doesNotMatch(html, /Китай\.png|Smola GABA/); // имена файлов-элементов не показываем
  assert.match(html, /Карточки продавца: <b>(123456, 345678|345678, 123456)<\/b>/);
  assert.match(html, /рабочий файл макета Photoshop \(со слоями\), создан 02\.11\.2023 09:15/);
  assert.match(html, /«обложка v2\.psd» \(30\.10\.2023 18:00\)/);
  assert.match(html, /договор № 5/);
  assert.doesNotMatch(html, /SHA-256|88 %|Обложки\\|Исходники\\/);
  assert.doesNotMatch(html, /234567/); // ни исходника, ни папки товара — не в этом документе
  // Без папки «Исходники» — блок по готовому макету.
  const only = rightsBody(claimGroups({ a: wb(123456) }, new Set(), () => src).groups[0], normalizeProfile({}), '2026-12-05');
  assert.match(only, /Готовый макет «обложка\.psd»/);
  assert.equal(rightsBody(claimGroups({ a: wb(123456) }).groups[0], normalizeProfile({}), '2026-12-05'), '');
});

test('права-исходники: плашки из папки «Иконки» — без имён файлов, с датой', () => {
  const g = { name: 'Магазин', id: '1', key: 'k', items: [{ nm: '111', theirs: 'data:image/png;base64,AA', tea: { name: 'Смола ГАБА', elements: [{ rel: 'x\\Исходники\\a.png', date: '2026-07-08', img: 'data:image/png;base64,AA' }] },
    icons: [{ rel: 'Иконки\\Девушка йог.png', date: '2026-07-08T10:00:00.000Z', img: 'data:image/png;base64,BB' }, { rel: 'Иконки\\ГАМК.png', date: '2026-07-08T10:00:00.000Z', img: 'data:image/png;base64,CC' }] }] };
  const html = rightsBody(g, normalizeProfile({ holder: 'ИП Тест' }), '2026-12-06');
  assert.match(html, /папки правообладателя «Иконки»/);
  assert.match(html, /плашка 1, файл от 08\.07\.2026/);
  assert.match(html, /плашка 2/);
  assert.doesNotMatch(html, /Девушка йог|ГАМК\.png/);
});

test('форма ВБ: сверка продавца по тому, что ВБ показал после артикулов', async () => {
  const { sellerMatches } = await import('../pc/wb-claims.js');
  assert.equal(sellerMatches('ООО "РИТЕЙЛ АГРЕГАТОР" ИНН: 9707019891 ArtFox STUDY 250060380', 'Альфа Дом Премиум'), false);
  assert.equal(sellerMatches('ИП Иванов ИНН: 1 Альфа Дом Премиум 2087089068', 'Альфа дом премиум'), true);
  assert.equal(sellerMatches('«Чай-Ёлка» 123', 'Чай-Елка'), true);
  assert.equal(sellerMatches('', 'Альфа'), false);
});

test('форма ВБ: продавец по юрлицу и ИНН (скрин Марка 06.12.2026)', async () => {
  const { sellerCheck } = await import('../pc/wb-claims.js');
  const shown = '莆田市涵江区来拓电子商务商行（个体工商户） ИНН: 92350303MAG0QKNQ16 Бренд отсутствует 2156275785 2164262395';
  const a = sellerCheck(shown, 'lai tuo', ['2156275785', '2164262395']);
  assert.equal(a.ok, true);
  assert.equal(a.inn, '92350303MAG0QKNQ16');
  assert.match(a.legal, /莆田市/);
  assert.equal(sellerCheck(shown, 'lai tuo', ['2156275785', '2164262395', '111222333']).ok, false);
  assert.equal(sellerCheck('', 'lai tuo', ['2156275785']).ok, false);
  assert.equal(sellerCheck('ИП Иванов ИНН: 1234567890 Альфа Дом Премиум 2087089068', 'Альфа дом премиум', []).ok, true);
});
