'use strict';

/* eslint no-unused-vars: ["error", { "caughtErrors": "none" }] -- SFCC 22.7 requires a catch binding. */

const Order = require('dw/order/Order');
const OrderMgr = require('dw/order/OrderMgr');
const HookMgr = require('dw/system/HookMgr');
const Transaction = require('dw/system/Transaction');
const Currency = require('dw/util/Currency');
const api = require('./api');
const config = require('./config');
const log = require('./log');
const { isMoneiMethod } = require('./payload');
const wallet = require('./wallet');

const placedHook = 'app.monei.order.placed';
const unpaidFinalStatuses = new Set(['FAILED', 'CANCELED', 'EXPIRED']);
const statusRanks = new Map([
    ['PENDING', 1],
    ['PENDING_PROCESSING', 1],
    ['AUTHORIZED', 2],
    ['SUCCEEDED', 3],
    ['PARTIALLY_REFUNDED', 4],
    ['REFUNDED', 5],
]);

function fetchPayment(order, boundId) {
    if (!boundId) return null;

    const credentials = config.credentials(order.custom.moneiMode);
    if (!credentials) {
        log.critical('Missing MONEI credentials for order {0}', order.orderNo);
        return null;
    }

    const result = api.getPayment(credentials.apiKey, boundId);
    if (result.ok) return result.body;
    log.error('MONEI payment lookup failed for order {0} (HTTP status {1})', order.orderNo, result.status);
    return null;
}

function matchesOrder(order, payment, boundId, untrusted) {
    const orderId = order.custom.moneiOrderId;
    const matchingOrderId = orderId && payment.orderId === orderId;
    if (untrusted && !matchingOrderId) {
        log.warn('MONEI payment belongs to another order (expected order {0})', order.orderNo);
        return false;
    }
    if (typeof payment.id !== 'string' || !payment.id || (boundId ? payment.id !== boundId : !matchingOrderId)) {
        log.critical('MONEI payment does not match order {0}', order.orderNo);
        return false;
    }

    const mode = order.custom.moneiMode;
    if ((mode !== 'test' && mode !== 'live') || payment.livemode !== (mode === 'live')) {
        log.critical('MONEI payment mode does not match order {0}', order.orderNo);
        return false;
    }

    const currency = Currency.getCurrency(order.currencyCode);
    const amount = Math.round(order.totalGrossPrice.value * 100);
    if (!currency || currency.getDefaultFractionDigits() !== 2 || payment.currency !== order.currencyCode
        || !Number.isSafeInteger(amount) || amount <= 0 || payment.amount !== amount) {
        log.critical('MONEI payment amount or currency does not match order {0}', order.orderNo);
        return false;
    }

    return true;
}

function isStaleStatus(previous, next) {
    if (previous === next) return false;
    if (unpaidFinalStatuses.has(previous)) return true;
    const previousRank = statusRanks.get(previous) || 0;
    if (unpaidFinalStatuses.has(next)) return previousRank >= statusRanks.get('SUCCEEDED');
    return statusRanks.get(next) < previousRank;
}

function sync(order, opts) {
    opts = opts || {};
    const result = { basketReopened: false, postAuthPending: false };
    const instrument = order.getPaymentInstruments().toArray().find((entry) => isMoneiMethod(entry.paymentMethod));
    if (!instrument) return result;

    const transaction = instrument.paymentTransaction;
    const boundId = transaction.transactionID;
    const payment = opts.payment || fetchPayment(order, boundId);
    if (!payment || !matchesOrder(order, payment, boundId, opts.untrusted)) return result;

    const status = payment.status;
    const previous = order.custom.moneiStatus;
    const unpaidFinal = unpaidFinalStatuses.has(status);
    if (!unpaidFinal && !statusRanks.has(status)) {
        log.warn('Unsupported MONEI payment status for order {0}', order.orderNo);
        return result;
    }

    if (isStaleStatus(previous, status)) return result;

    const orderStatus = order.status.value;
    const created = orderStatus === Order.ORDER_STATUS_CREATED;
    const failed = orderStatus === Order.ORDER_STATUS_FAILED;
    const cancelled = orderStatus === Order.ORDER_STATUS_CANCELLED;
    const closed = failed || cancelled;
    const placed = orderStatus === Order.ORDER_STATUS_NEW || orderStatus === Order.ORDER_STATUS_OPEN
        || orderStatus === Order.ORDER_STATUS_COMPLETED;
    if (!created && !closed && !placed) return result;

    const authorized = status === 'AUTHORIZED';
    const paid = status === 'SUCCEEDED' || status === 'PARTIALLY_REFUNDED';
    const refunded = status === 'REFUNDED';
    const placeable = authorized || paid;
    const placeError = order.custom.moneiPlaceError;
    const postAuth = order.custom.moneiPostAuth;
    result.postAuthPending = created && placeable && !placeError && postAuth === 'pending';
    // Notify can record the status before the buyer returns or post-auth approves the order.
    const place = created && placeable && !result.postAuthPending && !placeError && postAuth !== 'refused';
    const saveCard = placeable && (placed || place) && instrument.custom.moneiSaveCard;
    const failAndReopen = created && opts.reopenBasket && (unpaidFinal || refunded);
    const markPaid = placed && (paid || refunded) && order.paymentStatus.value !== Order.PAYMENT_STATUS_PAID;
    const statusChanged = previous !== status && (placeable || refunded || unpaidFinal)
        && !(placed && authorized) && !(failed && unpaidFinal);
    const markUnknownPostAuth = created && opts.reconcile && postAuth === 'pending' && !placeError
        && (placeable || refunded) && Date.now() - order.creationDate.getTime() > 10 * 60 * 1000;

    if (closed && placeable) log.critical('MONEI payment is {0} for closed order {1}', status, order.orderNo);
    if (boundId && !statusChanged && !place && !failAndReopen && !markPaid && !markUnknownPostAuth) {
        if (saveCard) wallet.saveFromPayment(order, payment);
        return result;
    }

    let emailClaimed = false;
    let placementFailed;
    let reopenFailed = false;
    let writesComplete = false;
    try {
        Transaction.wrap(() => {
            if (!boundId) transaction.setTransactionID(payment.id);
            if (statusChanged) {
                order.custom.moneiStatus = status;
                order.addNote('MONEI', `MONEI ${status} ${payment.id}`);
            }
            if (markUnknownPostAuth) order.custom.moneiPlaceError = 'POST_AUTH_UNKNOWN';
            if (markPaid) order.setPaymentStatus(Order.PAYMENT_STATUS_PAID);

            if (failAndReopen) {
                const failure = OrderMgr.failOrder(order, true);
                reopenFailed = failure.isError();
                result.basketReopened = !reopenFailed && Boolean(failure.getDetail('basket'));
            } else if (place) {
                const placement = OrderMgr.placeOrder(order);
                if (placement.isError()) {
                    placementFailed = placement.getCode() || 'PLACE_ORDER_ERROR';
                    order.custom.moneiPlaceError = placementFailed;
                } else {
                    order.setConfirmationStatus(order.custom.moneiFraudStatus === 'flag'
                        ? Order.CONFIRMATION_STATUS_NOTCONFIRMED : Order.CONFIRMATION_STATUS_CONFIRMED);
                    order.setExportStatus(Order.EXPORT_STATUS_READY);
                    order.setPaymentStatus(paid ? Order.PAYMENT_STATUS_PAID : Order.PAYMENT_STATUS_NOTPAID);
                    emailClaimed = !order.custom.moneiEmailClaimed;
                    order.custom.moneiEmailClaimed = true;
                }
            }
            writesComplete = true;
        });
    } catch (error) {
        if (!writesComplete) throw error;
        const conflict = new Error('MONEI order changes could not be committed');
        conflict.name = 'ConflictError';
        throw conflict;
    }

    if (placementFailed) log.critical('Money taken, order {0} not placed: {1}', order.orderNo, placementFailed);
    if (reopenFailed) log.error('MONEI order {0} could not be failed', order.orderNo);
    if (markUnknownPostAuth) log.critical('MONEI order {0} has unknown post-authorization outcome', order.orderNo);
    const operatorCanceled = status === 'CANCELED' && opts.operation === 'cancel';
    if (statusChanged && placed && unpaidFinal && previous === 'AUTHORIZED' && !operatorCanceled) {
        log.critical('MONEI authorization is {0} for placed order {1}', status, order.orderNo);
    }
    if (created && ((status === 'PARTIALLY_REFUNDED' && (statusChanged || place))
        || (refunded && (statusChanged || failAndReopen)))) {
        log.critical('MONEI payment is {0} for unplaced order {1}', status, order.orderNo);
    }

    if (saveCard && !placementFailed) wallet.saveFromPayment(order, payment);

    if (emailClaimed && HookMgr.hasHook(placedHook)) {
        try {
            HookMgr.callHook(placedHook, 'orderPlaced', order);
        } catch (error) {
            log.critical('Confirmation email not sent for MONEI order {0}', order.orderNo);
        }
    }
    return result;
}

module.exports = { sync, fetchPayment, matchesOrder };
