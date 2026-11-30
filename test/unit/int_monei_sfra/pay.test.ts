import { createRequire } from 'node:module';
import { beforeEach, expect, test, vi } from 'vitest';

const load = createRequire(import.meta.url);
const Transaction = load('dw/system/Transaction');
const { runRoute } = load('server');
const { currentContext } = load('../../dw/state');
const controller = load('*/cartridge/controllers/Monei');
const { authorize } = load('*/cartridge/scripts/monei/checkout');
const { remember } = load('*/cartridge/scripts/moneiOrders');
const Basket = load('dw/order/Basket');
const OrderMgr = load('dw/order/OrderMgr');
const Site = load('dw/system/Site');
const registry = load('dw/svc/LocalServiceRegistry');

const orderID = '00001234';
const returnUrl = 'https://storefront.example/Monei-Return?orderID=00001234';
const hostedUrl = 'https://pay.example/payment';

beforeEach(() => {
  Transaction.wrap(() => {
    Site.current.setCustomPreferenceValue('moneiTestApiKey', 'fixture');
    Site.current.setCustomPreferenceValue('moneiOnsiteMethods', ['MONEI_CARD', 'MONEI_PAYPAL']);
  });
});

function createOrder({ method = 'MONEI_CARD', id = 'abc', inSession = true } = {}) {
  const basket = new Basket({ amount: 12.35 });
  const instrument = basket.createPaymentInstrument(method, basket.totalGrossPrice);
  if (id) Transaction.wrap(() => instrument.paymentTransaction.setTransactionID(id));
  const order = OrderMgr.createOrder(basket, orderID);
  order.custom.moneiMode = 'test';
  order.custom.moneiTransactionType = 'SALE';
  if (inSession) remember(order);
  return order;
}

function paymentResponse(nextAction?: { type: string; redirectUrl: string }) {
  return { statusCode: 200, text: JSON.stringify({ id: 'abc', livemode: false, amount: 1235, currency: 'EUR', nextAction }) };
}

function getPay() {
  return runRoute(controller, 'Pay', { method: 'GET', querystring: { orderID } });
}

test('Pay rejects methods other than GET and POST with a renderable response', () => {
  expect(runRoute(controller, 'Pay', { method: 'DELETE' })).toMatchObject({ statusCode: 405, body: {} });
});
test('posting a different order token with a remembered order does not open a payment', () => {
  createOrder();
  const exchange = vi.fn();
  registry.mockService('monei.http', exchange);

  const result = runRoute(controller, 'Pay', { method: 'POST', form: { orderID, orderToken: 'another-token' } });

  expect(result.statusCode).toBe(404);
  expect(exchange).not.toHaveBeenCalled();
});

test('a payment link opened without the buyer’s session does not open a payment', () => {
  createOrder({ inSession: false });
  const exchange = vi.fn();
  registry.mockService('monei.http', exchange);

  expect(getPay().statusCode).toBe(404);
  expect(exchange).not.toHaveBeenCalled();
});

test('posting an onsite card order opens the card form instead of the hosted page', () => {
  const order = createOrder();
  currentContext().request.locale = 'es_ES';
  registry.mockService('monei.http', () => paymentResponse({ type: 'CONFIRM', redirectUrl: hostedUrl }));

  const result = runRoute(controller, 'Pay', { method: 'POST', form: { orderID, orderToken: order.orderToken } });

  expect(result.template).toBe('monei/pay');
  expect(result.viewData).toEqual({ paymentId: 'abc', method: 'MONEI_CARD', language: 'es', transactionType: 'SALE', returnUrl });
});

test('a hosted card order follows the hosted link instead of mounting CardInput', () => {
  createOrder();
  Transaction.wrap(() => Site.current.setCustomPreferenceValue('moneiOnsiteMethods', []));
  registry.mockService('monei.http', () => paymentResponse({ type: 'CONFIRM', redirectUrl: hostedUrl }));

  expect(getPay()).toMatchObject({ statusCode: 302, redirectUrl: hostedUrl });
});

test('reopening the pay page mid-challenge resumes 3DS instead of starting a second confirm', () => {
  createOrder();
  const challengeUrl = 'https://pay.example/challenge';
  registry.mockService('monei.http', () => paymentResponse({ type: 'CHALLENGE', redirectUrl: challengeUrl }));

  expect(getPay()).toMatchObject({ statusCode: 302, redirectUrl: challengeUrl });
});

test('a saved card charged at create proceeds to Return without a second card entry', () => {
  createOrder();
  registry.mockService('monei.http', () => paymentResponse());

  expect(getPay()).toMatchObject({ statusCode: 302, redirectUrl: returnUrl });
});

test('an unbound order remains pending while its create result is unknown', () => {
  createOrder({ id: '' });
  const exchange = vi.fn();
  registry.mockService('monei.http', exchange);

  expect(getPay()).toMatchObject({ template: 'monei/pending', viewData: { orderNo: orderID } });
  expect(exchange).not.toHaveBeenCalled();
});

test('a PayPal authorization keeps its authorize intent after the merchant switches to SALE', () => {
  const order = createOrder({ method: 'MONEI_PAYPAL', id: '' });
  delete order.custom.moneiTransactionType;
  Transaction.wrap(() => Site.current.setCustomPreferenceValue('moneiTransactionType', 'AUTH'));
  registry.mockService('monei.http', () => ({ statusCode: 200, text: '{"id":"abc","status":"PENDING"}' }));
  const result = authorize(order, order.getPaymentInstruments('MONEI_PAYPAL').toArray()[0], currentContext().request);
  expect(result).toEqual({ error: false });
  Transaction.wrap(() => Site.current.setCustomPreferenceValue('moneiTransactionType', 'SALE'));
  registry.mockService('monei.http', () => paymentResponse({ type: 'CONFIRM', redirectUrl: hostedUrl }));

  expect(getPay()).toMatchObject({ template: 'monei/pay', viewData: { transactionType: 'AUTH' } });
});
