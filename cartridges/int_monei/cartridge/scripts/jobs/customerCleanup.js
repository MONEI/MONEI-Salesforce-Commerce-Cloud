'use strict';

/* eslint no-unused-vars: ["error", { "caughtErrors": "none" }] -- SFCC 22.7 requires a catch binding. */

const CustomerMgr = require('dw/customer/CustomerMgr');
const CustomObjectMgr = require('dw/object/CustomObjectMgr');
const Status = require('dw/system/Status');
const customers = require('../monei/customers');
const log = require('../monei/log');

function execute() {
    const missing = new Set();
    try {
        const rows = CustomObjectMgr.getAllCustomObjects('MoneiCustomer');
        try {
            while (rows.hasNext()) {
                const { customerNo, moneiCustomerId, accountId, mode } = rows.next().custom;
                if (missing.has(customerNo)) continue;
                try {
                    const buyer = CustomerMgr.getCustomerByCustomerNumber(customerNo);
                    if (!buyer || !buyer.profile) missing.add(customerNo);
                } catch (error) {
                    log.error('[MONEI Customers] Could not check the profile for customer {0} (account {1}, mode {2})', moneiCustomerId, accountId, mode);
                }
            }
        } finally {
            rows.close();
        }
    } catch (error) {
        log.error('[MONEI Customers] Could not scan mappings for cleanup');
        return new Status(Status.ERROR);
    }

    missing.forEach((customerNo) => customers.deleteCustomer(customerNo));
    return new Status(Status.OK);
}

module.exports = { execute };
