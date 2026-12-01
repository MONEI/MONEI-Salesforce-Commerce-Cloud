const { state, currentContext } = require('../state');
const { assertActive } = require('./Transaction');

module.exports = class Site {
  constructor(id) {
    this.ID = id;
    this.name = id;
    this.httpsHostName = 'storefront.example';
    this.preferences = { custom: {} };
  }

  getID() { return this.ID; }
  getName() { return this.name; }
  getHttpsHostName() { return this.httpsHostName; }
  getCustomPreferenceValue(name) {
    const value = this.preferences.custom[name] ?? null;
    return typeof value === 'string' && (name === 'moneiMode' || name === 'moneiTransactionType') ? { value } : value;
  }
  setCustomPreferenceValue(name, value) { assertActive(); this.preferences.custom[name] = value; }

  static get current() {
    const { siteId } = currentContext();
    if (!state.sites.has(siteId)) state.sites.set(siteId, new Site(siteId));
    return state.sites.get(siteId);
  }

  static getCurrent() { return Site.current; }
};
