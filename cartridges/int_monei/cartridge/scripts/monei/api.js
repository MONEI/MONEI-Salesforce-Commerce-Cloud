'use strict';

/* eslint no-unused-vars: ["error", { "caughtErrors": "none" }] -- SFCC 22.7 requires a catch binding. */

const LocalServiceRegistry = require('dw/svc/LocalServiceRegistry');
const System = require('dw/system/System');
const version = require('./version');

function parseJsonOrNull(text) {
    try {
        return text ? JSON.parse(text) : null;
    } catch (error) {
        return null;
    }
}

function call(key, method, route, segments = [], body, parse = JSON.parse) {
    const requestLog = `${method} ${route} - -`;
    let responseLog = requestLog;

    try {
        const service = LocalServiceRegistry.createService('monei.http', {
            createRequest(svc) {
                let index = 0;
                const path = route.replace(/\{[^}]+\}/g, () => encodeURIComponent(segments[index++]));
                svc.setURL(svc.getURL().replace(/\/+$/, '') + path);
                svc.setRequestMethod(method);
                svc.addHeader('Authorization', key);
                svc.addHeader('Content-Type', 'application/json');
                const compat = System.compatibilityMode;
                svc.addHeader('User-Agent', `MONEI/Salesforce/${version} (compat ${Math.floor(compat / 100)}.${compat % 100})`);
                return body === undefined ? null : JSON.stringify(body);
            },
            parseResponse(svc, client) {
                return client.text ? parse(client.text) : null;
            },
            getRequestLogMessage() {
                return requestLog;
            },
            getResponseLogMessage(client) {
                const status = client.statusCode || '-';
                const response = parseJsonOrNull(client.errorText || client.text);
                const requestId = response && response.requestId;
                const safeId = typeof requestId === 'string' && /^[A-Za-z0-9+/_=-]+$/.test(requestId) ? requestId : '-';
                responseLog = `${method} ${route} ${status} ${safeId}`;
                return responseLog;
            },
            filterLogMessage(message) {
                // The framework also logs the URL, which can contain a saved-card token.
                return message === responseLog ? responseLog : requestLog;
            },
        });

        const result = service.call();
        if (result.ok) return { ok: true, body: result.object };

        const status = Number(result.error);
        if (!(status >= 100 && status < 600)) return { ok: false, status: 0 };

        const error = parseJsonOrNull(result.errorMessage);
        return { ok: false, status, message: error && typeof error.message === 'string' ? error.message : undefined };
    } catch (error) {
        return { ok: false, status: 0 };
    }
}

module.exports = {
    getPayment: (key, id) => call(key, 'GET', '/payments/{id}', [id]),
    createPayment: (key, body) => call(key, 'POST', '/payments', [], body),
    capturePayment: (key, id) => call(key, 'POST', '/payments/{id}/capture', [id], {}),
    cancelPayment: (key, id) => call(key, 'POST', '/payments/{id}/cancel', [id], {}),
    refundPayment: (key, id, amount) => call(key, 'POST', '/payments/{id}/refund', [id], { amount }),
    allowedPaymentMethods: (key) => call(key, 'GET', '/allowed-payment-methods', [], undefined, parseJsonOrNull),
    registerApplePayDomain: (key, domainName) => call(key, 'POST', '/apple-pay/domains', [], { domainName }),
    createCustomer: (key, body) => call(key, 'POST', '/customers', [], body),
    getCustomer: (key, id) => call(key, 'GET', '/customers/{id}', [id]),
    deleteCustomer: (key, id) => call(key, 'DELETE', '/customers/{id}', [id]),
    deletePaymentMethod: (key, id, tokenId) => call(key, 'DELETE', '/customers/{id}/payment-methods/{tokenId}', [id, tokenId]),
};
