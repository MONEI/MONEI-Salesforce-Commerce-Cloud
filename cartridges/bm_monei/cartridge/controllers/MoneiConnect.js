'use strict';

/* global response: readonly */
/* eslint no-unused-vars: ["error", { "caughtErrors": "none" }] -- SFCC 22.7 requires a catch binding. */

const ISML = require('dw/template/ISML');
const CSRFProtection = require('dw/web/CSRFProtection');
const URLUtils = require('dw/web/URLUtils');
const config = require('*/cartridge/scripts/monei/config');
const connect = require('*/cartridge/scripts/monei/connect');

function callbackUrl() {
    return URLUtils.https('MoneiConnect-Callback').toString();
}

function render(result, status = 200) {
    response.setExpires(0);
    response.setHttpHeader('Referrer-Policy', 'no-referrer');
    response.setStatus(status);
    ISML.renderTemplate('monei/connectResult', result);
}

function start() {
    if (!config.CONNECT_ENABLED) return response.setStatus(404);
    if (request.httpMethod !== 'POST' || !CSRFProtection.validateRequest()) return render({ error: 'forbidden' }, 403);

    try {
        const redirectUri = callbackUrl();
        if (!/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?\/on\/demandware\.store\/Sites-Site\/default\/MoneiConnect-Callback$/.test(redirectUri)) {
            return render({ error: 'callbackUrl' }, 400);
        }
        response.redirect(connect.start(redirectUri));
    } catch (error) {
        return render({ error: 'temporarily_unavailable' }, 503);
    }
}

function callback() {
    if (!config.CONNECT_ENABLED) return response.setStatus(404);
    if (request.httpMethod !== 'GET') return render({ error: 'invalid_request' }, 400);

    try {
        const code = request.httpParameterMap.get('code').stringValue;
        const state = request.httpParameterMap.get('state').stringValue;
        const result = connect.complete(code, state, callbackUrl());
        const status = result.error === 'temporarily_unavailable' ? 503 : (result.error ? 400 : 200);
        render(result, status);
    } catch (error) {
        return render({ error: 'temporarily_unavailable' }, 503);
    }
}

function disconnect() {
    if (!config.CONNECT_ENABLED) return response.setStatus(404);
    if (request.httpMethod !== 'POST' || !CSRFProtection.validateRequest()) return render({ error: 'forbidden' }, 403);

    try {
        connect.disconnect();
        response.redirect(URLUtils.url('MoneiSettings-Start'));
    } catch (error) {
        return render({ error: 'temporarily_unavailable' }, 503);
    }
}

start.public = true;
callback.public = true;
disconnect.public = true;

module.exports = { Start: start, Callback: callback, Disconnect: disconnect };
