const Money = require('../value/Money');
const ArrayList = require('../util/ArrayList');
const OrderPaymentInstrument = require('./OrderPaymentInstrument');

module.exports = class Basket {
  constructor({ amount = 0, currencyCode = 'EUR', ...fields } = {}) {
    this.currencyCode = currencyCode;
    this.totalGrossPrice = new Money(amount, currencyCode);
    this.paymentInstruments = new ArrayList();
    this.productLineItems = new ArrayList();
    this.custom = {};
    Object.assign(this, fields);
  }

  getCurrencyCode() { return this.currencyCode; }
  getTotalGrossPrice() { return this.totalGrossPrice; }

  getPaymentInstruments(method) {
    return method === undefined
      ? this.paymentInstruments
      : new ArrayList(this.paymentInstruments.toArray().filter((item) => item.paymentMethod === method));
  }

  createPaymentInstrument(method, amount) {
    const instrument = new OrderPaymentInstrument(method, amount);
    this.paymentInstruments.add(instrument);
    return instrument;
  }

  removePaymentInstrument(instrument) {
    this.paymentInstruments.values = this.paymentInstruments.toArray().filter((item) => item !== instrument);
  }
};
