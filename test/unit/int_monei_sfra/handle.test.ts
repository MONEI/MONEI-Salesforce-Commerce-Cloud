import { createRequire } from 'node:module';
import { beforeEach, expect, test, vi } from 'vitest';

const load = createRequire(import.meta.url);
const Transaction = load('dw/system/Transaction');
const Basket = load('dw/order/Basket');
const BasketMgr = load('dw/order/BasketMgr');
const CustomerMgr = load('dw/customer/CustomerMgr');
const Site = load('dw/system/Site');
const HookMgr = load('dw/system/HookMgr');
const PaymentMgr = load('dw/order/PaymentMgr');
const { runRoute } = load('server');
const controller = load('*/cartridge/controllers/CheckoutServices');
const registry = load('dw/svc/LocalServiceRegistry');
const processor = load('*/cartridge/scripts/hooks/payment/processor/monei');
const formProcessor = load('*/cartridge/scripts/hooks/payment/processor/monei_form_processor');
const { Handle, Authorize } = processor;

beforeEach(() => {
  Transaction.wrap(() => {
    Site.current.setCustomPreferenceValue('moneiTestApiKey', 'fixture');
    Site.current.setCustomPreferenceValue('moneiTestAccountId', 'acct-test');
  });
  HookMgr.registerHook('app.payment.processor.monei', processor);
  HookMgr.registerHook('app.payment.form.processor.monei', formProcessor);
  PaymentMgr.registerPaymentProcessor('MONEI');
  PaymentMgr.registerPaymentMethod('MONEI_CARD', { processorId: 'MONEI' });
});

function submit(form: Record<string, string>) {
  const paymentMethod = { value: 'MONEI_CARD', htmlName: 'dwfrm_billing_paymentMethod' };
  return runRoute(controller, 'SubmitPayment', { paymentForm: { paymentMethod }, form });
}

function cardBuyer() {
  const customer = CustomerMgr.createCustomer('customer-fixture');
  const basket = new Basket({ amount: 12.35, customer });
  BasketMgr.setCurrentBasket(basket);
  return { customer, basket };
}

function walletEntry(customer, { method = 'MONEI_CARD', mode = 'test', accountId = 'acct-test', token = true } = {}) {
  const entry = customer.profile.wallet.createPaymentInstrument(method);
  if (token) Transaction.wrap(() => entry.setCreditCardToken('wallet-fixture'));
  Object.assign(entry.custom, { moneiMode: mode, moneiAccountId: accountId, moneiCustomerId: 'card-owner' });
  return entry;
}

test('the storefront hooks replace the previous method and keep a current-account saved card chosen by UUID', () => {
  const { customer, basket } = cardBuyer();
  const entry = walletEntry(customer);
  basket.createPaymentInstrument('MONEI_PAYPAL', basket.totalGrossPrice);
  const exchange = vi.fn();
  registry.mockService('monei.http', exchange);

  const response = submit({ moneiMethod: 'MONEI_CARD', moneiSavedCardUUID: entry.UUID, amount: '1', paymentToken: 'form-fixture' });
  expect(response.body).toEqual({ error: false });
  expect(response.viewData.paymentMethod).toEqual({ value: 'MONEI_CARD', htmlName: 'dwfrm_billing_paymentMethod' });

  const instruments = basket.getPaymentInstruments().toArray();
  expect(instruments).toHaveLength(1);
  expect(instruments[0].paymentMethod).toBe('MONEI_CARD');
  expect(instruments[0].paymentTransaction.amount.value).toBe(12.35);
  expect(instruments[0].custom).toEqual({ moneiSavedCardUUID: entry.UUID });
  expect(exchange).not.toHaveBeenCalled();
});

test('a saved-card UUID from another account cannot be selected', () => {
  const { customer, basket } = cardBuyer();
  const entry = walletEntry(customer, { accountId: 'other-account' });

  expect(Handle(basket, { moneiSavedCardUUID: entry.UUID }, 'MONEI_CARD')).toEqual({ error: false });
  expect(basket.getPaymentInstruments('MONEI_CARD').get(0).custom).not.toHaveProperty('moneiSavedCardUUID');
});

test.each([['on', true], ['true', true], ['false', undefined]])('the save-card form value %s is normalized', (value, optIn) => {
  const { basket } = cardBuyer();

  expect(submit({ moneiMethod: 'MONEI_CARD', moneiSaveCard: value }).body).toEqual({ error: false });
  expect(basket.getPaymentInstruments('MONEI_CARD').get(0).custom.moneiSaveCard).toBe(optIn);
});

test('the form refuses a MONEI method different from SFRA’s selected method', () => {
  const { basket } = cardBuyer();
  expect(submit({ moneiMethod: 'MONEI_BIZUM' }).body).toEqual({ error: true, serverErrors: ['error.payment.not.valid'] });
  expect(basket.getPaymentInstruments().toArray()).toEqual([]);
});

test('Handle ignores an opt-in value that bypasses boolean form normalization', () => {
  const { basket } = cardBuyer();
  Handle(basket, { moneiSaveCard: 'true' }, 'MONEI_CARD');
  expect(basket.getPaymentInstruments('MONEI_CARD').get(0).custom).not.toHaveProperty('moneiSaveCard');
});

test('Authorize reports a missing order without making a payment request', () => {
  const exchange = vi.fn();
  registry.mockService('monei.http', exchange);
  expect(Authorize('missing-order')).toEqual({ error: true });
  expect(exchange).not.toHaveBeenCalled();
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
