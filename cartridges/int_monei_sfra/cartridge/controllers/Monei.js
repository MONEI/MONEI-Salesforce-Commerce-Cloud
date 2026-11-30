'use strict';

const server = require('server');
const OrderMgr = require('dw/order/OrderMgr');
const URLUtils = require('dw/web/URLUtils');
const checkout = require('*/cartridge/scripts/monei/checkout');
const config = require('*/cartridge/scripts/monei/config');
const notify = require('*/cartridge/scripts/monei/notify');
const { isMoneiMethod } = require('*/cartridge/scripts/monei/payload');
const { fetchPayment, matchesOrder } = require('*/cartridge/scripts/monei/sync');
const moneiOrders = require('../scripts/moneiOrders');

server.use('Pay', server.middleware.https, function (req, res, next) {
    const posted = req.httpMethod === 'POST';
    if (!posted && req.httpMethod !== 'GET') {
        res.setStatusCode(405);
        res.json({});
        return next();
    }

    const orderID = posted ? req.form.orderID : req.querystring.orderID;
    const pair = moneiOrders.read().find((entry) => entry && entry.orderNo === orderID && entry.orderToken);
    const order = pair && (!posted || req.form.orderToken === pair.orderToken)
        && OrderMgr.getOrder(pair.orderNo, pair.orderToken);
    if (!order) {
        res.setStatusCode(404);
        res.json({});
        return next();
    }

    const instrument = order.getPaymentInstruments().toArray().find((entry) => isMoneiMethod(entry.paymentMethod));
    const paymentId = instrument && instrument.paymentTransaction.transactionID;
    const payment = fetchPayment(order, paymentId);
    if (!payment || !matchesOrder(order, payment, paymentId)) {
        res.render('monei/pending', { orderNo: order.orderNo });
        return next();
    }

    const returnUrl = URLUtils.https('Monei-Return', 'orderID', order.orderNo);
    const action = payment.nextAction;
    const method = instrument.paymentMethod;
    if (action && action.type === 'CONFIRM' && config.isOnsite(method)) {
        const language = (request.locale || '').split(/[_-]/)[0];
        res.render('monei/pay', {
            paymentId,
            method,
            language: /^[a-z]{2}$/.test(language) ? language : 'en',
            transactionType: order.custom.moneiTransactionType,
            returnUrl: returnUrl.toString(),
        });
    } else {
        res.redirect((action && action.redirectUrl) || returnUrl);
    }
    return next();
});

server.get('Return', server.middleware.https, function (req, res, next) {
    const orderID = req.querystring.orderID;
    const pair = moneiOrders.read().find((entry) => entry && entry.orderNo === orderID && entry.orderToken);
    const order = pair && OrderMgr.getOrder(pair.orderNo, pair.orderToken);
    if (!order) {
        res.render('monei/neutral');
        return next();
    }

    const result = checkout.returnOutcome(order);
    if (result.outcome === 'placed') {
        res.render('monei/confirmRedirect', {
            orderID: order.orderNo,
            orderToken: order.orderToken,
            confirmUrl: URLUtils.https('Order-Confirm').toString(),
        });
    } else if (result.outcome === 'failed') {
        if (result.basketReopened) {
            session.privacy.moneiError = 'error.payment.failed';
            res.redirect(URLUtils.url('Checkout-Begin', 'stage', 'payment'));
        } else {
            res.render('monei/failed');
        }
    } else {
        res.render('monei/pending', { orderNo: order.orderNo });
    }
    return next();
});

server.post('Notify', server.middleware.https, function (req, res, next) {
    const result = notify.handle(request.httpParameterMap.requestBodyAsString, request.httpHeaders['monei-signature']);
    res.setStatusCode(result.status);
    res.json({});
    return next();
});

module.exports = server.exports();
