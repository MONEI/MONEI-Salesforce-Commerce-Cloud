const mocks = new Map();

function mockService(id, exchange, url = '') {
  mocks.set(id, { exchange, url });
}

function createService(id, callbacks) {
  const mock = mocks.get(id);
  if (!mock) throw new Error(`No unit test mock registered for ${id}`);

  const service = {
    url: mock.url,
    requestMethod: 'GET',
    authentication: 'BASIC',
    headers: {},
    getURL() { return this.url; },
    setURL(url) { this.url = url; },
    getRequestMethod() { return this.requestMethod; },
    setRequestMethod(method) { this.requestMethod = method; },
    setAuthentication(authentication) { this.authentication = authentication; },
    addHeader(name, value) { this.headers[name] = value; },
    getConfiguration() { return { getCredential: () => ({ getURL: () => mock.url }) }; },
    call(...params) {
      const body = callbacks.createRequest(this, ...params);
      const client = mock.exchange({
        url: this.url, method: this.requestMethod, authentication: this.authentication, headers: { ...this.headers }, body,
      });
      const statusCode = client.statusCode ?? 0;
      if (statusCode < 200 || statusCode >= 300) {
        return { ok: false, status: 'ERROR', error: statusCode, errorMessage: client.errorText ?? client.text ?? null, object: null };
      }
      const object = callbacks.parseResponse(this, client);
      return { ok: true, status: 'OK', error: 0, errorMessage: null, object };
    },
  };
  return service;
}

module.exports = { createService, mockService, reset: () => mocks.clear() };
