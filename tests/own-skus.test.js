// Последняя проверка TXT: свои SKU (из API Ozon/WB и из настроек) в файл не попадают.
import test from 'node:test';
import assert from 'node:assert/strict';
import { refreshOwn, needsRefresh, ozonSkusOf, OWN_REFRESH_MS, localOwn, mergeOwn, excludeOwn } from '../src/common/own-skus.js';
import { ozonSkus, wbNms } from '../src/common/sku-txt.js';

// Поддельные Ozon и WB: отвечают по адресу, запоминают заголовки.
function fakeApi(calls = [], { ozonStatus = 200 } = {}) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, headers: init.headers, body });
    const ok = (d) => ({ ok: true, status: 200, json: async () => d });
    if (url.includes('ozon')) {
      if (ozonStatus !== 200) return { ok: false, status: ozonStatus };
      if (url.endsWith('/v3/product/list')) return ok({ result: { items: [{ product_id: 11 }, { product_id: 12 }], last_id: '' } });
      if (url.endsWith('/v3/product/info/list')) return ok({ items: [{ id: 11, sku: 5001307208, sources: [{ sku: 5001307209 }] }, { id: 12, sku: 0, fbs_sku: '5001307300' }] });
    }
    if (url.includes('wildberries')) {
      return ok(body.settings.cursor.nmID ? { cards: [], cursor: {} } : { cards: [{ nmID: 2015571886 }, { nmID: 555555 }], cursor: { nmID: 555555, updatedAt: 'x' } });
    }
    throw new Error(`неожиданный адрес ${url}`);
  };
}
const KEYS = { ozon: { clientId: '123456', apiKey: 'k'.repeat(36) }, wb: { token: 't'.repeat(60) } };

test('Ozon: SKU из sku, fbo_sku, fbs_sku и sources', () => {
  assert.deepEqual(ozonSkusOf({ sku: 5001307208, fbo_sku: 0, fbs_sku: '5001307209', sources: [{ sku: 5001307210 }] }), ['5001307208', '5001307209', '5001307210']);
  assert.deepEqual(ozonSkusOf({}), []);
});

test('список своих по API: Ozon (Client-Id + Api-Key) и WB (токен), ключи — в заголовках', async () => {
  const calls = [];
  const { list, errors } = await refreshOwn(KEYS, {}, { fetchImpl: fakeApi(calls), now: 1000 });
  assert.deepEqual(errors, []);
  assert.deepEqual(list.ozon, ['5001307208', '5001307209', '5001307300']);
  assert.deepEqual(list.wb, ['2015571886', '555555']);
  assert.equal(list.ozonAt, 1000);
  const oz = calls.find((c) => c.url.endsWith('/v3/product/info/list'));
  assert.deepEqual(oz.body, { product_id: [11, 12] });
  assert.equal(oz.headers['Client-Id'], '123456');
  assert.equal(calls.find((c) => c.url.includes('wildberries')).headers.Authorization, KEYS.wb.token);
});

test('ключ Ozon не принят — ошибка по-русски, остаётся прошлый список, WB обновляется', async () => {
  const saved = { ozon: ['1111111'], ozonAt: 5, wb: ['1'], wbAt: 5 };
  const { list, errors } = await refreshOwn(KEYS, saved, { fetchImpl: fakeApi([], { ozonStatus: 401 }), now: 1000 });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^Ozon: ключ не принят/);
  assert.deepEqual(list.ozon, ['1111111']);
  assert.equal(list.ozonAt, 5);
  assert.deepEqual(list.wb, ['2015571886', '555555']);
});

test('без ключей — ничего не запрашивается; обновление не чаще раза в 30 минут', async () => {
  const calls = [];
  const r = await refreshOwn({}, {}, { fetchImpl: fakeApi(calls) });
  assert.equal(calls.length, 0);
  assert.deepEqual(r.list.ozon, []);
  assert.equal(needsRefresh({}, {}), false);
  assert.equal(needsRefresh(KEYS, {}, 0), true);
  assert.equal(needsRefresh(KEYS, { ozonAt: 1, wbAt: 1 }, 1 + OWN_REFRESH_MS - 1), false);
  assert.equal(needsRefresh(KEYS, { ozonAt: 1, wbAt: 1 }, 2 + OWN_REFRESH_MS), true);
});

test('Ozon: свой SKU и свой магазин убираются из TXT, чужие остаются', () => {
  const own = mergeOwn({ ozon: ['1111111'] }, localOwn({ mySkus: ['2222222'], mySellers: ['chaynyy-master-ozon', 'Чайный Мастер'] }, { 3333333: {} }));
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
  const own = mergeOwn({ wb: ['2015571886'] }, localOwn({ wb: { myNms: ['555555'], mySellers: ['250142404'] } }));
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

test('без списка своих — ничего не убирается', () => {
  const list = [{ sku: '1111111' }];
  const { kept, removed } = excludeOwn(list, 'ozon', mergeOwn(null, localOwn({})));
  assert.equal(kept.length, 1);
  assert.equal(removed.length, 0);
});
