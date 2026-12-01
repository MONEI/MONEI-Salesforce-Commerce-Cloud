import './loader.ts';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import customerCleanup from '../../cartridges/int_monei/cartridge/scripts/jobs/customerCleanup.js';
import api from '../../cartridges/int_monei/cartridge/scripts/monei/api.js';
import checkout from '../../cartridges/int_monei/cartridge/scripts/monei/checkout.js';
import config from '../../cartridges/int_monei/cartridge/scripts/monei/config.js';
import customers from '../../cartridges/int_monei/cartridge/scripts/monei/customers.js';
import notify from '../../cartridges/int_monei/cartridge/scripts/monei/notify.js';
import operations from '../../cartridges/int_monei/cartridge/scripts/monei/operations.js';
import { isMoneiMethod } from '../../cartridges/int_monei/cartridge/scripts/monei/payload.js';
import { createRequestContext, installRequestGlobals, withRequest } from '../dw/index.js';
import CustomerMgr from '../dw/customer/CustomerMgr.js';
import CustomObjectMgr from '../dw/object/CustomObjectMgr.js';
import Basket from '../dw/order/Basket.js';
import BasketMgr from '../dw/order/BasketMgr.js';
import OrderMgr from '../dw/order/OrderMgr.js';
import Site from '../dw/system/Site.js';
import Transaction from '../dw/system/Transaction.js';
import { https } from './loader.ts';

const token = process.env.SFCC_HARNESS_TOKEN;
const localUrl = process.env.SFCC_HARNESS_URL;
if (!token || !localUrl) throw new Error('Run pnpm e2e:start to configure the harness');

const authorization = Buffer.from(`Bearer ${token}`);
const localPort = Number(new URL(localUrl).port);
const notifyPaths = new Map<string, string[]>();
installRequestGlobals();
Transaction.wrap(() => {
  Site.current.setCustomPreferenceValue('moneiMode', 'test');
  Site.current.setCustomPreferenceValue('moneiTestApiKey', process.env.MONEI_TEST_API_KEY?.trim());
  Site.current.setCustomPreferenceValue('moneiTestAccountId', process.env.MONEI_TEST_ACCOUNT_ID?.trim());
});

function send(response: ServerResponse, status: number, body?: object) {
  response.writeHead(status, body ? { 'Content-Type': 'application/json' } : {});
  response.end(body ? JSON.stringify(body) : undefined);
}

async function readBody(request: IncomingMessage, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }

  return Buffer.concat(chunks).toString('utf8');
}

function parseObject(body: string | null): Record<string, unknown> | null {
  if (body === null) return null;
  try {
    const payload = JSON.parse(body);
    return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null;
  } catch {
    return null;
  }
}

function createOrder(method: string, buyer: ReturnType<typeof CustomerMgr.createCustomer> | undefined, options: {
  saveCard?: boolean;
  savedCardUUID?: string;
}) {
  const orderNo = `e2e_${randomBytes(8).toString('hex')}`;
  const context = createRequestContext({ sessionId: orderNo });
  return withRequest(context, () => {
    // The Bizum test processor only approves amounts under EUR 5.
    const amount = method === 'MONEI_BIZUM' ? 1.23 : 12.36;
    // MONEI offers Bizum only to Spanish buyers; without a billing country it locates the buyer by IP.
    const billingAddress = method === 'MONEI_BIZUM' ? { countryCode: { value: 'ES' } } : undefined;
    const basket = new Basket({ amount, customerLocaleID: 'en_US', customer: buyer, billingAddress });
    BasketMgr.setCurrentBasket(basket);
    const basketInstrument = basket.createPaymentInstrument(method, basket.totalGrossPrice);
    if (buyer && method === 'MONEI_CARD') {
      if (options.saveCard) basketInstrument.custom.moneiSaveCard = true;
      if (options.savedCardUUID) basketInstrument.custom.moneiSavedCardUUID = options.savedCardUUID;
    }
    const order = OrderMgr.createOrder(basket, orderNo);
    const instrument = order.getPaymentInstruments(method).toArray()[0];
    const result = checkout.authorize(order, instrument, context.request);
    if (order.custom.moneiOrderId) notifyPaths.set(order.custom.moneiOrderId, []);
    if (result.error) {
      Transaction.wrap(() => OrderMgr.failOrder(order, true));
      return null;
    }
    order.custom.moneiPostAuth = 'approved';
    return {
      orderNo,
      paymentId: instrument.paymentTransaction.transactionID,
      transactionType: order.custom.moneiTransactionType,
      returnUrl: https('Monei-Return', 'orderID', orderNo),
    };
  });
}

async function handle(request: IncomingMessage, response: ServerResponse) {
  const { pathname, searchParams } = new URL(request.url ?? '/', localUrl);
  if (pathname === '/notify' && request.method === 'POST') {
    const body = await readBody(request, 131_072);
    if (body === null) return send(response, 400);
    const header = request.headers['monei-signature'];
    const result = withRequest(createRequestContext({ storefront: true, sessionId: 'notify' }), () =>
      notify.handle(body, typeof header === 'string' ? header : undefined));
    if (result.path) {
      const orderId = parseObject(body)?.orderId;
      if (typeof orderId === 'string') notifyPaths.get(orderId)?.push(result.path);
    }
    return send(response, result.status);
  }
  if (pathname === '/return' && request.method === 'GET') {
    const orderNo = searchParams.get('orderID');
    const order = orderNo && OrderMgr.getOrder(orderNo);
    if (!order) return send(response, 200);
    const result = withRequest(createRequestContext({ sessionId: order.orderNo }), () => checkout.returnOutcome(order));
    return send(response, 200, { outcome: result.outcome });
  }

  const supplied = Buffer.from(request.headers.authorization ?? '');
  if (!pathname.startsWith('/_test/') || supplied.length !== authorization.length || !timingSafeEqual(supplied, authorization)) {
    return send(response, 404);
  }

  if (pathname === '/_test/order/read' && request.method === 'GET') {
    const orderNo = searchParams.get('orderNo');
    const order = orderNo && OrderMgr.getOrder(orderNo);
    if (!order) return send(response, 404);
    return send(response, 200, {
      orderNo: order.orderNo,
      status: order.status.value,
      paymentStatus: order.paymentStatus.value,
      confirmationStatus: order.confirmationStatus.value,
      exportStatus: order.exportStatus.value,
      moneiStatus: order.custom.moneiStatus,
      notifyPaths: notifyPaths.get(order.custom.moneiOrderId) ?? [],
    });
  }
  if (pathname === '/_test/pref/set' && request.method === 'POST') {
    const preference = parseObject(await readBody(request, 16_384));
    if (typeof preference?.name !== 'string' || !/^monei[A-Z][a-zA-Z0-9]*$/.test(preference.name) || !('value' in preference)) {
      return send(response, 400);
    }
    const { name, value } = preference;
    Transaction.wrap(() => Site.current.setCustomPreferenceValue(name, value));
    return send(response, 204);
  }
  if (pathname === '/_test/order/create' && request.method === 'POST') {
    const payload = parseObject(await readBody(request, 16_384));
    if (typeof payload?.method !== 'string' || !isMoneiMethod(payload.method)) return send(response, 400);
    let buyer;
    if ('customerNo' in payload) {
      if (typeof payload.customerNo !== 'string') return send(response, 400);
      buyer = CustomerMgr.getCustomerByCustomerNumber(payload.customerNo);
      if (!buyer) return send(response, 404);
    }
    const { saveCard, savedCardUUID } = payload;
    if ((saveCard !== undefined && typeof saveCard !== 'boolean')
      || (savedCardUUID !== undefined && typeof savedCardUUID !== 'string')) return send(response, 400);
    const result = createOrder(payload.method, buyer, { saveCard, savedCardUUID });
    return result ? send(response, 201, result) : send(response, 502);
  }
  if (pathname === '/_test/profile/create' && request.method === 'POST') {
    const credentials = config.credentials('test');
    if (!credentials) return send(response, 502);
    if (!credentials.accountId) {
      const result = api.allowedPaymentMethods(credentials.apiKey);
      if (!result.ok || result.body?.livemode !== false || !result.body?.accountId) return send(response, 502);
      Transaction.wrap(() => Site.current.setCustomPreferenceValue('moneiTestAccountId', result.body.accountId));
    }
    const customerNo = `e2e-${randomBytes(8).toString('hex')}`;
    CustomerMgr.createCustomer(customerNo, { email: `${customerNo}@example.com`, firstName: 'Ana', lastName: 'Garcia' });
    return send(response, 201, { customerNo });
  }
  if (pathname === '/_test/profile/delete' && request.method === 'POST') {
    const payload = parseObject(await readBody(request, 16_384));
    if (typeof payload?.customerNo !== 'string') return send(response, 400);
    const buyer = CustomerMgr.getCustomerByCustomerNumber(payload.customerNo);
    if (buyer) CustomerMgr.removeCustomer(buyer);
    return send(response, 204);
  }
  if (pathname === '/_test/job/customerCleanup' && request.method === 'POST') {
    return send(response, customerCleanup.execute().isError() ? 500 : 204);
  }
  if (pathname === '/_test/customer/read' && request.method === 'GET') {
    const credentials = config.credentials('test');
    const customerNo = searchParams.get('customerNo');
    const id = searchParams.get('id');
    if (customerNo) {
      const row = CustomObjectMgr.getCustomObject('MoneiCustomer', `${customerNo}_${credentials?.accountId}_test`);
      return row ? send(response, 200, { id: row.custom.moneiCustomerId }) : send(response, 404);
    }
    if (!id || !credentials) return send(response, 400);
    const result = api.getCustomer(credentials.apiKey, id);
    if (!result.ok) return send(response, result.status === 404 ? 404 : 502);
    return send(response, 200, { id: result.body.id, metadata: result.body.metadata });
  }
  if (pathname === '/_test/customer/deleteRemote' && request.method === 'POST') {
    const payload = parseObject(await readBody(request, 16_384));
    const credentials = config.credentials('test');
    if (typeof payload?.id !== 'string' || !credentials) return send(response, 400);
    const result = api.deleteCustomer(credentials.apiKey, payload.id);
    return send(response, result.ok ? 204 : (result.status === 404 ? 404 : 502));
  }
  if (pathname === '/_test/wallet/read' && request.method === 'GET') {
    const customerNo = searchParams.get('customerNo');
    const buyer = customerNo && CustomerMgr.getCustomerByCustomerNumber(customerNo);
    if (!buyer) return send(response, 404);
    const cards = buyer.profile.wallet.getPaymentInstruments('MONEI_CARD').toArray().map((entry) => ({
      uuid: entry.UUID,
      last4: entry.creditCardNumberLastDigits,
      paymentToken: entry.creditCardToken,
    }));
    response.setHeader('Cache-Control', 'no-store');
    return send(response, 200, cards);
  }
  if (pathname === '/_test/wallet/delete' && request.method === 'POST') {
    const payload = parseObject(await readBody(request, 16_384));
    if (typeof payload?.customerNo !== 'string' || typeof payload.uuid !== 'string') return send(response, 400);
    const buyer = CustomerMgr.getCustomerByCustomerNumber(payload.customerNo);
    if (!buyer) return send(response, 404);
    const wallet = buyer.profile.wallet;
    const entry = wallet.getPaymentInstruments('MONEI_CARD').toArray().find((card) => card.UUID === payload.uuid);
    if (!entry) return send(response, 404);
    customers.deletePaymentMethod(entry);
    Transaction.wrap(() => wallet.removePaymentInstrument(entry));
    return send(response, 204);
  }
  if (pathname === '/_test/payment/createWithToken' && request.method === 'POST') {
    const payload = parseObject(await readBody(request, 16_384));
    const credentials = config.credentials('test');
    if (typeof payload?.customerId !== 'string' || typeof payload.paymentToken !== 'string' || !credentials) {
      return send(response, 400);
    }
    const result = api.createPayment(credentials.apiKey, {
      orderId: `e2e_${randomBytes(8).toString('hex')}`,
      amount: 1236,
      currency: 'EUR',
      allowedPaymentMethods: ['card'],
      customerId: payload.customerId,
      paymentToken: payload.paymentToken,
    });
    if (result.ok) return send(response, 201);
    if (result.status === 400 && result.message === 'Invalid payment method') {
      return send(response, 400, { message: 'Invalid payment method' });
    }
    return send(response, result.status || 502);
  }
  const operation = pathname.slice('/_test/op/'.length);
  if (request.method === 'POST' && pathname.startsWith('/_test/op/')
    && (operation === 'capture' || operation === 'cancel' || operation === 'refund')) {
    const payload = parseObject(await readBody(request, 16_384));
    if (typeof payload?.orderNo !== 'string') return send(response, 400);
    const order = OrderMgr.getOrder(payload.orderNo);
    if (!order) return send(response, 404);
    const result = operation === 'refund'
      ? operations.refund(order, payload.amountMinor, 'Harness')
      : operations[operation](order, 'Harness');
    return send(response, result.ok ? 200 : 422, result);
  }
  return send(response, 404);
}

const server = createServer((request, response) => {
  void handle(request, response).catch(() => send(response, 500));
});
server.on('error', () => {
  process.stderr.write('Unable to listen on the harness port\n');
  process.exitCode = 1;
});
server.listen(localPort, '127.0.0.1', () => process.stdout.write('Harness listening\n'));
