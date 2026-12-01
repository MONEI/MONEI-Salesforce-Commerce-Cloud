import { createRequire } from 'node:module';
import { afterEach, expect, test, vi } from 'vitest';

const load = createRequire(import.meta.url);
const Transaction = load('dw/system/Transaction');
const Basket = load('dw/order/Basket');
const Order = load('dw/order/Order');
const OrderMgr = load('dw/order/OrderMgr');
const Site = load('dw/system/Site');
const Logger = load('dw/system/Logger');
const api = load('*/cartridge/scripts/monei/api');
const { capture, cancel, refund } = load('*/cartridge/scripts/monei/operations');

function orderFor(status = Order.ORDER_STATUS_NEW) {
  Transaction.wrap(() => Site.current.setCustomPreferenceValue('moneiTestApiKey', 'fixture-test-key'));
  const basket = new Basket({ amount: 10 });
  basket.createPaymentInstrument('MONEI_CARD', basket.totalGrossPrice);
  const order = OrderMgr.createOrder(basket, '00001234');
  order.custom.moneiMode = 'test';
  order.custom.moneiPostAuth = 'approved';
  Transaction.wrap(() => order.getPaymentInstruments('MONEI_CARD').get(0).paymentTransaction.setTransactionID('fixture-payment'));
  Transaction.wrap(() => order.setStatus(status));
  return order;
}

function payment(status: string, fields = {}) {
  return { id: 'fixture-payment', amount: 1000, currency: 'EUR', livemode: false, status, ...fields };
}

function existingPayment(status: string, fields = {}) {
  return vi.spyOn(api, 'getPayment').mockReturnValue({ ok: true, body: payment(status, fields) });
}

afterEach(() => vi.restoreAllMocks());

test('an unconfirmed capture leaves the order and its notes unchanged', () => {
  const order = orderFor();
  order.custom.moneiStatus = 'AUTHORIZED';
  existingPayment('AUTHORIZED');
  vi.spyOn(api, 'capturePayment').mockReturnValue({ ok: true, body: payment('CANCELED') });

  expect(capture(order)).toEqual({ ok: false, messageKey: 'operation.unconfirmed' });
  expect(order.paymentStatus.value).toBe(Order.PAYMENT_STATUS_NOTPAID);
  expect(order.custom.moneiStatus).toBe('AUTHORIZED');
  expect(order.notes).toEqual([]);
});

test('a payment captured in the dashboard syncs without another capture POST', () => {
  const order = orderFor();
  existingPayment('SUCCEEDED');
  const post = vi.spyOn(api, 'capturePayment');

  expect(capture(order).ok).toBe(true);
  expect(post).not.toHaveBeenCalled();
  expect(order.paymentStatus.value).toBe(Order.PAYMENT_STATUS_PAID);
});

test.each([['CREATED', Order.ORDER_STATUS_CREATED], ['CANCELLED', Order.ORDER_STATUS_CANCELLED], ['FAILED', Order.ORDER_STATUS_FAILED]])(
  'capture refuses a %s order before looking up its payment', (_name, status) => {
    const order = orderFor(status);
    const get = existingPayment('AUTHORIZED');
    const post = vi.spyOn(api, 'capturePayment');

    expect(capture(order).messageKey).toBe('operation.orderState');
    expect(get).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  },
);

test('a successful remote refund survives a failed local sync and an audit commit conflict', () => {
  const order = orderFor();
  order.custom.moneiStatus = 'SUCCEEDED';
  existingPayment('SUCCEEDED');
  const post = vi.spyOn(api, 'refundPayment').mockReturnValue({
    ok: true, body: payment('PARTIALLY_REFUNDED', { refundedAmount: 500 }),
  });
  Transaction.conflictOnCommit(1);
  Transaction.conflictOnCommit(2);

  expect(refund(order, 500, 'BM operator')).toEqual({ ok: true, messageKey: 'operation.refund.ok' });
  expect(post).toHaveBeenCalledExactlyOnceWith('fixture-test-key', 'fixture-payment', 500);
  expect(order.notes).toEqual([{ subject: 'MONEI', text: 'MONEI refund by BM operator: 500 EUR minor units, PARTIALLY_REFUNDED' }]);
  expect(Logger.entries).toContainEqual(expect.objectContaining({ level: 'error', message: expect.stringContaining('Could not sync') }));
});

test('a Business Manager cancel records a placed authorization release without a critical alert', () => {
  const order = orderFor();
  order.custom.moneiStatus = 'AUTHORIZED';
  existingPayment('AUTHORIZED');
  vi.spyOn(api, 'cancelPayment').mockReturnValue({ ok: true, body: payment('CANCELED') });
  expect(cancel(order).ok).toBe(true);
  expect(order.custom.moneiStatus).toBe('CANCELED');
  expect(Logger.entries).toEqual([]);
});

test('a capture keeps the test key after a site mode switch and records the operator', () => {
  const order = orderFor();
  Transaction.wrap(() => {
    Site.current.setCustomPreferenceValue('moneiMode', 'live');
    Site.current.setCustomPreferenceValue('moneiLiveApiKey', 'fixture-live-key');
  });
  const get = existingPayment('AUTHORIZED');
  const post = vi.spyOn(api, 'capturePayment').mockReturnValue({ ok: true, body: payment('SUCCEEDED') });

  expect(capture(order, 'Settlement job').ok).toBe(true);
  expect(get).toHaveBeenCalledExactlyOnceWith('fixture-test-key', 'fixture-payment');
  expect(post).toHaveBeenCalledExactlyOnceWith('fixture-test-key', 'fixture-payment');
  expect(order.notes).toContainEqual({ subject: 'MONEI', text: 'MONEI capture by Settlement job: 1000 EUR minor units, SUCCEEDED' });
});

test('a successful capture response for another payment cannot mark this order paid', () => {
  const order = orderFor();
  order.custom.moneiStatus = 'AUTHORIZED';
  existingPayment('AUTHORIZED');
  vi.spyOn(api, 'capturePayment').mockReturnValue({ ok: true, body: payment('SUCCEEDED', { id: 'another-payment' }) });

  expect(capture(order).messageKey).toBe('operation.unconfirmed');
  expect(order.paymentStatus.value).toBe(Order.PAYMENT_STATUS_NOTPAID);
  expect(order.custom.moneiStatus).toBe('AUTHORIZED');
  expect(order.notes).toEqual([]);
});

test('an authorization from another payment cannot permit capture of the order’s bound payment', () => {
  const order = orderFor();
  existingPayment('AUTHORIZED', { id: 'another-payment' });
  const post = vi.spyOn(api, 'capturePayment');

  expect(capture(order).messageKey).toBe('operation.unavailable');
  expect(post).not.toHaveBeenCalled();
});

test('a refund can release funds for an order with a placement error without syncing it', () => {
  const order = orderFor(Order.ORDER_STATUS_CREATED);
  order.custom.moneiPlaceError = 'PLACE_ORDER_ERROR';
  order.custom.moneiStatus = 'SUCCEEDED';
  existingPayment('SUCCEEDED');
  const post = vi.spyOn(api, 'refundPayment').mockReturnValue({ ok: true, body: payment('REFUNDED', { refundedAmount: 1000 }) });

  expect(refund(order, 1000).ok).toBe(true);
  expect(post).toHaveBeenCalledExactlyOnceWith('fixture-test-key', 'fixture-payment', 1000);
  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(order.custom.moneiStatus).toBe('SUCCEEDED');
});

test('cancel sees an expired authorization as closed without another cancel POST', () => {
  const order = orderFor();
  existingPayment('EXPIRED');
  const post = vi.spyOn(api, 'cancelPayment');

  expect(cancel(order).ok).toBe(true);
  expect(post).not.toHaveBeenCalled();
});

test('cancel leaves a CREATED order to the buyer Return or reconciliation job', () => {
  const order = orderFor(Order.ORDER_STATUS_CREATED);
  const get = existingPayment('AUTHORIZED');
  const post = vi.spyOn(api, 'cancelPayment');

  expect(cancel(order).messageKey).toBe('operation.orderState');
  expect(get).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test('a cancel response that leaves the authorization open cannot record a cancellation', () => {
  const order = orderFor();
  order.custom.moneiStatus = 'AUTHORIZED';
  existingPayment('AUTHORIZED');
  vi.spyOn(api, 'cancelPayment').mockReturnValue({ ok: true, body: payment('AUTHORIZED') });

  expect(cancel(order).messageKey).toBe('operation.unconfirmed');
  expect(order.custom.moneiStatus).toBe('AUTHORIZED');
  expect(order.notes).toEqual([]);
});

test.each([
  ['capturePayment', 'PENDING', capture],
  ['cancelPayment', 'SUCCEEDED', cancel],
  ['refundPayment', 'AUTHORIZED', (order: ReturnType<typeof orderFor>) => refund(order, 500)],
] as const)('%s rejects a %s payment before posting to MONEI', (endpoint, status, run) => {
  const order = orderFor();
  existingPayment(status);
  const post = vi.spyOn(api, endpoint);

  expect(run(order).messageKey).toBe('operation.paymentState');
  expect(post).not.toHaveBeenCalled();
});

test('a refund above the remaining MONEI balance is refused before the refund POST', () => {
  const order = orderFor();
  existingPayment('PARTIALLY_REFUNDED', { refundedAmount: 500 });
  const post = vi.spyOn(api, 'refundPayment');

  expect(refund(order, 600).messageKey).toBe('operation.refundAmount');
  expect(post).not.toHaveBeenCalled();
});

test('a refund equal to the remaining balance is allowed', () => {
  const order = orderFor();
  existingPayment('PARTIALLY_REFUNDED', { refundedAmount: 500 });
  const post = vi.spyOn(api, 'refundPayment').mockReturnValue({ ok: true, body: payment('REFUNDED', { refundedAmount: 1000 }) });

  expect(refund(order, 500).ok).toBe(true);
  expect(post).toHaveBeenCalledExactlyOnceWith('fixture-test-key', 'fixture-payment', 500);
});

test('zero cannot be forwarded as a full refund', () => {
  const order = orderFor();
  const get = existingPayment('SUCCEEDED');
  const post = vi.spyOn(api, 'refundPayment');

  expect(refund(order, 0).messageKey).toBe('operation.refundAmount');
  expect(get).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test('a refund cannot send a fractional minor unit to MONEI', () => {
  const order = orderFor();
  const get = existingPayment('SUCCEEDED');
  const post = vi.spyOn(api, 'refundPayment');

  expect(refund(order, 1.5).messageKey).toBe('operation.refundAmount');
  expect(get).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test('a fully refunded payment reports that it is already refunded', () => {
  const order = orderFor();
  existingPayment('REFUNDED', { refundedAmount: 1000 });
  const post = vi.spyOn(api, 'refundPayment');

  expect(refund(order, 500).messageKey).toBe('operation.alreadyRefunded');
  expect(post).not.toHaveBeenCalled();
});

test('a replayed refund response does not record a second refund', () => {
  const order = orderFor();
  existingPayment('PARTIALLY_REFUNDED', { refundedAmount: 500 });
  vi.spyOn(api, 'refundPayment').mockReturnValue({ ok: true, body: payment('PARTIALLY_REFUNDED', { refundedAmount: 500 }) });

  expect(refund(order, 500)).toEqual({ ok: false, messageKey: 'operation.refundUnconfirmed' });
  expect(order.notes).toEqual([]);
});

test('a MONEI refund refusal leaves Salesforce unchanged even when the lookup sees a newer charge', () => {
  const order = orderFor();
  order.custom.moneiStatus = 'AUTHORIZED';
  existingPayment('SUCCEEDED');
  const post = vi.spyOn(api, 'refundPayment').mockReturnValue({ ok: false, status: 400, message: 'The payment cannot be refunded' });

  expect(refund(order, 500)).toEqual({ ok: false, messageKey: 'operation.refused' });
  expect(post).toHaveBeenCalledExactlyOnceWith('fixture-test-key', 'fixture-payment', 500);
  expect(order.status.value).toBe(Order.ORDER_STATUS_NEW);
  expect(order.paymentStatus.value).toBe(Order.PAYMENT_STATUS_NOTPAID);
  expect(order.custom.moneiStatus).toBe('AUTHORIZED');
  expect(order.notes).toEqual([]);
});

test('a missing refundedAmount means the full original payment can be refunded', () => {
  const order = orderFor();
  existingPayment('SUCCEEDED');
  const post = vi.spyOn(api, 'refundPayment').mockReturnValue({ ok: true, body: payment('REFUNDED', { refundedAmount: 1000 }) });

  expect(refund(order, 1000).ok).toBe(true);
  expect(post).toHaveBeenCalledExactlyOnceWith('fixture-test-key', 'fixture-payment', 1000);
});

test.each([
  [400, 'Request is in progress, please try again later'],
  [409, undefined],
])('a MONEI HTTP %i operation conflict asks the operator to retry', (status, message) => {
  const order = orderFor();
  order.custom.moneiStatus = 'AUTHORIZED';
  existingPayment('AUTHORIZED');
  vi.spyOn(api, 'capturePayment').mockReturnValue({ ok: false, status, message });

  expect(capture(order)).toEqual({ ok: false, messageKey: 'operation.retry' });
  expect(order.paymentStatus.value).toBe(Order.PAYMENT_STATUS_NOTPAID);
  expect(order.custom.moneiStatus).toBe('AUTHORIZED');
  expect(order.notes).toEqual([]);
});
