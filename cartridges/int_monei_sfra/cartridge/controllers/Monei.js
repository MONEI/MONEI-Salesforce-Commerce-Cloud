'use strict';

const server = require('server');
const OrderMgr = require('dw/order/OrderMgr');
const URLUtils = require('dw/web/URLUtils');
const checkout = require('*/cartridge/scripts/monei/checkout');
const moneiOrders = require('../scripts/moneiOrders');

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

module.exports = server.exports();
