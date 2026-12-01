const CSRFProtection = require('../../../../dw/web/CSRFProtection');

function validateRequest(req, res, next) {
  if (!CSRFProtection.validateRequest()) {
    res.setStatusCode(403);
    return;
  }
  next();
}

function generateToken(req, res, next) {
  res.setViewData({ csrf: { tokenName: CSRFProtection.getTokenName(), token: CSRFProtection.generateToken() } });
  next();
}

module.exports = { generateToken, validateRequest, validateAjaxRequest: validateRequest };
