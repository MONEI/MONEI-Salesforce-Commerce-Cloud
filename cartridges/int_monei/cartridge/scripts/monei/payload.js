'use strict';

/* eslint no-unused-vars: ["error", { "caughtErrors": "none" }] -- SFCC 22.7 requires a catch binding. */

const Site = require('dw/system/Site');
const Currency = require('dw/util/Currency');
const URLUtils = require('dw/web/URLUtils');
const config = require('./config');
const customers = require('./customers');
const log = require('./log');

const paymentMethods = {
    MONEI_CARD: ['card'],
    MONEI_BIZUM: ['bizum'],
    MONEI_PAYPAL: ['paypal'],
    MONEI_WALLET: ['applePay', 'googlePay'],
    MONEI_MBWAY: ['mbway'],
    MONEI_MULTIBANCO: ['multibanco'],
};

function isMoneiMethod(method) {
    return Object.prototype.hasOwnProperty.call(paymentMethods, method);
}

function unsendablePayment(reason) {
    const error = new Error(reason);
    error.name = 'UnsendablePayment';
    error.reason = reason;
    return error;
}

function omitEmpty(fields) {
    const result = {};
    Object.keys(fields).forEach((key) => {
        const value = typeof fields[key] === 'string' ? fields[key].trim() : fields[key];
        if (value) result[key] = value;
    });
    return Object.keys(result).length ? result : undefined;
}

function addressDetails(address, email) {
    if (!address) return undefined;

    return omitEmpty({
        name: [address.firstName, address.lastName].filter(Boolean).join(' '),
        email,
        phone: address.phone,
        company: address.companyName,
        address: omitEmpty({
            country: address.countryCode && address.countryCode.value,
            city: address.city,
            line1: address.address1,
            line2: address.address2,
            zip: address.postalCode,
            state: address.stateCode,
        }),
    });
}

function savedCardToken(buyer, uuid, mode = config.mode()) {
    if (!uuid || !buyer || !buyer.registered || !buyer.authenticated || !buyer.profile) return undefined;
    const credentials = config.credentials(mode);
    if (!credentials || !credentials.accountId) return undefined;

    const card = buyer.profile.wallet.getPaymentInstruments('MONEI_CARD').toArray().find((entry) => (
        entry.UUID === uuid && entry.creditCardToken && entry.custom.moneiMode === mode
        && entry.custom.moneiAccountId === credentials.accountId
    ));
    return card && card.creditCardToken;
}

function orderIdFor(order) {
    const stored = order.custom.moneiOrderId;
    const prefix = config.orderIdPrefix();
    const orderId = stored || prefix + order.orderNo;
    if ((!stored && !/^[A-Za-z0-9_-]{0,20}$/.test(prefix)) || !/^[A-Za-z0-9_@./#&+-]{1,40}$/.test(orderId)) {
        throw unsendablePayment('Invalid orderId');
    }
    return orderId;
}

function build(order, request) {
    const currencyCode = order.currencyCode;
    const currency = Currency.getCurrency(currencyCode);
    if (!currency || currency.getDefaultFractionDigits() !== 2) {
        throw unsendablePayment('Currency must have two decimal places');
    }

    const amount = Math.round(order.totalGrossPrice.value * 100);
    if (!Number.isSafeInteger(amount) || amount <= 0) throw unsendablePayment('Amount must be a positive minor-unit integer');

    const instrument = order.getPaymentInstruments().toArray().find((entry) => isMoneiMethod(entry.paymentMethod));
    if (!instrument) throw unsendablePayment('Order has no MONEI payment instrument');

    const method = instrument.paymentMethod;
    const deferred = method === 'MONEI_MBWAY' || method === 'MONEI_MULTIBANCO';
    const returnUrl = URLUtils.https('Monei-Return', 'orderID', order.orderNo).toString();
    const payload = {
        amount,
        currency: currencyCode,
        orderId: orderIdFor(order),
        description: `${Site.current.name} - #${order.orderNo}`,
        completeUrl: returnUrl,
        failUrl: returnUrl,
        cancelUrl: returnUrl,
        callbackUrl: URLUtils.https('Monei-Notify').toString(),
        allowedPaymentMethods: paymentMethods[method].slice(),
        transactionType: deferred || method === 'MONEI_BIZUM' ? 'SALE' : (order.custom.moneiTransactionType || config.transactionType()),
        metadata: { sfccOrderNo: order.orderNo, sfccOrderToken: order.orderToken },
    };

    if (!deferred) payload.expireAt = Math.floor(Date.now() / 1000) + 3600;

    const email = order.customerEmail;
    const billing = addressDetails(order.billingAddress, email);
    const shipping = addressDetails(order.defaultShipment && order.defaultShipment.shippingAddress, email);
    const buyerDetails = omitEmpty({
        email,
        name: order.customerName || (billing && billing.name) || (shipping && shipping.name),
        phone: (billing && billing.phone) || (shipping && shipping.phone),
    });
    const language = (request.locale || '').split(/[_-]/)[0];
    const sessionDetails = omitEmpty({
        ip: request.httpRemoteAddress,
        userAgent: request.httpUserAgent,
        lang: /^[a-z]{2}$/.test(language) ? language : undefined,
    });
    if (billing) payload.billingDetails = billing;
    if (shipping) payload.shippingDetails = shipping;
    if (buyerDetails) payload.customer = buyerDetails;
    if (sessionDetails) payload.sessionDetails = sessionDetails;

    const buyer = order.customer;
    if (method === 'MONEI_CARD' && buyer && buyer.registered && buyer.authenticated) {
        const uuid = instrument.custom.moneiSavedCardUUID;
        if (uuid) {
            const token = savedCardToken(buyer, uuid, order.custom.moneiMode || config.mode());
            if (token) payload.paymentToken = token;
        } else if (instrument.custom.moneiSaveCard) {
            payload.generatePaymentToken = true;
        }
    }

    return payload;
}

function linkCustomer(order, body) {
    try {
        const buyer = order.customer;
        if (buyer && buyer.registered && buyer.authenticated && buyer.profile) {
            const profile = buyer.profile;
            const customerNo = profile.customerNo;
            const id = customers.getOrCreateCustomerId(profile, order);
            if (id) {
                body.customerId = id;
                return customerNo;
            }
        }
    } catch (error) {
        log.error('[MONEI Customers] Could not link the order customer');
    }
    delete body.generatePaymentToken;
    return null;
}

module.exports = { build, isMoneiMethod, linkCustomer, orderIdFor, savedCardToken };
