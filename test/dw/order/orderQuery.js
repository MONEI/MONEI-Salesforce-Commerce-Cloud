function fieldValue(record, path) {
  const value = path.split('.').reduce((object, key) => object?.[key], record);
  return value?.value ?? value ?? null;
}

const comparisons = {
  '=': (left, right) => left === right,
  '!=': (left, right) => left !== right,
  '<': (left, right) => left !== null && right !== null && left < right,
  '>=': (left, right) => left !== null && right !== null && left >= right,
};

function compile(query, parameters) {
  const tokenPattern = /\s*(\{\d+\}|[a-z_][\w.]*|>=|!=|[()=<])\s*/giy;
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
    if (token.toUpperCase() === 'NULL') return null;
    throw invalid();
  }

  function predicate() {
    const field = tokens[cursor++];
    if (!field || !/^[a-z_][\w.]*$/i.test(field)) throw invalid();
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

module.exports = { compile };
