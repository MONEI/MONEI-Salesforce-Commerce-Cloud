const { createServer } = require('../../server');
const server = createServer();
const nextStep = (req, res, next) => next();

server.get('Start', nextStep);

module.exports = server.exports();
