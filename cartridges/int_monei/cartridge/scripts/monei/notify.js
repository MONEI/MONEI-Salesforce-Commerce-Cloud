'use strict';

/* eslint no-unused-vars: ["error", { "caughtErrors": "none" }] -- SFCC 22.7 requires a catch binding. */

const Order = require('dw/order/Order');
const OrderMgr = require('dw/order/OrderMgr');
const api = require('./api');
const config = require('./config');
const log = require('./log');
const signature = require('./signature');
const { sync } = require('./sync');

function fallbackOrder(orderId) {
    const prefix = config.orderIdPrefix();
    if (typeof orderId !== 'string' || !orderId.startsWith(prefix) || orderId.length === prefix.length) return null;

    try {
        const order = OrderMgr.getOrder(orderId.slice(prefix.length));
        return order && order.status.value === Order.ORDER_STATUS_CREATED && order.custom.moneiOrderId ? order : null;
    } catch (error) {
        if (error.name === 'SecurityException' || String(error.message).includes('Unauthorized access to order')) return null;
        throw error;
    }
}

function verifiedOrder(metadata) {
    if (!metadata || typeof metadata.sfccOrderNo !== 'string' || !metadata.sfccOrderNo
        || typeof metadata.sfccOrderToken !== 'string' || !metadata.sfccOrderToken) return null;
    return OrderMgr.getOrder(metadata.sfccOrderNo, metadata.sfccOrderToken);
}

function handle(rawBody, header) {
    let body;
    try {
        body = JSON.parse(rawBody);
    } catch (error) {
        return { status: 400, path: null };
    }
    if (!body || typeof body.id !== 'string' || !body.id) return { status: 400, path: null };

    const mode = typeof body.livemode === 'boolean' ? (body.livemode ? 'live' : 'test') : null;
    let credentials = config.credentials(mode);
    const verified = signature.verify(rawBody, header, credentials).ok;
    const path = verified ? 'verified' : 'fallback';
    let order;
    if (!verified) {
        order = fallbackOrder(body.orderId);
        if (!order) {
            log.warn('Unverified MONEI callback has no eligible order');
            return { status: 200, path };
        }
        credentials = config.credentials(order.custom.moneiMode);
        if (!credentials) {
            log.critical('Missing MONEI credentials for order {0}', order.orderNo);
            return { status: 200, path };
        }
    }

    const result = api.getPayment(credentials.apiKey, body.id);
    if (!result.ok) {
        if (result.status === 0 || result.status === 409 || result.status === 429 || result.status >= 500) {
            log.error('MONEI callback payment lookup failed (HTTP status {0})', result.status);
            return { status: 503, path };
        }
        const report = verified ? log.critical : log.warn;
        report('MONEI callback payment lookup refused (HTTP status {0})', result.status);
        return { status: 200, path };
    }

    const payment = result.body;
    if (!payment) return { status: 503, path };
    if (verified) {
        if (payment.livemode !== (mode === 'live')) {
            log.critical('MONEI callback mode does not match fetched payment');
            return { status: 200, path };
        }
        order = verifiedOrder(payment.metadata);
        if (!order) return { status: 200, path };
    }

    try {
        const result = sync(order, { payment, untrusted: !verified });
        return { status: result.postAuthPending ? 503 : 200, path };
    } catch (error) {
        if (error.name !== 'ConflictError') throw error;
        return { status: 503, path };
    }
}

module.exports = { handle };
