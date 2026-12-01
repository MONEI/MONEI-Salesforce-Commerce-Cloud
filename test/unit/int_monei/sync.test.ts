import { createRequire } from 'node:module';
import { afterEach, expect, test, vi } from 'vitest';

const load = createRequire(import.meta.url);
const Basket = load('dw/order/Basket');
const BasketMgr = load('dw/order/BasketMgr');
const Order = load('dw/order/Order');
const OrderMgr = load('dw/order/OrderMgr');
const HookMgr = load('dw/system/HookMgr');
const Logger = load('dw/system/Logger');
const Site = load('dw/system/Site');
const Status = load('dw/system/Status');
const Transaction = load('dw/system/Transaction');
const registry = load('dw/svc/LocalServiceRegistry');
const { sync } = load('*/cartridge/scripts/monei/sync');

function createOrder({ bound = true, custom = {}, fields = {} } = {}) {
  const basket = new Basket({ amount: 12.35, ...fields });
  BasketMgr.setCurrentBasket(basket);
  basket.createPaymentInstrument('MONEI_CARD', basket.totalGrossPrice);
  const order = OrderMgr.createOrder(basket, '00001234');
  Object.assign(order.custom, { moneiMode: 'test', moneiOrderId: 'stg_00001234', moneiPostAuth: 'approved' }, custom);
  const transaction = order.getPaymentInstruments('MONEI_CARD').get(0).paymentTransaction;
  if (bound) Transaction.wrap(() => transaction.setTransactionID('payment-id'));
  return { order, transaction, basket };
}

function payment(status: string, fields = {}) {
  return { id: 'payment-id', orderId: 'stg_00001234', amount: 1235, currency: 'EUR', livemode: false, status, ...fields };
}

function registerEmail(hook = vi.fn()) {
  HookMgr.registerHook('app.monei.order.placed', { orderPlaced: hook });
  return hook;
}

function settlementState(order: InstanceType<typeof Order>) {
  return {
    status: order.status.value,
    paymentStatus: order.paymentStatus.value,
    custom: { ...order.custom },
    notes: [...order.notes],
    transactionID: order.getPaymentInstruments('MONEI_CARD').get(0).paymentTransaction.transactionID,
  };
}

function expectLog(level: string, message: string) {
  expect(Logger.entries).toContainEqual(expect.objectContaining({ level, message: expect.stringContaining(message) }));
}

afterEach(() => vi.restoreAllMocks());

test('a MONEI payment cannot write to an order using a different processor', () => {
  const { order } = createOrder();
  order.removePaymentInstrument(order.getPaymentInstruments('MONEI_CARD').get(0));
  order.createPaymentInstrument('CREDIT_CARD', order.totalGrossPrice);

  sync(order, { payment: payment('SUCCEEDED') });

  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(order.custom.moneiStatus).toBeUndefined();
  expect(order.notes).toEqual([]);
});

test('a successful payment places the order and claims one confirmation email', () => {
  const { order } = createOrder();
  const email = registerEmail(vi.fn((placedOrder) => {
    expect(placedOrder.custom.moneiEmailClaimed).toBe(true);
    expect(placedOrder.status.value).toBe(Order.ORDER_STATUS_NEW);
  }));

  sync(order, { payment: payment('SUCCEEDED') });

  expect(order.status.value).toBe(Order.ORDER_STATUS_NEW);
  expect(order.paymentStatus.value).toBe(Order.PAYMENT_STATUS_PAID);
  expect(order.confirmationStatus.value).toBe(Order.CONFIRMATION_STATUS_CONFIRMED);
  expect(order.exportStatus.value).toBe(Order.EXPORT_STATUS_READY);
  expect(order.custom).toMatchObject({ moneiStatus: 'SUCCEEDED', moneiEmailClaimed: true });
  expect(order.notes).toContainEqual(expect.objectContaining({ text: 'MONEI SUCCEEDED payment-id' }));
  expect(email).toHaveBeenCalledExactlyOnceWith(order);
  expect(Logger.entries).toEqual([]);
});

test('fraud-flagged orders are placed but stay unconfirmed for review', () => {
  const { order } = createOrder({ custom: { moneiFraudStatus: 'flag' } });

  sync(order, { payment: payment('SUCCEEDED') });

  expect(order.status.value).toBe(Order.ORDER_STATUS_NEW);
  expect(order.confirmationStatus.value).toBe(Order.CONFIRMATION_STATUS_NOTCONFIRMED);
});

test('an authorization places the order without marking it paid before capture', () => {
  const { order } = createOrder();

  sync(order, { payment: payment('AUTHORIZED') });

  expect(order.status.value).toBe(Order.ORDER_STATUS_NEW);
  expect(order.paymentStatus.value).toBe(Order.PAYMENT_STATUS_NOTPAID);
  expect(order.custom.moneiStatus).toBe('AUTHORIZED');
});

test('a bound pending payment leaves the created order unchanged', () => {
  const { order } = createOrder();
  const before = settlementState(order);

  sync(order, { payment: payment('PENDING') });

  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(settlementState(order)).toEqual(before);
});

test('a callback records a decline so the buyer can reopen the basket on return', () => {
  const { order, basket } = createOrder();
  const declined = payment('FAILED');

  expect(sync(order, { payment: declined }).basketReopened).toBe(false);
  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(order.custom.moneiStatus).toBe('FAILED');
  expect(BasketMgr.getCurrentBasket()).toBeNull();

  expect(sync(order, { payment: declined, reopenBasket: true }).basketReopened).toBe(true);
  expect(order.status.value).toBe(Order.ORDER_STATUS_FAILED);
  expect(BasketMgr.getCurrentBasket()).toBe(basket);
  expect(order.notes).toHaveLength(1);
});

test('a failed attempt to reopen the basket does not claim that the buyer can return to it', () => {
  const { order } = createOrder();
  vi.spyOn(OrderMgr, 'failOrder').mockReturnValue(new Status(Status.ERROR, 'BASKET_UNAVAILABLE'));

  expect(sync(order, { payment: payment('FAILED'), reopenBasket: true }).basketReopened).toBe(false);
  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(order.custom.moneiStatus).toBe('FAILED');
  expectLog('error', 'could not be failed');
});

test('a fully refunded payment fails the created order on return and alerts the merchant', () => {
  const { order } = createOrder();

  sync(order, { payment: payment('REFUNDED'), reopenBasket: true });

  expect(order.status.value).toBe(Order.ORDER_STATUS_FAILED);
  expect(order.custom.moneiStatus).toBe('REFUNDED');
  expectLog('fatal', 'REFUNDED');
});

test('a partial refund can be the first sign of capture and still places the paid order', () => {
  const { order } = createOrder();

  sync(order, { payment: payment('PARTIALLY_REFUNDED') });

  expect(order.status.value).toBe(Order.ORDER_STATUS_NEW);
  expect(order.paymentStatus.value).toBe(Order.PAYMENT_STATUS_PAID);
  expect(order.notes).toContainEqual(expect.objectContaining({ text: 'MONEI PARTIALLY_REFUNDED payment-id' }));
  expectLog('fatal', 'PARTIALLY_REFUNDED');
});

test('a late charge is recorded and logged without reviving a failed order', () => {
  const { order } = createOrder();
  Transaction.wrap(() => order.setStatus(Order.ORDER_STATUS_FAILED));
  const email = registerEmail();

  sync(order, { payment: payment('SUCCEEDED') });

  expect(order.status.value).toBe(Order.ORDER_STATUS_FAILED);
  expect(order.paymentStatus.value).toBe(Order.PAYMENT_STATUS_NOTPAID);
  expect(order.custom.moneiStatus).toBe('SUCCEEDED');
  expect(email).not.toHaveBeenCalled();
  expectLog('fatal', 'SUCCEEDED');
});

test('sync alerts the merchant about an already charged order after cancellation', () => {
  const { order } = createOrder({ custom: { moneiStatus: 'SUCCEEDED' } });
  Transaction.wrap(() => order.setStatus(Order.ORDER_STATUS_CANCELLED));
  Transaction.wrap(() => order.setPaymentStatus(Order.PAYMENT_STATUS_PAID));
  const before = settlementState(order);

  sync(order, { payment: payment('SUCCEEDED') });

  expect(order.status.value).toBe(Order.ORDER_STATUS_CANCELLED);
  expect(settlementState(order)).toEqual(before);
  expectLog('fatal', 'SUCCEEDED');
});

test('a refund is recorded on a cancelled order without reviving it or raising a charge alert', () => {
  const { order } = createOrder({ custom: { moneiStatus: 'SUCCEEDED' } });
  Transaction.wrap(() => order.setStatus(Order.ORDER_STATUS_CANCELLED));

  sync(order, { payment: payment('REFUNDED') });

  expect(order.status.value).toBe(Order.ORDER_STATUS_CANCELLED);
  expect(order.custom.moneiStatus).toBe('REFUNDED');
  expect(order.notes).toContainEqual({ subject: 'MONEI', text: 'MONEI REFUNDED payment-id' });
  expect(Logger.entries).toEqual([]);
});

test('a late cancellation does not add another payment outcome to a failed order', () => {
  const { order } = createOrder();
  Transaction.wrap(() => order.setStatus(Order.ORDER_STATUS_FAILED));

  sync(order, { payment: payment('CANCELED'), reopenBasket: true });

  expect(order.status.value).toBe(Order.ORDER_STATUS_FAILED);
  expect(order.custom.moneiStatus).toBeUndefined();
  expect(order.notes).toEqual([]);
});

test('a late MONEI success leaves an order replaced by the merchant unchanged', () => {
  const { order } = createOrder();
  Transaction.wrap(() => order.setStatus(Order.ORDER_STATUS_REPLACED));

  sync(order, { payment: payment('SUCCEEDED') });

  expect(order.status.value).toBe(Order.ORDER_STATUS_REPLACED);
  expect(order.paymentStatus.value).toBe(Order.PAYMENT_STATUS_NOTPAID);
  expect(order.notes).toEqual([]);
});

test('a success callback after a successful return never sends another email', () => {
  const { order } = createOrder({ custom: { moneiStatus: 'SUCCEEDED', moneiEmailClaimed: true } });
  Transaction.wrap(() => order.setStatus(Order.ORDER_STATUS_NEW));
  Transaction.wrap(() => order.setPaymentStatus(Order.PAYMENT_STATUS_PAID));
  const email = registerEmail();
  const before = settlementState(order);

  sync(order, { payment: payment('SUCCEEDED') });

  expect(email).not.toHaveBeenCalled();
  expect(settlementState(order)).toEqual(before);
});

test('a capture marks a previously authorized order paid without placing it again', () => {
  const { order } = createOrder({ custom: { moneiStatus: 'AUTHORIZED' } });
  Transaction.wrap(() => order.setStatus(Order.ORDER_STATUS_OPEN));

  sync(order, { payment: payment('SUCCEEDED') });

  expect(order.paymentStatus.value).toBe(Order.PAYMENT_STATUS_PAID);
  expect(order.status.value).toBe(Order.ORDER_STATUS_OPEN);
  expect(order.custom.moneiStatus).toBe('SUCCEEDED');
});

test.each(['PARTIALLY_REFUNDED', 'REFUNDED'])('a captured and %s payment marks a completed order paid', (status) => {
  const { order } = createOrder({ custom: { moneiStatus: 'AUTHORIZED' } });
  Transaction.wrap(() => order.setStatus(Order.ORDER_STATUS_COMPLETED));

  sync(order, { payment: payment(status) });

  expect(order.paymentStatus.value).toBe(Order.PAYMENT_STATUS_PAID);
  expect(order.status.value).toBe(Order.ORDER_STATUS_COMPLETED);
  expect(order.custom.moneiStatus).toBe(status);
});

test('an expired hold alerts the merchant without cancelling the placed order', () => {
  const { order } = createOrder({ custom: { moneiStatus: 'AUTHORIZED' } });
  Transaction.wrap(() => order.setStatus(Order.ORDER_STATUS_NEW));

  sync(order, { payment: payment('EXPIRED') });

  expect(order.status.value).toBe(Order.ORDER_STATUS_NEW);
  expect(order.custom.moneiStatus).toBe('EXPIRED');
  expect(order.notes).toContainEqual(expect.objectContaining({ text: 'MONEI EXPIRED payment-id' }));
  expectLog('fatal', 'EXPIRED');
});

test('reconciling an unchanged authorization does not write, append a note, or send mail', () => {
  const { order } = createOrder({ custom: { moneiStatus: 'AUTHORIZED' } });
  Transaction.wrap(() => order.setStatus(Order.ORDER_STATUS_NEW));
  const email = registerEmail();
  const before = settlementState(order);

  sync(order, { payment: payment('AUTHORIZED'), reconcile: true });

  expect(settlementState(order)).toEqual(before);
  expect(order.notes).toEqual([]);
  expect(email).not.toHaveBeenCalled();
});

test('a payout event cannot bind or place an order and produces a warning', () => {
  const { order, transaction } = createOrder({ bound: false });
  const before = settlementState(order);

  sync(order, { payment: payment('PAID_OUT') });

  expect(transaction.transactionID).toBeNull();
  expect(settlementState(order)).toEqual(before);
  expectLog('warn', 'Unsupported MONEI payment status');
});

test('an order manager refusal records its code and blocks future placement attempts', () => {
  const { order } = createOrder();
  const email = registerEmail();
  const place = vi.spyOn(OrderMgr, 'placeOrder').mockReturnValue(new Status(Status.ERROR, 'INVENTORY'));

  sync(order, { payment: payment('SUCCEEDED') });
  sync(order, { payment: payment('SUCCEEDED'), reopenBasket: true });

  expect(order.custom).toMatchObject({ moneiPlaceError: 'INVENTORY', moneiStatus: 'SUCCEEDED' });
  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(order.confirmationStatus.value).toBe(Order.CONFIRMATION_STATUS_NOTCONFIRMED);
  expect(order.exportStatus.value).toBe(Order.EXPORT_STATUS_NOTEXPORTED);
  expect(order.paymentStatus.value).toBe(Order.PAYMENT_STATUS_NOTPAID);
  expect(order.custom.moneiEmailClaimed).toBeUndefined();
  expect(email).not.toHaveBeenCalled();
  expect(place).toHaveBeenCalledTimes(1);
  expectLog('fatal', 'INVENTORY');
});

test('a placement error blocks placement while a later refund still advances the status', () => {
  const { order } = createOrder({ custom: { moneiPlaceError: 'INVENTORY', moneiStatus: 'SUCCEEDED' } });

  sync(order, { payment: payment('PARTIALLY_REFUNDED') });

  expect(order.custom.moneiStatus).toBe('PARTIALLY_REFUNDED');
  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
});

test.each([
  ['amount', { amount: 1234 }],
  ['currency', { currency: 'USD' }],
])('a matching payment id with a different %s cannot change the order', (_label, fields) => {
  const { order } = createOrder();
  const before = settlementState(order);

  sync(order, { payment: payment('SUCCEEDED', fields), untrusted: true });

  expect(settlementState(order)).toEqual(before);
  expectLog('fatal', 'amount or currency');
});

test('a matched JPY payment cannot settle a zero-decimal order even when the totals match', () => {
  const { order } = createOrder({ fields: { currencyCode: 'JPY' } });
  const before = settlementState(order);
  sync(order, { payment: payment('SUCCEEDED', { currency: 'JPY' }) });
  expect(settlementState(order)).toEqual(before);
  expectLog('fatal', 'amount or currency');
});

test('a second payment for the same order cannot replace its binding, even on the fallback path', () => {
  const { order, transaction } = createOrder();
  const before = settlementState(order);

  sync(order, { payment: payment('SUCCEEDED', { id: 'second-payment' }), untrusted: true });

  expect(transaction.transactionID).toBe('payment-id');
  expect(settlementState(order)).toEqual(before);
  expectLog('fatal', 'does not match order');
});

test('a fallback payment belonging to a foreign order produces a warning without any write', () => {
  const { order } = createOrder({ bound: false });
  const before = settlementState(order);

  sync(order, { payment: payment('SUCCEEDED', { orderId: 'stg_00001235' }), untrusted: true });

  expect(settlementState(order)).toEqual(before);
  expectLog('warn', 'belongs to another order');
  expect(Logger.entries).toHaveLength(1);
});

test('a matching charge binds and places an unbound order after a create timeout', () => {
  const { order, transaction } = createOrder({ bound: false });

  sync(order, { payment: payment('SUCCEEDED') });

  expect(transaction.transactionID).toBe('payment-id');
  expect(order.status.value).toBe(Order.ORDER_STATUS_NEW);
});

test('a processor-pending payment binds after a timeout without advancing the order status', () => {
  const { order, transaction } = createOrder({ bound: false });

  sync(order, { payment: payment('PENDING_PROCESSING') });

  expect(transaction.transactionID).toBe('payment-id');
  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(order.custom.moneiStatus).toBeUndefined();
  expect(order.notes).toEqual([]);
  expect(Logger.entries).toEqual([]);
});

test('a live site fetches a test order with its original mode credentials', () => {
  const { order } = createOrder();
  Transaction.wrap(() => {
    Site.current.setCustomPreferenceValue('moneiMode', { value: 'live' });
    Site.current.setCustomPreferenceValue('moneiLiveApiKey', 'pk_live_fixture');
    Site.current.setCustomPreferenceValue('moneiTestApiKey', 'pk_test_fixture');
  });
  const exchange = vi.fn(() => ({ statusCode: 200, text: JSON.stringify(payment('SUCCEEDED')) }));
  registry.mockService('monei.http', exchange, 'https://api.monei.com/v1/');

  sync(order);

  expect(exchange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    url: 'https://api.monei.com/v1/payments/payment-id',
    headers: expect.objectContaining({ Authorization: 'pk_test_fixture' }),
  }));
  expect(order.status.value).toBe(Order.ORDER_STATUS_NEW);
});

test('a fetch failure leaves the order untouched and reports only the HTTP status', () => {
  const { order } = createOrder();
  Transaction.wrap(() => Site.current.setCustomPreferenceValue('moneiTestApiKey', 'pk_test_fixture'));
  registry.mockService('monei.http', () => ({
    statusCode: 503,
    errorText: '{"message":"provider-only detail"}',
  }), 'https://api.monei.com/v1/');
  const before = settlementState(order);

  sync(order);

  expect(settlementState(order)).toEqual(before);
  expect(Logger.entries).toEqual([expect.objectContaining({
    level: 'error',
    message: 'MONEI payment lookup failed for order 00001234 (HTTP status 503)',
  })]);
});

test('a stored test order is never fetched with the live key when the test key is missing', () => {
  const { order } = createOrder();
  Transaction.wrap(() => {
    Site.current.setCustomPreferenceValue('moneiMode', 'live');
    Site.current.setCustomPreferenceValue('moneiLiveApiKey', 'pk_live_fixture');
  });
  const exchange = vi.fn(() => ({ statusCode: 200, text: JSON.stringify(payment('SUCCEEDED')) }));
  registry.mockService('monei.http', exchange, 'https://api.monei.com/v1/');

  sync(order);

  expect(exchange).not.toHaveBeenCalled();
  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expectLog('fatal', 'Missing MONEI credentials');
});

test('a test charge cannot settle a live order even when amount, currency, and id agree', () => {
  const { order } = createOrder({ custom: { moneiMode: 'live' } });
  const before = settlementState(order);

  sync(order, { payment: payment('SUCCEEDED') });

  expect(settlementState(order)).toEqual(before);
  expectLog('fatal', 'mode does not match');
});

test('the writer that loses the placing commit rolls back its changes and never retries or emails', () => {
  const { order, transaction } = createOrder({ bound: false });
  const email = registerEmail();
  const placeOrder = OrderMgr.placeOrder;
  const place = vi.spyOn(OrderMgr, 'placeOrder');
  Transaction.conflictOnCommit(1, () => Transaction.wrap(() => {
    placeOrder(order);
    transaction.setTransactionID('winning-payment');
    order.custom.moneiStatus = 'AUTHORIZED';
    order.custom.moneiEmailClaimed = true;
  }));

  expect(() => sync(order, { payment: payment('SUCCEEDED') })).toThrow(expect.objectContaining({ name: 'ConflictError' }));

  expect(place).toHaveBeenCalledTimes(1);
  expect(order.status.value).toBe(Order.ORDER_STATUS_NEW);
  expect(transaction.transactionID).toBe('winning-payment');
  expect(order.custom.moneiStatus).toBe('AUTHORIZED');
  expect(order.notes).toEqual([]);
  expect(email).not.toHaveBeenCalled();
});

test('a callback binds a charge while post-auth is pending and the same status places after approval', () => {
  vi.spyOn(Date, 'now').mockReturnValue(1796119200000);
  const { order, transaction } = createOrder({
    bound: false,
    custom: { moneiPostAuth: 'pending' },
    fields: { creationDate: new Date('2026-12-01T09:49:00Z') },
  });
  const succeeded = payment('SUCCEEDED');
  const email = registerEmail();

  expect(sync(order, { payment: succeeded }).postAuthPending).toBe(true);
  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(transaction.transactionID).toBe('payment-id');
  expect(order.custom.moneiStatus).toBe('SUCCEEDED');
  expect(order.custom.moneiPlaceError).toBeUndefined();
  expect(email).not.toHaveBeenCalled();

  Transaction.wrap(() => { order.custom.moneiPostAuth = 'approved'; });
  expect(sync(order, { payment: succeeded }).postAuthPending).toBe(false);

  expect(order.status.value).toBe(Order.ORDER_STATUS_NEW);
  expect(order.notes).toHaveLength(1);
  expect(email).toHaveBeenCalledExactlyOnceWith(order);
});

test('reconcile flags an 11-minute-old charge with unknown post-auth outcome for the merchant', () => {
  vi.spyOn(Date, 'now').mockReturnValue(1796119200000);
  const { order } = createOrder({
    custom: { moneiPostAuth: 'pending' },
    fields: { creationDate: new Date('2026-12-01T09:49:00Z') },
  });

  sync(order, { payment: payment('SUCCEEDED'), reconcile: true });

  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(order.custom).toMatchObject({ moneiPlaceError: 'POST_AUTH_UNKNOWN', moneiStatus: 'SUCCEEDED' });
  expectLog('fatal', 'unknown post-authorization outcome');
});

test('reconcile leaves the approval window open for an order exactly ten minutes old', () => {
  vi.spyOn(Date, 'now').mockReturnValue(1796119200000);
  const { order } = createOrder({
    custom: { moneiPostAuth: 'pending' },
    fields: { creationDate: new Date('2026-12-01T09:50:00Z') },
  });

  sync(order, { payment: payment('SUCCEEDED'), reconcile: true });

  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(order.custom.moneiPlaceError).toBeUndefined();
});

test('a stale authorization cannot undo a newer capture', () => {
  const { order } = createOrder({ custom: { moneiStatus: 'SUCCEEDED' } });
  Transaction.wrap(() => order.setStatus(Order.ORDER_STATUS_NEW));
  Transaction.wrap(() => order.setPaymentStatus(Order.PAYMENT_STATUS_PAID));
  const before = settlementState(order);

  sync(order, { payment: payment('AUTHORIZED') });

  expect(settlementState(order)).toEqual(before);
  expect(order.custom.moneiStatus).toBe('SUCCEEDED');
  expect(order.paymentStatus.value).toBe(Order.PAYMENT_STATUS_PAID);
});

test('a stale cancellation cannot fail a created order with a newer recorded charge', () => {
  const { order } = createOrder({ custom: { moneiStatus: 'SUCCEEDED' } });
  const before = settlementState(order);

  sync(order, { payment: payment('CANCELED'), reopenBasket: true });

  expect(settlementState(order)).toEqual(before);
  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(order.custom.moneiStatus).toBe('SUCCEEDED');
});

test('a delayed authorization cannot place an order after a confirmed cancellation', () => {
  const { order } = createOrder({ custom: { moneiStatus: 'CANCELED' } });

  sync(order, { payment: payment('AUTHORIZED') });

  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(order.custom.moneiStatus).toBe('CANCELED');
  expect(order.notes).toEqual([]);
});

test('a failed confirmation email leaves the placement committed and a later sync never resends it', () => {
  const { order } = createOrder();
  const email = registerEmail(vi.fn(() => { throw new Error('Mail transport failed'); }));
  const succeeded = payment('SUCCEEDED');

  sync(order, { payment: succeeded });
  sync(order, { payment: succeeded });

  expect(order.status.value).toBe(Order.ORDER_STATUS_NEW);
  expect(order.custom.moneiEmailClaimed).toBe(true);
  expect(email).toHaveBeenCalledTimes(1);
  expectLog('fatal', 'Confirmation email not sent');
});

test('a cartridge path without the storefront hook never dispatches a confirmation email', () => {
  const { order } = createOrder();
  const callHook = vi.spyOn(HookMgr, 'callHook');

  sync(order, { payment: payment('SUCCEEDED') });

  expect(order.status.value).toBe(Order.ORDER_STATUS_NEW);
  expect(callHook).not.toHaveBeenCalled();
});
