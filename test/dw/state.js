const { AsyncLocalStorage } = require('node:async_hooks');

const state = {
  baskets: new Map(),
  customers: new Map(),
  customObjects: new Map(),
  orders: new Map(),
  paymentMethods: new Map(),
  paymentProcessors: new Map(),
  sites: new Map(),
};
const requests = new AsyncLocalStorage();

function createRequestContext({ storefront = false, sessionId = 'default' } = {}) {
  const cache = new Map();
  return {
    storefront,
    sessionId,
    siteId: 'RefArch',
    session: {
      privacy: {},
      privacyCache: {
        get: (key) => cache.get(key),
        set: (key, value) => cache.set(key, value),
      },
    },
    request: {
      custom: {},
      locale: 'en_US',
      set httpHeaders(headers) {
        this.headers = Object.fromEntries(
          Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
        );
      },
      get httpHeaders() {
        return this.headers;
      },
      setLocale(locale) {
        this.locale = locale;
        return true;
      },
      httpParameterMap: {},
      headers: {},
    },
  };
}

let defaultContext = createRequestContext();

function currentContext() {
  return requests.getStore() ?? defaultContext;
}

function withRequest(context, callback) {
  return requests.run(context, callback);
}

function installRequestGlobals() {
  for (const property of ['request', 'session']) {
    Object.defineProperty(globalThis, property, {
      configurable: true,
      get: () => currentContext()[property],
    });
  }
}

function resetState() {
  Object.values(state).forEach((records) => records.clear());
  defaultContext = createRequestContext();
}

module.exports = { state, currentContext, createRequestContext, withRequest, installRequestGlobals, resetState };
