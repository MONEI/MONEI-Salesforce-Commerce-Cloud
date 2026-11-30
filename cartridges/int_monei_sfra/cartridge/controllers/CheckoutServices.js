'use strict';

/* eslint no-unused-vars: ["error", { "caughtErrors": "none" }] -- SFCC 22.7 requires a catch binding. */

const server = require('server');
const BasketMgr = require('dw/order/BasketMgr');
const OrderMgr = require('dw/order/OrderMgr');
const Transaction = require('dw/system/Transaction');
const Resource = require('dw/web/Resource');
const URLUtils = require('dw/web/URLUtils');
const COHelpers = require('*/cartridge/scripts/checkout/checkoutHelpers');
const addressHelpers = require('*/cartridge/scripts/helpers/addressHelpers');
const basketCalculationHelpers = require('*/cartridge/scripts/helpers/basketCalculationHelpers');
const basketValidationHelpers = require('*/cartridge/scripts/helpers/basketValidationHelpers');
const hooks = require('*/cartridge/scripts/helpers/hooks');
const validateOrder = require('*/cartridge/scripts/hooks/validateOrder').validateOrder;
const fraudDetection = require('*/cartridge/scripts/hooks/fraudDetection').fraudDetection;
const postAuthorization = require('*/cartridge/scripts/hooks/postAuthorizationHandling').postAuthorization;
const api = require('*/cartridge/scripts/monei/api');
const config = require('*/cartridge/scripts/monei/config');
const log = require('*/cartridge/scripts/monei/log');
const { isMoneiMethod } = require('*/cartridge/scripts/monei/payload');
const { fetchPayment, matchesOrder } = require('*/cartridge/scripts/monei/sync');
const moneiOrders = require('../scripts/moneiOrders');

server.extend(module.superModule);

function checkoutError(key, details) {
    return Object.assign({ error: true, errorMessage: Resource.msg(key, 'checkout', null) }, details);
}

function paymentError() {
    return checkoutError('error.technical', { errorStage: { stage: 'payment', step: 'paymentInstrument' } });
}

function fraudError(code) {
    return checkoutError('error.technical', {
        cartError: true,
        redirectUrl: URLUtils.url('Error-ErrorCode', 'err', code).toString(),
    });
}

function validateBasket(req, basket) {
    if (basketValidationHelpers.validateProducts(basket).error) {
        return { error: true, cartError: true, fieldErrors: [], serverErrors: [], redirectUrl: URLUtils.url('Cart-Show').toString() };
    }
    const validation = hooks('app.validate.order', 'validateOrder', basket, validateOrder);
    if (validation.error) return { error: true, errorMessage: validation.message };

    if (!basket.defaultShipment.shippingAddress) {
        return checkoutError('error.no.shipping.address', { errorStage: { stage: 'shipping', step: 'address' } });
    }
    if (!basket.billingAddress) {
        return checkoutError('error.no.billing.address', { errorStage: { stage: 'payment', step: 'billingAddress' } });
    }

    Transaction.wrap(() => basketCalculationHelpers.calculateTotals(basket));
    if (COHelpers.validatePayment(req, basket).error) {
        return checkoutError('error.payment.not.valid', { errorStage: { stage: 'payment', step: 'paymentInstrument' } });
    }
    if (COHelpers.calculatePaymentTransaction(basket).error) return checkoutError('error.technical');
    return null;
}

function paidOrAuthorized(status) {
    return status === 'SUCCEEDED' || status === 'AUTHORIZED' || status === 'PARTIALLY_REFUNDED';
}

function refusePayment(order, method) {
    const instrument = order.getPaymentInstruments(method).toArray()[0];
    const id = instrument.paymentTransaction.transactionID;
    if (!id) {
        if (instrument.custom.moneiSavedCardUUID) log.critical('MONEI order {0} may be charged, check MONEI', order.orderNo);
        return;
    }

    if (paidOrAuthorized(order.custom.moneiStatus)) {
        log.critical('Post-auth refused a paid MONEI order {0}, refund needed', order.orderNo);
        return;
    }

    const payment = fetchPayment(order, id);
    if (!payment || !matchesOrder(order, payment, id)) {
        log.critical('Post-auth refused MONEI order {0}, payment state could not be verified', order.orderNo);
    } else if (paidOrAuthorized(payment.status)) {
        log.critical('Post-auth refused a paid MONEI order {0}, refund needed', order.orderNo);
    } else if (payment.status === 'PENDING') {
        const cancellation = api.cancelPayment(config.credentials(order.custom.moneiMode).apiKey, id);
        if (!cancellation.ok) log.critical('Post-auth cancellation failed for MONEI order {0}, check MONEI', order.orderNo);
    } else if (payment.status === 'PENDING_PROCESSING') {
        log.critical('Post-auth refused MONEI order {0} while payment was processing, check MONEI', order.orderNo);
    }
}

function commitPostAuth(order, write) {
    let writesComplete = false;
    const commit = () => Transaction.wrap(() => {
        const current = OrderMgr.getOrder(order.orderNo, order.orderToken);
        const result = write(current);
        writesComplete = true;
        return result;
    });
    try {
        return commit();
    } catch (error) {
        // A callback can record the payment while the post-auth gate is still pending.
        if (!writesComplete) throw error;
        return commit();
    }
}

server.prepend('PlaceOrder', server.middleware.https, function (req, res, next) {
    const basket = BasketMgr.getCurrentBasket();
    const instruments = basket ? basket.getPaymentInstruments().toArray() : [];
    const moneiInstruments = instruments.filter((entry) => isMoneiMethod(entry.paymentMethod));
    const instrument = moneiInstruments[0];
    if (!instrument) return next();
    const method = instrument.paymentMethod;

    const complete = (body) => {
        res.json(body);
        this.emit('route:Complete', req, res);
    };

    if (request.httpHeaders['x-requested-with'] !== 'XMLHttpRequest') {
        res.setStatusCode(403);
        return complete({});
    }
    if (instruments.length > 1) {
        Transaction.wrap(() => moneiInstruments.forEach((entry) => basket.removePaymentInstrument(entry)));
        return complete(paymentError());
    }
    const privacyCache = req.session.privacyCache;
    if (privacyCache.get('fraudDetectionStatus')) return complete(fraudError('01'));

    const validation = validateBasket(req, basket);
    if (validation) return complete(validation);

    const fraud = hooks('app.fraud.detection', 'fraudDetection', basket, fraudDetection);
    if (fraud.status === 'fail') {
        privacyCache.set('fraudDetectionStatus', true);
        return complete(fraudError(fraud.errorCode));
    }
    request.custom.moneiFraudStatus = fraud.status;

    const order = COHelpers.createOrder(basket);
    if (!order) return complete(checkoutError('error.technical'));

    const payment = COHelpers.handlePayments(order, order.orderNo);
    const authorizationFailed = payment.error;
    let refusal;
    try {
        const result = hooks('app.post.auth', 'postAuthorization', payment, order, { req, res }, postAuthorization);
        if (result && result.error) refusal = result;
    } catch (error) {
        log.error('Post-auth hook threw for MONEI order {0}', order.orderNo);
        refusal = paymentError();
    }
    if (authorizationFailed) {
        commitPostAuth(order, (current) => { current.custom.moneiPostAuth = 'refused'; });
        return complete(refusal || paymentError());
    }

    if (refusal) {
        const current = OrderMgr.getOrder(order.orderNo, order.orderToken);
        refusePayment(current, method);
        const result = commitPostAuth(order, (latest) => {
            latest.custom.moneiPostAuth = 'refused';
            return OrderMgr.failOrder(latest, true);
        });
        if (result.isError()) log.critical('Could not fail MONEI order {0} after post-auth refusal', order.orderNo);
        return complete(refusal);
    }

    const buyer = req.currentCustomer;
    if (buyer && buyer.addressBook) {
        addressHelpers.gatherShippingAddresses(order).forEach((address) => {
            if (!addressHelpers.checkIfAddressStored(address, buyer.addressBook.addresses)) {
                addressHelpers.saveAddress(address, buyer, addressHelpers.generateAddressName(address));
            }
        });
    }
    privacyCache.set('usingMultiShipping', false);

    commitPostAuth(order, (current) => { current.custom.moneiPostAuth = 'approved'; });
    moneiOrders.remember(order);
    return complete({
        error: false,
        orderID: order.orderNo,
        orderToken: order.orderToken,
        continueUrl: URLUtils.url('Monei-Pay').toString(),
    });
});

module.exports = server.exports();
