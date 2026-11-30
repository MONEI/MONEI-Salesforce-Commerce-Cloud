const { currentContext } = require('../state');

module.exports = { getRedirectOrigin: () => currentContext().request.redirectOrigin ?? null };
