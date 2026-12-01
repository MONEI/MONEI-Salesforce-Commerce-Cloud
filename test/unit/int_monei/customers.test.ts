import { createRequire } from 'node:module';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const load = createRequire(import.meta.url);
const CustomerMgr = load('dw/customer/CustomerMgr');
const CustomObjectMgr = load('dw/object/CustomObjectMgr');
const Basket = load('dw/order/Basket');
const OrderMgr = load('dw/order/OrderMgr');
const registry = load('dw/svc/LocalServiceRegistry');
const Logger = load('dw/system/Logger');
const Site = load('dw/system/Site');
const Transaction = load('dw/system/Transaction');
const { execute: cleanup } = load('*/cartridge/scripts/jobs/customerCleanup');
const { authorize } = load('*/cartridge/scripts/monei/checkout');
const { deleteCustomer, deletePaymentMethod, getOrCreateCustomerId } = load('*/cartridge/scripts/monei/customers');

type Exchange = { method: string; url: string; headers: { Authorization: string }; body: string | null };

const profileFields = { firstName: 'Fixture', lastName: 'Shopper', email: 'profile@example.test' };
const type = 'MoneiCustomer';

beforeEach(() => {
  Transaction.wrap(() => {
    Site.current.setCustomPreferenceValue('moneiTestApiKey', 'fixture-test');
    Site.current.setCustomPreferenceValue('moneiLiveApiKey', 'fixture-live');
    Site.current.setCustomPreferenceValue('moneiTestAccountId', 'account');
    Site.current.setCustomPreferenceValue('moneiLiveAccountId', 'account');
  });
});
afterEach(() => vi.restoreAllMocks());

function send(handler: (call: Exchange) => { statusCode: number; text?: string }) {
  const exchange = vi.fn(handler);
  registry.mockService('monei.http', exchange);
  return exchange;
}

function argumentsOf(exchange: ReturnType<typeof send>) {
  return exchange.mock.calls.map(([call]) => [call.method, call.url, call.headers.Authorization]);
}

function paymentBody(exchange: ReturnType<typeof send>, index = 0) {
  return JSON.parse(exchange.mock.calls.filter(([call]) => call.url === '/payments')[index][0].body!);
}

function payment() {
  return { statusCode: 200, text: '{"id":"payment-1","status":"PENDING"}' };
}

function createdCustomer() {
  return { statusCode: 201, text: '{"id":"new-customer"}' };
}

function missingCustomer() {
  return { statusCode: 404, text: '{"message":"Customer not found"}' };
}

function seedMapping(id: string, mode = 'test', accountId = 'account', customerNo = 'buyer') {
  const row = CustomObjectMgr.createCustomObject(type, `${customerNo}_${accountId}_${mode}`);
  Object.assign(row.custom, { customerNo, accountId, mode, moneiCustomerId: id });
  return row;
}

function mapping(key = 'buyer_account_test') {
  return CustomObjectMgr.getCustomObject(type, key)?.custom.moneiCustomerId;
}

function orderFor(buyer?: ReturnType<typeof CustomerMgr.createCustomer>, method = 'MONEI_CARD', phone?: string) {
  const basket = new Basket({ amount: 12.36, customer: buyer, customerEmail: 'billing@example.test', billingAddress: { phone } });
  basket.createPaymentInstrument(method, basket.totalGrossPrice);
  const order = OrderMgr.createOrder(basket, '00001234');
  const instrument = order.getPaymentInstruments(method).get(0);
  return { order, instrument, pay: () => authorize(order, instrument, { custom: { moneiMode: 'test' } }) };
}

function walletEntry(mode = 'test') {
  const buyer = CustomerMgr.createCustomer('buyer', profileFields);
  const entry = buyer.profile.wallet.createPaymentInstrument('MONEI_CARD');
  Transaction.wrap(() => entry.setCreditCardToken('test-card-reference'));
  Object.assign(entry.custom, { moneiMode: mode, moneiAccountId: 'account' });
  return entry;
}

function savedCardOrder() {
  const entry = walletEntry();
  entry.custom.moneiCustomerId = 'origin-customer';
  const checkout = orderFor(CustomerMgr.getCustomerByCustomerNumber('buyer'));
  checkout.instrument.custom.moneiSavedCardUUID = entry.UUID;
  return checkout;
}

test('a guest payment does not create an orphan MONEI customer', () => {
  const exchange = send(payment);
  const { pay } = orderFor();

  expect(pay()).toEqual({ error: false });
  expect(argumentsOf(exchange)).toEqual([['POST', '/payments', 'fixture-test']]);
  expect(paymentBody(exchange)).not.toHaveProperty('customerId');
});

test('a returning buyer does not create another MONEI customer when switching payment methods', () => {
  seedMapping('already-linked');
  const exchange = send(payment);
  const { pay } = orderFor(CustomerMgr.createCustomer('buyer', profileFields), 'MONEI_BIZUM');

  expect(pay()).toEqual({ error: false });
  expect(argumentsOf(exchange)).toEqual([['POST', '/payments', 'fixture-test']]);
  expect(paymentBody(exchange)).toMatchObject({ customerId: 'already-linked', allowedPaymentMethods: ['bizum'] });
});

test('checkout sends a shared wallet card with its owner even when this site maps the shopper to another customer', () => {
  seedMapping('current-site-customer');
  const exchange = send(payment);
  const { pay } = savedCardOrder();

  expect(pay()).toEqual({ error: false });
  expect(argumentsOf(exchange)).toEqual([['POST', '/payments', 'fixture-test']]);
  expect(paymentBody(exchange)).toMatchObject({ customerId: 'origin-customer', paymentToken: 'test-card-reference' });
});

test('a thrown customer API error does not block checkout or store an empty customer ID', () => {
  const exchange = send(({ url }) => {
    if (url === '/customers') throw new Error('Customer service unavailable');
    return payment();
  });
  const { instrument, pay } = orderFor(CustomerMgr.createCustomer('buyer', profileFields));
  instrument.custom.moneiSaveCard = true;

  expect(pay()).toEqual({ error: false });
  expect(argumentsOf(exchange)).toEqual([['POST', '/customers', 'fixture-test'], ['POST', '/payments', 'fixture-test']]);
  expect(paymentBody(exchange)).not.toHaveProperty('customerId');
  expect(paymentBody(exchange)).not.toHaveProperty('generatePaymentToken');
  expect(mapping()).toBeUndefined();
  expect(Logger.entries).toContainEqual(expect.objectContaining({ level: 'error', message: expect.stringContaining('[MONEI Customers]') }));
});

test('a live checkout does not send a test customer ID from the same account', () => {
  seedMapping('test-customer');
  Transaction.wrap(() => Site.current.setCustomPreferenceValue('moneiMode', 'live'));
  const exchange = send(({ url }) => url === '/customers' ? createdCustomer() : payment());
  const { pay } = orderFor(CustomerMgr.createCustomer('buyer', profileFields));

  expect(pay()).toEqual({ error: false });
  expect(argumentsOf(exchange)).toEqual([['POST', '/customers', 'fixture-live'], ['POST', '/payments', 'fixture-live']]);
  expect(paymentBody(exchange).customerId).toBe('new-customer');
  expect(mapping('buyer_account_live')).toBe('new-customer');
  expect(mapping()).toBe('test-customer');
});

test('a customer already absent at MONEI does not leave a stale mapping or report a deletion error', () => {
  seedMapping('gone');
  const exchange = send(missingCustomer);

  deleteCustomer('buyer');

  expect(argumentsOf(exchange)).toEqual([['DELETE', '/customers/gone', 'fixture-test']]);
  expect(mapping()).toBeUndefined();
  expect(Logger.entries).toEqual([expect.objectContaining({ level: 'debug', message: '[MONEI Customers] Customer gone already absent (account account, mode test)' })]);
});

test.each([[409, 'warn'], [500, 'error']])('a card HTTP %i refusal is reported at %s level', (statusCode, level) => {
  const entry = walletEntry();
  entry.custom.moneiCustomerId = 'linked';
  send(() => ({ statusCode }));

  deletePaymentMethod(entry);

  expect(Logger.entries).toEqual([expect.objectContaining({ level, message: expect.stringContaining('linked (account account, mode test') })]);
});

test('an outage retains the failed customer mapping and does not prevent deletion of the next customer', () => {
  seedMapping('test-customer');
  seedMapping('live-customer', 'live');
  const exchange = send(({ url }) => {
    if (url === '/customers/test-customer') throw new Error('Customer service unavailable');
    return { statusCode: 204 };
  });

  deleteCustomer('buyer');

  expect(argumentsOf(exchange)).toEqual([
    ['DELETE', '/customers/test-customer', 'fixture-test'], ['DELETE', '/customers/live-customer', 'fixture-live'],
  ]);
  expect(mapping()).toBe('test-customer');
  expect(mapping('buyer_account_live')).toBeUndefined();
  expect(Logger.entries).toContainEqual(expect.objectContaining({ level: 'error', message: expect.stringContaining('test-customer (account account, mode test') }));
});

test('erasure uses both mode keys on the shared account and keeps only the row whose key no longer matches', () => {
  seedMapping('test-customer');
  seedMapping('live-customer', 'live');
  seedMapping('old-customer', 'test', 'old-account');
  seedMapping('another-buyer', 'test', 'account', 'other');
  const exchange = send(() => ({ statusCode: 204 }));

  deleteCustomer('buyer');

  expect(argumentsOf(exchange)).toEqual([
    ['DELETE', '/customers/test-customer', 'fixture-test'], ['DELETE', '/customers/live-customer', 'fixture-live'],
  ]);
  expect(mapping()).toBeUndefined();
  expect(mapping('buyer_account_live')).toBeUndefined();
  expect(mapping('buyer_old-account_test')).toBe('old-customer');
  expect(mapping('other_account_test')).toBe('another-buyer');
  expect(Logger.entries).toContainEqual(expect.objectContaining({ level: 'error', message: expect.stringContaining('old-customer (account old-account, mode test)') }));
});

test('a deleted MONEI customer cannot strand checkout or ask the retry to save a card without an owner', () => {
  seedMapping('stale');
  const exchange = send(payment).mockReturnValueOnce(missingCustomer());
  const { instrument, pay } = orderFor(CustomerMgr.createCustomer('buyer', profileFields));
  instrument.custom.moneiSaveCard = true;

  expect(pay()).toEqual({ error: false });
  expect(argumentsOf(exchange)).toEqual([['POST', '/payments', 'fixture-test'], ['POST', '/payments', 'fixture-test']]);
  expect(paymentBody(exchange)).toMatchObject({ customerId: 'stale', generatePaymentToken: true });
  expect(paymentBody(exchange, 1)).not.toHaveProperty('customerId');
  expect(paymentBody(exchange, 1)).not.toHaveProperty('generatePaymentToken');
  expect(mapping()).toBeUndefined();
});

test('the stale owner of a shared card drops its token on retry and keeps this site’s different mapping', () => {
  seedMapping('current-site-customer');
  const exchange = send(payment).mockReturnValueOnce(missingCustomer());
  const { instrument, pay } = savedCardOrder();

  expect(pay()).toEqual({ error: false });
  expect(argumentsOf(exchange)).toEqual([['POST', '/payments', 'fixture-test'], ['POST', '/payments', 'fixture-test']]);
  expect(paymentBody(exchange, 1)).not.toHaveProperty('customerId');
  expect(paymentBody(exchange, 1)).not.toHaveProperty('paymentToken');
  expect(instrument.custom.moneiSavedCardUUID).toBeNull();
  expect(mapping()).toBe('current-site-customer');
});

test('a commit conflict while clearing a stale card selection still retries the payment without the card', () => {
  const exchange = send(payment).mockReturnValueOnce(missingCustomer());
  const { pay } = savedCardOrder();
  // Commits: the pre-create write, forgetCustomerId, then clearing the card selection.
  Transaction.conflictOnCommit(3);

  expect(pay()).toEqual({ error: false });
  expect(argumentsOf(exchange)).toEqual([['POST', '/payments', 'fixture-test'], ['POST', '/payments', 'fixture-test']]);
  expect(paymentBody(exchange, 1)).not.toHaveProperty('paymentToken');
});

test('a stale customer response does not erase a mapping already replaced by another checkout', () => {
  const row = seedMapping('stale');
  send(payment).mockImplementationOnce(() => {
    row.custom.moneiCustomerId = 'replacement';
    return missingCustomer();
  });
  const { pay } = orderFor(CustomerMgr.createCustomer('buyer', profileFields));

  expect(pay()).toEqual({ error: false });
  expect(mapping()).toBe('replacement');
});

test('a second 404 is returned as an authorization failure without a third attempt', () => {
  seedMapping('stale');
  const exchange = send(payment).mockReturnValueOnce(missingCustomer()).mockReturnValueOnce(missingCustomer());
  const { pay } = orderFor(CustomerMgr.createCustomer('buyer', profileFields));

  expect(pay()).toEqual({ error: true });
  expect(exchange).toHaveBeenCalledTimes(2);
});

test('an unrelated payment 404 is reported with no retry or mapping deletion', () => {
  seedMapping('linked');
  const exchange = send(() => ({ statusCode: 404, text: '{"message":"Payment method not found"}' }));
  const { pay } = orderFor(CustomerMgr.createCustomer('buyer', profileFields));

  expect(pay()).toEqual({ error: true });
  expect(exchange).toHaveBeenCalledOnce();
  expect(mapping()).toBe('linked');
});

test('a customer-not-found payment error without a customer ID is not retried', () => {
  const exchange = send(missingCustomer);
  const { pay } = orderFor();

  expect(pay()).toEqual({ error: true });
  expect(exchange).toHaveBeenCalledOnce();
});

test('a buyer with no phone is linked without a null phone or billing email in the customer request', () => {
  const exchange = send(({ url }) => url === '/customers' ? createdCustomer() : payment());
  const { pay } = orderFor(CustomerMgr.createCustomer('buyer', profileFields));

  expect(pay()).toEqual({ error: false });
  expect(JSON.parse(exchange.mock.calls[0][0].body!)).toEqual({
    email: 'profile@example.test', name: 'Fixture Shopper', metadata: { platform: 'salesforce', platformCustomerId: 'buyer' },
  });
  expect(paymentBody(exchange)).toMatchObject({ customerId: 'new-customer', customer: { email: 'billing@example.test' } });
  expect(mapping()).toBe('new-customer');
});

test('a customer without a profile phone retains the billing phone’s original format', () => {
  const buyer = CustomerMgr.createCustomer('buyer', profileFields);
  const exchange = send(createdCustomer);

  expect(getOrCreateCustomerId(buyer.profile, { custom: { moneiMode: 'test' }, billingAddress: { phone: '600 123 456' } })).toBe('new-customer');
  expect(JSON.parse(exchange.mock.calls[0][0].body!).phone).toBe('600 123 456');
});

test('a concurrent insert keeps the winning mapping and deletes the losing customer instead of orphaning it', () => {
  const buyer = CustomerMgr.createCustomer('buyer', profileFields);
  const exchange = send(({ method }) => method === 'POST' ? createdCustomer() : { statusCode: 204 });
  Transaction.conflictOnCommit(1, () => seedMapping('winning-customer'));

  expect(getOrCreateCustomerId(buyer.profile, { custom: { moneiMode: 'test' } })).toBe('winning-customer');
  expect(argumentsOf(exchange)).toEqual([['POST', '/customers', 'fixture-test'], ['DELETE', '/customers/new-customer', 'fixture-test']]);
  expect(mapping()).toBe('winning-customer');
});

test('a failed mapping commit with no winning row cleans up the unmapped remote customer', () => {
  const buyer = CustomerMgr.createCustomer('buyer', profileFields);
  const exchange = send(({ method }) => method === 'POST' ? createdCustomer() : { statusCode: 204 });
  Transaction.conflictOnCommit(1);

  expect(getOrCreateCustomerId(buyer.profile, { custom: { moneiMode: 'test' } })).toBeNull();
  expect(argumentsOf(exchange)).toEqual([['POST', '/customers', 'fixture-test'], ['DELETE', '/customers/new-customer', 'fixture-test']]);
  expect(mapping()).toBeUndefined();
});

test('deleting a card for an unlinked buyer never calls MONEI with an empty customer ID', () => {
  const entry = walletEntry();
  const exchange = send(() => ({ statusCode: 204 }));

  deletePaymentMethod(entry);

  expect(exchange).not.toHaveBeenCalled();
});

test('an empty account ID does not create an unresolvable customer mapping', () => {
  Transaction.wrap(() => Site.current.setCustomPreferenceValue('moneiTestAccountId', ''));
  const exchange = send(payment);
  const { pay } = orderFor(CustomerMgr.createCustomer('buyer', profileFields));

  expect(pay()).toEqual({ error: false });
  expect(argumentsOf(exchange)).toEqual([['POST', '/payments', 'fixture-test']]);
  expect(paymentBody(exchange)).not.toHaveProperty('customerId');
  expect(CustomObjectMgr.getAllCustomObjects(type).getCount()).toBe(0);
  expect(Logger.entries).toEqual([expect.objectContaining({ level: 'debug', message: '[MONEI Customers] Missing account ID in test mode' })]);
});

test('a Salesforce profile deleted during customer create does not leave its new MONEI customer behind', () => {
  const buyer = CustomerMgr.createCustomer('buyer', profileFields);
  const exchange = send(() => ({ statusCode: 204 })).mockImplementationOnce(() => {
    CustomerMgr.removeCustomer(buyer);
    cleanup();
    return createdCustomer();
  });

  expect(getOrCreateCustomerId(buyer.profile, { custom: { moneiMode: 'test' } })).toBeNull();
  expect(argumentsOf(exchange)).toEqual([['POST', '/customers', 'fixture-test'], ['DELETE', '/customers/new-customer', 'fixture-test']]);
  expect(mapping()).toBeUndefined();
});

test('the nightly job deletes orphaned mappings without removing active buyers or their cards', () => {
  CustomerMgr.createCustomer('active-buyer', profileFields);
  seedMapping('active-customer', 'test', 'account', 'active-buyer');
  seedMapping('orphaned-customer');
  const exchange = send(() => ({ statusCode: 204 }));

  expect(cleanup().isError()).toBe(false);

  expect(argumentsOf(exchange)).toEqual([['DELETE', '/customers/orphaned-customer', 'fixture-test']]);
  expect(mapping()).toBeUndefined();
  expect(mapping('active-buyer_account_test')).toBe('active-customer');
});

test('the cleanup scan checks a missing buyer only once across mode mappings', () => {
  seedMapping('orphaned-test');
  seedMapping('orphaned-live', 'live');
  const profile = vi.spyOn(CustomerMgr, 'getCustomerByCustomerNumber');
  const exchange = send(() => ({ statusCode: 204 }));

  expect(cleanup().isError()).toBe(false);
  expect(profile).toHaveBeenCalledOnce();
  expect(argumentsOf(exchange)).toEqual([
    ['DELETE', '/customers/orphaned-test', 'fixture-test'], ['DELETE', '/customers/orphaned-live', 'fixture-live'],
  ]);
});

test('a cleanup scan failure returns ERROR before any customer deletion', () => {
  seedMapping('orphaned-customer');
  const exchange = send(() => ({ statusCode: 204 }));
  vi.spyOn(CustomObjectMgr, 'getAllCustomObjects').mockImplementation(() => { throw new Error('Scan unavailable'); });

  expect(cleanup().isError()).toBe(true);
  expect(exchange).not.toHaveBeenCalled();
  expect(mapping()).toBe('orphaned-customer');
});
