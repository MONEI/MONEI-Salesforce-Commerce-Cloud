'use strict';

const Site = require('dw/system/Site');

const onsiteMethods = ['MONEI_CARD', 'MONEI_BIZUM', 'MONEI_PAYPAL', 'MONEI_WALLET'];

function mode() {
    const preference = Site.current.getCustomPreferenceValue('moneiMode');
    return (preference && preference.value) === 'live' ? 'live' : 'test';
}

function credentialPreference(mode) {
    return mode === 'live' ? 'moneiLive' : 'moneiTest';
}

function credentials(selectedMode) {
    if (selectedMode !== 'live' && selectedMode !== 'test') return null;

    const site = Site.current;
    const preference = credentialPreference(selectedMode);
    const apiKey = site.getCustomPreferenceValue(preference + 'ApiKey');
    if (!apiKey) return null;

    return {
        accountId: site.getCustomPreferenceValue(preference + 'AccountId'),
        apiKey,
        signingSecret: site.getCustomPreferenceValue(preference + 'SigningSecret'),
    };
}

function isKeyFormat(key, prefix) {
    return typeof key === 'string' && key.startsWith(prefix) && key !== prefix && !/\s/.test(key);
}

function isConnectKey(key) {
    return typeof key === 'string' && key.startsWith('mk_');
}

function transactionType() {
    const preference = Site.current.getCustomPreferenceValue('moneiTransactionType');
    return (preference && preference.value) === 'AUTH' ? 'AUTH' : 'SALE';
}

function isOnsite(method) {
    const configured = Site.current.getCustomPreferenceValue('moneiOnsiteMethods');
    return onsiteMethods.indexOf(method) !== -1 && Array.from(configured || []).indexOf(method) !== -1;
}

function orderIdPrefix() {
    return Site.current.getCustomPreferenceValue('moneiOrderIdPrefix') || '';
}

module.exports = {
    mode, credentials, credentialPreference, isKeyFormat, isConnectKey, transactionType, isOnsite,
    onsiteMethods, orderIdPrefix, CONNECT_ENABLED: false,
};
