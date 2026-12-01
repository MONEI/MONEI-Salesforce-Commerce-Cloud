import { createRequire } from 'node:module';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const load = createRequire(import.meta.url);
const Basket = load('dw/order/Basket');
const BasketMgr = load('dw/order/BasketMgr');
const Order = load('dw/order/Order');
const OrderMgr = load('dw/order/OrderMgr');
const Site = load('dw/system/Site');
const Logger = load('dw/system/Logger');
const Transaction = load('dw/system/Transaction');
const registry = load('dw/svc/LocalServiceRegistry');
const { authorize } = load('*/cartridge/scripts/monei/checkout');
const { execute } = load('*/cartridge/scripts/jobs/reconcile');

const now = new Date('2026-11-30T12:00:00Z');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  Transaction.wrap(() => Site.current.setCustomPreferenceValue('moneiTestApiKey', 'pk_test_fixture'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function createOrder(orderNo: string, ageMinutes: number, {
  status = Order.ORDER_STATUS_CREATED, paymentStatus = 'PENDING', bound = true, saved = false,
  method = 'MONEI_CARD', custom = {},
} = {}) {
  const basket = new Basket({ amount: 12.35, creationDate: new Date(now.getTime() - ageMinutes * 60_000) });
  const instrument = basket.createPaymentInstrument(method, basket.totalGrossPrice);
  if (bound) instrument.paymentTransaction.transactionID = `payment-${orderNo}`;
  if (saved) instrument.custom.moneiSavedCardUUID = 'saved-card-fixture';
  const order = OrderMgr.createOrder(basket, orderNo);
  order.status = { value: status };
  Object.assign(order.custom, {
    moneiOrderId: orderNo, moneiStatus: paymentStatus, moneiMode: 'test', moneiPostAuth: 'approved', ...custom,
  });
  return order;
}

function paymentResponse(orderNo: string, status: string) {
  return {
    statusCode: 200,
    text: JSON.stringify({ id: `payment-${orderNo}`, orderId: orderNo, status, amount: 1235, currency: 'EUR', livemode: false }),
  };
}

function mockLookups(respond: (orderNo: string) => { statusCode: number; text?: string }) {
  const reads: string[] = [];
  registry.mockService('monei.http', ({ url }) => {
    const orderNo = url.split('/payments/payment-')[1];
    reads.push(orderNo);
    return respond(orderNo);
  });
  return reads;
}

test('only recent MONEI orders needing settlement enter the reconcile scan', () => {
  const authorized = createOrder('authorized', 1, { status: Order.ORDER_STATUS_NEW, paymentStatus: 'AUTHORIZED' });
  createOrder('created', 3, { custom: { moneiPlaceError: '' } });
  createOrder('too-recent', 1);
  createOrder('paid', 3, { status: Order.ORDER_STATUS_NEW, paymentStatus: 'SUCCEEDED' });
  createOrder('too-old', 40 * 24 * 60);
  createOrder('blocked', 3, { custom: { moneiPlaceError: 'PLACE_ORDER_ERROR' } });
  createOrder('other-processor', 3, { custom: { moneiOrderId: null } });
  const reads = mockLookups((orderNo) => paymentResponse(orderNo, orderNo === 'authorized' ? 'SUCCEEDED' : 'PENDING'));

  execute();

  expect(reads.sort()).toEqual(['authorized', 'created']);
  expect(authorized.paymentStatus.value).toBe(Order.PAYMENT_STATUS_PAID);
});

test('unpaid final orders release stock after the buyer has had 30 minutes to return', () => {
  const older = createOrder('old-decline', 31, { paymentStatus: 'FAILED' });
  const recent = createOrder('recent-decline', 29, { paymentStatus: 'FAILED' });
  mockLookups((orderNo) => paymentResponse(orderNo, 'FAILED'));

  execute();

  expect(older.status.value).toBe(Order.ORDER_STATUS_FAILED);
  expect(recent.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(BasketMgr.getCurrentBasket()).toBeNull();
});

test('a bound PENDING Multibanco order keeps its stock while awaiting payment', () => {
  const order = createOrder('multibanco', 31, { method: 'MONEI_MULTIBANCO' });
  mockLookups((orderNo) => paymentResponse(orderNo, 'PENDING'));

  execute();

  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
});

test('unbound orders get one hour to recover and abandoned saved-card charges alert the merchant', () => {
  const recovering = createOrder('recovering', 45, { bound: false });
  const expired = createOrder('expired', 61, { bound: false });
  const possiblyCharged = createOrder('saved-card', 61, { bound: false, saved: true });

  execute();

  expect(recovering.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(expired.status.value).toBe(Order.ORDER_STATUS_FAILED);
  expect(possiblyCharged.status.value).toBe(Order.ORDER_STATUS_FAILED);
  expect(Logger.entries.filter((entry) => entry.level === 'fatal')).toEqual([
    expect.objectContaining({ message: 'MONEI order saved-card may be charged, check MONEI' }),
  ]);
});

test('reconcile does not abandon an order bound by a callback after the scan read it', () => {
  const scanned = createOrder('callback-won', 61, { bound: false });
  const current = new Order(scanned.orderNo, { orderToken: scanned.orderToken, custom: { ...scanned.custom } });
  const transaction = current.createPaymentInstrument('MONEI_CARD', current.totalGrossPrice).paymentTransaction;
  Transaction.wrap(() => transaction.setTransactionID('callback-payment'));
  vi.spyOn(OrderMgr, 'getOrder').mockReturnValue(current);

  execute();

  expect(current.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(scanned.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(transaction.transactionID).toBe('callback-payment');
});

test('a saved card removed before Authorize does not cause a false abandoned-charge alert', () => {
  const order = createOrder('removed-card', 61, { bound: false, saved: true });
  const instrument = order.getPaymentInstruments().get(0);
  registry.mockService('monei.http', () => ({ statusCode: 0 }));
  authorize(order, instrument, { custom: {}, locale: 'en_US' });

  execute();

  expect(order.status.value).toBe(Order.ORDER_STATUS_FAILED);
  expect(Logger.entries.some((entry) => entry.level === 'fatal')).toBe(false);
});

test('reconcile processes every matching order once even past the 1000-order search limit', () => {
  const orderNos = Array.from({ length: 1200 }, (_, index) => `batch-${index}`);
  orderNos.forEach((orderNo) => createOrder(orderNo, 3));
  const reads = mockLookups((orderNo) => paymentResponse(orderNo, 'PENDING'));

  execute();

  expect(reads.sort()).toEqual(orderNos.sort());
});

test('a failed fetch and a lost sync commit do not prevent later orders from settling', () => {
  const unavailable = createOrder('unavailable', 3);
  const conflicted = createOrder('conflicted', 3);
  const next = createOrder('next', 3);
  mockLookups((orderNo) => orderNo === 'unavailable' ? { statusCode: 503 } : paymentResponse(orderNo, 'SUCCEEDED'));
  Transaction.conflictOnCommit(1);

  execute();

  expect(unavailable.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(conflicted.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(next.status.value).toBe(Order.ORDER_STATUS_NEW);
  expect(Logger.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ level: 'error', message: expect.stringContaining('unavailable') }),
    expect.objectContaining({ level: 'error', message: expect.stringContaining('conflicted') }),
  ]));
});
