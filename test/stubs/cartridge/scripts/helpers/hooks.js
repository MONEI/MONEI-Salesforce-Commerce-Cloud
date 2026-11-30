const HookMgr = require('../../../../dw/system/HookMgr');

module.exports = (id, method, args, defaultHook) => (
  HookMgr.hasHook(id) ? HookMgr.callHook(id, method, ...args) : defaultHook()
);
