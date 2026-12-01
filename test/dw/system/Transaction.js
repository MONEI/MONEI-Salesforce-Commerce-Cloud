const { state } = require('../state');

let transaction;
let commitCount = 0;
const conflicts = new Map();

function assertActive() {
  if (!transaction) throw new Error('Persistent write requires an active transaction');
}

function takeSnapshot() {
  const restore = new Map();

  function visit(value) {
    if (!value || typeof value !== 'object' || restore.has(value)) return;

    if (value instanceof Date) {
      const time = value.getTime();
      restore.set(value, () => value.setTime(time));
      return;
    }

    if (value instanceof Map) {
      const entries = [...value];
      restore.set(value, () => {
        value.clear();
        for (const [key, item] of entries) value.set(key, item);
      });
      for (const [key, item] of entries) {
        visit(key);
        visit(item);
      }
      return;
    }

    const length = Array.isArray(value) ? value.length : undefined;
    const properties = Object.keys(value);
    const fields = properties.map((key) => [key, value[key]]);
    restore.set(value, () => {
      for (const key of Object.keys(value)) {
        if (!properties.includes(key)) delete value[key];
      }
      for (const [key, item] of fields) value[key] = item;
      if (length !== undefined) value.length = length;
    });
    for (const [, item] of fields) visit(item);
  }

  for (const records of Object.values(state)) visit(records);
  return () => {
    // Restore in place so callers holding an Order or Profile still see its committed values.
    for (const restoreValue of restore.values()) restoreValue();
  };
}

function begin() {
  if (transaction) {
    transaction.depth += 1;
    return;
  }
  transaction = { restore: takeSnapshot(), depth: 1 };
}

function rollback() {
  if (!transaction) throw new Error('No active transaction');
  transaction.restore();
  transaction = undefined;
}

function commit() {
  if (!transaction) throw new Error('No active transaction');
  transaction.depth -= 1;
  if (transaction.depth) return;

  const competingWrite = conflicts.get(++commitCount);
  if (competingWrite) {
    conflicts.delete(commitCount);
    rollback();
    competingWrite();
    throw new Error('Concurrent modification');
  }
  transaction = undefined;
}

function wrap(callback) {
  begin();
  try {
    const result = callback();
    commit();
    return result;
  } catch (error) {
    if (transaction) rollback();
    throw error;
  }
}

function conflictOnCommit(offset, competingWrite = () => {}) {
  conflicts.set(commitCount + offset, competingWrite);
}

function pendingConflicts() { return conflicts.size; }

function reset() {
  transaction = undefined;
  commitCount = 0;
  conflicts.clear();
}

module.exports = { assertActive, wrap, conflictOnCommit, pendingConflicts, reset };
