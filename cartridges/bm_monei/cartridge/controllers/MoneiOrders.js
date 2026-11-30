'use strict';

/* global response: readonly */
/* eslint no-unused-vars: ["error", { "caughtErrors": "none" }] -- SFCC 22.7 requires a catch binding. */

const Order = require('dw/order/Order');
const OrderMgr = require('dw/order/OrderMgr');
const ISML = require('dw/template/ISML');
const Money = require('dw/value/Money');
const CSRFProtection = require('dw/web/CSRFProtection');
const Resource = require('dw/web/Resource');
const URLUtils = require('dw/web/URLUtils');
const operations = require('*/cartridge/scripts/monei/operations');
const log = require('*/cartridge/scripts/monei/log');
const { isMoneiMethod } = require('*/cartridge/scripts/monei/payload');
const { fetchPayment, matchesOrder, sync } = require('*/cartridge/scripts/monei/sync');

function parameter(name) {
    return (request.httpParameterMap.get(name).stringValue || '').trim();
}

function requestedOrder() {
    const orderNo = parameter('orderNo');
    return orderNo ? OrderMgr.getOrder(orderNo) : null;
}

function search(errorKey) {
    ISML.renderTemplate('monei/orders/search', {
        error: errorKey ? Resource.msg(errorKey, 'monei_bm', null) : null,
    });
}

function detail() {
    if (request.httpMethod !== 'GET') {
        response.setStatus(405);
        return;
    }

    const order = requestedOrder();
    if (!order) {
        response.setStatus(404);
        search('orders.notFound');
        return;
    }

    const data = { orderNo: order.orderNo };
    const notice = session.privacy.moneiOrderOperation;
    if (notice) {
        const outcome = JSON.parse(notice);
        if (outcome.orderNo === order.orderNo) {
            session.privacy.moneiOrderOperation = null;
            data.notice = Resource.msg(outcome.messageKey, 'monei_bm', null);
            data.ok = outcome.ok;
        }
    }

    const instrument = order.getPaymentInstruments().toArray().find((entry) => isMoneiMethod(entry.paymentMethod));
    const id = instrument && instrument.paymentTransaction.transactionID;
    const payment = id && fetchPayment(order, id);
    if (payment && matchesOrder(order, payment, id)) {
        const created = order.status.value === Order.ORDER_STATUS_CREATED;
        if (!created) {
            try {
                sync(order, { payment });
            } catch (error) {
                log.error('Could not refresh MONEI order {0}', order.orderNo);
            }
        }

        const refunded = payment.refundedAmount === undefined ? 0 : payment.refundedAmount;
        const remaining = payment.amount - refunded;
        const authorized = payment.status === 'AUTHORIZED';
        const refundable = payment.status === 'SUCCEEDED' || payment.status === 'PARTIALLY_REFUNDED';
        data.payment = {
            status: payment.status,
            amount: new Money(payment.amount / 100, payment.currency),
            refunded: new Money(refunded / 100, payment.currency),
            method: (payment.paymentMethod && payment.paymentMethod.type) || instrument.paymentMethod,
            mode: order.custom.moneiMode,
        };
        data.canCancel = !created && authorized;
        data.canCapture = authorized && operations.canCapture(order);
        data.canRefund = refundable && remaining > 0;
        if (data.canCancel || data.canRefund) {
            data.csrfName = CSRFProtection.getTokenName();
            data.csrfToken = CSRFProtection.generateToken();
        }
        if (data.canRefund) data.refundLimit = (remaining / 100).toFixed(2);
    }

    ISML.renderTemplate('monei/orders/detail', data);
}

function act(operation) {
    if (request.httpMethod !== 'POST' || !CSRFProtection.validateRequest()) {
        response.setStatus(403);
        search('orders.forbidden');
        return;
    }

    const order = requestedOrder();
    if (!order) {
        response.setStatus(404);
        search('orders.notFound');
        return;
    }

    const result = operation(order);
    session.privacy.moneiOrderOperation = JSON.stringify(Object.assign({ orderNo: order.orderNo }, result));
    response.redirect(URLUtils.url('MoneiOrders-Detail', 'orderNo', order.orderNo));
}

function showSearch() {
    search();
}

function capture() {
    act(operations.capture);
}

function cancel() {
    act(operations.cancel);
}

function refund() {
    act((order) => {
        const amount = parameter('amount');
        const minor = /^\d+(\.\d{1,2})?$/.test(amount) ? Math.round(Number(amount) * 100) : NaN;
        return operations.refund(order, minor);
    });
}

showSearch.public = true;
detail.public = true;
capture.public = true;
cancel.public = true;
refund.public = true;

module.exports = { Search: showSearch, Detail: detail, Capture: capture, Cancel: cancel, Refund: refund };
