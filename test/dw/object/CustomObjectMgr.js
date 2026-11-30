const SeekableIterator = require('../util/SeekableIterator');
const { state, currentContext } = require('../state');

function objects(type) {
  const { siteId } = currentContext();
  if (!state.customObjects.has(siteId)) state.customObjects.set(siteId, new Map());
  const site = state.customObjects.get(siteId);
  if (!site.has(type)) site.set(type, new Map());
  return site.get(type);
}

function createCustomObject(type, key) {
  const records = objects(type);
  if (records.has(key)) throw new Error('Duplicate custom object key');
  const keyAttribute = type === 'MoneiConnectState' ? 'state' : 'key';
  const object = {
    type,
    key,
    creationDate: new Date(),
    custom: { [keyAttribute]: key },
  };
  records.set(key, object);
  return object;
}

function getCustomObject(type, key) {
  return objects(type).get(key) ?? null;
}

function getAllCustomObjects(type) {
  return new SeekableIterator([...objects(type).values()]);
}

function remove(object) {
  objects(object.type).delete(object.key);
}

module.exports = { createCustomObject, getCustomObject, getAllCustomObjects, remove };
