'use strict';

function read() {
    try {
        const orders = JSON.parse(session.privacy.moneiOrders || '[]');
        return Array.isArray(orders) ? orders : [];
    } catch (error) {
        if (error.name !== 'SyntaxError') throw error;
        return [];
    }
}

function find(orderNo) {
    return read().find((entry) => entry && entry.orderNo === orderNo && entry.orderToken);
}

function remember(order) {
    const orders = read();
    orders.push({ orderNo: order.orderNo, orderToken: order.orderToken });
    session.privacy.moneiOrders = JSON.stringify(orders.slice(-5));
}

module.exports = { find, read, remember };
