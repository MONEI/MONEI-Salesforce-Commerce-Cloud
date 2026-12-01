'use strict';

const Logger = require('dw/system/Logger');

const logger = Logger.getLogger('monei', 'monei');

module.exports = {
    debug: function () { logger.debug.apply(logger, arguments); },
    warn: function () { logger.warn.apply(logger, arguments); },
    error: function () { logger.error.apply(logger, arguments); },
    critical: function () { logger.fatal.apply(logger, arguments); },
};
