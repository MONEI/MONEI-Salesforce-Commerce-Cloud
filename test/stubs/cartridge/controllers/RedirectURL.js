const { createServer } = require('../../server');
const server = createServer();
const nextStep = (req, res, next) => {
  res.redirect('/storefront-redirect');
  return next();
};

server.get('Start', nextStep);

module.exports = server.exports();
