const { createServer } = require('../../server');
const server = createServer();
const nextStep = (req, res, next) => next();

server.get('Begin', nextStep);

module.exports = server.exports();
