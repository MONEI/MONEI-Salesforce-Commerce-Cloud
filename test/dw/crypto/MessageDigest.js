const { createHash } = require('node:crypto');

module.exports = class MessageDigest {
  static DIGEST_SHA_256 = 'SHA-256';

  constructor(algorithm) {
    this.algorithm = algorithm.replace('-', '');
  }

  digest(input) {
    return createHash(this.algorithm).update(input).digest();
  }

  digestBytes(input) {
    return this.digest(input);
  }
};
