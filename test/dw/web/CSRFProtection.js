const { randomUUID } = require('node:crypto');
const { currentContext } = require('../state');

const name = 'csrf_token';

function generateToken() {
  const token = randomUUID();
  currentContext().session.csrfToken = token;
  return token;
}

function validateRequest() {
  const { request, session } = currentContext();
  return Boolean(session.csrfToken && request.httpParameterMap[name]?.stringValue === session.csrfToken);
}

module.exports = { getTokenName: () => name, generateToken, validateRequest };
