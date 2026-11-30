import { createRequire } from 'node:module';
import { afterEach, expect, test, vi } from 'vitest';

const loadCartridgeModule = createRequire(import.meta.url);
const Transaction = loadCartridgeModule('dw/system/Transaction');
const registry = loadCartridgeModule('dw/svc/LocalServiceRegistry');
const Site = loadCartridgeModule('dw/system/Site');
const api = loadCartridgeModule('*/cartridge/scripts/monei/api');
const config = loadCartridgeModule('*/cartridge/scripts/monei/config');
const baseUrl = 'https://api.monei.com/v1/';

afterEach(() => {
  vi.restoreAllMocks();
});

test('a test-mode request cannot replace the live Authorization key for subsequent requests', () => {
  const exchange = vi.fn(() => ({ statusCode: 200, text: '{"id":"payment-id"}' }));
  registry.mockService('monei.http', exchange, baseUrl);
  const site = Site.current;
  Transaction.wrap(() => {
    site.setCustomPreferenceValue('moneiMode', { value: 'live' });
    site.setCustomPreferenceValue('moneiLiveApiKey', 'pk_live_fixture');
    site.setCustomPreferenceValue('moneiTestApiKey', 'pk_test_fixture');
  });

  api.getPayment(config.credentials(config.mode()).apiKey, 'live-payment');
  api.getPayment(config.credentials('test').apiKey, 'test-payment');
  api.getPayment(config.credentials(config.mode()).apiKey, 'next-live-payment');

  expect(exchange).toHaveBeenNthCalledWith(1, expect.objectContaining({
    url: 'https://api.monei.com/v1/payments/live-payment',
    headers: expect.objectContaining({ Authorization: 'pk_live_fixture' }),
  }));
  expect(exchange).toHaveBeenNthCalledWith(2, expect.objectContaining({
    url: 'https://api.monei.com/v1/payments/test-payment',
    headers: expect.objectContaining({ Authorization: 'pk_test_fixture' }),
  }));
  expect(exchange).toHaveBeenNthCalledWith(3, expect.objectContaining({
    url: 'https://api.monei.com/v1/payments/next-live-payment',
    headers: expect.objectContaining({ Authorization: 'pk_live_fixture' }),
  }));
});

test('MONEI receives the cartridge version and dotted compatibility mode in the User-Agent', () => {
  const exchange = vi.fn(() => ({ statusCode: 200, text: '{}' }));
  registry.mockService('monei.http', exchange, baseUrl);

  api.allowedPaymentMethods('pk_test_fixture');

  expect(exchange).toHaveBeenCalledWith(expect.objectContaining({
    headers: expect.objectContaining({ 'User-Agent': 'MONEI/Salesforce/2.0.0-beta.1 (compat 22.7)' }),
  }));
});

test('a duplicate-order refusal preserves the MONEI message used by order operations', () => {
  registry.mockService('monei.http', () => ({
    statusCode: 400,
    errorText: JSON.stringify({
      status: 'BadRequestError', statusCode: 400, message: 'The order "X" has already been paid',
    }),
  }), baseUrl);

  expect(api.createPayment('pk_test_fixture', { orderId: 'X' })).toEqual({
    ok: false, status: 400, message: 'The order "X" has already been paid',
  });
});

test.each([
  ['request-123', 'request-123'],
  ['contains a space', '-'],
])('service communication retains only a safe request ID (%s)', (requestId, expectedId) => {
  const exchange = vi.fn(() => ({
    statusCode: 200,
    text: JSON.stringify({
      requestId,
      paymentToken: 'fixture-token',
      customer: { email: 'buyer@example.invalid' },
      echoedKey: 'pk_test_x',
    }),
  }));
  registry.mockService('monei.http', exchange, baseUrl);
  const createService = vi.spyOn(registry, 'createService');

  expect(api.getPayment('pk_test_x', 'payment-id').ok).toBe(true);

  const [, callbacks] = createService.mock.calls[0];
  expect(callbacks.getRequestLogMessage({ Authorization: 'pk_test_x' })).toBe('GET /payments/{id} - -');
  const responseLog = `GET /payments/{id} 200 ${expectedId}`;
  expect(callbacks.getResponseLogMessage(exchange.mock.results[0].value)).toBe(responseLog);
  expect(callbacks.filterLogMessage(responseLog)).toBe(responseLog);
  expect(callbacks.filterLogMessage(exchange.mock.results[0].value.text)).toBe('GET /payments/{id} - -');
});

test('deleting a saved card handles a 204 and keeps the token out of communication URLs', () => {
  const exchange = vi.fn(() => ({ statusCode: 204, text: '' }));
  registry.mockService('monei.http', exchange, baseUrl);
  const createService = vi.spyOn(registry, 'createService');

  expect(api.deletePaymentMethod('pk_test_fixture', 'customer-id', 'fixture/token')).toEqual({ ok: true, body: null });

  const url = 'https://api.monei.com/v1/customers/customer-id/payment-methods/fixture%2Ftoken';
  expect(exchange).toHaveBeenCalledWith(expect.objectContaining({ url, method: 'DELETE' }));
  const [, callbacks] = createService.mock.calls[0];
  expect(callbacks.filterLogMessage(url)).toBe('DELETE /customers/{id}/payment-methods/{tokenId} - -');
});

test('a transport exception returns status 0 so checkout can keep the order pending', () => {
  registry.mockService('monei.http', () => { throw new Error('socket timed out'); }, baseUrl);

  expect(api.createPayment('pk_test_fixture', { orderId: 'X' })).toEqual({ ok: false, status: 0 });
});

test('a non-HTTP service error is normalized to a retryable status', () => {
  registry.mockService('monei.http', () => ({ statusCode: 700 }), baseUrl);
  expect(api.getPayment('pk_test_fixture', 'fixture-payment')).toEqual({ ok: false, status: 0 });
});
