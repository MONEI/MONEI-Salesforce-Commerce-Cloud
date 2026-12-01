'use strict';

const COHelpers = require('*/cartridge/scripts/checkout/checkoutHelpers');

function orderPlaced(order) {
    request.setLocale(order.customerLocaleID);
    COHelpers.sendConfirmationEmail(order, order.customerLocaleID);
}

module.exports = { orderPlaced };
