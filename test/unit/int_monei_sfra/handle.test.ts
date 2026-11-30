import { createRequire } from 'node:module';
import { beforeEach, expect, test, vi } from 'vitest';

const load = createRequire(import.meta.url);
const Basket = load('dw/order/Basket');
const BasketMgr = load('dw/order/BasketMgr');
const CustomerMgr = load('dw/customer/CustomerMgr');
const Site = load('dw/system/Site');
const registry = load('dw/svc/LocalServiceRegistry');
const { Handle } = load('*/cartridge/scripts/hooks/payment/processor/monei');
const { processForm, savePaymentInformation } = load('*/cartridge/scripts/hooks/payment/processor/monei_form_processor');

beforeEach(() => {
  Site.current.setCustomPreferenceValue('moneiTestApiKey', 'fixture');
  Site.current.setCustomPreferenceValue('moneiTestAccountId', 'acct-test');
});

function cardBuyer() {
  const customer = CustomerMgr.createCustomer('customer-fixture');
  const basket = new Basket({ amount: 12.35, customer });
  BasketMgr.setCurrentBasket(basket);
  return { customer, basket };
}

function walletEntry(customer, { method = 'MONEI_CARD', mode = 'test', accountId = 'acct-test', token = true } = {}) {
  const entry = customer.profile.wallet.createPaymentInstrument(method);
  if (token) entry.setCreditCardToken('wallet-fixture');
  Object.assign(entry.custom, { moneiMode: mode, moneiAccountId: accountId });
  return entry;
}

test('the storefront hooks replace the previous method and keep a current-account saved card chosen by UUID', () => {
  const { customer, basket } = cardBuyer();
  const entry = walletEntry(customer);
  basket.createPaymentInstrument('MONEI_PAYPAL', basket.totalGrossPrice);
  const request = { form: { moneiMethod: 'MONEI_CARD', moneiSavedCardUUID: entry.UUID, amount: '1', paymentToken: 'form-fixture' } };
  const { viewData } = processForm(request, {}, {});
  const exchange = vi.fn();
  registry.mockService('monei.http', exchange);

  expect(Handle(basket, viewData.paymentInformation, 'MONEI_CARD')).toEqual({ error: false });
  savePaymentInformation(request, basket, viewData);

  const instruments = basket.getPaymentInstruments().toArray();
  expect(instruments).toHaveLength(1);
  expect(instruments[0].paymentMethod).toBe('MONEI_CARD');
  expect(instruments[0].paymentTransaction.amount.value).toBe(12.35);
  expect(instruments[0].custom).toEqual({ moneiSavedCardUUID: entry.UUID });
  expect(exchange).not.toHaveBeenCalled();
});

test.each([
  ['an SFRA credit card', { method: 'CREDIT_CARD' }],
  ['another mode', { mode: 'live' }],
  ['another account', { accountId: 'other-account' }],
  ['an entry without a token', { token: false }],
])('a saved-card UUID cannot be selected from %s', (_reason, entryData) => {
  const { customer, basket } = cardBuyer();
  const entry = walletEntry(customer, entryData);

  expect(Handle(basket, { moneiSavedCardUUID: entry.UUID }, 'MONEI_CARD')).toEqual({ error: false });
  expect(basket.getPaymentInstruments('MONEI_CARD').get(0).custom).not.toHaveProperty('moneiSavedCardUUID');
});

test('the save-card checkbox is carried from the form for a registered card buyer', () => {
  const { basket } = cardBuyer();
  const { viewData } = processForm({ form: { moneiMethod: 'MONEI_CARD', moneiSaveCard: 'on' } }, {}, {});

  expect(Handle(basket, viewData.paymentInformation, 'MONEI_CARD')).toEqual({ error: false });
  expect(basket.getPaymentInstruments('MONEI_CARD').get(0).custom.moneiSaveCard).toBe(true);
});

test('Bizum ignores card-saving inputs even for a registered buyer with an eligible card', () => {
  const { customer, basket } = cardBuyer();
  const entry = walletEntry(customer);

  expect(Handle(basket, { moneiSaveCard: true, moneiSavedCardUUID: entry.UUID }, 'MONEI_BIZUM')).toEqual({ error: false });
  expect(basket.getPaymentInstruments('MONEI_BIZUM').get(0).custom).toEqual({});
});

test('guest card buyers cannot request a wallet payment or save a card', () => {
  const basket = new Basket({ amount: 12.35 });

  expect(Handle(basket, { moneiSaveCard: true, moneiSavedCardUUID: 'wallet-fixture' }, 'MONEI_CARD')).toEqual({ error: false });
  expect(basket.getPaymentInstruments('MONEI_CARD').get(0).custom).toEqual({});
});

test('a posted method cannot override SFRA’s selected payment method', () => {
  const { basket } = cardBuyer();

  expect(Handle(basket, { moneiMethod: 'MONEI_CARD' }, 'MONEI_BIZUM')).toMatchObject({ error: true });
  expect(basket.getPaymentInstruments().toArray()).toEqual([]);
});

test('a zero-total basket cannot create a MONEI payment instrument', () => {
  const basket = new Basket({ amount: 0 });

  expect(Handle(basket, {}, 'MONEI_CARD')).toMatchObject({ error: true });
  expect(basket.getPaymentInstruments().toArray()).toEqual([]);
});
