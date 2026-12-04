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

test('ВБ по продавцам: один файл на продавца, в нём все его артикулы-копии', async () => {
  const { wbBySeller, wbSellerFiles } = await import('../src/common/sku-txt.js');
  const list = [
    { sku: 'wb111111', mp: 'wb', nm: 111111, seller: 'Чайный дом', sellerId: 501 },
    { sku: 'wb222222', mp: 'wb', nm: 222222, seller: 'Лавка', sellerId: 777 },
    { sku: 'wb333333', mp: 'wb', nm: 333333, seller: 'Чайный дом', sellerId: 501 },
    { sku: 'wb111111', mp: 'wb', nm: 111111, seller: 'Чайный дом', sellerId: 501 }, // повтор
    { sku: 'wb444444', mp: 'wb', nm: 444444 }, // без продавца (вручную)
    { sku: '987654321' }, // Ozon — не берём
  ];
  assert.deepEqual(wbBySeller(list), [
    { id: '501', name: 'Чайный дом', nms: ['111111', '333333'] },
    { id: '777', name: 'Лавка', nms: ['222222'] },
    { id: '', name: 'продавец не указан', nms: ['444444'] },
  ]);
  const files = wbSellerFiles(list, 'all', '2026-12-04');
  assert.deepEqual(files.map((f) => [f.name, f.text]), [
    ['antivor-wb-all-2026-12-04-Чайный_дом-501.txt', '111111 333333'],
    ['antivor-wb-all-2026-12-04-Лавка-777.txt', '222222'],
    ['antivor-wb-all-2026-12-04-продавец_не_указан.txt', '444444'],
  ]);
});

test('ВБ по продавцам: длинный список одного продавца делится на части _1, _2, остальные — целиком', async () => {
  const { wbSellerFiles } = await import('../src/common/sku-txt.js');
  const big = Array.from({ length: 120 }, (_, i) => ({ mp: 'wb', nm: 100000000 + i, seller: 'Вор/Ко', sellerId: 9 }));
  const files = wbSellerFiles([...big, { mp: 'wb', nm: 555555, seller: 'Другой', sellerId: 10 }], 'complain', '2026-12-04');
  assert.deepEqual(files.map((f) => f.name), [
    'antivor-wb-complain-2026-12-04-Вор_Ко-9_1.txt',
    'antivor-wb-complain-2026-12-04-Вор_Ко-9_2.txt',
    'antivor-wb-complain-2026-12-04-Другой-10.txt',
  ]);
  for (const f of files) assert.ok(f.text.length <= SKU_TXT_LIMIT);
  assert.equal(files[0].count + files[1].count, 120);
});

test('ВБ по продавцам: без номера продавца — по номеру из ссылки, иначе по названию', async () => {
  const { wbBySeller } = await import('../src/common/sku-txt.js');
  const g = wbBySeller([
    { mp: 'wb', nm: 111111, seller: 'А', sellerUrl: 'https://www.wildberries.ru/seller/42' },
    { mp: 'wb', nm: 222222, seller: 'А', sellerId: 42 },
    { mp: 'wb', nm: 333333, seller: 'Б' },
    { mp: 'wb', nm: 444444, seller: 'б' },
  ]);
  assert.deepEqual(g.map((x) => [x.id, x.nms]), [['42', ['111111', '222222']], ['', ['333333', '444444']]]);
});
