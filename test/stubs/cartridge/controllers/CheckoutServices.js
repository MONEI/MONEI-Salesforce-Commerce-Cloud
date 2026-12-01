const { createServer } = require('../../server');
const BasketMgr = require('../../../dw/order/BasketMgr');
const HookMgr = require('../../../dw/system/HookMgr');
const PaymentMgr = require('../../../dw/order/PaymentMgr');
const server = createServer();

server.post('PlaceOrder', (req, res, next) => {
  res.json({ error: false });
  next();
});

server.post('SubmitPayment', function (req, res, next) {
  const form = req.paymentForm;
  const processor = PaymentMgr.getPaymentMethod(form.paymentMethod.value).paymentProcessor.ID.toLowerCase();
  const result = HookMgr.callHook(`app.payment.form.processor.${processor}`, 'processForm', req, form, {});
  if (result.serverErrors) {
    res.json({ error: true, serverErrors: result.serverErrors });
    return next();
  }
  res.setViewData(result.viewData);
  this.on('route:BeforeComplete', () => {
    const { paymentMethod, paymentInformation } = res.getViewData();
    const method = paymentMethod.value;
    if (!method) {
      res.json({ error: true, fieldErrors: [{ [paymentMethod.htmlName]: 'error.payment.not.valid' }] });
      return;
    }
    res.json(HookMgr.callHook(`app.payment.processor.${processor}`, 'Handle', BasketMgr.getCurrentBasket(), paymentInformation, method));
  });
  return next();
});

module.exports = server.exports();
