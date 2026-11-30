module.exports = {
  forEach: (collection, callback) => Array.from(collection).forEach(callback),
  find: (collection, callback) => Array.from(collection).find(callback),
  map: (collection, callback) => Array.from(collection).map(callback),
};
