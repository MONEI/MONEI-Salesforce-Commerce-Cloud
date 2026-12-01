module.exports = class SeekableIterator {
  constructor(values) {
    this.values = values;
    this.count = values.length;
    this.index = 0;
  }

  getCount() { return this.count; }
  hasNext() { return this.index < this.values.length; }
  next() { return this.values[this.index++]; }

  close() {
    this.index = this.values.length;
  }
};
