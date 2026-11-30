const HookMgr = require('../../../../dw/system/HookMgr');
const OrderMgr = require('../../../../dw/order/OrderMgr');
const PaymentMgr = require('../../../../dw/order/PaymentMgr');

function handlePayments(order, orderNo) {
  for (const instrument of order.getPaymentInstruments()) {
    const processor = PaymentMgr.getPaymentMethod(instrument.paymentMethod)?.paymentProcessor;
    if (!processor) continue;
    const result = HookMgr.callHook(`app.payment.processor.${processor.ID.toLowerCase()}`, 'Authorize', orderNo, instrument, processor);
    if (!result?.error) continue;
    OrderMgr.failOrder(order, true);
    return result;
  }
  return { error: false };
}

module.exports = {
  createOrder: (basket) => OrderMgr.createOrder(basket),
  handlePayments,
  validatePayment: () => ({ error: false }),
  calculatePaymentTransaction: () => ({ error: false }),
  sendConfirmationEmail: () => {},
};
