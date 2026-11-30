'use strict';

/* eslint no-unused-vars: ["error", { "caughtErrors": "none" }] -- SFCC 22.7 requires a catch binding. */

const CustomerMgr = require('dw/customer/CustomerMgr');
const CustomObjectMgr = require('dw/object/CustomObjectMgr');
const Transaction = require('dw/system/Transaction');
const api = require('./api');
const config = require('./config');
const log = require('./log');

const type = 'MoneiCustomer';

function mappingKey(customerNo, accountId, mode) {
    return `${customerNo}_${accountId}_${mode}`;
}

function removeMapping(key, staleId) {
    Transaction.wrap(() => {
        const row = CustomObjectMgr.getCustomObject(type, key);
        if (row && row.custom.moneiCustomerId === staleId) CustomObjectMgr.remove(row);
    });
}

function deleteRemoteCustomer(key, mapping) {
    const { moneiCustomerId, accountId, mode } = mapping;
    try {
        const result = api.deleteCustomer(key, moneiCustomerId);
        if (result.ok) return true;
        if (result.status === 404) {
            log.debug('[MONEI Customers] Customer {0} already absent (account {1}, mode {2})', moneiCustomerId, accountId, mode);
            return true;
        }
        log.error('[MONEI Customers] Could not delete customer {0} (account {1}, mode {2}, HTTP {3})', moneiCustomerId, accountId, mode, result.status);
    } catch (error) {
        log.error('[MONEI Customers] Could not delete customer {0} (account {1}, mode {2})', moneiCustomerId, accountId, mode);
    }
    return false;
}

function getOrCreateCustomerId(profile, order) {
    try {
        const mode = order.custom.moneiMode || config.mode();
        const credentials = config.credentials(mode);
        if (!credentials) return null;
        const { accountId, apiKey } = credentials;
        if (!accountId) {
            log.debug('[MONEI Customers] Missing account ID in {0} mode', mode);
            return null;
        }

        const customerNo = profile.customerNo;
        const key = mappingKey(customerNo, accountId, mode);
        const stored = CustomObjectMgr.getCustomObject(type, key);
        if (stored) return stored.custom.moneiCustomerId;

        const request = { metadata: { platform: 'salesforce', platformCustomerId: String(customerNo) } };
        const name = [profile.firstName, profile.lastName].filter(Boolean).join(' ');
        const phone = profile.phoneHome || profile.phoneMobile || profile.phoneBusiness
            || (order.billingAddress && order.billingAddress.phone);
        if (profile.email) request.email = profile.email;
        if (name) request.name = name;
        if (phone) request.phone = phone;

        const result = api.createCustomer(apiKey, request);
        const id = result.ok && result.body && result.body.id;
        if (typeof id !== 'string' || !id) {
            log.error('[MONEI Customers] Could not create a customer (account {0}, mode {1}, HTTP {2})', accountId, mode, result.status || '-');
            return null;
        }

        const mapping = { customerNo, accountId, mode, moneiCustomerId: id };
        try {
            Transaction.wrap(() => {
                const row = CustomObjectMgr.createCustomObject(type, key);
                row.custom.customerNo = customerNo;
                row.custom.accountId = accountId;
                row.custom.mode = mode;
                row.custom.moneiCustomerId = id;
            });
        } catch (error) {
            let winnerId;
            try {
                const winner = CustomObjectMgr.getCustomObject(type, key);
                winnerId = winner && winner.custom.moneiCustomerId;
            } finally {
                if (winnerId !== id) deleteRemoteCustomer(apiKey, mapping);
            }
            if (winnerId) return winnerId;
            log.error('[MONEI Customers] Could not store customer {0} (account {1}, mode {2})', id, accountId, mode);
            return null;
        }

        // A profile deletion can race the remote create and miss the new mapping.
        try {
            const buyer = CustomerMgr.getCustomerByCustomerNumber(customerNo);
            if (buyer && buyer.profile) return id;
        } catch (error) {
            log.error('[MONEI Customers] Could not re-check the profile for customer {0} (account {1}, mode {2})', id, accountId, mode);
        }
        deleteRemoteCustomer(apiKey, mapping);
        try {
            removeMapping(key, id);
        } catch (error) {
            log.error('[MONEI Customers] Could not remove mapping for customer {0} (account {1}, mode {2})', id, accountId, mode);
        }
    } catch (error) {
        log.error('[MONEI Customers] Could not resolve a customer for payment');
    }
    return null;
}

function forgetCustomerId(customerNo, staleId, mode) {
    let accountId;
    try {
        mode = mode || config.mode();
        const credentials = config.credentials(mode);
        accountId = credentials && credentials.accountId;
        if (accountId) removeMapping(mappingKey(customerNo, accountId, mode), staleId);
    } catch (error) {
        log.error('[MONEI Customers] Could not forget stale customer {0} (account {1}, mode {2})', staleId, accountId, mode);
    }
}

function deletePaymentMethod(entry) {
    let mode;
    let accountId;
    let id;
    try {
        const profile = customer.profile;
        mode = entry.custom.moneiMode;
        accountId = entry.custom.moneiAccountId;
        const token = entry.creditCardToken;
        if (!profile || !accountId || !token) return;
        const row = CustomObjectMgr.getCustomObject(type, mappingKey(profile.customerNo, accountId, mode));
        if (!row) return;
        id = row.custom.moneiCustomerId;
        const credentials = config.credentials(mode);
        if (!credentials || credentials.accountId !== accountId) {
            log.error('[MONEI Customers] No key to delete a method for customer {0} (account {1}, mode {2})', id, accountId, mode);
            return;
        }
        const result = api.deletePaymentMethod(credentials.apiKey, id, token);
        if (result.ok) return;
        const level = result.status === 404 ? 'debug' : (result.status === 409 ? 'warn' : 'error');
        log[level]('[MONEI Customers] Could not delete a method for customer {0} (account {1}, mode {2}, HTTP {3})', id, accountId, mode, result.status);
    } catch (error) {
        log.error('[MONEI Customers] Could not delete a method for customer {0} (account {1}, mode {2})', id, accountId, mode);
    }
}

function deleteCustomer(customerNo) {
    try {
        const rows = CustomObjectMgr.queryCustomObjects(type, 'custom.customerNo = {0}', null, customerNo);
        try {
            while (rows.hasNext()) {
                const mapping = rows.next().custom;
                const { moneiCustomerId, accountId, mode } = mapping;
                try {
                    const credentials = config.credentials(mode);
                    if (!credentials || credentials.accountId !== accountId) {
                        log.error('[MONEI Customers] No key to delete customer {0} (account {1}, mode {2})', moneiCustomerId, accountId, mode);
                        continue;
                    }
                    if (deleteRemoteCustomer(credentials.apiKey, mapping)) {
                        removeMapping(mappingKey(customerNo, accountId, mode), moneiCustomerId);
                    }
                } catch (error) {
                    log.error('[MONEI Customers] Could not finish deleting customer {0} (account {1}, mode {2})', moneiCustomerId, accountId, mode);
                }
            }
        } finally {
            rows.close();
        }
    } catch (error) {
        log.error('[MONEI Customers] Could not read customer mappings for deletion');
    }
}

module.exports = { getOrCreateCustomerId, forgetCustomerId, deletePaymentMethod, deleteCustomer };
