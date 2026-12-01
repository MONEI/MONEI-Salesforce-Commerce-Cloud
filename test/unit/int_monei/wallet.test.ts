import { createRequire } from 'node:module';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const load = createRequire(import.meta.url);
const CustomerMgr = load('dw/customer/CustomerMgr');
const Basket = load('dw/order/Basket');
const Order = load('dw/order/Order');
const OrderMgr = load('dw/order/OrderMgr');
const Logger = load('dw/system/Logger');
const Site = load('dw/system/Site');
const Transaction = load('dw/system/Transaction');
const { sync } = load('*/cartridge/scripts/monei/sync');
const { listForCheckout, saveFromPayment } = load('*/cartridge/scripts/monei/wallet');

const payment = {
  id: 'payment-id',
  orderId: 'stg_00001234',
  status: 'SUCCEEDED',
  amount: 1235,
  currency: 'EUR',
  accountId: 'payment-account',
  customerId: 'card-owner',
  livemode: false,
  paymentToken: 'card-fixture',
  paymentMethod: { card: { brand: 'visa', last4: '4406', expiration: 2048544000 } },
};

beforeEach(() => {
  Transaction.wrap(() => {
    Site.current.setCustomPreferenceValue('moneiTestApiKey', 'fixture-test');
    Site.current.setCustomPreferenceValue('moneiTestAccountId', 'payment-account');
    Site.current.setCustomPreferenceValue('moneiMode', 'test');
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function createOrder(buyer?: ReturnType<typeof CustomerMgr.createCustomer>, save = true, orderNo = '00001234') {
  const basket = new Basket({ amount: 12.35, customer: buyer });
  const instrument = basket.createPaymentInstrument('MONEI_CARD', basket.totalGrossPrice);
  if (save) instrument.custom.moneiSaveCard = true;
  const order = OrderMgr.createOrder(basket, orderNo);
  Object.assign(order.custom, { moneiOrderId: `stg_${orderNo}`, moneiMode: 'test', moneiPostAuth: 'approved' });
  return order;
}

test('placing a tokenized order writes the masked card with the UTC expiry and its MONEI owner', () => {
  const buyer = CustomerMgr.createCustomer('buyer');
  const order = createOrder(buyer);
  buyer.authenticated = false;
  Transaction.wrap(() => {
    Site.current.setCustomPreferenceValue('moneiTestAccountId', 'replacement-account');
    Site.current.setCustomPreferenceValue('moneiMode', 'live');
  });
  vi.stubEnv('TZ', 'America/Los_Angeles');

  sync(order, { payment });

  const entries = buyer.profile.wallet.getPaymentInstruments().toArray();
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({
    paymentMethod: 'MONEI_CARD',
    creditCardType: 'visa',
    creditCardNumberLastDigits: '4406',
    creditCardExpirationMonth: 12,
    creditCardExpirationYear: 2034,
    custom: { moneiMode: 'test', moneiAccountId: 'payment-account', moneiCustomerId: 'card-owner' },
  });
  expect(entries[0].creditCardToken).toBe('card-fixture');
});

test('a later payment that returns an existing token keeps a single entry for that token', () => {
  const buyer = CustomerMgr.createCustomer('buyer');
  const order = createOrder(buyer);
  sync(order, { payment });

  const secondOrder = createOrder(buyer, true, '00001235');
  sync(secondOrder, { payment: { ...payment, id: 'second-payment', orderId: 'stg_00001235' } });

  expect(buyer.profile.wallet.getPaymentInstruments().toArray()).toHaveLength(1);
});

test('a guest token is not saved to the wallet of the shopper in the current session', () => {
  const shopper = CustomerMgr.createCustomer('shopper');
  vi.stubGlobal('customer', shopper);
  const order = createOrder();

  saveFromPayment(order, payment);

  expect(shopper.profile.wallet.getPaymentInstruments().toArray()).toHaveLength(0);
});

test('a token is not saved without the registered buyer’s consent', () => {
  const buyer = CustomerMgr.createCustomer('buyer');

  saveFromPayment(createOrder(buyer, false), payment);

  expect(buyer.profile.wallet.getPaymentInstruments().toArray()).toHaveLength(0);
});

test.each([
  ['missing account ID', { accountId: undefined }],
  ['missing customer ID', { customerId: undefined }],
  ['invalid last four digits', { paymentMethod: { card: { ...payment.paymentMethod.card, last4: '406' } } }],
  ['invalid expiry', { paymentMethod: { card: { ...payment.paymentMethod.card, expiration: 'invalid' } } }],
])('a payment with %s cannot create a wallet entry', (_label, overrides) => {
  const buyer = CustomerMgr.createCustomer('buyer');
  const order = createOrder(buyer);
  saveFromPayment(order, { ...payment, ...overrides });
  expect(buyer.profile.wallet.getPaymentInstruments().toArray()).toEqual([]);
  expect(order.getPaymentInstruments().get(0).custom.moneiSaveCard).toBe(true);
});

test('a wallet commit conflict still saves the opted-in card after placement', () => {
  const buyer = CustomerMgr.createCustomer('buyer');
  const order = createOrder(buyer);
  Transaction.conflictOnCommit(2);

  sync(order, { payment });

  expect(order.status.value).toBe(Order.ORDER_STATUS_NEW);
  expect(buyer.profile.wallet.getPaymentInstruments().toArray()).toHaveLength(1);
  expect(Logger.entries).toEqual([]);
});

test('a second wallet conflict leaves placement committed and a later sync saves the missing card', () => {
  const buyer = CustomerMgr.createCustomer('buyer');
  const order = createOrder(buyer);
  const wallet = buyer.profile.wallet;
  Transaction.conflictOnCommit(2);
  Transaction.conflictOnCommit(3);

  sync(order, { payment });

  expect(order.status.value).toBe(Order.ORDER_STATUS_NEW);
  expect(wallet.getPaymentInstruments().toArray()).toHaveLength(0);
  expect(Logger.entries).toContainEqual(expect.objectContaining({
    level: 'error', message: 'Could not save MONEI card for order 00001234',
  }));

  sync(order, { payment });

  expect(wallet.getPaymentInstruments().toArray()).toHaveLength(1);
  expect(order.notes).toHaveLength(1);
});

test('a wallet retry does not restore a card already handled by a competing write', () => {
  const buyer = CustomerMgr.createCustomer('buyer');
  const order = createOrder(buyer);
  const instrument = order.getPaymentInstruments().get(0);
  Transaction.conflictOnCommit(1, () => Transaction.wrap(() => { instrument.custom.moneiSaveCard = false; }));

  saveFromPayment(order, payment);

  expect(buyer.profile.wallet.getPaymentInstruments().toArray()).toEqual([]);
  expect(instrument.custom.moneiSaveCard).toBe(false);
});

test('a repeated sync does not restore a saved card after the buyer removes it', () => {
  const buyer = CustomerMgr.createCustomer('buyer');
  const order = createOrder(buyer);
  const wallet = buyer.profile.wallet;
  sync(order, { payment });
  wallet.removePaymentInstrument(wallet.getPaymentInstruments().get(0));

  sync(order, { payment });

  expect(wallet.getPaymentInstruments().toArray()).toHaveLength(0);
});

test('checkout excludes cards saved for another mode or account', () => {
  const buyer = CustomerMgr.createCustomer('buyer');
  const wallet = buyer.profile.wallet;
  for (const [mode, accountId, brand] of [
    ['test', 'payment-account', 'visa'],
    ['live', 'payment-account', 'mastercard'],
    ['test', 'other-account', 'amex'],
  ]) {
    const entry = wallet.createPaymentInstrument('MONEI_CARD');
    Transaction.wrap(() => entry.setCreditCardToken(`fixture-${brand}`));
    Transaction.wrap(() => entry.setCreditCardType(brand));
    Object.assign(entry.custom, { moneiMode: mode, moneiAccountId: accountId, moneiCustomerId: 'card-owner' });
  }

  expect(listForCheckout(buyer).map((entry: { creditCardType: string }) => entry.creditCardType)).toEqual(['visa']);
  Transaction.wrap(() => Site.current.setCustomPreferenceValue('moneiTestAccountId', ''));
  expect(listForCheckout(buyer)).toEqual([]);
});
