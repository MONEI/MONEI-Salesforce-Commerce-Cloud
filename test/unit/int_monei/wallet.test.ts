import { createRequire } from 'node:module';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const load = createRequire(import.meta.url);
const CustomerMgr = load('dw/customer/CustomerMgr');
const Basket = load('dw/order/Basket');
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
  livemode: false,
  paymentToken: 'card-fixture',
  paymentMethod: { card: { brand: 'visa', last4: '4406', expiration: 2048544000 } },
};

beforeEach(() => {
  Site.current.setCustomPreferenceValue('moneiTestApiKey', 'fixture-test');
  Site.current.setCustomPreferenceValue('moneiTestAccountId', 'payment-account');
  Site.current.setCustomPreferenceValue('moneiMode', 'test');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function createOrder(buyer?: ReturnType<typeof CustomerMgr.createCustomer>, save = true) {
  const basket = new Basket({ amount: 12.35, customer: buyer });
  const instrument = basket.createPaymentInstrument('MONEI_CARD', basket.totalGrossPrice);
  if (save) instrument.custom.moneiSaveCard = true;
  const order = OrderMgr.createOrder(basket, '00001234');
  Object.assign(order.custom, { moneiOrderId: 'stg_00001234', moneiMode: 'test', moneiPostAuth: 'approved' });
  return order;
}

test('placing a tokenized order writes the masked card with the UTC expiry and payment account', () => {
  const buyer = CustomerMgr.createCustomer('buyer');
  const order = createOrder(buyer);
  buyer.authenticated = false;
  Site.current.setCustomPreferenceValue('moneiTestAccountId', 'replacement-account');
  Site.current.setCustomPreferenceValue('moneiMode', 'live');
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
    custom: { moneiMode: 'test', moneiAccountId: 'payment-account' },
  });
  expect(entries[0].creditCardToken === 'card-fixture').toBe(true);
});

test('a replayed SUCCEEDED sync and wallet save keep a single entry for the token', () => {
  const buyer = CustomerMgr.createCustomer('buyer');
  const order = createOrder(buyer);
  sync(order, { payment });

  sync(order, { payment });
  saveFromPayment(order, payment);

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

test('a wallet write conflict leaves the order placed and no partial card', () => {
  const buyer = CustomerMgr.createCustomer('buyer');
  const order = createOrder(buyer);
  Transaction.conflictOnCommit(2);

  sync(order, { payment });

  expect(order.status.value).toBe(3);
  expect(buyer.profile.wallet.getPaymentInstruments().toArray()).toHaveLength(0);
  expect(Logger.entries).toContainEqual(expect.objectContaining({
    level: 'error', message: 'Could not save MONEI card for order 00001234',
  }));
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
    entry.setCreditCardToken(`fixture-${brand}`);
    entry.setCreditCardType(brand);
    Object.assign(entry.custom, { moneiMode: mode, moneiAccountId: accountId });
  }

  expect(listForCheckout(buyer).map((entry: { creditCardType: string }) => entry.creditCardType)).toEqual(['visa']);
});
