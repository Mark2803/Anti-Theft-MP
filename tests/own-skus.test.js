// Последняя проверка TXT: свои SKU (из «Менеджмента» и из настроек) в файл не попадают.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchOwnSkus, clearOwnSkusCache, localOwn, mergeOwn, excludeOwn } from '../src/common/own-skus.js';
import { ozonSkus, wbNms } from '../src/common/sku-txt.js';

const okFetch = (data, calls = []) => async (url, init) => {
  calls.push({ url, token: init.headers['X-Service-Token'] });
  return { ok: true, status: 200, json: async () => ({ data }) };
};

test('Менеджмент: SKU Ozon и артикулы WB читаются, ключ уходит в заголовке', async () => {
  clearOwnSkusCache();
  const calls = [];
  const r = await fetchOwnSkus({ url: 'http://m/own', token: 'k', fetchImpl: okFetch({ ozon: ['5001307208', 1234567, 'x'], wb: ['wb2015571886', '777'] }, calls) });
  assert.equal(r.ok, true);
  assert.deepEqual([...r.ozon], ['5001307208', '1234567']);
  assert.deepEqual([...r.wb], ['2015571886']);
  assert.deepEqual(calls, [{ url: 'http://m/own', token: 'k' }]);
  // второй раз в течение 10 минут — из памяти
  await fetchOwnSkus({ url: 'http://m/own', token: 'k', fetchImpl: okFetch({}, calls) });
  assert.equal(calls.length, 1);
});

test('Менеджмент недоступен или не настроен — ошибка без исключения', async () => {
  clearOwnSkusCache();
  const r = await fetchOwnSkus({ url: 'http://m/own', fetchImpl: async () => ({ ok: false, status: 401 }) });
  assert.equal(r.ok, false);
  assert.match(r.error, /401/);
  const none = await fetchOwnSkus({});
  assert.equal(none.ok, false);
  assert.match(none.error, /OWN_SKUS_URL/);
  const empty = await fetchOwnSkus({ url: 'http://m/own', useCache: false, fetchImpl: okFetch({ ozon: [], wb: [] }) });
  assert.equal(empty.ok, false);
});

test('Ozon: свой SKU и свой магазин убираются из TXT, чужие остаются', () => {
  const own = mergeOwn({ ozon: new Set(['1111111']) }, localOwn({ mySkus: ['2222222'], mySellers: ['chaynyy-master-ozon', 'Чайный Мастер'] }, { 3333333: {} }));
  const list = [
    { sku: '1111111', seller: 'Вор' },                                   // из «Себестоимости»
    { sku: '2222222', seller: 'Вор' },                                   // из настроек
    { sku: '3333333' },                                                  // своя карточка
    { sku: '4444444', seller: 'чайный мастер' },                         // свой магазин по названию
    { sku: '5555555', sellerUrl: 'https://www.ozon.ru/seller/chaynyy-master-ozon/' }, // по ссылке
    { sku: '9999999', seller: 'Вор', sellerUrl: 'https://www.ozon.ru/seller/vor-1/' },
  ];
  const { kept, removed } = excludeOwn(list, 'ozon', own);
  assert.deepEqual(ozonSkus(kept), ['9999999']);
  assert.deepEqual(removed.map((r) => r.code), ['1111111', '2222222', '3333333', '4444444', '5555555']);
  assert.equal(removed[3].why, 'ваш магазин');
});

test('Wildberries: свой артикул убирается (ключ wb<артикул>)', () => {
  const own = mergeOwn({ wb: new Set(['2015571886']) }, localOwn({ wb: { myNms: ['555555'], mySellers: ['250142404'] } }));
  const list = [
    { sku: 'wb2015571886', mp: 'wb', nm: '2015571886' },
    { sku: 'wb555555', mp: 'wb', nm: '555555' },
    { sku: 'wb666666', mp: 'wb', nm: '666666', sellerId: 250142404 },
    { sku: 'wb777777', mp: 'wb', nm: '777777', sellerId: 1 },
  ];
  const { kept, removed } = excludeOwn(list, 'wb', own);
  assert.deepEqual(wbNms(kept), ['777777']);
  assert.equal(removed.length, 3);
});

test('Менеджмент перестал отвечать — берётся последний полученный список', async () => {
  clearOwnSkusCache();
  await fetchOwnSkus({ url: 'http://m/own', fetchImpl: okFetch({ ozon: ['1111111'], wb: [] }), now: 0 });
  const r = await fetchOwnSkus({ url: 'http://m/own', now: 60 * 60_000, fetchImpl: async () => { throw new Error('нет связи'); } });
  assert.equal(r.ok, false);
  assert.deepEqual([...r.ozon], ['1111111']);
  assert.match(r.error, /нет связи; взят список/);
});

test('без списка своих — ничего не убирается', () => {
  const list = [{ sku: '1111111' }];
  const { kept, removed } = excludeOwn(list, 'ozon', mergeOwn(null, localOwn({})));
  assert.equal(kept.length, 1);
  assert.equal(removed.length, 0);
});
