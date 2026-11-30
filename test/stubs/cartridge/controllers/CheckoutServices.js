const { createServer } = require('../../server');
const server = createServer();
const nextStep = (req, res, next) => next();

server.post('PlaceOrder', nextStep);
server.post('SubmitPayment', nextStep);

module.exports = server.exports();
