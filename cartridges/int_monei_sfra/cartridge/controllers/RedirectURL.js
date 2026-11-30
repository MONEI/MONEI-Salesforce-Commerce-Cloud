'use strict';

/* global response: readonly */

const server = require('server');
const URLRedirectMgr = require('dw/web/URLRedirectMgr');
const applePayDomainAssociation = require('../scripts/monei/applePayDomainAssociation');

server.extend(module.superModule);

server.prepend('Start', function (req, res, next) {
    if (URLRedirectMgr.getRedirectOrigin() !== '/.well-known/apple-developer-merchantid-domain-association') {
        return next();
    }

    response.setStatus(200);
    response.setContentType('text/plain');
    response.getWriter().print(applePayDomainAssociation);
});

module.exports = server.exports();
