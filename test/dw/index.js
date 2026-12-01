const { resetState, installRequestGlobals, createRequestContext, withRequest } = require('./state');
const HookMgr = require('./system/HookMgr');
const LocalServiceRegistry = require('./svc/LocalServiceRegistry');
const Logger = require('./system/Logger');
const Transaction = require('./system/Transaction');

function resetDw() {
  Transaction.reset();
  HookMgr.reset();
  LocalServiceRegistry.reset();
  Logger.reset();
  resetState();
}

module.exports = { resetDw, installRequestGlobals, createRequestContext, withRequest };
