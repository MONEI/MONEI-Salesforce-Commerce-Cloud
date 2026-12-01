const hooks = new Map();

function registerHook(id, scripts) {
  hooks.set(id, scripts);
}

function hasHook(id) {
  return hooks.has(id);
}

function callHook(id, method, ...args) {
  return hooks.get(id)?.[method]?.(...args);
}

module.exports = { registerHook, hasHook, callHook, reset: () => hooks.clear() };
