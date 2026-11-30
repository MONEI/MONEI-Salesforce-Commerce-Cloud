'use strict';

const server = require('server');
const wallet = require('*/cartridge/scripts/monei/wallet');

server.extend(module.superModule);

server.append('Begin', function (req, res, next) {
    const buyer = req.currentCustomer && req.currentCustomer.raw;
    const cards = wallet.listForCheckout(buyer).map((entry) => ({
        UUID: entry.UUID,
        creditCardType: entry.creditCardType,
        creditCardNumberLastDigits: entry.creditCardNumberLastDigits,
    }));
    res.setViewData({ moneiSavedCards: cards });

    const error = session.privacy.moneiError;
    if (error) {
        session.privacy.moneiError = null;
        res.setViewData({ moneiError: error });
    }
    return next();
});

module.exports = server.exports();
