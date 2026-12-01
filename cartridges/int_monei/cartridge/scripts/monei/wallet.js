'use strict';

const Transaction = require('dw/system/Transaction');
const config = require('./config');
const log = require('./log');

function saveFromPayment(order, payment) {
    const token = payment.paymentToken;
    const accountId = payment.accountId;
    const customerId = payment.customerId;
    const card = payment.paymentMethod && payment.paymentMethod.card;
    if (typeof token !== 'string' || !token.trim() || !accountId || !card
        || typeof customerId !== 'string' || !customerId.trim()
        || typeof card.brand !== 'string' || !card.brand || !/^\d{4}$/.test(card.last4)
        || !Number.isFinite(card.expiration) || card.expiration <= 0) return;
    const expiry = new Date(card.expiration * 1000);
    if (!Number.isFinite(expiry.getTime())) return;

    try {
        const buyer = order.customer;
        if (!buyer || !buyer.registered || !buyer.profile) return;
        const instrument = order.getPaymentInstruments('MONEI_CARD').toArray()[0];
        if (!instrument || !instrument.custom.moneiSaveCard) return;

        for (let attempt = 0; attempt < 2; attempt++) {
            let writesComplete = false;
            try {
                Transaction.wrap(() => {
                    if (!instrument.custom.moneiSaveCard) return;
                    let wallet = buyer.profile.wallet;
                    if (!wallet.getPaymentInstruments().toArray().some((entry) => entry.creditCardToken === token)) {
                        let entry = wallet.createPaymentInstrument('MONEI_CARD');
                        entry.setCreditCardType(card.brand);
                        entry.setCreditCardNumber(`************${card.last4}`);
                        entry.setCreditCardExpirationMonth(expiry.getUTCMonth() + 1);
                        entry.setCreditCardExpirationYear(expiry.getUTCFullYear());
                        entry.setCreditCardToken(token);
                        entry.custom.moneiMode = order.custom.moneiMode;
                        entry.custom.moneiAccountId = accountId;
                        entry.custom.moneiCustomerId = customerId;
                    }
                    // A replay must not restore a card the buyer removed after saving it.
                    instrument.custom.moneiSaveCard = false;
                    writesComplete = true;
                });
                return;
            } catch (error) {
                if (!writesComplete || attempt === 1) throw error;
            }
        }
    } catch (error) {
        log.error('Could not save MONEI card for order {0}', order.orderNo);
    }
}

function listForCheckout(buyer, mode) {
    if (!buyer || !buyer.registered || !buyer.authenticated || !buyer.profile) return [];
    if (mode === undefined) mode = config.mode();
    const credentials = config.credentials(mode);
    if (!credentials || !credentials.accountId) return [];

    return buyer.profile.wallet.getPaymentInstruments('MONEI_CARD').toArray().filter((entry) => (
        entry.creditCardToken && entry.custom.moneiCustomerId && entry.custom.moneiMode === mode && entry.custom.moneiAccountId === credentials.accountId
    ));
}

function findForCheckout(buyer, uuid, mode) {
    if (!uuid) return undefined;
    return listForCheckout(buyer, mode).find((entry) => entry.UUID === uuid);
}

module.exports = { saveFromPayment, listForCheckout, findForCheckout };
