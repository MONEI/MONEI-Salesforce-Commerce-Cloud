'use strict';

/* eslint no-unused-vars: ["error", { "caughtErrors": "none" }] -- SFCC 22.7 requires a catch binding. */

const Encoding = require('dw/crypto/Encoding');
const MessageDigest = require('dw/crypto/MessageDigest');
const SecureRandom = require('dw/crypto/SecureRandom');
const CustomObjectMgr = require('dw/object/CustomObjectMgr');
const PaymentMgr = require('dw/order/PaymentMgr');
const LocalServiceRegistry = require('dw/svc/LocalServiceRegistry');
const Site = require('dw/system/Site');
const Transaction = require('dw/system/Transaction');
const Bytes = require('dw/util/Bytes');
const api = require('./api');
const config = require('./config');

const clientId = 'salesforce';
const stateTtl = 20 * 60 * 1000;
const modes = ['test', 'live'];
const exchangeErrors = ['invalid_request', 'invalid_client', 'invalid_grant', 'access_denied', 'temporarily_unavailable'];
const modeErrors = ['blocked', 'ineligible', 'cap', 'not_approved', 'temporarily_unavailable'];

function base64url(bytes) {
    return Encoding.toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function challenge(verifier) {
    const sha256 = new MessageDigest(MessageDigest.DIGEST_SHA_256);
    return base64url(sha256.digestBytes(new Bytes(verifier, 'UTF-8')));
}

function form(fields) {
    return Object.keys(fields).map((name) => `${name}=${encodeURIComponent(fields[name])}`).join('&');
}

function oauthService() {
    const requestLog = 'POST /integrations/token - -';
    let responseLog = requestLog;
    return LocalServiceRegistry.createService('monei.oauth', {
        createRequest(svc, fields) {
            svc.setURL(svc.getConfiguration().getCredential().getURL().replace(/\/+$/, '') + '/integrations/token');
            svc.setRequestMethod('POST');
            svc.setAuthentication('NONE');
            svc.addHeader('Content-Type', 'application/x-www-form-urlencoded');
            return form(fields);
        },
        parseResponse(svc, client) {
            return JSON.parse(client.text);
        },
        getRequestLogMessage() {
            return requestLog;
        },
        getResponseLogMessage(client) {
            responseLog = `POST /integrations/token ${client.statusCode || '-'} -`;
            return responseLog;
        },
        filterLogMessage(message) {
            return message === responseLog ? responseLog : requestLog;
        },
    });
}

function start(redirectUri) {
    const random = new SecureRandom();
    const state = base64url(random.nextBytes(32));
    const verifier = base64url(random.nextBytes(48));
    const brokerUrl = oauthService().getConfiguration().getCredential().getURL().replace(/\/+$/, '');
    const query = form({
        client_id: clientId,
        redirect_uri: redirectUri,
        state,
        code_challenge: challenge(verifier),
        code_challenge_method: 'S256',
    });

    Transaction.wrap(() => {
        const row = CustomObjectMgr.createCustomObject('MoneiConnectState', state);
        row.custom.verifier = verifier;
        row.custom.redirectUri = redirectUri;
    });

    return `${brokerUrl}/integrations/authorize?${query}`;
}

function consumeState(state, redirectUri) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(state)) return null;

    return Transaction.wrap(() => {
        const row = CustomObjectMgr.getCustomObject('MoneiConnectState', state);
        if (!row) return null;

        const verifier = row.custom.verifier;
        const valid = row.custom.redirectUri === redirectUri && Date.now() - row.creationDate.getTime() < stateTtl;
        CustomObjectMgr.remove(row);
        return valid ? verifier : null;
    });
}

function exchange(code, verifier, redirectUri) {
    try {
        const result = oauthService().call({ code, code_verifier: verifier, client_id: clientId, redirect_uri: redirectUri });
        if (result.ok && result.object) return result.object;

        if (result.errorMessage) {
            const body = JSON.parse(result.errorMessage);
            if (body && exchangeErrors.indexOf(body.error) !== -1) return { error: body.error };
        }
    } catch (error) {
        // Neither transport errors nor broker bodies are safe to display or log.
    }
    return { error: 'temporarily_unavailable' };
}

function checkKey(mode, credentials) {
    const { apiKey, accountId, signingSecret } = credentials;
    const prefix = `mk_${mode}_`;
    if (typeof apiKey !== 'string' || !apiKey.startsWith(prefix) || apiKey === prefix || /\s/.test(apiKey)
        || typeof accountId !== 'string' || !accountId.trim() || typeof signingSecret !== 'string' || !signingSecret.trim()) {
        return 'keyRejected';
    }

    const probe = api.allowedPaymentMethods(apiKey);
    if (probe.ok || probe.status === 400) return 'connected';
    if (probe.status === 401 || probe.status === 403) return 'keyRejected';
    return 'temporarily_unavailable';
}

function writeCredentials(mode, credentials) {
    const site = Site.current;
    const preference = mode === 'test' ? 'moneiTest' : 'moneiLive';
    site.setCustomPreferenceValue(preference + 'AccountId', credentials ? credentials.accountId : null);
    site.setCustomPreferenceValue(preference + 'ApiKey', credentials ? credentials.apiKey : null);
    site.setCustomPreferenceValue(preference + 'SigningSecret', credentials ? credentials.signingSecret : null);
}

function complete(code, state, redirectUri) {
    const verifier = consumeState(state, redirectUri);
    if (!verifier) return { error: 'invalidState' };
    if (!code) return { error: 'invalid_request' };

    const previous = modes.map(config.credentials);
    const reply = exchange(code, verifier, redirectUri);
    if (exchangeErrors.indexOf(reply.error) !== -1) return { error: reply.error };

    const results = [];
    const approved = [];
    modes.forEach((mode, index) => {
        const credentials = reply[mode];
        const refusal = reply.errors && reply.errors[mode];
        if (credentials) {
            const status = checkKey(mode, credentials);
            const result = { mode, status };
            results.push(result);
            if (status === 'connected') approved.push({ result, credentials, before: previous[index] });
        } else if (refusal) {
            results.push({ mode, status: modeErrors.indexOf(refusal) !== -1 ? refusal : 'temporarily_unavailable' });
        }
    });
    if (!results.length) return { error: 'temporarily_unavailable' };

    if (approved.length) {
        Transaction.wrap(() => {
            approved.forEach(({ result, credentials, before }) => {
                const current = config.credentials(result.mode);
                // A settings save or another Connect may have committed while the broker or probe was running.
                if (Boolean(current) !== Boolean(before) || (current && (current.apiKey !== before.apiKey
                    || current.accountId !== before.accountId || current.signingSecret !== before.signingSecret))) {
                    result.status = 'temporarily_unavailable';
                } else {
                    writeCredentials(result.mode, credentials);
                }
            });
        });
    }

    const wallet = PaymentMgr.getPaymentMethod('MONEI_WALLET');
    const host = Site.current.httpsHostName;
    let applePayWarning = false;
    if (wallet && wallet.isActive()) {
        approved.filter(({ result }) => result.status === 'connected').forEach(({ credentials }) => {
            if (!host || !api.registerApplePayDomain(credentials.apiKey, host).ok) applePayWarning = true;
        });
    }
    return { results, applePayWarning };
}

function disconnect() {
    Transaction.wrap(() => {
        modes.forEach((mode) => {
            const credentials = config.credentials(mode);
            if (credentials && config.isConnectKey(credentials.apiKey)) writeCredentials(mode, null);
        });
    });
}

module.exports = { start, complete, disconnect, challenge };
