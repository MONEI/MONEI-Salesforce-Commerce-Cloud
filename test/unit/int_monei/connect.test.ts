import { createRequire } from 'node:module';
import { afterEach, expect, test, vi } from 'vitest';

const load = createRequire(import.meta.url);
const Transaction = load('dw/system/Transaction');
const connect = load('*/cartridge/scripts/monei/connect');
const CustomObjectMgr = load('dw/object/CustomObjectMgr');
const PaymentMgr = load('dw/order/PaymentMgr');
const registry = load('dw/svc/LocalServiceRegistry');
const Site = load('dw/system/Site');
const { createRequestContext, withRequest } = load('../../dw');

const redirectUri = 'https://bm.example/on/demandware.store/Sites-Site/default/MoneiConnect-Callback';
const brokerUrl = 'https://broker.example/';
const apiUrl = 'https://api.example/v1/';
const testKey = { accountId: 'test-account', apiKey: 'mk_test_fixture_new', signingSecret: 'fixture_new_test_secret' };
const liveKey = { accountId: 'live-account', apiKey: 'mk_live_fixture_new', signingSecret: 'fixture_new_live_secret' };

function startWithReply(body: object, statusCode = 200) {
  const exchange = vi.fn<(request: { body: string }) => { statusCode: number; text: string }>(
    () => ({ statusCode, text: JSON.stringify(body) }),
  );
  registry.mockService('monei.oauth', exchange, brokerUrl);
  const state = new URL(connect.start(redirectUri)).searchParams.get('state');
  return { exchange, state };
}

afterEach(() => vi.restoreAllMocks());

test('the RFC 7636 verifier is hashed and base64url-encoded without padding', () => {
  expect(connect.challenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'))
    .toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
});

test('a state older than 20 minutes is consumed without exchanging its code', () => {
  const { exchange, state } = startWithReply({ test: testKey });
  const row = CustomObjectMgr.getCustomObject('MoneiConnectState', state);
  row.creationDate = new Date(Date.now() - 1_200_001);

  expect(connect.complete('fixture-code', state, redirectUri)).toEqual({ error: 'invalidState' });
  expect(exchange).not.toHaveBeenCalled();
  expect(CustomObjectMgr.getCustomObject('MoneiConnectState', state)).toBeNull();
});

test('a state is consumed before exchange and cannot be replayed after a broker refusal', () => {
  const { exchange, state } = startWithReply({ error: 'invalid_grant' }, 400);
  let rowDuringExchange: unknown;
  exchange.mockImplementationOnce(() => {
    rowDuringExchange = CustomObjectMgr.getCustomObject('MoneiConnectState', state);
    return { statusCode: 400, text: '{"error":"invalid_grant"}' };
  });

  expect(connect.complete('fixture-code', state, redirectUri)).toEqual({ error: 'invalid_grant' });
  expect(rowDuringExchange).toBeNull();
  expect(connect.complete('fixture-code', state, redirectUri)).toEqual({ error: 'invalidState' });
  expect(exchange).toHaveBeenCalledTimes(1);
});

test('a callback missing its code consumes its state without an exchange', () => {
  const { exchange, state } = startWithReply({ test: testKey });

  expect(connect.complete(null, state, redirectUri)).toEqual({ error: 'invalid_request' });
  expect(exchange).not.toHaveBeenCalled();
  expect(CustomObjectMgr.getCustomObject('MoneiConnectState', state)).toBeNull();
});

test('a different BM callback URL or site cannot redeem a state', () => {
  const { exchange, state } = startWithReply({ test: testKey });
  const differentSite = createRequestContext();
  differentSite.siteId = 'AnotherSite';

  expect(withRequest(differentSite, () => connect.complete('fixture-code', state, redirectUri)))
    .toEqual({ error: 'invalidState' });
  expect(connect.complete('fixture-code', state, redirectUri.replace('bm.example', 'another.example')))
    .toEqual({ error: 'invalidState' });
  expect(exchange).not.toHaveBeenCalled();
});

test('OAuth communication logs discard raw request and response data even when shaped like a request ID', () => {
  const { exchange, state } = startWithReply({ errors: { live: 'cap' }, test: testKey, requestId: testKey.signingSecret });
  const create = vi.spyOn(registry, 'createService');

  connect.complete('fixture-code', state, redirectUri);

  const [, callbacks] = create.mock.calls[0];
  const request = exchange.mock.calls[0][0];
  const reply = exchange.mock.results[0].value;
  expect(callbacks.getRequestLogMessage(request)).toBe('POST /integrations/token - -');
  expect(callbacks.filterLogMessage(request.body)).toBe('POST /integrations/token - -');
  expect(callbacks.getResponseLogMessage(reply)).toBe('POST /integrations/token 200 -');
  expect(callbacks.filterLogMessage(reply.text)).toBe('POST /integrations/token - -');
});

test('a refused Live probe preserves the old credentials while a 400 proves and swaps only Test', () => {
  const site = Site.current;
  Transaction.wrap(() => {
    site.setCustomPreferenceValue('moneiLiveAccountId', 'old-live-account');
    site.setCustomPreferenceValue('moneiLiveApiKey', 'mk_live_fixture_old');
    site.setCustomPreferenceValue('moneiLiveSigningSecret', 'fixture_old_live_secret');
    site.setCustomPreferenceValue('moneiTestApiKey', 'pk_test_fixture_old');
  });
  PaymentMgr.registerPaymentMethod('MONEI_WALLET');
  const { state } = startWithReply({ live: liveKey, test: testKey });
  let keyAtRegistration: string | undefined;
  const http = vi.fn(({ url, headers }) => {
    if (url.endsWith('/apple-pay/domains')) {
      keyAtRegistration = site.getCustomPreferenceValue('moneiTestApiKey');
      return { statusCode: 422 };
    }
    return { statusCode: headers.Authorization === 'mk_test_fixture_new' ? 400 : 401 };
  });
  registry.mockService('monei.http', http, apiUrl);

  expect(connect.complete('fixture-code', state, redirectUri)).toEqual({
    results: [{ mode: 'test', status: 'connected' }, { mode: 'live', status: 'keyRejected' }],
    applePayWarning: true,
  });
  expect(site.preferences.custom).toMatchObject({
    moneiLiveAccountId: 'old-live-account',
    moneiLiveApiKey: 'mk_live_fixture_old',
    moneiLiveSigningSecret: 'fixture_old_live_secret',
    moneiTestAccountId: 'test-account',
    moneiTestApiKey: 'mk_test_fixture_new',
    moneiTestSigningSecret: 'fixture_new_test_secret',
  });
  expect(http).toHaveBeenCalledWith(expect.objectContaining({
    method: 'POST', url: 'https://api.example/v1/apple-pay/domains', body: '{"domainName":"storefront.example"}',
    headers: expect.objectContaining({ Authorization: 'mk_test_fixture_new' }),
  }));
  expect(keyAtRegistration).toBe('mk_test_fixture_new');
});

test('an empty Test signing secret and a Test key returned for Live are rejected before probing', () => {
  const { state } = startWithReply({
    test: { ...testKey, signingSecret: '' },
    live: { ...liveKey, apiKey: 'mk_test_fixture_wrong_mode' },
  });
  const probe = vi.fn();
  registry.mockService('monei.http', probe, apiUrl);

  expect(connect.complete('fixture-code', state, redirectUri).results).toEqual([
    { mode: 'test', status: 'keyRejected' }, { mode: 'live', status: 'keyRejected' },
  ]);
  expect(probe).not.toHaveBeenCalled();
  expect(Site.current.preferences.custom).toEqual({});
});

test('broker mode refusals are reported without replacing either mode or returning raw errors', () => {
  const { state } = startWithReply({ errors: { live: 'not_approved', test: 'cap', unrelated: 'unexpected' } });

  expect(connect.complete('fixture-code', state, redirectUri)).toEqual({
    results: [{ mode: 'test', status: 'cap' }, { mode: 'live', status: 'not_approved' }],
    applePayWarning: false,
  });
  expect(Site.current.preferences.custom).toEqual({});
});

test('a Connect probe cannot overwrite a manual key saved while the exchange was running', () => {
  const { state } = startWithReply({ test: testKey });
  const site = Site.current;
  registry.mockService('monei.http', () => {
    Transaction.wrap(() => site.setCustomPreferenceValue('moneiTestApiKey', 'pk_test_fixture_concurrent'));
    return { statusCode: 204 };
  }, apiUrl);

  expect(connect.complete('fixture-code', state, redirectUri).results)
    .toEqual([{ mode: 'test', status: 'temporarily_unavailable' }]);
  expect(site.getCustomPreferenceValue('moneiTestApiKey')).toBe('pk_test_fixture_concurrent');
});
