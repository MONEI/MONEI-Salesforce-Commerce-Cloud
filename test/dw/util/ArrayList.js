module.exports = class ArrayList {
  constructor(values = []) {
    this.values = [...values];
  }

  get length() { return this.values.length; }
  get empty() { return this.values.length === 0; }

  size() { return this.length; }
  isEmpty() { return this.empty; }
  add(value) { this.values.push(value); }
  get(index) { return this.values[index]; }
  toArray() { return [...this.values]; }
  [Symbol.iterator]() { return this.values[Symbol.iterator](); }

  iterator() {
    let index = 0;
    return {
      hasNext: () => index < this.values.length,
      next: () => this.values[index++],
    };
  }
};
