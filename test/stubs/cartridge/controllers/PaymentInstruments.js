const { createServer } = require('../../server');
const server = createServer();
const nextStep = (req, res, next) => next();

server.get('AddPayment', nextStep);
server.post('SavePayment', nextStep);
server.get('DeletePayment', nextStep);

module.exports = server.exports();
