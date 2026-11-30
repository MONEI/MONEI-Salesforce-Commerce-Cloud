import { createRequire } from 'node:module';
import { afterEach, expect, test, vi } from 'vitest';

const load = createRequire(import.meta.url);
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
  Site.current.setCustomPreferenceValue('moneiTestApiKey', 'fixture-test-key');
  const basket = new Basket({ amount: 10 });
  basket.createPaymentInstrument('MONEI_CARD', basket.totalGrossPrice);
  const order = OrderMgr.createOrder(basket, '00001234');
  order.custom.moneiMode = 'test';
  order.custom.moneiPostAuth = 'approved';
  order.getPaymentInstruments('MONEI_CARD').get(0).paymentTransaction.setTransactionID('fixture-payment');

  const context = createRequestContext();
  const fields: Record<string, { stringValue: string }> = Object.fromEntries(
    Object.entries({ orderNo: '00001234', ...fieldValues }).map(([key, value]) => [key, { stringValue: value }]),
  );
  context.request.httpMethod = method;
  context.request.httpParameterMap = { ...fields, get: (name: string) => fields[name] ?? {} };
  context.session.userName = 'BM operator';
  const response = { setStatus: vi.fn(), redirect: vi.fn() };
  vi.stubGlobal('response', response);
  return { order, context, response, fields };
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
  const { order, context, response, fields } = fixture('POST', { amount: '5.01' });
  order.setStatus(Order.ORDER_STATUS_NEW);
  vi.spyOn(api, 'getPayment').mockReturnValue({ ok: true, body: succeeded });
  const refund = vi.spyOn(api, 'refundPayment').mockReturnValue({ ok: true, body: {
    ...succeeded, status: 'PARTIALLY_REFUNDED', refundedAmount: 501,
  } });

  withRequest(context, () => {
    const name = CSRFProtection.getTokenName();
    const token = { stringValue: CSRFProtection.generateToken() };
    fields[name] = context.request.httpParameterMap[name] = token;
    controller.Refund();
  });

  expect(refund).toHaveBeenCalledExactlyOnceWith('fixture-test-key', 'fixture-payment', 501);
  expect(response.redirect).toHaveBeenCalledExactlyOnceWith('/MoneiOrders-Detail?orderNo=00001234');
  expect(order.notes).toContainEqual({ subject: 'MONEI', text: 'MONEI refund by BM operator: 501 EUR minor units, PARTIALLY_REFUNDED' });
});
