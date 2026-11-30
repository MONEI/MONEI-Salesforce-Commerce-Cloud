const { createServer } = require('../../server');
const server = createServer();

server.get('AddPayment', (req, res, next) => {
  res.render('account/payment/addPayment');
  next();
});
server.post('SavePayment', (req, res, next) => {
  res.json({ success: true });
  next();
});
server.get('DeletePayment', function (req, res, next) {
  const wallet = req.currentCustomer?.raw?.profile?.wallet;
  const entry = wallet?.getPaymentInstruments().toArray().find((card) => card.UUID === req.querystring.UUID);
  if (entry) {
    this.on('route:BeforeComplete', () => {
      wallet.removePaymentInstrument(entry);
      res.json({ UUID: entry.UUID });
    });
  } else {
    res.json({ error: true });
  }
  next();
});

module.exports = server.exports();
