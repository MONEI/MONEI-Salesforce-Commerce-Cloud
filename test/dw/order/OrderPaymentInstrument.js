const { assertActive } = require('../system/Transaction');

module.exports = class OrderPaymentInstrument {
  constructor(paymentMethod, amount) {
    this.paymentMethod = paymentMethod;
    this.custom = {};
    this.paymentTransaction = {
      amount,
      transactionID: null,
      paymentProcessor: null,
      getAmount() { return this.amount; },
      getTransactionID() { return this.transactionID; },
      setTransactionID(id) { assertActive(); this.transactionID = id; },
      setPaymentProcessor(processor) { assertActive(); this.paymentProcessor = processor; },
    };
  }

  getPaymentMethod() { return this.paymentMethod; }
  getPaymentTransaction() { return this.paymentTransaction; }
};
