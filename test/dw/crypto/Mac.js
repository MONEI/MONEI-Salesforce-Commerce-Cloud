const { createHmac } = require('node:crypto');

module.exports = class Mac {
  static HMAC_SHA_256 = 'HmacSHA256';

  constructor(algorithm) {
    this.algorithm = algorithm.replace(/^Hmac/i, '');
  }

  digest(input, key) {
    return createHmac(this.algorithm, key).update(input).digest();
  }
};
