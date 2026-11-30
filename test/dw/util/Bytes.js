module.exports = function Bytes(input, encoding = 'utf8') {
  return Buffer.from(input, encoding);
};
