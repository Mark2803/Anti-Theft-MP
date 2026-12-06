// Факсимильная подпись и этапы жалоб ВБ (06.12.2026): места для подписи в PDF, подгонка картинки, добавочное
// обновление PDF без порчи проверенного содержимого, журнал «Проверено → Подписано», полоса шести этапов.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readPdf, findSlots, signPdf, prepareSignature, fitBox, countSlots, pdfPages, SLOT_PREFIX } from '../src/common/facsimile.js';
import { markClaim, claimRows, claimStages, claimBody, evidenceBody, rightsBody, htmlPage, sigSlot } from '../src/common/wb-claims.js';
import { signFolder, checkSignaturePath, SIGNED_CLAIM } from '../pc/sign.js';

// Маленький PDF «как у Chrome»: обычная таблица xref, на 2-й странице — ссылка-метка места подписи.
function makePdf({ slot = true, extraAnnot = true } = {}) {
  const objs = [
    '<</Type /Catalog /Pages 2 0 R>>',
    '<</Type /Pages /Count 2 /Kids [3 0 R 4 0 R]>>',
    '<</Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources <</ProcSet [/PDF /Text]>> /Contents 5 0 R>>',
    `<</Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources 7 0 R /Contents 6 0 R${slot || extraAnnot ? ` /Annots [${slot ? '8 0 R ' : ''}${extraAnnot ? '9 0 R' : ''}]` : ''}>>`,
    '<</Length 9>>\nstream\n0 0 m 1 1\nendstream',
    '<</Length 14>>\nstream\n1 0 0 -1 0 842 cm\nendstream',
    '<</ProcSet [/PDF /Text] /XObject <</Im0 10 0 R>>>>',
    `<</Type /Annot /Subtype /Link /F 4 /Border [0 0 0] /Rect [63 100.5 306.75 160.25] /Dest /${SLOT_PREFIX}-claim-abc>>`,
    '<</Type /Annot /Subtype /Link /Rect [10 10 50 20] /A <</Type /Action /S /URI /URI (https://www.wildberries.ru/catalog/1 \\(x\\))>>>>',
    '<</Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1>>\nstream\n\0\nendstream',
  ];
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<</Size ${objs.length + 1} /Root 1 0 R>>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

// «Подпись»: синяя линия на белом фоне с большими полями.
function fakeSig(w = 200, h = 100, { alpha = false } = {}) {
  const rgba = new Uint8Array(w * h * 4).fill(255);
  if (alpha) for (let i = 3; i < rgba.length; i += 4) rgba[i] = 0;
  for (let x = 50; x < 150; x++) for (let y = 40; y < 46; y++) { const i = (y * w + x) * 4; rgba.set([20, 40, 160, 255], i); }
  return { w, h, rgba };
}

test('находит место подписи на нужной странице', () => {
  const pdf = readPdf(makePdf());
  assert.equal(pdfPages(pdf).length, 2);
  const slots = findSlots(pdf);
  assert.equal(slots.length, 1);
  assert.equal(slots[0].page, 1);
  assert.deepEqual(slots[0].rect, [63, 100.5, 306.75, 160.25]);
  assert.equal(countSlots(makePdf({ slot: false })), 0);
});

test('подпись: поля обрезаются, белый фон — прозрачный, у PNG прозрачность сохраняется', () => {
  const s = prepareSignature(fakeSig());
  assert.ok(s.w <= 104 && s.w >= 100, `ширина ${s.w}`);
  assert.ok(s.h <= 10 && s.h >= 6, `высота ${s.h}`);
  assert.equal(s.alpha[0], 0); // угол — фон
  assert.equal(s.alpha[Math.floor(s.h / 2) * s.w + Math.floor(s.w / 2)], 255); // середина линии — чернила
  const p = prepareSignature(fakeSig(200, 100, { alpha: true }));
  assert.equal(p.w, s.w);
  assert.throws(() => prepareSignature({ w: 10, h: 10, rgba: new Uint8Array(400).fill(255) }), /нет тёмных линий/);
});

test('подгонка по размеру: пропорции сохраняются, по низу и по центру', () => {
  const b = fitBox(200, 50, [0, 0, 100, 100], { pad: 0 });
  assert.deepEqual(b, { x: 0, y: 0, w: 100, h: 25 });
  const t = fitBox(50, 200, [0, 0, 100, 100], { pad: 0 });
  assert.equal(t.h, 100); assert.equal(t.w, 25); assert.equal(t.x, 37.5);
});

test('подписанный PDF: прежние байты не тронуты, метка убрана, вторая ссылка осталась, повторно не подписывается', () => {
  const src = makePdf();
  const sig = prepareSignature(fakeSig());
  const r = signPdf(src, sig);
  assert.equal(r.slots, 1);
  assert.ok(r.buf.subarray(0, src.length).equals(src), 'начало файла — исходный PDF байт в байт');
  const pdf = readPdf(r.buf);
  assert.equal(findSlots(pdf).length, 0);
  const page = pdfPages(pdf)[1].dict;
  assert.deepEqual(pdf.get(page.d.get('Annots')).map((a) => a.n), [9]);
  const contents = page.d.get('Contents');
  assert.equal(contents.length, 3);
  assert.equal(contents[1].n, 6); // прежнее содержимое — в середине, между q и Q
  const xo = pdf.get(page.d.get('Resources')).d.get('XObject').d;
  assert.ok(xo.has('Im0') && xo.has('AvSig'), 'прежние картинки страницы на месте, подпись добавлена');
  const draw = r.buf.toString('latin1', src.length);
  assert.match(draw, /\/AvSig Do Q/);
  assert.match(draw, /\/Prev \d+/);
  assert.equal(signPdf(r.buf, sig).slots, 0);
  // Первая страница не изменилась.
  assert.equal(pdfPages(pdf)[0].dict.d.get('Contents').n, 5);
});

test('документы жалобы: места для подписи в претензии, доказательствах и правах; у разных продавцов — разные', () => {
  const g = { key: '111', id: '111', name: 'Магазин А', items: [{ nm: '100001', url: 'u', source: { rel: 'a/b.jpg' } }] };
  const p = { holder: 'ИП Иванов', signer: 'Иванов И. И.', object: 'фото', violation: 'x', demand: 'y', attachments: '' };
  for (const body of [claimBody(g, p, '2026-12-06'), evidenceBody(g, p, '2026-12-06'), rightsBody(g, p, '2026-12-06')]) {
    assert.match(body, new RegExp(`href="#${SLOT_PREFIX}-`));
  }
  assert.notEqual(sigSlot('claim', g), sigSlot('claim', { key: '222' }));
  assert.match(sigSlot('claim', { key: 'name:магазин' }), /id="antivor-podpis-claim-[0-9a-z]+"/);
});

test('журнал: подписать можно только «Проверено», «Подготовить заново» сбрасывает проверку и подпись', () => {
  let log = markClaim({}, '111', 'prepared', { day: '2026-12-06', name: 'А', nms: ['100001'], folder: 'C:/x' });
  assert.throws(() => markClaim(log, '111', 'signed', { day: '2026-12-06' }), /только проверенные/);
  log = markClaim(log, '111', 'checked', { day: '2026-12-06' });
  assert.equal(log['111'].status, 'checked');
  assert.throws(() => markClaim(log, '111', 'checked', { day: '2026-12-06' }), /ждут проверки/);
  log = markClaim(log, '111', 'signed', { day: '2026-12-07', note: 'претензия-подписана.pdf' });
  assert.equal(log['111'].status, 'signed'); assert.equal(log['111'].signedAt, '2026-12-07');
  const dry = markClaim(log, '111', 'dry', { day: '2026-12-07' });
  assert.equal(dry['111'].status, 'signed'); // пробный прогон статус не меняет
  assert.match(dry['111'].history.at(-1).text, /Пробная отправка/);
  assert.equal(claimRows(log, '2026-12-07')[0].statusText, 'Подписано — ждёт отправки');
  const again = markClaim(log, '111', 'prepared', { day: '2026-12-08', nms: ['100001'] });
  assert.equal(again['111'].status, 'prepared'); assert.equal(again['111'].signedAt, ''); assert.equal(again['111'].checkedAt, '');
  const un = markClaim(log, '111', 'unchecked', { day: '2026-12-08' });
  assert.equal(un['111'].status, 'prepared');
});

test('шесть этапов: сколько ждёт на каждом', () => {
  const suspects = {
    wb1: { sku: 'wb1', mp: 'wb', status: 'new' }, wb2: { sku: 'wb2', mp: 'wb', status: 'confirmed' },
    wb3: { sku: 'wb3', mp: 'wb', status: 'complained' }, o1: { sku: '5', status: 'new' },
  };
  const log = {
    a: { key: 'a', status: 'prepared', nms: ['2'] }, b: { key: 'b', status: 'checked', nms: [] },
    c: { key: 'c', status: 'signed', nms: [] }, d: { key: 'd', status: 'filed', nms: [] },
  };
  const ready = [{ key: 'a', items: [{ nm: '2' }] }, { key: 'z', items: [{ nm: '9' }] }];
  const st = claimStages(suspects, log, ready, ['e-mail']);
  assert.deepEqual(st.map((x) => x.n), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(st.map((x) => x.id), ['setup', 'search', 'review', 'prepare', 'sign', 'send']);
  // настройка: 1 пустое поле; поиск; Y/N: 1 новая; документы и проверка: z (подготовить) + a (проверить); подпись: b; отправка: c
  assert.deepEqual(st.map((x) => x.wait), [1, 0, 1, 2, 1, 1]);
  assert.match(st[0].info, /e-mail/);
  assert.match(st[1].info, /3/);
  // «Форма заполнена» без подписи (документы старой версии) — ждёт на проверке, а не на отправке.
  const old = claimStages(suspects, { e: { key: 'e', status: 'filled', nms: [] }, f: { key: 'f', status: 'filled', signedAt: '2026-12-06', nms: [] } }, []);
  assert.equal(old[3].wait, 1); assert.equal(old[4].wait, 0); assert.equal(old[5].wait, 1);
  // «Ошибки»: причина обязательна, статус прежний, новая подготовка причину стирает.
  const pr = { p: { key: 'p', status: 'prepared', nms: ['1'], history: [] } };
  assert.throws(() => markClaim(pr, 'p', 'rejected', { day: '2026-12-06' }), /что не так/);
  const rj = markClaim(pr, 'p', 'rejected', { day: '2026-12-06', note: 'не тот ИНН' });
  assert.equal(rj.p.status, 'prepared'); assert.equal(rj.p.problem, 'не тот ИНН');
  assert.equal(markClaim(rj, 'p', 'prepared', { day: '2026-12-07', nms: ['1'] }).p.problem, '');
  assert.equal(markClaim(rj, 'p', 'checked', { day: '2026-12-07' }).p.problem, '');
  assert.throws(() => markClaim({ q: { key: 'q', status: 'checked', nms: [] } }, 'q', 'rejected', { note: 'x' }), /ждут проверки/);
});

test('робот подписи: папка продавца — претензия переименована, доказательства пересохранены, подпись.json', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'antivor-sign-'));
  writeFileSync(path.join(dir, 'претензия-для-подписи.pdf'), makePdf());
  writeFileSync(path.join(dir, 'доказательства.pdf'), makePdf());
  writeFileSync(path.join(dir, 'права-исходники.pdf'), makePdf({ slot: false })); // «старая версия» без метки
  const sig = { ...prepareSignature(fakeSig()), file: 'C:/подпись.png', sha256: 'ab' };
  const r = signFolder(dir, sig);
  assert.deepEqual(r.signed, [SIGNED_CLAIM, 'доказательства.pdf']);
  assert.deepEqual(r.old, ['права-исходники.pdf']);
  assert.ok(!existsSync(path.join(dir, 'претензия-для-подписи.pdf')));
  assert.equal(countSlots(readFileSync(path.join(dir, SIGNED_CLAIM))), 0);
  const meta = JSON.parse(readFileSync(path.join(dir, 'подпись.json'), 'utf8'));
  assert.equal(meta.files[SIGNED_CLAIM].unsignedBytes, makePdf().length);
  assert.ok(!readdirSync(dir).some((f) => f.includes('.tmp-')));
  // Второй раз — уже подписано, ничего не меняется.
  const r2 = signFolder(dir, sig);
  assert.deepEqual(r2.signed, []);
  assert.ok(r2.already.includes(SIGNED_CLAIM) && r2.already.includes('доказательства.pdf'));
});

test('путь к подписи проверяется', () => {
  assert.equal(checkSignaturePath('').ok, false);
  assert.match(checkSignaturePath('C:/подпись.pdf').error, /картинка/);
  assert.match(checkSignaturePath('/нет/такого/файла.png').error, /не найден/);
});

// Настоящий Chrome (если есть): документы «Антивора» → PDF → подпись встаёт в место для подписи.
const CHROME = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium'].find((x) => x && existsSync(x));
test('Chrome: в PDF претензии есть место подписи, после подписи — нет', { skip: !CHROME && 'нет Chrome' }, async () => {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true, executablePath: CHROME });
  try {
    const g = { key: '111', id: '111', name: 'Магазин А', items: Array.from({ length: 40 }, (_, i) => ({ nm: String(100000 + i), url: 'https://www.wildberries.ru/catalog/1/detail.aspx' })) };
    const p = { holder: 'ИП Иванов', signer: 'Иванов И. И.', object: 'фото', violation: 'x', demand: 'y', attachments: 'один\nдва' };
    const page = await browser.newPage();
    const html = htmlPage('т', claimBody(g, p, '2026-12-06') + claimBody({ ...g, key: '222' }, p, '2026-12-06'));
    await page.setContent(html, { waitUntil: 'load' });
    const buf = await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true });
    const pdf = readPdf(buf);
    const slots = findSlots(pdf);
    assert.equal(slots.length, 2, 'две претензии — два места');
    assert.notEqual(slots[0].page, slots[1].page);
    for (const s of slots) assert.ok(s.rect[2] - s.rect[0] > 100 && s.rect[3] - s.rect[1] > 40, `место ${s.rect}`);
    const r = signPdf(buf, prepareSignature(fakeSig()));
    assert.equal(r.slots, 2);
    assert.equal(countSlots(r.buf), 0);
  } finally { await browser.close(); }
});
