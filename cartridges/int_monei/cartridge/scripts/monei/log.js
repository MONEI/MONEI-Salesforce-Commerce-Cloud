'use strict';

const Logger = require('dw/system/Logger');

const logger = Logger.getLogger('monei', 'monei');

module.exports = {
    debug: (...args) => logger.debug(...args),
    info: (...args) => logger.info(...args),
    warn: (...args) => logger.warn(...args),
    error: (...args) => logger.error(...args),
    critical: (...args) => logger.fatal(...args),
};
