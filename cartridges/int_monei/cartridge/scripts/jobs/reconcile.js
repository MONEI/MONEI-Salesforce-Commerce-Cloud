'use strict';

/* eslint no-unused-vars: ["error", { "caughtErrors": "none" }] -- SFCC 22.7 requires a catch binding. */

const Order = require('dw/order/Order');
const OrderMgr = require('dw/order/OrderMgr');
const Status = require('dw/system/Status');
const Transaction = require('dw/system/Transaction');
const log = require('../monei/log');
const { isMoneiMethod } = require('../monei/payload');
const { sync } = require('../monei/sync');

const minute = 60 * 1000;
const failedPayments = new Set(['FAILED', 'CANCELED', 'EXPIRED', 'REFUNDED']);

function abandonedInstrument(order, age) {
    if (!order || order.status.value !== Order.ORDER_STATUS_CREATED || order.custom.moneiPlaceError || age <= 30 * minute) return null;
    const instrument = order.getPaymentInstruments().toArray().find((entry) => isMoneiMethod(entry.paymentMethod));
    if (!instrument) return null;
    const abandonedUnbound = age > 60 * minute && !instrument.paymentTransaction.transactionID;
    return abandonedUnbound || failedPayments.has(order.custom.moneiStatus) ? instrument : null;
}

function failAbandonedOrder(order, age) {
    if (!abandonedInstrument(order, age)) return;

    let maybeCharged = false;
    const result = Transaction.wrap(() => {
        // Re-read because a callback can bind or place the order after sync.
        const freshOrder = OrderMgr.getOrder(order.orderNo, order.orderToken);
        const instrument = abandonedInstrument(freshOrder, age);
        if (!instrument) return null;
        maybeCharged = age > 60 * minute && !instrument.paymentTransaction.transactionID
            && Boolean(instrument.custom.moneiSavedCardUUID);
        return OrderMgr.failOrder(freshOrder, false);
    });
    if (!result) return;
    if (result.isError()) {
        log.error('MONEI reconcile could not fail order {0}', order.orderNo);
    } else if (maybeCharged) {
        log.critical('MONEI order {0} may be charged, check MONEI', order.orderNo);
    }
}

function execute() {
    const now = Date.now();
    const oldest = new Date(now - 35 * 24 * 60 * minute);
    const recent = new Date(now - 2 * minute);
    OrderMgr.processOrders((order) => {
        // A concurrent request can set a placement error after the search has selected the order.
        if (!order.custom.moneiOrderId || order.custom.moneiPlaceError) return;
        try {
            sync(order, { reconcile: true });
            failAbandonedOrder(order, now - order.creationDate.getTime());
        } catch (error) {
            log.error('MONEI reconcile could not sync order {0}', order.orderNo);
        }
    }, 'creationDate >= {0} AND custom.moneiOrderId != NULL AND custom.moneiOrderId != {7}'
        + ' AND (custom.moneiPlaceError = NULL OR custom.moneiPlaceError = {7})'
        + ' AND ((status = {1} AND creationDate < {2})'
        + ' OR ((status = {3} OR status = {4} OR status = {5}) AND custom.moneiStatus = {6}))',
    oldest, Order.ORDER_STATUS_CREATED, recent, Order.ORDER_STATUS_NEW, Order.ORDER_STATUS_OPEN,
    Order.ORDER_STATUS_COMPLETED, 'AUTHORIZED', '');

    return new Status(Status.OK);
}

module.exports = { execute };
