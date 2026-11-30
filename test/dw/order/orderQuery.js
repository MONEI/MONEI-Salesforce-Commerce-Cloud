function fieldValue(record, path) {
  const value = path.split('.').reduce((object, key) => object?.[key], record);
  return value?.value ?? value ?? null;
}

const comparisons = {
  '=': (left, right) => left === right,
  '!=': (left, right) => left !== right,
  '<>': (left, right) => left !== right,
  '<': (left, right) => left !== null && right !== null && left < right,
  '<=': (left, right) => left !== null && right !== null && left <= right,
  '>': (left, right) => left !== null && right !== null && left > right,
  '>=': (left, right) => left !== null && right !== null && left >= right,
};

function compile(query, parameters) {
  if (!query) return () => true;
  const tokenPattern = /\s*(\{\d+\}|[a-z_][\w.]*|'(?:[^']|'')*'|-?\d+(?:\.\d+)?|<=|>=|!=|<>|[()=<>])\s*/giy;
  const matches = [...query.matchAll(tokenPattern)];
  const tokens = matches.map((match) => match[1]);
  const invalid = () => new Error(`Unsupported order query: ${query}`);
  if (matches.map((match) => match[0]).join('') !== query) throw invalid();
  let cursor = 0;

  function consume(keyword) {
    if (tokens[cursor]?.toUpperCase() !== keyword) return false;
    cursor += 1;
    return true;
  }

  function parseValue(token) {
    if (token.startsWith('{')) {
      const index = Number(token.slice(1, -1));
      if (index >= parameters.length) throw invalid();
      return parameters[index]?.value ?? parameters[index] ?? null;
    }
    if (token.startsWith("'")) return token.slice(1, -1).replaceAll("''", "'");
    if (token.toUpperCase() === 'NULL') return null;
    if (token.toUpperCase() === 'TRUE') return true;
    if (token.toUpperCase() === 'FALSE') return false;
    if (/^-?\d/.test(token)) return Number(token);
    throw invalid();
  }

  function predicate() {
    const field = tokens[cursor++];
    if (!field || !/^[a-z_][\w.]*$/i.test(field)) throw invalid();
    if (consume('IS')) {
      const nonNull = consume('NOT');
      if (!consume('NULL')) throw invalid();
      return (order) => (fieldValue(order, field) !== null) === nonNull;
    }
    const compare = comparisons[tokens[cursor++]];
    const token = tokens[cursor++];
    if (!compare || !token) throw invalid();
    const value = parseValue(token);
    return (order) => compare(fieldValue(order, field), value);
  }

  function group() {
    if (!consume('(')) return predicate();
    const matches = disjunction();
    if (!consume(')')) throw invalid();
    return matches;
  }

  function conjunction() {
    const filters = [group()];
    while (consume('AND')) filters.push(group());
    return (order) => filters.every((matches) => matches(order));
  }

  function disjunction() {
    const filters = [conjunction()];
    while (consume('OR')) filters.push(conjunction());
    return (order) => filters.some((matches) => matches(order));
  }

  const filter = disjunction();
  if (cursor !== tokens.length) throw invalid();
  return filter;
}

function sortOrders(orders, sort) {
  if (!sort) return orders;
  const fields = sort.split(',').map((term) => {
    const match = /^\s*([\w.]+)(?:\s+(asc|desc))?\s*$/i.exec(term);
    if (!match) throw new Error(`Unsupported order sort: ${sort}`);
    return { field: match[1], direction: match[2]?.toLowerCase() === 'desc' ? -1 : 1 };
  });
  return orders.sort((left, right) => {
    for (const { field, direction } of fields) {
      const first = fieldValue(left, field);
      const second = fieldValue(right, field);
      if (first < second) return -direction;
      if (first > second) return direction;
    }
    return 0;
  });
}

module.exports = { compile, sortOrders };
