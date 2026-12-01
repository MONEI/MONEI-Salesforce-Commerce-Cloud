import { createRequire } from 'node:module';
import { afterEach, expect, test, vi } from 'vitest';

const load = createRequire(import.meta.url);
const Transaction = load('dw/system/Transaction');
const Basket = load('dw/order/Basket');
const Order = load('dw/order/Order');
const OrderMgr = load('dw/order/OrderMgr');
const Site = load('dw/system/Site');
const ISML = load('dw/template/ISML');
const CSRFProtection = load('dw/web/CSRFProtection');
const { createRequestContext, withRequest } = load('../../dw');
const controller = load('*/cartridge/controllers/MoneiOrders');
const api = load('*/cartridge/scripts/monei/api');

function fixture(method: 'GET' | 'POST', fieldValues = {}) {
  Transaction.wrap(() => Site.current.setCustomPreferenceValue('moneiTestApiKey', 'fixture-test-key'));
  const basket = new Basket({ amount: 10 });
  basket.createPaymentInstrument('MONEI_CARD', basket.totalGrossPrice);
  const order = OrderMgr.createOrder(basket, '00001234');
  order.custom.moneiMode = 'test';
  order.custom.moneiPostAuth = 'approved';
  Transaction.wrap(() => order.getPaymentInstruments('MONEI_CARD').get(0).paymentTransaction.setTransactionID('fixture-payment'));

  const context = createRequestContext();
  const fields: Record<string, { stringValue: string }> = Object.fromEntries(
    Object.entries({ orderNo: '00001234', ...fieldValues }).map(([key, value]) => [key, { stringValue: value }]),
  );
  context.request.httpMethod = method;
  context.request.httpParameterMap = { ...fields, get: (name: string) => fields[name] ?? {} };
  context.session.userName = 'BM operator';
  const response = { setStatus: vi.fn(), redirect: vi.fn() };
  vi.stubGlobal('response', response);
  function invoke(route: string) {
    withRequest(context, () => {
      const name = CSRFProtection.getTokenName();
      fields[name] = context.request.httpParameterMap[name] = { stringValue: CSRFProtection.generateToken() };
      controller[route]();
    });
  }
  return { order, context, response, fields, invoke };
}

const succeeded = { id: 'fixture-payment', amount: 1000, currency: 'EUR', livemode: false, status: 'SUCCEEDED' };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('a forged refund POST calls no MONEI endpoint', () => {
  const { context, response } = fixture('POST', { amount: '5.01', csrf_token: 'forged' });
  const get = vi.spyOn(api, 'getPayment');
  const refund = vi.spyOn(api, 'refundPayment');

  withRequest(context, () => {
    CSRFProtection.generateToken();
    controller.Refund();
  });

  expect(response.setStatus).toHaveBeenCalledExactlyOnceWith(403);
  expect(get).not.toHaveBeenCalled();
  expect(refund).not.toHaveBeenCalled();
});

test('viewing a paid CREATED order shows the payment without placing the order', () => {
  const { order, context } = fixture('GET');
  vi.spyOn(api, 'getPayment').mockReturnValue({ ok: true, body: succeeded });
  const render = vi.spyOn(ISML, 'renderTemplate');

  withRequest(context, () => controller.Detail());

  expect(render).toHaveBeenCalledWith('monei/orders/detail', expect.objectContaining({
    payment: expect.objectContaining({ status: 'SUCCEEDED' }), canRefund: true,
  }));
  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(order.custom.moneiEmailClaimed).toBeUndefined();
});

test('the refund form sends minor units and redirects refreshes to the detail page', () => {
  const { order, response, invoke } = fixture('POST', { amount: '5.01' });
  Transaction.wrap(() => order.setStatus(Order.ORDER_STATUS_NEW));
  vi.spyOn(api, 'getPayment').mockReturnValue({ ok: true, body: succeeded });
  const refund = vi.spyOn(api, 'refundPayment').mockReturnValue({ ok: true, body: {
    ...succeeded, status: 'PARTIALLY_REFUNDED', refundedAmount: 501,
  } });

  invoke('Refund');

  expect(refund).toHaveBeenCalledExactlyOnceWith('fixture-test-key', 'fixture-payment', 501);
  expect(response.redirect).toHaveBeenCalledExactlyOnceWith('/MoneiOrders-Detail?orderNo=00001234');
  expect(order.notes).toContainEqual({ subject: 'MONEI', text: 'MONEI refund by BM operator: 501 EUR minor units, PARTIALLY_REFUNDED' });
});

test.each(['1e3', '0x10', '5.015', ''])('Refund refuses %j without calling MONEI', (amount) => {
  const { context, order, invoke } = fixture('POST', { amount });
  const refund = vi.spyOn(api, 'refundPayment');
  invoke('Refund');
  expect(JSON.parse(context.session.privacy.moneiOrderOperation)).toMatchObject({ ok: false, messageKey: 'operation.refundAmount' });
  expect(refund).not.toHaveBeenCalled();
  expect(order.notes).toEqual([]);
});

test('Detail requires GET and reports an unknown order as 404', () => {
  const { context, response, invoke } = fixture('POST', { orderNo: 'missing' });
  const render = vi.spyOn(ISML, 'renderTemplate');
  invoke('Detail');
  context.request.httpMethod = 'GET';
  invoke('Detail');
  expect(response.setStatus.mock.calls).toEqual([[405], [404]]);
  expect(render).toHaveBeenCalledExactlyOnceWith('monei/orders/search', { error: 'No order was found for that number.' });
});

test('Detail shows an operation notice once and only on its own order', () => {
  const { context, fields, invoke } = fixture('GET');
  const privacy = context.session.privacy;
  const notice = JSON.stringify({ orderNo: 'another-order', ok: true, messageKey: 'operation.capture.ok' });
  privacy.moneiOrderOperation = notice;
  OrderMgr.registerOrder(new Order('another-order'));
  const render = vi.spyOn(ISML, 'renderTemplate');

  invoke('Detail');
  expect(privacy.moneiOrderOperation).toBe(notice);
  expect(render.mock.lastCall?.[1]).not.toHaveProperty('notice');

  fields.orderNo.stringValue = 'another-order';
  invoke('Detail');
  expect(render.mock.lastCall?.[1]).toMatchObject({ notice: 'The payment is captured.', ok: true });
  expect(privacy.moneiOrderOperation).toBeNull();
});

test.each([
  [Order.ORDER_STATUS_NEW, 'AUTHORIZED', true, true, false],
  [Order.ORDER_STATUS_FAILED, 'AUTHORIZED', false, true, false],
  [Order.ORDER_STATUS_OPEN, 'REFUNDED', false, false, false],
])('Detail shows actions for order status %s and payment %s', (orderStatus, status, canCapture, canCancel, canRefund) => {
  const { order, invoke } = fixture('GET');
  Transaction.wrap(() => order.setStatus(orderStatus));
  order.custom.moneiStatus = 'AUTHORIZED';
  vi.spyOn(api, 'getPayment').mockReturnValue({ ok: true, body: { ...succeeded, status, refundedAmount: status === 'REFUNDED' ? 1000 : 0 } });
  const render = vi.spyOn(ISML, 'renderTemplate');
  invoke('Detail');
  expect(render).toHaveBeenCalledExactlyOnceWith('monei/orders/detail', expect.objectContaining({ canCapture, canCancel, canRefund }));
  expect(order.custom.moneiStatus).toBe(status);
});

test('a Detail sync conflict still renders the MONEI payment', () => {
  const { order, invoke } = fixture('GET');
  Transaction.wrap(() => order.setStatus(Order.ORDER_STATUS_NEW));
  vi.spyOn(api, 'getPayment').mockReturnValue({ ok: true, body: succeeded });
  const render = vi.spyOn(ISML, 'renderTemplate');
  Transaction.conflictOnCommit(1);
  invoke('Detail');
  expect(render).toHaveBeenCalledExactlyOnceWith('monei/orders/detail', expect.objectContaining({
    payment: expect.objectContaining({ status: 'SUCCEEDED' }), canRefund: true,
  }));
  expect(order.notes).toEqual([]);
});

test.each([
  ['Capture', 'capturePayment', 'SUCCEEDED'],
  ['Cancel', 'cancelPayment', 'CANCELED'],
])('%s requires POST and sends the corresponding MONEI operation', (route, method, status) => {
  const { order, context, response, invoke } = fixture('GET');
  Transaction.wrap(() => order.setStatus(Order.ORDER_STATUS_NEW));
  const lookup = vi.spyOn(api, 'getPayment').mockReturnValue({ ok: true, body: { ...succeeded, status: 'AUTHORIZED' } });
  const post = vi.spyOn(api, method).mockReturnValue({ ok: true, body: { ...succeeded, status } });

  invoke(route);
  expect(response.setStatus).toHaveBeenCalledExactlyOnceWith(403);
  expect(lookup).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();

  context.request.httpMethod = 'POST';
  invoke(route);
  expect(post).toHaveBeenCalledExactlyOnceWith('fixture-test-key', 'fixture-payment');
  expect(response.redirect).toHaveBeenCalledExactlyOnceWith('/MoneiOrders-Detail?orderNo=00001234');
  expect(JSON.parse(context.session.privacy.moneiOrderOperation)).toMatchObject({ ok: true, messageKey: `operation.${route.toLowerCase()}.ok` });
});
