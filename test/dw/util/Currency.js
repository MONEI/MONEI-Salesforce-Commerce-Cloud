const currencies = new Map(Intl.supportedValuesOf('currency').map((code) => [
  code,
  new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits,
]));

module.exports = class Currency {
  constructor(currencyCode) {
    this.currencyCode = currencyCode;
    this.defaultFractionDigits = currencies.get(currencyCode);
  }

  getCurrencyCode() { return this.currencyCode; }
  getDefaultFractionDigits() { return this.defaultFractionDigits; }

  static getCurrency(code) {
    return currencies.has(code) ? new Currency(code) : null;
  }
};
