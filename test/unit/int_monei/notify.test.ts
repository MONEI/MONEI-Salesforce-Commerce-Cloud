import { createRequire } from 'node:module';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const load = createRequire(import.meta.url);
const { createRequestContext, withRequest } = load('../../dw');
const Order = load('dw/order/Order');
const OrderMgr = load('dw/order/OrderMgr');
const Site = load('dw/system/Site');
const Logger = load('dw/system/Logger');
const Transaction = load('dw/system/Transaction');
const registry = load('dw/svc/LocalServiceRegistry');
const notify = load('*/cartridge/scripts/monei/notify');

const rawBody = '{"id": "fixture-payment", "livemode": false}';
const unsignedBody = '{"id":"fixture-payment","orderId":"sf_00001234"}';
const downgradedBody = '{"id":"fixture-payment","orderId":"sf_00001234","livemode":true}';
const manualKey = 'pk_test_signature_fixture';
const connectKey = 'mk_test_signature_fixture';
const signingSecret = 'mksec_previous_signature_fixture';
// HMAC-SHA256 fixtures generated independently with Python's hmac module.
const v1 = 't=1794643200,v1=ef6613307a2a07acdfb8a634792b62150cafb0d8db42797efe226ae4c33590fc';
const v2 = 't=1794643200,v2=8d5eedfd4dda8c97c8dc99d85f2cec8fb153bcd76f50da0ad113477b995f9739';
const downgradedV1 = 't=1794643200,v1=ac39bc9f5f1c36ab0a87f7dc1dbb628e173cd1f96c1d5b83beea7e7ef496dd1e';

beforeEach(() => {
  Transaction.wrap(() => {
    Site.current.setCustomPreferenceValue('moneiOrderIdPrefix', 'sf_');
    Site.current.setCustomPreferenceValue('moneiTestApiKey', manualKey);
  });
});
afterEach(() => vi.restoreAllMocks());

function createOrder({ placed = false, bound = true, mode = 'test' } = {}) {
  const order = OrderMgr.registerOrder(new Order('00001234', { amount: 12.35 }));
  const instrument = order.createPaymentInstrument('MONEI_CARD', order.totalGrossPrice);
  if (bound) Transaction.wrap(() => instrument.paymentTransaction.setTransactionID('fixture-payment'));
  Object.assign(order.custom, { moneiOrderId: 'sf_00001234', moneiMode: mode, moneiPostAuth: 'approved' });
  if (placed) Transaction.wrap(() => order.setStatus(Order.ORDER_STATUS_NEW));
  return order;
}

function payment(order, fields = {}) {
  return {
    id: 'fixture-payment', orderId: 'sf_00001234', status: 'SUCCEEDED', livemode: false, currency: 'EUR', amount: 1235,
    metadata: { sfccOrderNo: order.orderNo, sfccOrderToken: order.orderToken },
    ...fields,
  };
}

function mockLookup(statusCode: number, body?: object) {
  const exchange = vi.fn(() => ({ statusCode, text: JSON.stringify(body) }));
  registry.mockService('monei.http', exchange, 'https://api.example/v1/');
  return exchange;
}

function handle(body: string, header?: string) {
  return withRequest(createRequestContext({ storefront: true, sessionId: 'notify' }), () => notify.handle(body, header));
}

function expectLog(level: string, message: string) {
  expect(Logger.entries).toContainEqual(expect.objectContaining({ level, message: expect.stringContaining(message) }));
}

test.each(['{"id":123,"orderId":"sf_00001234"}', '{"id":'])('invalid callback body %s is rejected before lookup', (body) => {
  const exchange = mockLookup(404);

  expect(handle(body)).toEqual({ status: 400, path: null });
  expect(exchange).not.toHaveBeenCalled();
});

test('verified Notify uses fetched order metadata to update a placed order in another session', () => {
  const order = createOrder({ placed: true });
  mockLookup(200, payment(order));

  expect(handle(rawBody, v1)).toEqual({ status: 200, path: 'verified' });
  expect(order.paymentStatus.value).toBe(Order.PAYMENT_STATUS_PAID);
});

test.each([0, 409, 429, 503])('verified Notify requests a retry after lookup status %s', (status) => {
  const order = createOrder();
  mockLookup(status);

  expect(handle(rawBody, v1)).toEqual({ status: 503, path: 'verified' });
  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
});

test('verified Notify acknowledges a missing payment and alerts the merchant', () => {
  mockLookup(404);

  expect(handle(rawBody, v1)).toEqual({ status: 200, path: 'verified' });
  expectLog('fatal', '404');
});

test('verified Notify acknowledges a fetched payment whose order no longer exists', () => {
  mockLookup(200, payment({ orderNo: 'missing', orderToken: 'fixture-order-token' }));

  expect(handle(rawBody, v1)).toEqual({ status: 200, path: 'verified' });
});

test('verified Notify asks MONEI to retry when a competing write wins the sync commit', () => {
  const order = createOrder();
  mockLookup(200, payment(order));
  Transaction.conflictOnCommit(1);

  expect(handle(rawBody, v1)).toEqual({ status: 503, path: 'verified' });
  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
});

test('verified Notify asks MONEI to retry before post-auth has approved placement', () => {
  const order = createOrder();
  order.custom.moneiPostAuth = 'pending';
  mockLookup(200, payment(order));

  expect(handle(rawBody, v1)).toEqual({ status: 503, path: 'verified' });
  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
});

test.each([
  ['failed order', Order.ORDER_STATUS_FAILED, undefined, 'SUCCEEDED'],
  ['placement error', Order.ORDER_STATUS_CREATED, 'POST_AUTH_UNKNOWN', 'SUCCEEDED'],
  ['failed payment', Order.ORDER_STATUS_CREATED, undefined, 'FAILED'],
])('verified Notify acknowledges a pending gate with %s', (_case, status, placeError, paymentStatus) => {
  const order = createOrder();
  Transaction.wrap(() => order.setStatus(status));
  order.custom.moneiPostAuth = 'pending';
  order.custom.moneiPlaceError = placeError;
  mockLookup(200, payment(order, { status: paymentStatus }));
  expect(handle(rawBody, v1)).toEqual({ status: 200, path: 'verified' });
  expect(order.status.value).toBe(status);
});

test('verified Notify for Connect uses the v2 secret and fetches with the Connect API key', () => {
  Transaction.wrap(() => {
    Site.current.setCustomPreferenceValue('moneiTestApiKey', connectKey);
    Site.current.setCustomPreferenceValue('moneiTestSigningSecret', signingSecret);
  });
  const order = createOrder();
  const exchange = mockLookup(200, payment(order));

  expect(handle(rawBody, v2)).toEqual({ status: 200, path: 'verified' });
  expect(exchange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ headers: expect.objectContaining({ Authorization: connectKey }) }));
  expect(order.status.value).toBe(Order.ORDER_STATUS_NEW);
});

test('switching the site to live preserves verification and settlement for an open test order', () => {
  Transaction.wrap(() => {
    Site.current.setCustomPreferenceValue('moneiMode', 'live');
    Site.current.setCustomPreferenceValue('moneiLiveApiKey', 'pk_live_fixture');
  });
  const order = createOrder();
  const exchange = mockLookup(200, payment(order));

  expect(handle(rawBody, v1)).toEqual({ status: 200, path: 'verified' });
  expect(exchange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ headers: expect.objectContaining({ Authorization: manualKey }) }));
  expect(order.status.value).toBe(Order.ORDER_STATUS_NEW);
});

test('a verified test callback cannot settle the live payment returned by the lookup', () => {
  const order = createOrder({ mode: 'live' });
  mockLookup(200, payment(order, { livemode: true }));

  expect(handle(rawBody, v1)).toEqual({ status: 200, path: 'verified' });
  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expectLog('fatal', 'mode does not match fetched payment');
});

test('fallback ignores a placed order when storefront lookup throws SecurityException', () => {
  createOrder({ placed: true });
  const getOrder = vi.spyOn(OrderMgr, 'getOrder');
  const exchange = mockLookup(200);

  expect(handle(unsignedBody)).toEqual({ status: 200, path: 'fallback' });
  expect(getOrder).toHaveBeenCalledExactlyOnceWith('00001234');
  expect(exchange).not.toHaveBeenCalled();
});

test.each([true, false])('fallback skips an ineligible order returned by lookup (placed=%s)', (placed) => {
  const order = createOrder({ placed, bound: false });
  if (!placed) delete order.custom.moneiOrderId;
  vi.spyOn(OrderMgr, 'getOrder').mockReturnValue(order);
  const exchange = mockLookup(200, payment(order));
  expect(handle(unsignedBody)).toEqual({ status: 200, path: 'fallback' });
  expect(exchange).not.toHaveBeenCalled();
  expect(order.getPaymentInstruments().get(0).paymentTransaction.transactionID).toBeNull();
  expect(order.notes).toEqual([]);
});

test('fallback treats the SFCC unauthorized-order message as an ineligible lookup', () => {
  vi.spyOn(OrderMgr, 'getOrder').mockImplementation(() => { throw new Error('Unauthorized access to order'); });
  const exchange = mockLookup(200);
  expect(handle(unsignedBody)).toEqual({ status: 200, path: 'fallback' });
  expect(exchange).not.toHaveBeenCalled();
});

test('fallback rejects a foreign order prefix before loading the order or payment', () => {
  createOrder();
  const getOrder = vi.spyOn(OrderMgr, 'getOrder');
  const exchange = mockLookup(200);

  expect(handle('{"id":"fixture-payment","orderId":"foreign_00001234"}')).toEqual({ status: 200, path: 'fallback' });
  expect(getOrder).not.toHaveBeenCalled();
  expect(exchange).not.toHaveBeenCalled();
});

test('a forged signature cannot settle an order when its mode key cannot find the claimed payment', () => {
  const order = createOrder({ bound: false });
  const exchange = mockLookup(404);

  expect(handle('{"id":"unrecognized-payment","orderId":"sf_00001234","livemode":false,"status":"SUCCEEDED"}', v1))
    .toEqual({ status: 200, path: 'fallback' });
  expect(exchange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    url: 'https://api.example/v1/payments/unrecognized-payment',
    headers: expect.objectContaining({ Authorization: manualKey }),
  }));
  expect(order.getPaymentInstruments().get(0).paymentTransaction.transactionID).toBeNull();
  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(order.custom.moneiStatus).toBeUndefined();
  expect(order.notes).toEqual([]);
  expectLog('warn', '404');
  expect(Logger.entries.some((entry) => entry.level === 'fatal')).toBe(false);
});

test('a downgraded Connect callback recovers an unbound order with that order’s mode key', () => {
  Transaction.wrap(() => {
    Site.current.setCustomPreferenceValue('moneiMode', 'live');
    Site.current.setCustomPreferenceValue('moneiLiveApiKey', 'mk_live_fixture');
    Site.current.setCustomPreferenceValue('moneiTestApiKey', connectKey);
    Site.current.setCustomPreferenceValue('moneiTestSigningSecret', signingSecret);
  });
  const order = createOrder({ bound: false });
  const exchange = mockLookup(200, payment(order, { metadata: undefined }));

  expect(handle(downgradedBody, downgradedV1)).toEqual({ status: 200, path: 'fallback' });
  expect(exchange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ headers: expect.objectContaining({ Authorization: connectKey }) }));
  expect(order.getPaymentInstruments().get(0).paymentTransaction.transactionID).toBe('fixture-payment');
  expect(order.status.value).toBe(Order.ORDER_STATUS_NEW);
});

test('an unsigned callback cannot bind another order’s payment and logs only a warning', () => {
  const order = createOrder({ bound: false });
  const instrument = order.getPaymentInstruments().get(0);
  mockLookup(200, payment(order, { orderId: 'sf_00009999' }));

  expect(handle(unsignedBody)).toEqual({ status: 200, path: 'fallback' });
  expect(instrument.paymentTransaction.transactionID).toBeNull();
  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expectLog('warn', 'belongs to another order');
  expect(Logger.entries.some((entry) => entry.level === 'fatal')).toBe(false);
});

test('fallback acknowledges a callback when the eligible order’s mode key is missing', () => {
  Transaction.wrap(() => Site.current.setCustomPreferenceValue('moneiTestApiKey', ''));
  createOrder();
  const exchange = mockLookup(200);

  expect(handle('{"id":"fixture-payment","orderId":"sf_00001234","livemode":false}')).toEqual({ status: 200, path: 'fallback' });
  expect(exchange).not.toHaveBeenCalled();
  expectLog('fatal', 'Missing MONEI credentials');
});
