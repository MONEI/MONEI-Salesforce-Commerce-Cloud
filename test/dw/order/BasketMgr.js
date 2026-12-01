const Basket = require('./Basket');
const { state, currentContext } = require('../state');

function getCurrentBasket() {
  return state.baskets.get(currentContext().sessionId) ?? null;
}

function setCurrentBasket(basket) {
  const { sessionId } = currentContext();
  if (basket === null) state.baskets.delete(sessionId);
  else state.baskets.set(sessionId, basket);
}

function getCurrentOrNewBasket() {
  const current = getCurrentBasket();
  if (current) return current;

  const basket = new Basket();
  setCurrentBasket(basket);
  return basket;
}

module.exports = { getCurrentBasket, getCurrentOrNewBasket, setCurrentBasket };
