'use strict';

const Order = require('dw/order/Order');
const Transaction = require('dw/system/Transaction');
const api = require('./api');
const config = require('./config');
const { isMoneiMethod } = require('./payload');
const { matchesOrder, sync } = require('./sync');

const canceledStatuses = new Set(['CANCELED', 'EXPIRED', 'FAILED']);

function refused(messageKey) {
    return { ok: false, messageKey, params: [] };
}

function apiRefusal(result) {
    const retry = result.status === 409 || (result.status === 400
        && result.message === 'Request is in progress, please try again later');
    return refused(retry ? 'operation.retry' : 'operation.refused');
}

function operate(order, action, amount, operator, decide) {
    const instrument = order.getPaymentInstruments().toArray().find((entry) => isMoneiMethod(entry.paymentMethod));
    const id = instrument && instrument.paymentTransaction.transactionID;
    const credentials = config.credentials(order.custom.moneiMode);
    if (!id || !credentials) return refused('operation.unavailable');

    const lookup = api.getPayment(credentials.apiKey, id);
    if (!lookup.ok) return apiRefusal(lookup);
    if (!lookup.body || !matchesOrder(order, lookup.body, id)) return refused('operation.unavailable');

    const result = decide(lookup.body, credentials.apiKey, id);
    if (!result.ok) return result;
    const payment = result.body;
    if (!payment || !matchesOrder(order, payment, id)) return refused('operation.unconfirmed');

    if (order.status.value !== Order.ORDER_STATUS_CREATED) sync(order, { payment });
    const amountMinor = amount === null ? payment.amount : amount;
    const actor = operator || (typeof session !== 'undefined' && session && session.userName) || 'MONEI';
    Transaction.wrap(() => order.addNote('MONEI', `MONEI ${action} by ${actor}: ${amountMinor} ${payment.currency} minor units, ${payment.status}`));
    return { ok: true, messageKey: `operation.${action}.ok`, params: [] };
}

function capture(order, operator) {
    const status = order.status.value;
    if (status === Order.ORDER_STATUS_CREATED || status === Order.ORDER_STATUS_CANCELLED) {
        return refused('operation.orderState');
    }

    return operate(order, 'capture', null, operator, (payment, key, id) => {
        if (payment.status === 'SUCCEEDED') return { ok: true, body: payment };
        if (payment.status !== 'AUTHORIZED') return refused('operation.paymentState');

        const result = api.capturePayment(key, id);
        if (!result.ok) return apiRefusal(result);
        return result.body && result.body.status === 'SUCCEEDED' ? result : refused('operation.unconfirmed');
    });
}

function cancel(order, operator) {
    if (order.status.value === Order.ORDER_STATUS_CREATED) return refused('operation.orderState');

    return operate(order, 'cancel', null, operator, (payment, key, id) => {
        if (canceledStatuses.has(payment.status)) return { ok: true, body: payment };
        if (payment.status !== 'AUTHORIZED') return refused('operation.paymentState');

        const result = api.cancelPayment(key, id);
        if (!result.ok) return apiRefusal(result);
        return result.body && canceledStatuses.has(result.body.status) ? result : refused('operation.unconfirmed');
    });
}

function refund(order, amountMinor, operator) {
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) return refused('operation.refundAmount');

    return operate(order, 'refund', amountMinor, operator, (payment, key, id) => {
        if (payment.status === 'REFUNDED') return refused('operation.alreadyRefunded');
        if (payment.status !== 'SUCCEEDED' && payment.status !== 'PARTIALLY_REFUNDED') return refused('operation.paymentState');

        const refunded = payment.refundedAmount === undefined ? 0 : payment.refundedAmount;
        if (amountMinor > payment.amount - refunded) return refused('operation.refundAmount');

        const result = api.refundPayment(key, id, amountMinor);
        if (!result.ok) return apiRefusal(result);
        // MONEI can replay a successful response when equal refunds arrive within three seconds.
        return result.body && result.body.refundedAmount === refunded + amountMinor
            ? result : refused('operation.refundUnconfirmed');
    });
}

module.exports = { capture, cancel, refund };
