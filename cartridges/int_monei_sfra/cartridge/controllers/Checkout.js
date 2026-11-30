'use strict';

const server = require('server');

server.extend(module.superModule);

server.append('Begin', function (req, res, next) {
    const error = session.privacy.moneiError;
    if (error) {
        session.privacy.moneiError = null;
        res.setViewData({ moneiError: error });
    }
    return next();
});

module.exports = server.exports();
