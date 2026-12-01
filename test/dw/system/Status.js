module.exports = class Status {
  static OK = 0;
  static ERROR = 1;

  constructor(status, code = null, message = null, ...parameters) {
    this.status = status;
    this.code = code;
    this.message = message;
    this.parameters = parameters;
    this.details = {};
  }

  get error() { return this.isError(); }
  isError() { return this.status === Status.ERROR; }
  isOk() { return this.status === Status.OK; }
  getCode() { return this.code; }
  getMessage() { return this.message; }
  getDetail(key) { return this.details[key]; }
  getDetails() { return this.details; }
  addDetail(key, value) { this.details[key] = value; }
};
