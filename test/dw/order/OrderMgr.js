const Order = require('./Order');
const BasketMgr = require('./BasketMgr');
const Status = require('../system/Status');
const SeekableIterator = require('../util/SeekableIterator');
const { compile, sortOrders } = require('./orderQuery');
const { state, currentContext } = require('../state');

function registerOrder(order, basket = null) {
  const { sessionId, siteId } = currentContext();
  if (state.orders.has(order.orderNo)) throw new Error('Duplicate order number');
  state.orders.set(order.orderNo, { order, basket, sessionId, siteId });
  return order;
}

function nextOrderNo() {
  let sequence = state.orders.size;
  let orderNo;
  do {
    orderNo = String(++sequence).padStart(8, '0');
  } while (state.orders.has(orderNo));
  return orderNo;
}

function createOrder(basket, orderNo = nextOrderNo()) {
  const { paymentInstruments, custom, ...fields } = basket;
  const order = new Order(orderNo, { ...fields, custom: { ...custom } });
  for (const instrument of paymentInstruments) {
    const copy = order.createPaymentInstrument(instrument.paymentMethod, instrument.paymentTransaction.amount);
    Object.assign(copy.custom, instrument.custom);
    Object.assign(copy.paymentTransaction, instrument.paymentTransaction);
  }
  registerOrder(order, basket);
  if (BasketMgr.getCurrentBasket() === basket) BasketMgr.setCurrentBasket(null);
  return order;
}

function assertStorefrontAccess(record) {
  const { storefront, sessionId } = currentContext();
  if (storefront && record.sessionId !== sessionId && record.order.status.value !== Order.ORDER_STATUS_CREATED) {
    const error = new Error('Storefront order access denied');
    error.name = 'SecurityException';
    throw error;
  }
}

function getOrder(orderNo, orderToken) {
  const record = state.orders.get(String(orderNo));
  if (!record || record.siteId !== currentContext().siteId) return null;
  if (arguments.length > 1) return record.order.orderToken === orderToken ? record.order : null;
  assertStorefrontAccess(record);
  return record.order;
}

function placeOrder(order) {
  if (order.status.value !== Order.ORDER_STATUS_CREATED) return new Status(Status.ERROR, 'INVALID_ORDER_STATUS');
  order.setStatus(Order.ORDER_STATUS_NEW);
  return new Status(Status.OK);
}

function failOrder(order, reopenBasket) {
  if (order.status.value !== Order.ORDER_STATUS_CREATED) return new Status(Status.ERROR, 'INVALID_ORDER_STATUS');
  order.setStatus(Order.ORDER_STATUS_FAILED);
  const status = new Status(Status.OK);
  const record = state.orders.get(order.orderNo);
  if (reopenBasket && record?.basket && record.sessionId === currentContext().sessionId && !BasketMgr.getCurrentBasket()) {
    BasketMgr.setCurrentBasket(record.basket);
    status.addDetail('basket', record.basket);
  }
  return status;
}

function matchingRecords(query, parameters) {
  const matches = compile(query, parameters);
  const { siteId } = currentContext();
  return [...state.orders.values()].filter((record) => record.siteId === siteId && matches(record.order));
}

function searchOrders(query, sort, ...parameters) {
  const records = matchingRecords(query, parameters);
  records.forEach(assertStorefrontAccess);
  const orders = sortOrders(records.map(({ order }) => order), sort);
  return new SeekableIterator(orders.slice(0, 1000));
}

function processOrders(callback, query, ...parameters) {
  for (const { order } of matchingRecords(query, parameters)) callback(order);
}

module.exports = { registerOrder, getOrder, createOrder, placeOrder, failOrder, searchOrders, processOrders };
