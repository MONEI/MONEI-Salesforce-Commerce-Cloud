'use strict';

const Order = require('dw/order/Order');
const OrderMgr = require('dw/order/OrderMgr');
const Transaction = require('dw/system/Transaction');
const api = require('./api');
const config = require('./config');
const customers = require('./customers');
const log = require('./log');
const payload = require('./payload');
const { fetchPayment, isPlaced, matchesOrder, sync } = require('./sync');

function recordCreate(order, method, payment, retried) {
    let writesComplete = false;
    let duplicate = false;
    try {
        Transaction.wrap(() => {
            const freshOrder = OrderMgr.getOrder(order.orderNo, order.orderToken);
            const transaction = freshOrder.getPaymentInstruments(method).toArray()[0].paymentTransaction;
            const boundId = transaction.transactionID;
            duplicate = Boolean(boundId && boundId !== payment.id);
            if (duplicate) {
                freshOrder.addNote('MONEI', `MONEI returned another payment ${payment.id}`);
            } else if (payment.status === 'FAILED') {
                freshOrder.addNote('MONEI', `MONEI FAILED ${payment.id}`);
            } else if (!boundId) {
                transaction.setTransactionID(payment.id);
                freshOrder.custom.moneiStatus = payment.status;
            }
            writesComplete = true;
        });
    } catch (error) {
        if (!writesComplete) throw error;
        if (!retried) return recordCreate(order, method, payment, true);
        log.critical('Could not record MONEI payment {0} for order {1}', payment.id, order.orderNo);
        return;
    }
    if (duplicate) log.critical('MONEI returned another payment {0} for order {1}', payment.id, order.orderNo);
}

function authorize(order, instrument, request) {
    const mode = order.custom.moneiMode || config.mode();
    const credentials = config.credentials(mode);
    if (!credentials) {
        log.error('Cannot create a MONEI payment for order {0}: missing credentials', order.orderNo);
        return { error: true };
    }

    let body;
    try {
        body = payload.build(order, request);
        Transaction.wrap(() => {
            order.custom.moneiOrderId = body.orderId;
            order.custom.moneiMode = mode;
            order.custom.moneiTransactionType = body.transactionType;
            order.custom.moneiFraudStatus = request.custom.moneiFraudStatus || 'success';
            order.custom.moneiPostAuth = 'pending';
            // A wallet entry can disappear between payment selection and Authorize.
            if (instrument.custom.moneiSavedCardUUID && !body.paymentToken) instrument.custom.moneiSavedCardUUID = null;
        });
    } catch (error) {
        if (error.name !== 'UnsendablePayment') throw error;
        log.error('Cannot create a MONEI payment for order {0}: {1}', order.orderNo, error.message);
        return { error: true };
    }

    const savedCardCustomerId = body.customerId;
    const customerNo = payload.linkCustomer(order, body);
    let result = api.createPayment(credentials.apiKey, body);
    if (!result.ok && body.customerId && result.status === 404 && result.message === 'Customer not found') {
        customers.forgetCustomerId(customerNo, body.customerId, mode);
        delete body.customerId;
        delete body.generatePaymentToken;
        if (savedCardCustomerId) {
            // Deleting a MONEI customer also invalidates their saved cards.
            delete body.paymentToken;
            try {
                Transaction.wrap(() => { instrument.custom.moneiSavedCardUUID = null; });
            } catch (error) {
                log.warn('Could not clear the stale saved card selection for order {0}', order.orderNo);
            }
        }
        result = api.createPayment(credentials.apiKey, body);
    }
    if (!result.ok) {
        log.error('MONEI create failed for order {0} (HTTP status {1})', order.orderNo, result.status);
        return { error: result.status >= 400 && result.status < 500 };
    }

    const payment = result.body;
    const hasId = payment && typeof payment.id === 'string' && payment.id;
    if (hasId) {
        recordCreate(order, instrument.paymentMethod, payment);
    }
    if (payment && payment.status === 'FAILED') {
        log.error('MONEI create returned FAILED for order {0}', order.orderNo);
        return { error: true };
    }
    if (!hasId) log.error('MONEI create returned no payment id for order {0}', order.orderNo);
    return { error: false };
}

function returnOutcome(order) {
    if (order.status.value === Order.ORDER_STATUS_FAILED) return { outcome: 'failed', basketReopened: false };

    const instrument = payload.moneiInstrument(order);
    const id = instrument && instrument.paymentTransaction.transactionID;
    let payment = fetchPayment(order, id);
    if (order.status.value === Order.ORDER_STATUS_CREATED && payment && payment.status === 'PENDING'
        && payment.nextAction && payment.nextAction.type === 'CONFIRM' && matchesOrder(order, payment, id)) {
        api.cancelPayment(config.credentials(order.custom.moneiMode).apiKey, id);
        payment = fetchPayment(order, id);
    }

    let basketReopened = false;
    if (payment) {
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                basketReopened = sync(order, { payment, reopenBasket: true }).basketReopened;
                break;
            } catch (error) {
                if (error.name !== 'ConflictError') throw error;
                if (attempt === 1) return { outcome: 'pending', basketReopened: false };
                order = OrderMgr.getOrder(order.orderNo, order.orderToken);
            }
        }
    }

    const status = order.status.value;
    if (status === Order.ORDER_STATUS_FAILED) return { outcome: 'failed', basketReopened };
    if (isPlaced(status)) return { outcome: 'placed', basketReopened: false };
    return { outcome: 'pending', basketReopened: false };
}

module.exports = { authorize, returnOutcome };
