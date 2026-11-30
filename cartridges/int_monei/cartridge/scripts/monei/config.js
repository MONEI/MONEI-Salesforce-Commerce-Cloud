'use strict';

const Site = require('dw/system/Site');

const onsiteMethods = ['MONEI_CARD', 'MONEI_BIZUM', 'MONEI_PAYPAL', 'MONEI_WALLET'];

function mode() {
    const preference = Site.current.getCustomPreferenceValue('moneiMode');
    return (preference && (preference.value || preference)) === 'live' ? 'live' : 'test';
}

function credentials(selectedMode) {
    if (selectedMode !== 'live' && selectedMode !== 'test') return null;

    const site = Site.current;
    const live = selectedMode === 'live';
    const apiKey = live ? site.getCustomPreferenceValue('moneiLiveApiKey') : site.getCustomPreferenceValue('moneiTestApiKey');
    if (!apiKey) return null;

    return {
        accountId: live ? site.getCustomPreferenceValue('moneiLiveAccountId') : site.getCustomPreferenceValue('moneiTestAccountId'),
        apiKey,
        signingSecret: live ? site.getCustomPreferenceValue('moneiLiveSigningSecret') : site.getCustomPreferenceValue('moneiTestSigningSecret'),
    };
}

function isConnectKey(key) {
    return typeof key === 'string' && key.startsWith('mk_');
}

function transactionType() {
    const preference = Site.current.getCustomPreferenceValue('moneiTransactionType');
    return (preference && (preference.value || preference)) === 'AUTH' ? 'AUTH' : 'SALE';
}

function isOnsite(method) {
    const configured = Site.current.getCustomPreferenceValue('moneiOnsiteMethods');
    return onsiteMethods.indexOf(method) !== -1 && Array.from(configured || []).indexOf(method) !== -1;
}

function orderIdPrefix() {
    return Site.current.getCustomPreferenceValue('moneiOrderIdPrefix') || '';
}

module.exports = { mode, credentials, isConnectKey, transactionType, isOnsite, onsiteMethods, orderIdPrefix, CONNECT_ENABLED: false };
