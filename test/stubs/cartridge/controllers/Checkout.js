const { createServer } = require('../../server');
const server = createServer();
server.get('Begin', (req, res, next) => {
  res.render('checkout/checkout');
  next();
});

module.exports = server.exports();
