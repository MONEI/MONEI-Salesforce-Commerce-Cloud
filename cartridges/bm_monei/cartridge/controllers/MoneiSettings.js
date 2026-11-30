'use strict';

/* global response: readonly */
/* eslint no-unused-vars: ["error", { "caughtErrors": "none" }] -- SFCC 22.7 requires a catch binding. */

const PaymentMgr = require('dw/order/PaymentMgr');
const Site = require('dw/system/Site');
const Transaction = require('dw/system/Transaction');
const ISML = require('dw/template/ISML');
const CSRFProtection = require('dw/web/CSRFProtection');
const api = require('*/cartridge/scripts/monei/api');
const config = require('*/cartridge/scripts/monei/config');

const modes = [
    { id: 'test', preference: 'moneiTest' },
    { id: 'live', preference: 'moneiLive' },
];

function parameter(name) {
    return (request.httpParameterMap.get(name).stringValue || '').trim();
}

function render(notice) {
    const site = Site.current;
    const siteModes = modes.map(({ id, preference }) => ({
        id,
        accountId: site.getCustomPreferenceValue(preference + 'AccountId') || '',
        connected: config.CONNECT_ENABLED && config.isConnectKey(site.getCustomPreferenceValue(preference + 'ApiKey')),
    }));
    ISML.renderTemplate('monei/settings', Object.assign({
        mode: config.mode(),
        modes: siteModes,
        connectEnabled: config.CONNECT_ENABLED,
        hasConnection: siteModes.some(({ connected }) => connected),
        transactionType: config.transactionType(),
        onsiteMethods: config.onsiteMethods.map((id) => ({ id, enabled: config.isOnsite(id) })),
        orderIdPrefix: config.orderIdPrefix(),
        csrfName: CSRFProtection.getTokenName(),
        csrfToken: CSRFProtection.generateToken(),
    }, notice));
}

function refuse(status, errorKey) {
    response.setStatus(status);
    render({ errorKey });
}

function start() {
    render();
}

function save() {
    if (request.httpMethod !== 'POST' || !CSRFProtection.validateRequest()) {
        return refuse(403, 'settings.forbidden');
    }

    const mode = parameter('mode');
    const transactionType = parameter('transactionType');
    const orderIdPrefix = parameter('orderIdPrefix');
    if ((mode !== 'test' && mode !== 'live') || (transactionType !== 'SALE' && transactionType !== 'AUTH')
        || !/^[A-Za-z0-9_-]{0,20}$/.test(orderIdPrefix)) {
        return refuse(400, 'settings.invalid');
    }

    const site = Site.current;
    const credentials = modes.map(({ id, preference }) => ({
        id,
        preference,
        key: parameter(id + 'ApiKey'),
        storedKey: site.getCustomPreferenceValue(preference + 'ApiKey'),
        accountId: site.getCustomPreferenceValue(preference + 'AccountId'),
    }));
    if (credentials.some(({ id, key }) => {
        const prefix = `pk_${id}_`;
        return key && (!key.startsWith(prefix) || key === prefix || /\s/.test(key));
    })) {
        return refuse(400, 'settings.keyFormat');
    }
    const active = credentials.find(({ id }) => id === mode);
    if (!active.key && !active.storedKey) return refuse(400, 'settings.keyRequired');

    for (const entry of credentials) {
        const key = entry.key || (entry === active && !entry.accountId && entry.storedKey);
        if (!key) continue;

        const result = api.allowedPaymentMethods(key);
        if (result.status === 401 || result.status === 403) return refuse(400, 'settings.keyRejected');
        if (!result.ok && result.status !== 400) return refuse(503, 'settings.unreachable');

        const accountId = result.body && result.body.accountId;
        if (typeof accountId !== 'string' || !accountId.trim() || result.body.livemode !== (entry.id === 'live')) {
            return refuse(400, 'settings.accountUnverified');
        }
        entry.verifiedAccountId = accountId;
    }

    const methods = request.httpParameterMap.get('onsiteMethods');
    const onsiteMethods = config.onsiteMethods.filter((method) => methods.containsStringValue(method));
    try {
        Transaction.wrap(() => {
            site.setCustomPreferenceValue('moneiMode', mode);
            site.setCustomPreferenceValue('moneiTransactionType', transactionType);
            site.setCustomPreferenceValue('moneiOnsiteMethods', onsiteMethods);
            site.setCustomPreferenceValue('moneiOrderIdPrefix', orderIdPrefix);
            credentials.forEach(({ preference, verifiedAccountId, key, storedKey }) => {
                if (verifiedAccountId && (key || storedKey === site.getCustomPreferenceValue(preference + 'ApiKey'))) {
                    site.setCustomPreferenceValue(preference + 'AccountId', verifiedAccountId);
                }
                if (key) {
                    site.setCustomPreferenceValue(preference + 'ApiKey', key);
                    site.setCustomPreferenceValue(preference + 'SigningSecret', null);
                }
            });
        });
    } catch (error) {
        return refuse(500, 'settings.saveFailed');
    }

    const wallet = PaymentMgr.getPaymentMethod('MONEI_WALLET');
    let applePayWarning = false;
    if (wallet && wallet.isActive()) {
        const activeCredentials = config.credentials(mode);
        const host = site.httpsHostName;
        applePayWarning = !activeCredentials || !host || !api.registerApplePayDomain(activeCredentials.apiKey, host).ok;
    }
    render({ saved: true, applePayWarning });
}

start.public = true;
save.public = true;

module.exports = { Start: start, Save: save };
