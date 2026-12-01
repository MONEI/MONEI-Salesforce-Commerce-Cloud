import { createRequire } from 'node:module';
import { expect, test, vi } from 'vitest';

const loadCartridgeModule = createRequire(import.meta.url);
const Transaction = loadCartridgeModule('dw/system/Transaction');
const Order = loadCartridgeModule('dw/order/Order');
const Site = loadCartridgeModule('dw/system/Site');
const CustomerMgr = loadCartridgeModule('dw/customer/CustomerMgr');
const { build } = loadCartridgeModule('*/cartridge/scripts/monei/payload');

function orderWithMethod(method = 'MONEI_CARD', orderNo = '00001234', fields = {}) {
  const order = new Order(orderNo, { amount: 19.99, ...fields });
  const instrument = order.createPaymentInstrument(method, order.totalGrossPrice);
  return { order, instrument };
}

test('rounds EUR 19.99 to 1999 cents without losing a cent to floating point truncation', () => {
  const { order } = orderWithMethod();

  expect(build(order, {})).toMatchObject({ amount: 1999, currency: 'EUR' });
});

test('rejects JPY before treating a zero-decimal currency as cents', () => {
  const { order } = orderWithMethod('MONEI_CARD', '00001234', { currencyCode: 'JPY' });

  expect(() => build(order, {})).toThrow(expect.objectContaining({
    name: 'UnsendablePayment', message: 'Currency must have two decimal places',
  }));
});

test('rejects a zero-amount checkout before sending it to MONEI', () => {
  const { order } = orderWithMethod('MONEI_CARD', '00001234', { amount: 0 });

  expect(() => build(order, {})).toThrow(expect.objectContaining({
    name: 'UnsendablePayment', message: 'Amount must be a positive minor-unit integer',
  }));
});

test('uses the site prefix so equal order numbers on shared accounts can be distinguished', () => {
  Transaction.wrap(() => Site.current.setCustomPreferenceValue('moneiOrderIdPrefix', 'stg_'));
  const { order } = orderWithMethod();

  expect(build(order, {}).orderId).toBe('stg_00001234');
});

test('rejects an order number containing a space before sending an invalid MONEI orderId', () => {
  const { order } = orderWithMethod('MONEI_CARD', '0000 1234');

  expect(() => build(order, {})).toThrow(expect.objectContaining({
    name: 'UnsendablePayment', message: 'Invalid orderId',
  }));
});

test('rejects a combined orderId longer than MONEI supports', () => {
  Transaction.wrap(() => Site.current.setCustomPreferenceValue('moneiOrderIdPrefix', 'stg_'));
  const { order } = orderWithMethod('MONEI_CARD', '1'.repeat(37));

  expect(() => build(order, {})).toThrow(expect.objectContaining({
    name: 'UnsendablePayment', message: 'Invalid orderId',
  }));
});

test('the wallet allows both Apple Pay and Google Pay on the hosted page', () => {
  const { order } = orderWithMethod('MONEI_WALLET');

  expect(build(order, {}).allowedPaymentMethods).toEqual(['applePay', 'googlePay']);
});

test('card payments honor AUTH when the site requests a hold', () => {
  Transaction.wrap(() => Site.current.setCustomPreferenceValue('moneiTransactionType', { value: 'AUTH' }));
  const { order } = orderWithMethod();

  expect(build(order, {})).toMatchObject({ allowedPaymentMethods: ['card'], transactionType: 'AUTH' });
});

test('Bizum sends its own method and a SALE even on an AUTH site', () => {
  Transaction.wrap(() => Site.current.setCustomPreferenceValue('moneiTransactionType', { value: 'AUTH' }));
  const { order } = orderWithMethod('MONEI_BIZUM');

  expect(build(order, {})).toMatchObject({ allowedPaymentMethods: ['bizum'], transactionType: 'SALE' });
});

test.each([
  ['MONEI_MBWAY', 'mbway'],
  ['MONEI_MULTIBANCO', 'multibanco'],
])('%s sends the matching method and a SALE without cutting its default lifetime short', (method, apiMethod) => {
  Transaction.wrap(() => Site.current.setCustomPreferenceValue('moneiTransactionType', { value: 'AUTH' }));
  const { order } = orderWithMethod(method);

  const payload = build(order, {});

  expect(payload).toMatchObject({ allowedPaymentMethods: [apiMethod], transactionType: 'SALE' });
  expect(payload).not.toHaveProperty('expireAt');
});

test('hosted card payments expire one hour from creation in Unix seconds', () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1796119200000);
  try {
    const { order } = orderWithMethod();

    expect(build(order, {}).expireAt).toBe(1796122800);
  } finally {
    clock.mockRestore();
  }
});

test('provides order credentials in callback metadata and keeps the token out of every URL', () => {
  const { order } = orderWithMethod('MONEI_CARD', '00001234', { orderToken: 'test-order-token' });

  expect(build(order, {})).toMatchObject({
    description: 'RefArch - #00001234',
    completeUrl: 'https://storefront.example/Monei-Return?orderID=00001234',
    failUrl: 'https://storefront.example/Monei-Return?orderID=00001234',
    cancelUrl: 'https://storefront.example/Monei-Return?orderID=00001234',
    callbackUrl: 'https://storefront.example/Monei-Notify',
    metadata: { sfccOrderNo: '00001234', sfccOrderToken: 'test-order-token' },
  });
});

test('maps distinct order addresses and sends the request language without its region', () => {
  const { order } = orderWithMethod('MONEI_CARD', '00001234', {
    customerEmail: 'buyer@example.invalid',
    billingAddress: {
      firstName: 'Billing', lastName: 'Fixture', phone: '+12025550100', companyName: 'Fixture Company',
      countryCode: { value: 'ES' }, city: 'Madrid', address1: 'Billing Street', address2: '', postalCode: '28001',
    },
    defaultShipment: { shippingAddress: {
      firstName: 'Shipping', lastName: 'Fixture', phone: null,
      countryCode: { value: 'PT' }, city: 'Lisbon', address1: 'Shipping Street', address2: 'Unit 2', stateCode: 'Lisbon',
    } },
  });

  const payload = build(order, { locale: 'pt_PT', httpRemoteAddress: '192.0.2.1', httpUserAgent: 'fixture-browser' });

  expect(payload.customer).toEqual({ name: 'Billing Fixture', email: 'buyer@example.invalid', phone: '+12025550100' });
  expect(payload.billingDetails).toEqual({
    name: 'Billing Fixture', email: 'buyer@example.invalid', phone: '+12025550100', company: 'Fixture Company',
    address: { country: 'ES', city: 'Madrid', line1: 'Billing Street', zip: '28001' },
  });
  expect(payload.shippingDetails).toEqual({
    name: 'Shipping Fixture', email: 'buyer@example.invalid',
    address: { country: 'PT', city: 'Lisbon', line1: 'Shipping Street', line2: 'Unit 2', state: 'Lisbon' },
  });
  expect(payload.sessionDetails).toEqual({ ip: '192.0.2.1', userAgent: 'fixture-browser', lang: 'pt' });
});

test('omits empty address and session objects instead of sending default locale or blank values', () => {
  const { order } = orderWithMethod('MONEI_CARD', '00001234', {
    customerEmail: '', billingAddress: { address1: ' ' }, defaultShipment: { shippingAddress: null },
  });

  const payload = build(order, { locale: 'default', httpRemoteAddress: null, httpUserAgent: '' });

  for (const field of ['customer', 'billingDetails', 'shippingDetails', 'sessionDetails']) {
    expect(payload).not.toHaveProperty(field);
  }
});

function orderWithSavedCard() {
  Transaction.wrap(() => {
    Site.current.setCustomPreferenceValue('moneiTestApiKey', 'fixture-key');
    Site.current.setCustomPreferenceValue('moneiTestAccountId', 'store-account');
  });
  const customer = CustomerMgr.createCustomer('100');
  const entry = customer.profile.wallet.createPaymentInstrument('MONEI_CARD');
  Transaction.wrap(() => entry.setCreditCardToken('saved-card-fixture'));
  entry.custom.moneiMode = 'test';
  entry.custom.moneiAccountId = 'store-account';
  entry.custom.moneiCustomerId = 'card-owner';
  const { order, instrument } = orderWithMethod('MONEI_CARD', '00001234', { customer });
  instrument.custom.moneiSavedCardUUID = entry.UUID;
  instrument.custom.moneiSaveCard = true;
  return order;
}

test('a saved card uses its wallet token without generating a second one', () => {
  const order = orderWithSavedCard();
  // SFCC reads an unset custom attribute as null; the first Authorize builds before it stores the mode.
  Transaction.wrap(() => { order.custom.moneiMode = null; });
  const payload = build(order, {});

  expect(payload.paymentToken).toBe('saved-card-fixture');
  expect(payload).not.toHaveProperty('generatePaymentToken');
});

test('a logged-in buyer can request a token when using a new card', () => {
  const customer = CustomerMgr.createCustomer('100');
  const { order, instrument } = orderWithMethod('MONEI_CARD', '00001234', { customer });
  instrument.custom.moneiSaveCard = true;

  expect(build(order, {}).generatePaymentToken).toBe(true);
});

test('a recognized customer still needs to log in before checkout can request a token', () => {
  const customer = CustomerMgr.createCustomer('100');
  customer.authenticated = false;
  const { order, instrument } = orderWithMethod('MONEI_CARD', '00001234', { customer });
  instrument.custom.moneiSaveCard = true;

  expect(build(order, {})).not.toHaveProperty('generatePaymentToken');
});
