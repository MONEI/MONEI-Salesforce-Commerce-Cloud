import { createRequire } from 'node:module';
import { afterEach, expect, test, vi } from 'vitest';

const load = createRequire(import.meta.url);
const Transaction = load('dw/system/Transaction');
const controller = load('*/cartridge/controllers/MoneiConnect');
const settings = load('*/cartridge/controllers/MoneiSettings');
const config = load('*/cartridge/scripts/monei/config');
const connect = load('*/cartridge/scripts/monei/connect');
const CustomObjectMgr = load('dw/object/CustomObjectMgr');
const registry = load('dw/svc/LocalServiceRegistry');
const Site = load('dw/system/Site');
const ISML = load('dw/template/ISML');
const CSRFProtection = load('dw/web/CSRFProtection');
const URLUtils = load('dw/web/URLUtils');
const { createRequestContext, withRequest } = load('../../dw');

const brokerUrl = 'https://broker.example/';
const callbackUrl = 'https://production-eu01-example.demandware.net/on/demandware.store/Sites-Site/default/MoneiConnect-Callback';
const releaseSwitch = config.CONNECT_ENABLED;

function fixture(enabled = true, host = 'production-eu01-example.demandware.net') {
  config.CONNECT_ENABLED = enabled;
  vi.spyOn(URLUtils, 'https').mockImplementation(
    (route) => `https://${host}/on/demandware.store/Sites-Site/default/${route}`,
  );
  const context = createRequestContext();
  const response = { redirect: vi.fn(), setStatus: vi.fn(), setHttpHeader: vi.fn(), setExpires: vi.fn() };
  vi.stubGlobal('response', response);
  const render = vi.spyOn(ISML, 'renderTemplate');

  function invoke(route: string, method: string, fields: Record<string, string> = {}, withCsrf = false) {
    return withRequest(context, () => {
      const params = Object.fromEntries(Object.entries(fields).map(([key, stringValue]) => [key, { stringValue }]));
      if (withCsrf) params[CSRFProtection.getTokenName()] = { stringValue: CSRFProtection.generateToken() };
      context.request.httpMethod = method;
      context.request.httpParameterMap = { ...params, get: (key: string) => params[key] ?? { stringValue: null } };
      controller[route]();
    });
  }

  return { context, response, render, invoke };
}

afterEach(() => {
  config.CONNECT_ENABLED = releaseSwitch;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('Start sends the broker a Salesforce PKCE request and Callback exchanges with the same BM URL', () => {
  const { invoke, response, render } = fixture();
  const exchange = vi.fn(() => ({ statusCode: 200, text: '{"errors":{"live":"not_approved"}}' }));
  registry.mockService('monei.oauth', exchange, brokerUrl);

  invoke('Start', 'POST', {}, true);

  expect(response.redirect).toHaveBeenCalledTimes(1);
  expect(exchange).not.toHaveBeenCalled();
  const authorize = new URL(response.redirect.mock.calls[0][0]);
  expect(authorize.origin + authorize.pathname).toBe('https://broker.example/integrations/authorize');
  const state = authorize.searchParams.get('state')!;
  expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(authorize.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(authorize.searchParams.get('client_id')).toBe('salesforce');
  expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
  expect(authorize.searchParams.get('redirect_uri')).toBe(callbackUrl);
  const { verifier } = CustomObjectMgr.getCustomObject('MoneiConnectState', state).custom;
  expect(verifier).toMatch(/^[A-Za-z0-9_-]{64}$/);

  invoke('Callback', 'GET', { state, code: 'fixture+code=' });

  expect(exchange).toHaveBeenCalledExactlyOnceWith({
    url: 'https://broker.example/integrations/token',
    method: 'POST',
    authentication: 'NONE',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `code=fixture%2Bcode%3D&code_verifier=${verifier}&client_id=salesforce&redirect_uri=https%3A%2F%2Fproduction-eu01-example.demandware.net%2Fon%2Fdemandware.store%2FSites-Site%2Fdefault%2FMoneiConnect-Callback`,
  });
  expect(response.setHttpHeader).toHaveBeenCalledWith('Referrer-Policy', 'no-referrer');
  expect(response.setExpires).toHaveBeenCalledWith(0);
  expect(response.setStatus).toHaveBeenCalledExactlyOnceWith(200);
  expect(render).toHaveBeenCalledExactlyOnceWith('monei/connectResult', {
    results: [{ mode: 'live', status: 'not_approved' }], applePayWarning: false,
  });
});

test('Start works on the Business Manager of a sandbox', () => {
  const { invoke, response } = fixture(true, 'zzrf-001.dx.commercecloud.salesforce.com');
  registry.mockService('monei.oauth', vi.fn(), brokerUrl);

  invoke('Start', 'POST', {}, true);

  expect(response.redirect).toHaveBeenCalledTimes(1);
});

// MONEI refuses these hostnames: the merchant gets the message in Business Manager instead.
test.each([
  ['a custom hostname', 'admin.shop.example'],
  ['a hostname that only ends in the same letters', 'notdemandware.net'],
  ['a Salesforce storefront hostname', 'zzrf-001.my.commercecloud.salesforce.com'],
])('Start on %s shows the callback URL message and stores no state', (_, host) => {
  const { invoke, response, render } = fixture(true, host);
  registry.mockService('monei.oauth', vi.fn(), brokerUrl);

  invoke('Start', 'POST', {}, true);

  expect(response.redirect).not.toHaveBeenCalled();
  expect(response.setStatus).toHaveBeenCalledExactlyOnceWith(400);
  expect(render).toHaveBeenCalledExactlyOnceWith('monei/connectResult', { error: 'callbackUrl' });
  expect(CustomObjectMgr.getAllCustomObjects('MoneiConnectState').hasNext()).toBe(false);
});

test('POST without CSRF cannot create a state or clear connected credentials', () => {
  const { invoke, response } = fixture();
  const site = Site.current;
  Transaction.wrap(() => site.setCustomPreferenceValue('moneiLiveApiKey', 'mk_live_fixture_connected'));
  registry.mockService('monei.oauth', vi.fn(), brokerUrl);

  invoke('Start', 'POST');
  invoke('Disconnect', 'POST');

  expect(response.setStatus.mock.calls).toEqual([[403], [403]]);
  expect(response.redirect).not.toHaveBeenCalled();
  expect(CustomObjectMgr.getAllCustomObjects('MoneiConnectState').hasNext()).toBe(false);
  expect(site.getCustomPreferenceValue('moneiLiveApiKey')).toBe('mk_live_fixture_connected');
});

test('Disconnect clears the Live Connect credentials and preserves the manual Test credentials', () => {
  const { invoke, response } = fixture();
  const site = Site.current;
  Transaction.wrap(() => {
    site.setCustomPreferenceValue('moneiLiveAccountId', 'connected-account');
    site.setCustomPreferenceValue('moneiLiveApiKey', 'mk_live_fixture_connected');
    site.setCustomPreferenceValue('moneiLiveSigningSecret', 'fixture_connected_secret');
    site.setCustomPreferenceValue('moneiTestAccountId', 'manual-account');
    site.setCustomPreferenceValue('moneiTestApiKey', 'pk_test_fixture_manual');
  });

  invoke('Disconnect', 'POST', {}, true);

  expect(site.preferences.custom).toEqual({
    moneiLiveAccountId: null, moneiLiveApiKey: null, moneiLiveSigningSecret: null,
    moneiTestAccountId: 'manual-account', moneiTestApiKey: 'pk_test_fixture_manual',
  });
  expect(response.redirect).toHaveBeenCalledExactlyOnceWith('/MoneiSettings-Start');
});

test('the release switch hides Connect controls and rejects a direct Start even with valid CSRF', () => {
  const { context, invoke, render, response } = fixture(false);
  registry.mockService('monei.oauth', vi.fn(), brokerUrl);

  withRequest(context, () => settings.Start());
  invoke('Start', 'POST', {}, true);

  expect(render).toHaveBeenCalledExactlyOnceWith('monei/settings', expect.objectContaining({ connectEnabled: false }));
  expect(response.setStatus).toHaveBeenCalledExactlyOnceWith(404);
  expect(response.redirect).not.toHaveBeenCalled();
  expect(CustomObjectMgr.getAllCustomObjects('MoneiConnectState').hasNext()).toBe(false);
});

test('the release switch blocks Callback and Disconnect without touching credentials', () => {
  const { invoke, response } = fixture(false);
  const site = Site.current;
  Transaction.wrap(() => site.setCustomPreferenceValue('moneiTestApiKey', 'mk_test_fixture_connected'));
  const complete = vi.spyOn(connect, 'complete');
  invoke('Callback', 'GET', { state: 'fixture-state', code: 'fixture-code' });
  invoke('Disconnect', 'POST', {}, true);
  expect(response.setStatus.mock.calls).toEqual([[404], [404]]);
  expect(complete).not.toHaveBeenCalled();
  expect(response.redirect).not.toHaveBeenCalled();
  expect(site.preferences.custom).toEqual({ moneiTestApiKey: 'mk_test_fixture_connected' });
});

test.each([['invalidState', 400], ['temporarily_unavailable', 503]])('Callback maps %s to HTTP %s', (error, status) => {
  const { invoke, response, render } = fixture();
  vi.spyOn(connect, 'complete').mockReturnValue({ error });
  invoke('Callback', 'GET', { state: 'fixture-state', code: 'fixture-code' });
  expect(response.setStatus).toHaveBeenCalledExactlyOnceWith(status);
  expect(render).toHaveBeenCalledExactlyOnceWith('monei/connectResult', { error });
});
