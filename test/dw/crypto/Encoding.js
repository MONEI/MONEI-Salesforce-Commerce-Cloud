module.exports = {
  toHex: (bytes) => Buffer.from(bytes).toString('hex'),
  fromHex: (text) => Buffer.from(text, 'hex'),
  toBase64: (bytes) => Buffer.from(bytes).toString('base64'),
  fromBase64: (text) => Buffer.from(text, 'base64'),
};
