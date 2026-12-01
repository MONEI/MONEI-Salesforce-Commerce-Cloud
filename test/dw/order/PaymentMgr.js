const ArrayList = require('../util/ArrayList');
const { state } = require('../state');

function registerPaymentProcessor(ID) {
  const processor = { ID };
  state.paymentProcessors.set(ID, processor);
  return processor;
}

function getPaymentProcessor(id) {
  return state.paymentProcessors.get(id) ?? null;
}

function registerPaymentMethod(ID, { active = true, processorId } = {}) {
  const method = {
    ID,
    active,
    paymentProcessor: getPaymentProcessor(processorId),
    isActive() { return this.active; },
    getPaymentProcessor() { return this.paymentProcessor; },
  };
  state.paymentMethods.set(ID, method);
  return method;
}

function getPaymentMethod(id) {
  return state.paymentMethods.get(id) ?? null;
}

function getApplicablePaymentMethods() {
  return new ArrayList([...state.paymentMethods.values()].filter((method) => method.active));
}

module.exports = { registerPaymentProcessor, getPaymentProcessor, registerPaymentMethod, getPaymentMethod, getApplicablePaymentMethods };
