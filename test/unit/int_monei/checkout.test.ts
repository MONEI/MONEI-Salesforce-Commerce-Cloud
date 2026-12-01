import { createRequire } from 'node:module';
import { beforeEach, expect, test, vi } from 'vitest';

const load = createRequire(import.meta.url);
const Basket = load('dw/order/Basket');
const BasketMgr = load('dw/order/BasketMgr');
const Order = load('dw/order/Order');
const OrderMgr = load('dw/order/OrderMgr');
const Logger = load('dw/system/Logger');
const Site = load('dw/system/Site');
const Transaction = load('dw/system/Transaction');
const registry = load('dw/svc/LocalServiceRegistry');
const { authorize, returnOutcome } = load('*/cartridge/scripts/monei/checkout');
const { sync } = load('*/cartridge/scripts/monei/sync');

beforeEach(() => {
  Transaction.wrap(() => {
    Site.current.setCustomPreferenceValue('moneiTestApiKey', 'fixture');
    Site.current.setCustomPreferenceValue('moneiOrderIdPrefix', 'stg_');
  });
});

function createOrder(fields = {}) {
  const basket = new Basket({ amount: 12.35, ...fields });
  BasketMgr.setCurrentBasket(basket);
  basket.createPaymentInstrument('MONEI_CARD', basket.totalGrossPrice);
  const order = OrderMgr.createOrder(basket, '00001234');
  const instrument = order.getPaymentInstruments('MONEI_CARD').get(0);
  return { basket, order, instrument, transaction: instrument.paymentTransaction };
}

function beginReturn() {
  const fixture = createOrder();
  Object.assign(fixture.order.custom, { moneiMode: 'test', moneiOrderId: 'stg_00001234', moneiPostAuth: 'approved' });
  Transaction.wrap(() => fixture.transaction.setTransactionID('abc'));
  return fixture;
}

function payment(status: string, nextAction?: string) {
  return {
    id: 'abc', status, orderId: 'stg_00001234', livemode: false, amount: 1235, currency: 'EUR',
    nextAction: nextAction ? { type: nextAction } : undefined,
  };
}

const request = { custom: { moneiFraudStatus: 'flag' } };

test('the order has its fraud and post-auth gates committed before MONEI can confirm it', () => {
  const { order, instrument, transaction } = createOrder();
  let beforeCreate;
  const create = vi.fn(() => {
    beforeCreate = { ...OrderMgr.getOrder('00001234').custom };
    return { statusCode: 200, text: JSON.stringify(payment('PENDING')) };
  });
  registry.mockService('monei.http', create);

  expect(authorize(order, instrument, request)).toEqual({ error: false });
  expect(create).toHaveBeenCalledOnce();
  expect(beforeCreate).toMatchObject({ moneiMode: 'test', moneiOrderId: 'stg_00001234', moneiFraudStatus: 'flag', moneiPostAuth: 'pending' });
  expect(transaction.transactionID).toBe('abc');
  expect(order.custom.moneiStatus).toBe('PENDING');
});

test('a second payment id cannot overwrite a binding and leaves a merchant alert', () => {
  const { order, instrument, transaction } = createOrder();
  Transaction.wrap(() => transaction.setTransactionID('xyz'));
  order.custom.moneiStatus = 'AUTHORIZED';
  registry.mockService('monei.http', () => ({ statusCode: 200, text: JSON.stringify(payment('PENDING')) }));

  expect(authorize(order, instrument, request)).toEqual({ error: false });
  expect(transaction.transactionID).toBe('xyz');
  expect(order.custom.moneiStatus).toBe('AUTHORIZED');
  expect(order.notes).toContainEqual({ subject: 'MONEI', text: 'MONEI returned another payment abc' });
  expect(Logger.entries).toContainEqual(expect.objectContaining({ level: 'fatal', message: expect.stringContaining('another payment abc') }));
});

test('re-authorizing the same order keeps the duplicate-check ID, mode and transaction type across settings changes', () => {
  const { order, instrument } = createOrder();
  const create = vi.fn()
    .mockReturnValueOnce({ statusCode: 503 })
    .mockReturnValueOnce({ statusCode: 200, text: JSON.stringify(payment('PENDING')) });
  registry.mockService('monei.http', create);

  expect(authorize(order, instrument, request)).toEqual({ error: false });
  Transaction.wrap(() => {
    Site.current.setCustomPreferenceValue('moneiOrderIdPrefix', 'new_');
    Site.current.setCustomPreferenceValue('moneiMode', 'live');
    Site.current.setCustomPreferenceValue('moneiLiveApiKey', 'live-fixture');
    Site.current.setCustomPreferenceValue('moneiTransactionType', 'AUTH');
  });

  expect(authorize(order, instrument, request)).toEqual({ error: false });
  const [, retry] = create.mock.calls.map(([http]) => http);
  expect(retry.headers.Authorization).toBe('fixture');
  expect(JSON.parse(retry.body)).toMatchObject({ orderId: 'stg_00001234', transactionType: 'SALE' });
  expect(order.custom.moneiOrderId).toBe('stg_00001234');
});

test('a 200 create response reporting FAILED with an id rejects checkout and keeps the id for support', () => {
  const { order, instrument, transaction } = createOrder();
  registry.mockService('monei.http', () => ({ statusCode: 200, text: JSON.stringify(payment('FAILED')) }));

  expect(authorize(order, instrument, request)).toEqual({ error: true });
  expect(transaction.transactionID).toBeNull();
  expect(order.notes).toContainEqual({ subject: 'MONEI', text: 'MONEI FAILED abc' });
});

test('a FAILED create is rejected even if the response has no payment id', () => {
  const { order, instrument } = createOrder();
  registry.mockService('monei.http', () => ({ statusCode: 200, text: '{"status":"FAILED"}' }));

  expect(authorize(order, instrument, request)).toEqual({ error: true });
  expect(order.notes).toEqual([]);
});

test('a competing order write without a binding still lets Authorize commit the payment ID on retry', () => {
  const { order, instrument, transaction } = createOrder();
  registry.mockService('monei.http', () => {
    Transaction.conflictOnCommit(1, () => Transaction.wrap(() => order.addNote('Merchant', 'Reviewed')));
    return { statusCode: 200, text: JSON.stringify(payment('PENDING')) };
  });

  expect(authorize(order, instrument, request)).toEqual({ error: false });
  expect(transaction.transactionID).toBe('abc');
  expect(order.notes).toEqual([{ subject: 'Merchant', text: 'Reviewed' }]);
});

test('Authorize preserves a newer payment status from a callback that bound the same ID', () => {
  const { order, instrument, transaction } = createOrder();
  registry.mockService('monei.http', () => {
    sync(order, { payment: payment('SUCCEEDED') });
    return { statusCode: 200, text: JSON.stringify(payment('PENDING')) };
  });

  expect(authorize(order, instrument, request)).toEqual({ error: false });
  expect(transaction.transactionID).toBe('abc');
  expect(order.custom.moneiStatus).toBe('SUCCEEDED');
});

test('Authorize with a missing mode key leaves the order unbound and makes no service request', () => {
  const { order, instrument, transaction } = createOrder();
  Transaction.wrap(() => Site.current.setCustomPreferenceValue('moneiTestApiKey', null));
  const create = vi.fn();
  registry.mockService('monei.http', create);
  expect(authorize(order, instrument, request)).toEqual({ error: true });
  expect(create).not.toHaveBeenCalled();
  expect(transaction.transactionID).toBeNull();
  expect(order.custom.moneiPostAuth).toBeUndefined();
});

test('a 400 create rejection is a definite authorization failure', () => {
  const { order, instrument } = createOrder();
  registry.mockService('monei.http', () => ({ statusCode: 400 }));

  expect(authorize(order, instrument, request)).toEqual({ error: true });
});

test('a 503 leaves an order unbound for a payment that may already exist', () => {
  const { order, instrument, transaction } = createOrder();
  registry.mockService('monei.http', () => ({ statusCode: 503 }));

  expect(authorize(order, instrument, request)).toEqual({ error: false });
  expect(transaction.transactionID).toBeNull();
});

test('a service timeout keeps the order id needed to recover an unbound payment', () => {
  const { order, instrument, transaction } = createOrder();
  registry.mockService('monei.http', () => { throw new Error('timed out'); });

  expect(authorize(order, instrument, request)).toEqual({ error: false });
  expect(transaction.transactionID).toBeNull();
  expect(order.custom.moneiOrderId).toBe('stg_00001234');
});

test('an unsupported order currency fails authorization without sending a payment', () => {
  const { order, instrument } = createOrder({ currencyCode: 'JPY' });
  const create = vi.fn();
  registry.mockService('monei.http', create);

  expect(authorize(order, instrument, request)).toEqual({ error: true });
  expect(create).not.toHaveBeenCalled();
});

function cancelOnReturn(cancelStatus: number, fetchedStatus: string) {
  const response = vi.fn()
    .mockReturnValueOnce({ statusCode: 200, text: JSON.stringify(payment('PENDING', 'CONFIRM')) })
    .mockReturnValueOnce({ statusCode: cancelStatus })
    .mockReturnValueOnce({ statusCode: 200, text: JSON.stringify(payment(fetchedStatus)) });
  registry.mockService('monei.http', response);
  return response;
}

test('a buyer returning before confirmation can reopen their basket after a successful cancellation', () => {
  const { order, basket } = beginReturn();
  const exchange = cancelOnReturn(200, 'CANCELED');

  expect(returnOutcome(order)).toEqual({ outcome: 'failed', basketReopened: true });
  expect(exchange.mock.calls.map(([call]) => [call.method, call.url])).toEqual([
    ['GET', '/payments/abc'], ['POST', '/payments/abc/cancel'], ['GET', '/payments/abc'],
  ]);
  expect(exchange.mock.calls[1][0].body).toBe('{}');
  expect(order.status.value).toBe(Order.ORDER_STATUS_FAILED);
  expect(BasketMgr.getCurrentBasket()).toBe(basket);
});

test('a refused cancel leaves a still-pending order available to settle', () => {
  const { order } = beginReturn();
  cancelOnReturn(400, 'PENDING');

  expect(returnOutcome(order)).toEqual({ outcome: 'pending', basketReopened: false });
  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
});

test('a refused cancel does not strand the buyer if the processor has since declined the payment', () => {
  const { order, basket } = beginReturn();
  cancelOnReturn(400, 'FAILED');

  expect(returnOutcome(order)).toEqual({ outcome: 'failed', basketReopened: true });
  expect(BasketMgr.getCurrentBasket()).toBe(basket);
});

test('a payment awaiting COMPLETE stays pending without a cancel request', () => {
  const { order } = beginReturn();
  const exchange = vi.fn(() => ({ statusCode: 200, text: JSON.stringify(payment('PENDING', 'COMPLETE')) }));
  registry.mockService('monei.http', exchange);

  expect(returnOutcome(order)).toEqual({ outcome: 'pending', basketReopened: false });
  expect(exchange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ method: 'GET', url: '/payments/abc' }));
});

test('a callback committing FAILED first does not prevent Return from reopening the basket', () => {
  const { order, basket } = beginReturn();
  registry.mockService('monei.http', () => ({ statusCode: 200, text: JSON.stringify(payment('FAILED')) }));
  Transaction.conflictOnCommit(1, () => sync(order, { payment: payment('FAILED') }));

  expect(returnOutcome(order)).toEqual({ outcome: 'failed', basketReopened: true });
  expect(BasketMgr.getCurrentBasket()).toBe(basket);
});

test('Return stays pending after losing both order commits', () => {
  const { order } = beginReturn();
  registry.mockService('monei.http', () => ({ statusCode: 200, text: JSON.stringify(payment('SUCCEEDED')) }));
  Transaction.conflictOnCommit(1);
  Transaction.conflictOnCommit(2);
  expect(returnOutcome(order)).toEqual({ outcome: 'pending', basketReopened: false });
  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(order.notes).toEqual([]);
});
