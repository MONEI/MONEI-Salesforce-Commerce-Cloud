module.exports = class Money {
  constructor(value, currencyCode) {
    this.value = value;
    this.currencyCode = currencyCode;
  }

  getValue() { return this.value; }
  getCurrencyCode() { return this.currencyCode; }
};
