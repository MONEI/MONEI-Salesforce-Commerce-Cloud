const { randomUUID } = require('node:crypto');
const ArrayList = require('../util/ArrayList');
const { state } = require('../state');
const { assertActive } = require('../system/Transaction');

class CustomerPaymentInstrument {
  constructor(paymentMethod) {
    this.UUID = randomUUID();
    this.paymentMethod = paymentMethod;
    this.custom = {};
  }

  getUUID() { return this.UUID; }
  getPaymentMethod() { return this.paymentMethod; }
  setCreditCardType(value) { assertActive(); this.creditCardType = value; }
  setCreditCardNumber(value) { assertActive(); this.creditCardNumberLastDigits = value.slice(-4); }
  setCreditCardExpirationMonth(value) { assertActive(); this.creditCardExpirationMonth = value; }
  setCreditCardExpirationYear(value) { assertActive(); this.creditCardExpirationYear = value; }
  setCreditCardToken(value) { assertActive(); this.creditCardToken = value; }
}

class Wallet {
  constructor() {
    this.paymentInstruments = new ArrayList();
  }

  getPaymentInstruments(method) {
    return method === undefined
      ? this.paymentInstruments
      : new ArrayList(this.paymentInstruments.toArray().filter((entry) => entry.paymentMethod === method));
  }

  createPaymentInstrument(method) {
    const entry = new CustomerPaymentInstrument(method);
    this.paymentInstruments.add(entry);
    return entry;
  }

  removePaymentInstrument(entry) {
    this.paymentInstruments.values = this.paymentInstruments.toArray().filter((item) => item !== entry);
  }
}

function createCustomer(customerNo, fields = {}) {
  if (state.customers.has(customerNo)) throw new Error('Duplicate customer number');
  const wallet = new Wallet();
  const profile = { ...fields, customerNo, custom: fields.custom ?? {}, wallet };
  const customer = {
    authenticated: true,
    registered: true,
    profile,
    wallet,
    isAuthenticated: () => true,
    isRegistered: () => true,
    getProfile: () => profile,
    getWallet: () => wallet,
  };
  state.customers.set(customerNo, customer);
  return customer;
}

function getCustomerByCustomerNumber(customerNo) {
  return state.customers.get(customerNo) ?? null;
}

function removeCustomer(customer) {
  return state.customers.delete(customer.profile.customerNo);
}

module.exports = { createCustomer, getCustomerByCustomerNumber, removeCustomer };
