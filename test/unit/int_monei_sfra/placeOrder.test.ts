import { createRequire } from 'node:module';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const load = createRequire(import.meta.url);
const loadStorefront = createRequire(new URL('../../../cartridges/int_monei_sfra/package.json', import.meta.url));
const { runRoute } = load('server');
const { currentContext } = load('../../dw/state');
const controller = load('*/cartridge/controllers/CheckoutServices');
const products = load('*/cartridge/scripts/helpers/basketValidationHelpers');
const basketCalculation = load('*/cartridge/scripts/helpers/basketCalculationHelpers');
const COHelpers = load('*/cartridge/scripts/checkout/checkoutHelpers');
const { sync } = load('*/cartridge/scripts/monei/sync');
const Basket = load('dw/order/Basket');
const BasketMgr = load('dw/order/BasketMgr');
const CustomerMgr = load('dw/customer/CustomerMgr');
const CustomObjectMgr = load('dw/object/CustomObjectMgr');
const Order = load('dw/order/Order');
const OrderMgr = load('dw/order/OrderMgr');
const PaymentMgr = load('dw/order/PaymentMgr');
const HookMgr = load('dw/system/HookMgr');
const Logger = load('dw/system/Logger');
const Site = load('dw/system/Site');
const Transaction = load('dw/system/Transaction');
const registry = load('dw/svc/LocalServiceRegistry');

const created = '00000001';
const refusal = { error: true, errorMessage: 'Declined by merchant' };

beforeEach(() => {
  const packageJson = loadStorefront('./package.json');
  for (const hook of loadStorefront(packageJson.hooks).hooks) {
    HookMgr.registerHook(hook.name, loadStorefront(hook.script));
  }
  PaymentMgr.registerPaymentProcessor('MONEI');
  PaymentMgr.registerPaymentMethod('MONEI_CARD', { processorId: 'MONEI' });
  Transaction.wrap(() => {
    Site.current.setCustomPreferenceValue('moneiTestApiKey', 'fixture');
    Site.current.setCustomPreferenceValue('moneiTestAccountId', 'acct-test');
  });
  currentContext().request.httpHeaders = { 'X-Requested-With': 'XMLHttpRequest' };
});

afterEach(() => vi.restoreAllMocks());

function startBasket(method = 'MONEI_CARD', fields = {}) {
  const basket = new Basket({ amount: 12.35, defaultShipment: { shippingAddress: {} }, billingAddress: {}, ...fields });
  const instrument = basket.createPaymentInstrument(method, basket.totalGrossPrice);
  BasketMgr.setCurrentBasket(basket);
  return { basket, instrument };
}

function startSavedCardBasket() {
  const customer = CustomerMgr.createCustomer('customer-fixture');
  const mapping = CustomObjectMgr.createCustomObject('MoneiCustomer', 'customer-fixture_acct-test_test');
  Object.assign(mapping.custom, { customerNo: 'customer-fixture', accountId: 'acct-test', mode: 'test', moneiCustomerId: 'linked-buyer' });
  const entry = customer.profile.wallet.createPaymentInstrument('MONEI_CARD');
  Transaction.wrap(() => entry.setCreditCardToken('wallet-fixture'));
  Object.assign(entry.custom, { moneiMode: 'test', moneiAccountId: 'acct-test', moneiCustomerId: 'linked-buyer' });
  const { instrument } = startBasket('MONEI_CARD', { customer });
  instrument.custom.moneiSavedCardUUID = entry.UUID;
}

function runPlaceOrder() {
  return runRoute(controller, 'PlaceOrder');
}

function payment(status: string) {
  return { statusCode: 200, text: JSON.stringify({ id: 'abc', status, orderId: created, livemode: false, amount: 1235, currency: 'EUR' }) };
}

function pendingPayment() {
  const exchange = vi.fn()
    .mockReturnValueOnce(payment('PENDING'))
    .mockReturnValueOnce(payment('PENDING'))
    .mockReturnValueOnce(payment('CANCELED'));
  registry.mockService('monei.http', exchange);
  return exchange;
}

function postAuth(handler: () => unknown = () => refusal) {
  const hook = vi.fn(handler);
  HookMgr.registerHook('app.post.auth', { postAuthorization: hook });
  return hook;
}

test('a non-MONEI basket proceeds into the base PlaceOrder chain', () => {
  startBasket('CREDIT_CARD');
  currentContext().request.httpHeaders = {};
  const base = vi.fn((_req, _res, next) => next());
  const extended = { PlaceOrder: { ...controller.PlaceOrder, steps: [...controller.PlaceOrder.steps, base] } };

  expect(runRoute(extended, 'PlaceOrder').statusCode).toBe(200);
  expect(base).toHaveBeenCalledOnce();
  expect(OrderMgr.getOrder(created)).toBeNull();
});

test('a cross-site form without the AJAX header cannot create an order', () => {
  startBasket();
  currentContext().request.httpHeaders = {};

  expect(runPlaceOrder().statusCode).toBe(403);
  expect(OrderMgr.getOrder(created)).toBeNull();
});

test('a stale MONEI instrument alongside a native card is removed before either can be charged', () => {
  const { basket } = startBasket();
  const nativeCard = basket.createPaymentInstrument('CREDIT_CARD', basket.totalGrossPrice);
  const exchange = vi.fn();
  registry.mockService('monei.http', exchange);

  expect(runPlaceOrder().body).toMatchObject({ error: true, errorStage: { stage: 'payment', step: 'paymentInstrument' } });
  expect(basket.getPaymentInstruments().toArray()).toEqual([nativeCard]);
  expect(OrderMgr.getOrder(created)).toBeNull();
  expect(exchange).not.toHaveBeenCalled();
});

test('a session with a previous fraud refusal cannot retry PlaceOrder', () => {
  startBasket();
  currentContext().session.privacyCache.set('fraudDetectionStatus', true);

  expect(runPlaceOrder().body).toMatchObject({ error: true, cartError: true, redirectUrl: '/Error-ErrorCode?err=01' });
  expect(OrderMgr.getOrder(created)).toBeNull();
});

test('invalid products exit to the cart without ordering or contacting MONEI', () => {
  startBasket();
  vi.spyOn(products, 'validateProducts').mockReturnValue({ error: true });
  const exchange = vi.fn();
  registry.mockService('monei.http', exchange);

  expect(runPlaceOrder().body).toMatchObject({ error: true, cartError: true, redirectUrl: '/Cart-Show' });
  expect(OrderMgr.getOrder(created)).toBeNull();
  expect(exchange).not.toHaveBeenCalled();
});

test('merchant basket validation can prevent the payment and surface its message', () => {
  const { basket } = startBasket();
  const validateOrder = vi.fn(() => ({ error: true, message: 'Invalid order' }));
  HookMgr.registerHook('app.validate.order', { validateOrder });

  expect(runPlaceOrder().body).toEqual({ error: true, errorMessage: 'Invalid order' });
  expect(validateOrder).toHaveBeenCalledExactlyOnceWith(basket);
  expect(OrderMgr.getOrder(created)).toBeNull();
});

test.each([
  [{ defaultShipment: { shippingAddress: null } }, 'shipping', 'address'],
  [{ billingAddress: null }, 'payment', 'billingAddress'],
])('reports the checkout stage for a missing required address (%j)', (fields, stage, step) => {
  startBasket('MONEI_CARD', fields);

  expect(runPlaceOrder().body).toMatchObject({ error: true, errorStage: { stage, step } });
  expect(OrderMgr.getOrder(created)).toBeNull();
});

test('the applicability check sees recalculated totals and can reject the MONEI payment method', () => {
  const { basket } = startBasket();
  vi.spyOn(basketCalculation, 'calculateTotals').mockImplementation((currentBasket) => {
    currentBasket.totalGrossPrice = { value: 22.35 };
  });
  vi.spyOn(COHelpers, 'validatePayment').mockImplementation((_request, currentBasket) => ({
    error: currentBasket === basket && currentBasket.totalGrossPrice.value === 22.35,
  }));

  expect(runPlaceOrder().body).toMatchObject({ error: true, errorStage: { stage: 'payment', step: 'paymentInstrument' } });
  expect(OrderMgr.getOrder(created)).toBeNull();
});

test('a payment transaction total error stops order creation', () => {
  startBasket();
  vi.spyOn(COHelpers, 'calculatePaymentTransaction').mockReturnValue({ error: true });

  expect(runPlaceOrder().body).toEqual({ error: true, errorMessage: 'error.technical' });
  expect(OrderMgr.getOrder(created)).toBeNull();
});

test('fraud failure blocks payment before a saved card can be charged and locks the session', () => {
  const { basket } = startBasket();
  const fraudDetection = vi.fn(() => ({ status: 'fail', errorCode: '05' }));
  HookMgr.registerHook('app.fraud.detection', { fraudDetection });
  const exchange = vi.fn();
  registry.mockService('monei.http', exchange);

  expect(runPlaceOrder().body).toMatchObject({ error: true, cartError: true, redirectUrl: '/Error-ErrorCode?err=05' });
  expect(fraudDetection).toHaveBeenCalledExactlyOnceWith(basket);
  expect(currentContext().session.privacyCache.get('fraudDetectionStatus')).toBe(true);
  expect(OrderMgr.getOrder(created)).toBeNull();
  expect(exchange).not.toHaveBeenCalled();
});

test('a fraud flag reaches Authorize before a callback can place the order', () => {
  startBasket();
  HookMgr.registerHook('app.fraud.detection', { fraudDetection: () => ({ status: 'flag' }) });
  let fraud;
  registry.mockService('monei.http', () => {
    fraud = currentContext().request.custom.moneiFraudStatus;
    return payment('PENDING');
  });

  expect(runPlaceOrder().body).toMatchObject({ error: false });
  expect(fraud).toBe('flag');
  expect(OrderMgr.getOrder(created).custom.moneiFraudStatus).toBe('flag');
});

test('post-auth refusal cancels a pending payment before failing the order', () => {
  const { basket } = startBasket();
  const exchange = pendingPayment();
  postAuth();

  expect(runPlaceOrder().body).toEqual(refusal);
  expect(exchange).toHaveBeenCalledWith(expect.objectContaining({ method: 'POST', url: '/payments/abc/cancel' }));
  expect(OrderMgr.getOrder(created).status.value).toBe(Order.ORDER_STATUS_FAILED);
  expect(OrderMgr.getOrder(created).custom.moneiPostAuth).toBe('refused');
  expect(BasketMgr.getCurrentBasket()).toBe(basket);
  expect(currentContext().session.privacy.moneiOrders).toBeUndefined();
});

test('post-auth refusal of a charged saved card fails the order and alerts the merchant without cancelling', () => {
  startSavedCardBasket();
  const exchange = vi.fn(() => payment('SUCCEEDED'));
  registry.mockService('monei.http', exchange);
  postAuth();

  expect(runPlaceOrder().body).toEqual(refusal);
  expect(exchange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ method: 'POST', url: '/payments' }));
  expect(OrderMgr.getOrder(created).status.value).toBe(Order.ORDER_STATUS_FAILED);
  expect(Logger.entries).toContainEqual(expect.objectContaining({ level: 'fatal', message: expect.stringContaining('refund needed') }));
});

test('post-auth refusal preserves an authorization that settled after the pending create response', () => {
  startBasket();
  const exchange = vi.fn().mockReturnValueOnce(payment('PENDING')).mockReturnValueOnce(payment('AUTHORIZED'));
  registry.mockService('monei.http', exchange);
  postAuth();

  expect(runPlaceOrder().body).toEqual(refusal);
  expect(exchange).not.toHaveBeenCalledWith(expect.objectContaining({ url: '/payments/abc/cancel' }));
  expect(OrderMgr.getOrder(created).status.value).toBe(Order.ORDER_STATUS_FAILED);
  expect(Logger.entries).toContainEqual(expect.objectContaining({ level: 'fatal', message: expect.stringContaining('refund needed') }));
});

test.each([
  ['PENDING', 'Post-auth cancellation failed'],
  ['PENDING_PROCESSING', 'while payment was processing'],
])('a refused payment in %s that cannot be cancelled alerts the merchant', (status, alert) => {
  startBasket();
  const exchange = vi.fn().mockReturnValueOnce(payment('PENDING')).mockReturnValueOnce(payment(status))
    .mockReturnValueOnce({ statusCode: 503 });
  registry.mockService('monei.http', exchange);
  postAuth();

  expect(runPlaceOrder().body).toEqual(refusal);
  expect(OrderMgr.getOrder(created).custom.moneiPostAuth).toBe('refused');
  expect(Logger.entries).toContainEqual(expect.objectContaining({ level: 'fatal', message: expect.stringContaining(alert) }));
});

test('a post-auth refusal still blocks placement when Salesforce cannot fail the order', () => {
  startBasket();
  const Status = load('dw/system/Status');
  vi.spyOn(OrderMgr, 'failOrder').mockReturnValue(new Status(Status.ERROR, 'FAIL_ORDER_ERROR'));
  registry.mockService('monei.http', () => payment('SUCCEEDED'));
  postAuth();

  expect(runPlaceOrder().body).toEqual(refusal);
  const order = OrderMgr.getOrder(created);
  expect(order.custom.moneiPostAuth).toBe('refused');
  expect(sync(order, { payment: JSON.parse(payment('SUCCEEDED').text) }).postAuthPending).toBe(false);
  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(Logger.entries).toContainEqual(expect.objectContaining({
    level: 'fatal', message: expect.stringContaining('Could not fail MONEI order'),
  }));
});

test('an approved post-auth hook hands off to Monei-Pay without placing the order', () => {
  startBasket();
  registry.mockService('monei.http', () => payment('SUCCEEDED'));
  const hook = postAuth(() => ({ error: false }));
  currentContext().session.privacyCache.set('usingMultiShipping', true);
  const place = vi.spyOn(OrderMgr, 'placeOrder');

  const response = runPlaceOrder();
  const order = OrderMgr.getOrder(created);

  expect(hook).toHaveBeenCalledExactlyOnceWith({ error: false }, order, expect.objectContaining({ req: expect.any(Object), res: response }));
  expect(response.body).toEqual({ error: false, orderID: created, orderToken: order.orderToken, continueUrl: '/Monei-Pay' });
  expect(JSON.parse(currentContext().session.privacy.moneiOrders)).toEqual([{ orderNo: created, orderToken: order.orderToken }]);
  expect(currentContext().session.privacyCache.get('usingMultiShipping')).toBe(false);
  expect(order.custom.moneiPostAuth).toBe('approved');
  // Base SFRA processors record the processor on Authorize; order exports and BM read it from the transaction.
  expect(order.getPaymentInstruments().toArray()[0].paymentTransaction.paymentProcessor.ID).toBe('MONEI');
  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
  expect(place).not.toHaveBeenCalled();
});

test('concurrent callback recording cannot strand an approved, paid order behind the post-auth gate', () => {
  startBasket();
  registry.mockService('monei.http', () => payment('PENDING'));
  postAuth(() => {
    Transaction.conflictOnCommit(1, () => sync(OrderMgr.getOrder(created), { payment: JSON.parse(payment('SUCCEEDED').text) }));
    return { error: false };
  });

  expect(runPlaceOrder().body).toMatchObject({ error: false, continueUrl: '/Monei-Pay' });
  const order = OrderMgr.getOrder(created);
  expect(order.custom).toMatchObject({ moneiPostAuth: 'approved', moneiStatus: 'SUCCEEDED' });
  expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
});

test('remembering the sixth checkout order drops the oldest pair only', () => {
  startBasket();
  registry.mockService('monei.http', () => payment('PENDING'));
  const previous = ['a', 'b', 'c', 'd', 'e'].map((orderNo) => ({ orderNo, orderToken: `fixture-${orderNo}` }));
  currentContext().session.privacy.moneiOrders = JSON.stringify(previous);

  const { body } = runPlaceOrder();

  expect(JSON.parse(currentContext().session.privacy.moneiOrders)).toEqual([
    ...previous.slice(1), { orderNo: created, orderToken: body.orderToken },
  ]);
});

test('a throwing post-auth hook cannot leave a pending payment approved or the cart unavailable', () => {
  const { basket } = startBasket();
  const exchange = pendingPayment();
  postAuth(() => { throw new Error('Merchant hook failed'); });

  expect(runPlaceOrder().body).toMatchObject({ error: true });
  expect(exchange).toHaveBeenCalledWith(expect.objectContaining({ method: 'POST', url: '/payments/abc/cancel' }));
  expect(OrderMgr.getOrder(created).status.value).toBe(Order.ORDER_STATUS_FAILED);
  expect(BasketMgr.getCurrentBasket()).toBe(basket);
  expect(currentContext().session.privacy.moneiOrders).toBeUndefined();
});

test('a post-auth refusal after authorization failure is returned without failing the order twice', () => {
  startBasket();
  const exchange = vi.fn(() => ({ statusCode: 400 }));
  registry.mockService('monei.http', exchange);
  const hook = postAuth(() => ({ error: true, errorMessage: 'x' }));
  const fail = vi.spyOn(OrderMgr, 'failOrder');

  expect(runPlaceOrder().body).toEqual({ error: true, errorMessage: 'x' });
  expect(hook).toHaveBeenCalledOnce();
  expect(fail).toHaveBeenCalledExactlyOnceWith(OrderMgr.getOrder(created), true);
  expect(OrderMgr.getOrder(created).custom.moneiPostAuth).toBe('refused');
  expect(exchange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ method: 'POST', url: '/payments' }));
  expect(currentContext().session.privacy.moneiOrders).toBeUndefined();
});

test('authorization failure with the default hook returns the payment-stage error', () => {
  startBasket();
  registry.mockService('monei.http', () => ({ statusCode: 400 }));

  expect(runPlaceOrder().body).toEqual({ error: true, errorStage: { stage: 'payment', step: 'paymentInstrument' }, errorMessage: 'error.technical' });
});

test('a refused unbound saved-card charge times out and leaves a critical recovery log', () => {
  startSavedCardBasket();
  let submittedSavedCard = false;
  registry.mockService('monei.http', ({ body }: { body: string }) => {
    submittedSavedCard = Boolean(JSON.parse(body).paymentToken);
    throw new Error('timed out');
  });
  postAuth();

  expect(runPlaceOrder().body).toEqual(refusal);
  expect(submittedSavedCard).toBe(true);
  expect(OrderMgr.getOrder(created).status.value).toBe(Order.ORDER_STATUS_FAILED);
  expect(Logger.entries).toContainEqual(expect.objectContaining({ level: 'fatal', message: expect.stringContaining('may be charged') }));
});
