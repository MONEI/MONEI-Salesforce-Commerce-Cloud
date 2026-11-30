const { randomBytes } = require('node:crypto');

module.exports = class SecureRandom {
  nextBytes(size) {
    return randomBytes(size);
  }
};
