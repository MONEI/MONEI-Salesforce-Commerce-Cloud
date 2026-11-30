'use strict';

const server = require('server');
const PaymentMgr = require('dw/order/PaymentMgr');
const customers = require('*/cartridge/scripts/monei/customers');

server.extend(module.superModule);

server.append('DeletePayment', function (req, res, next) {
    const buyer = req.currentCustomer && req.currentCustomer.raw;
    const uuid = req.querystring.UUID;
    if (uuid && buyer && buyer.authenticated && buyer.profile) {
        // SFRA removes the entry in route:BeforeComplete, after this append.
        const entry = buyer.profile.wallet.getPaymentInstruments('MONEI_CARD').toArray().find((item) => item.UUID === uuid);
        if (entry) customers.deletePaymentMethod(entry, buyer.profile.customerNo);
    }
    return next();
});

function blockNativeCardForm(req, res, next) {
    const nativeCard = PaymentMgr.getPaymentMethod('CREDIT_CARD');
    const moneiCard = PaymentMgr.getPaymentMethod('MONEI_CARD');
    if ((!nativeCard || !nativeCard.isActive()) && moneiCard && moneiCard.isActive()) {
        res.setStatusCode(404);
        res.json({ error: true });
        return this.emit('route:Complete', req, res);
    }
    return next();
}

server.prepend('AddPayment', blockNativeCardForm);
server.prepend('SavePayment', blockNativeCardForm);

module.exports = server.exports();
