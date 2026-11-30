import { createRequire } from 'node:module';
import { beforeEach, expect, test, vi } from 'vitest';

const load = createRequire(import.meta.url);
const Transaction = load('dw/system/Transaction');
const { runRoute } = load('server');
const CustomerMgr = load('dw/customer/CustomerMgr');
const CustomObjectMgr = load('dw/object/CustomObjectMgr');
const PaymentMgr = load('dw/order/PaymentMgr');
const Site = load('dw/system/Site');
const registry = load('dw/svc/LocalServiceRegistry');
const checkout = load('*/cartridge/controllers/Checkout');
const paymentInstruments = load('*/cartridge/controllers/PaymentInstruments');

beforeEach(() => {
  Transaction.wrap(() => {
    Site.current.setCustomPreferenceValue('moneiTestApiKey', 'fixture-test');
    Site.current.setCustomPreferenceValue('moneiTestAccountId', 'test-account');
    Site.current.setCustomPreferenceValue('moneiLiveApiKey', 'fixture-live');
    Site.current.setCustomPreferenceValue('moneiLiveAccountId', 'live-account');
  });
  PaymentMgr.registerPaymentMethod('MONEI_CARD');
});

function savedCard(mode = 'test', accountId = 'test-account') {
  const buyer = CustomerMgr.createCustomer('buyer');
  const entry = buyer.profile.wallet.createPaymentInstrument('MONEI_CARD');
  Transaction.wrap(() => entry.setCreditCardToken('card-fixture'));
  Transaction.wrap(() => entry.setCreditCardType('visa'));
  Transaction.wrap(() => entry.setCreditCardNumber('************4406'));
  Object.assign(entry.custom, { moneiMode: mode, moneiAccountId: accountId });
  return { buyer, entry, currentCustomer: { raw: buyer } };
}

test('checkout gives a registered buyer the UUID and display fields without exposing the token', () => {
  const { currentCustomer, entry } = savedCard();

  expect(runRoute(checkout, 'Begin', { currentCustomer }).viewData.moneiSavedCards).toEqual([{
    UUID: entry.UUID, creditCardType: 'visa', creditCardNumberLastDigits: '4406',
  }]);
});

test('checkout gives a guest with no profile an empty saved-card list', () => {
  const currentCustomer = { raw: { registered: false, authenticated: false } };

  expect(runRoute(checkout, 'Begin', { currentCustomer }).viewData.moneiSavedCards).toEqual([]);
});

test('wallet deletion calls MONEI using the card’s mode and still removes it locally on HTTP 500', () => {
  const { currentCustomer, buyer, entry } = savedCard('live', 'live-account');
  const row = CustomObjectMgr.createCustomObject('MoneiCustomer', 'buyer_live-account_live');
  Object.assign(row.custom, { moneiCustomerId: 'live-customer' });
  const exchange = vi.fn<(request: { method: string; url: string; headers: { Authorization: string } }) => { statusCode: number }>()
    .mockReturnValue({ statusCode: 500 });
  registry.mockService('monei.http', exchange);

  const response = runRoute(paymentInstruments, 'DeletePayment', { currentCustomer, querystring: { UUID: entry.UUID } });

  expect(exchange).toHaveBeenCalledTimes(1);
  const [{ method, url, headers }] = exchange.mock.calls[0];
  expect(method).toBe('DELETE');
  expect(url).toBe('/customers/live-customer/payment-methods/card-fixture');
  expect(headers.Authorization).toBe('fixture-live');
  expect(response.body).toEqual({ UUID: entry.UUID });
  expect(buyer.profile.wallet.getPaymentInstruments().toArray()).toHaveLength(0);
});

test('a remembered buyer who is not signed in cannot revoke a saved card at MONEI', () => {
  const { buyer, currentCustomer, entry } = savedCard();
  buyer.authenticated = false;
  const row = CustomObjectMgr.createCustomObject('MoneiCustomer', 'buyer_test-account_test');
  row.custom.moneiCustomerId = 'monei-customer';
  const exchange = vi.fn();
  registry.mockService('monei.http', exchange);

  runRoute(paymentInstruments, 'DeletePayment', { currentCustomer, querystring: { UUID: entry.UUID } });

  expect(exchange).not.toHaveBeenCalled();
});
test('MONEI-only checkout blocks direct POSTs to the native raw-card save route', () => {
  PaymentMgr.registerPaymentMethod('CREDIT_CARD', { active: false });
  const buyer = CustomerMgr.createCustomer('buyer');

  const response = runRoute(paymentInstruments, 'SavePayment', {
    method: 'POST', currentCustomer: { raw: buyer }, form: { dwfrm_creditCard_cardNumber: '4444444444444406' },
  });

  expect(response.statusCode).toBe(404);
  expect(response.body).toEqual({ error: true });
  expect(buyer.profile.wallet.getPaymentInstruments().toArray()).toHaveLength(0);
});

test('MONEI-only checkout blocks the native add-card form', () => {
  PaymentMgr.registerPaymentMethod('CREDIT_CARD', { active: false });

  const response = runRoute(paymentInstruments, 'AddPayment');

  expect(response.statusCode).toBe(404);
  expect(response.template).toBeUndefined();
});

test('stores with an active native credit-card processor can still submit its form', () => {
  PaymentMgr.registerPaymentMethod('CREDIT_CARD');

  const response = runRoute(paymentInstruments, 'SavePayment', { method: 'POST' });

  expect(response.statusCode).toBe(200);
  expect(response.body).toEqual({ success: true });
});
