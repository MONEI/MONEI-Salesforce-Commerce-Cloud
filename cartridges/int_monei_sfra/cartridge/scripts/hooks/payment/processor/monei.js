'use strict';

const OrderMgr = require('dw/order/OrderMgr');
const Transaction = require('dw/system/Transaction');
const Resource = require('dw/web/Resource');
const checkout = require('*/cartridge/scripts/monei/checkout');
const { isMoneiMethod } = require('*/cartridge/scripts/monei/payload');
const { findForCheckout } = require('*/cartridge/scripts/monei/wallet');

function Handle(basket, paymentInformation, paymentMethodID) {
    const info = paymentInformation || {};
    if (!isMoneiMethod(paymentMethodID) || (info.moneiMethod && info.moneiMethod !== paymentMethodID)
        || basket.totalGrossPrice.value <= 0) {
        return { error: true, fieldErrors: [], serverErrors: [Resource.msg('error.payment.not.valid', 'checkout', null)] };
    }

    Transaction.wrap(() => {
        basket.getPaymentInstruments().toArray().forEach((entry) => basket.removePaymentInstrument(entry));
        const instrument = basket.createPaymentInstrument(paymentMethodID, basket.totalGrossPrice);
        const buyer = basket.customer;
        if (paymentMethodID === 'MONEI_CARD' && buyer && buyer.registered && buyer.authenticated) {
            if (typeof info.moneiSavedCardUUID === 'string' && findForCheckout(buyer, info.moneiSavedCardUUID)) {
                instrument.custom.moneiSavedCardUUID = info.moneiSavedCardUUID;
            }
            if (info.moneiSaveCard === true) instrument.custom.moneiSaveCard = true;
        }
    });
    return { error: false };
}

function Authorize(orderNumber, instrument, paymentProcessor) {
    const order = OrderMgr.getOrder(orderNumber);
    if (!order) return { error: true };
    Transaction.wrap(() => instrument.paymentTransaction.setPaymentProcessor(paymentProcessor));
    return checkout.authorize(order, instrument, request);
}

module.exports = { Handle, Authorize };
