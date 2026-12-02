// Выгрузка SKU копий в TXT: SKU через пробел, не больше SKU_TXT_LIMIT символов в файле, SKU не разрывается.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SKU_TXT_LIMIT, packSkus, ozonSkus, skuTxtName } from '../src/common/sku-txt.js';
import { exportList } from '../src/common/csv.js';

const sku = (i, len = 10) => String(10 ** (len - 1) + i); // SKU нужной длины

test('предел — 1000 символов', () => {
  assert.equal(SKU_TXT_LIMIT, 1000);
});

test('мало SKU — один файл, через пробел', () => {
  assert.deepEqual(packSkus(['111111', '222222', '333333']), ['111111 222222 333333']);
  assert.deepEqual(packSkus([]), []);
});

test('ровно 1000 символов — один файл, 1001 — SKU уходит целиком во второй файл', () => {
  // 91 SKU по 10 символов + 90 пробелов = 1000 символов.
  const exact = Array.from({ length: 91 }, (_, i) => sku(i));
  const one = packSkus(exact);
  assert.equal(one.length, 1);
  assert.equal(one[0].length, 1000);

  // Добавили ещё один SKU — он не влезает (1000 + пробел + 10) и целиком переносится.
  const more = [...exact, sku(91)];
  const two = packSkus(more);
  assert.equal(two.length, 2);
  assert.equal(two[0], one[0]);
  assert.equal(two[1], sku(91));
});

test('пример Марка: всего 1002 символа — первый файл 995 символов, последний SKU — во втором', () => {
  // 83 SKU по 11 символов + 82 пробела = 995; ещё SKU из 6 символов → 1002 в сумме.
  const list = [...Array.from({ length: 83 }, (_, i) => sku(i, 11)), '123456'];
  assert.equal(list.join(' ').length, 1002);
  const files = packSkus(list);
  assert.equal(files.length, 2);
  assert.equal(files[0].length, 995);
  assert.equal(files[1], '123456');
});

test('каждый файл ≤ предела, все SKU на месте и в том же порядке, ни один не разорван', () => {
  const list = Array.from({ length: 700 }, (_, i) => sku(i * 7919, 5 + (i % 8))); // длины 5…12
  for (const limit of [SKU_TXT_LIMIT, 37, 100]) {
    const files = packSkus(list, limit);
    for (const f of files) {
      assert.ok(f.length <= limit, `файл ${f.length} > ${limit}`);
      assert.ok(!f.startsWith(' ') && !f.endsWith(' ') && !f.includes('  '));
    }
    assert.deepEqual(files.join(' ').split(' '), list);
    // Жадно: первый SKU следующего файла действительно не влезал в предыдущий.
    for (let i = 1; i < files.length; i++) {
      assert.ok(files[i - 1].length + 1 + files[i].split(' ')[0].length > limit);
    }
  }
});

test('SKU длиннее предела остаётся целым в своём файле', () => {
  assert.deepEqual(packSkus(['12345', '123456789012', '678'], 10), ['12345', '123456789012', '678']);
});

test('ozonSkus: без повторов, без находок ВБ и мусора, порядок сохраняется', () => {
  const list = [{ sku: '987654321' }, { sku: 'wb123456' }, { sku: '987654321' }, { sku: '55555' }, { sku: '' }, {}];
  assert.deepEqual(ozonSkus(list), ['987654321', '55555']);
});

test('exportList: «не копии» не выгружаются, вид «Пожаловаться» — только живые новые/подтверждённые', () => {
  const all = {
    a: { sku: '100001', status: 'new' },
    b: { sku: '100002', status: 'dismissed' },
    c: { sku: '100003', status: 'confirmed', state: 'removed' },
    d: { sku: '100004', status: 'complained' },
    e: { sku: '100005', status: 'confirmed', archived: '2026-11-01' },
  };
  assert.deepEqual(exportList(all, 'all').map((s) => s.sku), ['100001', '100003', '100004', '100005']);
  assert.deepEqual(exportList(all, 'complain').map((s) => s.sku), ['100001']);
  assert.deepEqual(exportList(all, 'archive').map((s) => s.sku), ['100005']);
});

test('имена файлов идут по порядку', () => {
  assert.equal(skuTxtName('all', '2026-12-02', 1), 'antivor-ozon-sku-all-2026-12-02-1.txt');
  assert.equal(skuTxtName('all', '2026-12-02', 2), 'antivor-ozon-sku-all-2026-12-02-2.txt');
});

test('wbNms: артикулы находок ВБ без приставки wb, без повторов и без SKU Ozon', async () => {
  const { wbNms } = await import('../src/common/sku-txt.js');
  const list = [
    { sku: 'wb123456789', mp: 'wb', nm: '123456789' },
    { sku: '987654321' },
    { sku: 'wb123456789', mp: 'wb', nm: '123456789' },
    { sku: 'wb55555', mp: 'wb' },
    { sku: 'wbмусор', mp: 'wb' },
  ];
  assert.deepEqual(wbNms(list), ['123456789', '55555']);
  assert.equal(skuTxtName('all', '2026-12-02', 1, 'wb'), 'antivor-wb-sku-all-2026-12-02-1.txt');
  assert.equal(skuTxtName('all', '2026-12-02', 1), 'antivor-ozon-sku-all-2026-12-02-1.txt');
});
