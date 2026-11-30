import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const load = createRequire(import.meta.url);
const Transaction = load('dw/system/Transaction');
const { runRoute } = load('server');
const { currentContext } = load('../../dw/state');
const controller = load('*/cartridge/controllers/Monei');
const checkoutController = load('*/cartridge/controllers/Checkout');
const COHelpers = load('*/cartridge/scripts/checkout/checkoutHelpers');
const { sync } = load('*/cartridge/scripts/monei/sync');
const { orderPlaced } = load('*/cartridge/scripts/hooks/moneiOrderPlaced');
const Basket = load('dw/order/Basket');
const BasketMgr = load('dw/order/BasketMgr');
const Order = load('dw/order/Order');
const OrderMgr = load('dw/order/OrderMgr');
const Site = load('dw/system/Site');
const registry = load('dw/svc/LocalServiceRegistry');

const orderNo = '00001234';

beforeEach(() => Transaction.wrap(() => Site.current.setCustomPreferenceValue('moneiTestApiKey', 'fixture')));
afterEach(() => vi.restoreAllMocks());

function createOrder(remember = true) {
  const basket = new Basket({ amount: 12.35, customerLocaleID: 'es_ES' });
  BasketMgr.setCurrentBasket(basket);
  const instrument = basket.createPaymentInstrument('MONEI_CARD', basket.totalGrossPrice);
  Transaction.wrap(() => instrument.paymentTransaction.setTransactionID('abc'));
  const order = OrderMgr.createOrder(basket, orderNo);
  Object.assign(order.custom, { moneiOrderId: 'stg_00001234', moneiMode: 'test', moneiPostAuth: 'approved' });
  if (remember) currentContext().session.privacy.moneiOrders = JSON.stringify([{ orderNo, orderToken: order.orderToken }]);
  return { order, basket };
}

function payment(status: string) {
  return { id: 'abc', status, orderId: 'stg_00001234', livemode: false, amount: 1235, currency: 'EUR' };
}

function runReturn() {
  return runRoute(controller, 'Return', { querystring: { orderID: orderNo } });
}

test('a shopper without the order in their session cannot read or advance it', () => {
  createOrder(false);
  const getOrder = vi.spyOn(OrderMgr, 'getOrder');
  const exchange = vi.fn();
  registry.mockService('monei.http', exchange);

  const result = runReturn();

  expect(result.template).toBe('monei/neutral');
  expect(result.viewData).toEqual({});
  expect(getOrder).not.toHaveBeenCalled();
  expect(exchange).not.toHaveBeenCalled();
});

test('a session record with valid JSON but the wrong shape is treated as an empty order history', () => {
  currentContext().session.privacy.moneiOrders = '{"orderNo":"00001234"}';
  expect(runReturn().template).toBe('monei/neutral');
});

test('a session read failure propagates instead of being treated as an empty order history', () => {
  const unavailable = new Error('Session unavailable');
  Object.defineProperty(currentContext().session.privacy, 'moneiOrders', {
    get() { throw unavailable; },
  });
  expect(() => runReturn()).toThrow(unavailable);
});

test('the buyer whose callback recorded a decline is returned to the payment stage with a restored cart', () => {
  const { order, basket } = createOrder();
  sync(order, { payment: payment('FAILED') });
  registry.mockService('monei.http', () => ({ statusCode: 200, text: JSON.stringify(payment('FAILED')) }));
  const fail = vi.spyOn(OrderMgr, 'failOrder');

  const result = runReturn();

  expect(result.statusCode).toBe(302);
  expect(result.redirectUrl).toBe('/Checkout-Begin?stage=payment');
  expect(fail).toHaveBeenCalledExactlyOnceWith(order, true);
  expect(BasketMgr.getCurrentBasket()).toBe(basket);
  expect(currentContext().session.privacy.moneiError).toBe('error.payment.failed');
});

test('a placed order uses the stored token for the confirmation POST', () => {
  const { order } = createOrder();
  Transaction.wrap(() => order.setStatus(Order.ORDER_STATUS_NEW));
  const getOrder = vi.spyOn(OrderMgr, 'getOrder');
  registry.mockService('monei.http', () => ({ statusCode: 503 }));

  const result = runReturn();

  expect(getOrder).toHaveBeenCalledExactlyOnceWith(orderNo, order.orderToken);
  expect(result.template).toBe('monei/confirmRedirect');
  expect(result.viewData).toEqual({ orderID: orderNo, orderToken: order.orderToken, confirmUrl: 'https://storefront.example/Order-Confirm' });
  const template = readFileSync(new URL('../../../cartridges/int_monei_sfra/cartridge/templates/default/monei/confirmRedirect.isml', import.meta.url), 'utf8');
  expect(template).toMatch(/<form\b[^>]*method="post"/);
  expect(template).toMatch(/name="orderToken"/);
  expect(template).toMatch(/\.submit\(\)/);
});

test('an order already failed by reconcile cannot reopen or replace the buyer’s newer basket', () => {
  const { order } = createOrder();
  Transaction.wrap(() => order.setStatus(Order.ORDER_STATUS_FAILED));
  const otherBasket = new Basket({ amount: 4.20 });
  BasketMgr.setCurrentBasket(otherBasket);
  const fail = vi.spyOn(OrderMgr, 'failOrder');

  expect(runReturn().template).toBe('monei/failed');
  expect(fail).not.toHaveBeenCalled();
  expect(BasketMgr.getCurrentBasket()).toBe(otherBasket);
  expect(currentContext().session.privacy.moneiError).toBeUndefined();
});

test('a failed payment without a reopened basket renders the failed page instead of redirecting', () => {
  const { order } = createOrder();
  const otherBasket = new Basket({ amount: 4.20 });
  BasketMgr.setCurrentBasket(otherBasket);
  registry.mockService('monei.http', () => ({ statusCode: 200, text: JSON.stringify(payment('FAILED')) }));

  expect(runReturn().template).toBe('monei/failed');
  expect(order.status.value).toBe(Order.ORDER_STATUS_FAILED);
  expect(BasketMgr.getCurrentBasket()).toBe(otherBasket);
  expect(currentContext().session.privacy.moneiError).toBeUndefined();
});

test('the checkout error reaches the next payment page once and clears for later visits', () => {
  currentContext().session.privacy.moneiError = 'error.payment.failed';

  expect(runRoute(checkoutController, 'Begin').viewData).toMatchObject({ moneiError: 'error.payment.failed' });
  expect(runRoute(checkoutController, 'Begin').viewData).not.toHaveProperty('moneiError');
});

test('the storefront confirmation email uses the order locale even in a different request locale', () => {
  const { order } = createOrder();
  const send = vi.spyOn(COHelpers, 'sendConfirmationEmail');
  let mailLocale;
  send.mockImplementation(() => { mailLocale = currentContext().request.locale; });

  orderPlaced(order);

  expect(send).toHaveBeenCalledExactlyOnceWith(order, 'es_ES');
  expect(mailLocale).toBe('es_ES');
});
