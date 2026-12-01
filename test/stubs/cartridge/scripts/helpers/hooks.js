const HookMgr = require('../../../../dw/system/HookMgr');

module.exports = (id, method, ...args) => {
  const defaultHook = args.pop();
  return HookMgr.hasHook(id) ? HookMgr.callHook(id, method, ...args.flat()) : defaultHook(...args.flat());
};
