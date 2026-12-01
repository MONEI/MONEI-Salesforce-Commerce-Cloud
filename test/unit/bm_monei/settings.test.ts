import { createRequire } from 'node:module';
import { afterEach, expect, test, vi } from 'vitest';

const load = createRequire(import.meta.url);
const Site = load('dw/system/Site');
const Transaction = load('dw/system/Transaction');
const PaymentMgr = load('dw/order/PaymentMgr');
const LocalServiceRegistry = load('dw/svc/LocalServiceRegistry');
const ISML = load('dw/template/ISML');
const CSRFProtection = load('dw/web/CSRFProtection');
const { createRequestContext, withRequest } = load('../../dw');
const controller = load('*/cartridge/controllers/MoneiSettings');

const apiUrl = 'https://api.monei.example/v1';
const testProbe = { statusCode: 200, text: '{"accountId":"new-test-account","livemode":false}' };
const savedPreferences = {
  moneiMode: 'test',
  moneiTestAccountId: 'old-test-account',
  moneiTestApiKey: 'pk_test_fixture_old',
  moneiLiveAccountId: 'live-account',
  moneiLiveApiKey: 'pk_live_fixture_old',
  moneiTransactionType: 'SALE',
  moneiOnsiteMethods: ['MONEI_CARD'],
  moneiOrderIdPrefix: 'old-',
};

function fixture(overrides: Record<string, string | string[]> = {}, withCsrf = true) {
  const site = Site.current;
  Transaction.wrap(() => {
    for (const [key, value] of Object.entries(savedPreferences)) site.setCustomPreferenceValue(key, value);
  });

  const context = createRequestContext();
  const values: Record<string, string | string[]> = {
    mode: 'test',
    testAccountId: 'new-test-account',
    testApiKey: 'pk_test_fixture_new',
    liveAccountId: 'live-account',
    transactionType: 'AUTH',
    onsiteMethods: ['MONEI_CARD', 'MONEI_PAYPAL'],
    orderIdPrefix: 'store_',
    ...overrides,
  };
  const fields = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, {
    stringValue: Array.isArray(value) ? value[0] : value,
    containsStringValue: (candidate: string) => Array.isArray(value) ? value.includes(candidate) : value === candidate,
  }]));
  context.request.httpMethod = 'POST';
  context.request.httpParameterMap = { ...fields, get: (key: string) => fields[key] ?? { containsStringValue: () => false } };
  const response = { setStatus: vi.fn() };
  vi.stubGlobal('response', response);
  const render = vi.spyOn(ISML, 'renderTemplate');

  function save() {
    return withRequest(context, () => {
      const token = CSRFProtection.generateToken();
      if (withCsrf) context.request.httpParameterMap[CSRFProtection.getTokenName()] = { stringValue: token };
      controller.Save();
    });
  }

  return { context, site, response, render, save };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('a save without CSRF cannot change preferences or send a key probe', () => {
  const { site, response, save } = fixture({}, false);
  const exchange = vi.fn();
  LocalServiceRegistry.mockService('monei.http', exchange, apiUrl);

  save();

  expect(response.setStatus).toHaveBeenCalledExactlyOnceWith(403);
  expect(exchange).not.toHaveBeenCalled();
  expect(site.preferences.custom).toEqual(savedPreferences);
});

test('a live API key in the test field is refused before any probe', () => {
  const { site, render, save } = fixture({ testApiKey: 'pk_live_fixture_wrong_mode' });
  const exchange = vi.fn();
  LocalServiceRegistry.mockService('monei.http', exchange, apiUrl);

  save();

  expect(exchange).not.toHaveBeenCalled();
  expect(site.preferences.custom).toEqual(savedPreferences);
  expect(render).toHaveBeenCalledExactlyOnceWith('monei/settings', expect.objectContaining({ errorKey: 'settings.keyFormat' }));
});

test.each([
  { result: '401', probe: () => ({ statusCode: 401 }), errorKey: 'settings.keyRejected', formStatus: 400 },
  { result: 'timeout', probe: () => { throw new Error('fixture timeout'); }, errorKey: 'settings.unreachable', formStatus: 503 },
])('a second key probe ending in $result leaves even the proven key and other preferences unchanged', ({ probe, errorKey, formStatus }) => {
  const { site, response, render, save } = fixture({ mode: 'live', liveApiKey: 'pk_live_fixture_new' });
  const exchange = vi.fn().mockReturnValueOnce(testProbe).mockImplementationOnce(probe);
  LocalServiceRegistry.mockService('monei.http', exchange, apiUrl);

  save();

  expect(exchange).toHaveBeenCalledTimes(2);
  expect(site.preferences.custom).toEqual(savedPreferences);
  expect(response.setStatus).toHaveBeenCalledExactlyOnceWith(formStatus);
  expect(render).toHaveBeenCalledExactlyOnceWith('monei/settings', expect.objectContaining({ errorKey }));
});

test('a successful probe supplies the account ID and clears the old signing secret', () => {
  const { site, render, save } = fixture({ testAccountId: 'stale-form-account' });
  Transaction.wrap(() => site.setCustomPreferenceValue('moneiTestSigningSecret', 'fixture_signing_secret'));
  const exchange = vi.fn().mockReturnValue(testProbe);
  LocalServiceRegistry.mockService('monei.http', exchange, apiUrl);

  save();

  expect(exchange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    method: 'GET', url: 'https://api.monei.example/v1/allowed-payment-methods',
    headers: expect.objectContaining({ Authorization: 'pk_test_fixture_new' }),
  }));
  expect(site.preferences.custom).toMatchObject({
    moneiMode: 'test',
    moneiTestAccountId: 'new-test-account',
    moneiTestApiKey: 'pk_test_fixture_new',
    moneiTestSigningSecret: null,
    moneiLiveAccountId: 'live-account',
    moneiLiveApiKey: 'pk_live_fixture_old',
    moneiTransactionType: 'AUTH',
    moneiOnsiteMethods: ['MONEI_CARD', 'MONEI_PAYPAL'],
    moneiOrderIdPrefix: 'store_',
  });
  expect(render).toHaveBeenCalledExactlyOnceWith('monei/settings', expect.objectContaining({ saved: true, applePayWarning: false }));
});

test('an Apple Pay registration refusal warns after saving and uses the selected mode key and storefront hostname', () => {
  const { site, render, save } = fixture({ mode: 'live', testApiKey: '', liveApiKey: 'pk_live_fixture_new' });
  site.httpsHostName = 'shop.example';
  PaymentMgr.registerPaymentMethod('MONEI_WALLET');
  let keyWhenRegistering: string | undefined;
  const exchange = vi.fn()
    .mockReturnValueOnce({ statusCode: 200, text: '{"accountId":"live-account","livemode":true}' })
    .mockImplementationOnce(() => {
      keyWhenRegistering = site.getCustomPreferenceValue('moneiLiveApiKey');
      return { statusCode: 422 };
    });
  LocalServiceRegistry.mockService('monei.http', exchange, apiUrl);

  save();

  expect(exchange).toHaveBeenNthCalledWith(2, expect.objectContaining({
    method: 'POST', url: 'https://api.monei.example/v1/apple-pay/domains', body: '{"domainName":"shop.example"}',
    headers: expect.objectContaining({ Authorization: 'pk_live_fixture_new' }),
  }));
  expect(keyWhenRegistering).toBe('pk_live_fixture_new');
  expect(site.getCustomPreferenceValue('moneiMode')).toEqual({ value: 'live' });
  expect(site.getCustomPreferenceValue('moneiLiveApiKey')).toBe('pk_live_fixture_new');
  expect(render).toHaveBeenCalledExactlyOnceWith('monei/settings', expect.objectContaining({ saved: true, applePayWarning: true }));
});

test('rendering the settings page keeps stored API keys out of the view data', () => {
  const { context, render, site } = fixture();
  Transaction.wrap(() => site.setCustomPreferenceValue('moneiLiveSigningSecret', 'fixture_signing_secret'));

  withRequest(context, () => controller.Start());

  expect(render).toHaveBeenCalledExactlyOnceWith('monei/settings', expect.objectContaining({
    modes: [
      { id: 'test', accountId: 'old-test-account', connected: false },
      { id: 'live', accountId: 'live-account', connected: false },
    ],
  }));
  expect(JSON.stringify(render.mock.calls[0][1])).not.toMatch(/pk_(test|live)_fixture|fixture_signing_secret/);
});

test('saving a form opened before Connect preserves the connected account ID when no replacement key is entered', () => {
  const { site, save } = fixture({ testApiKey: '', testAccountId: 'stale-manual-account' });
  Transaction.wrap(() => {
    site.setCustomPreferenceValue('moneiTestAccountId', 'connected-account');
    site.setCustomPreferenceValue('moneiTestApiKey', 'mk_test_fixture_connected');
    site.setCustomPreferenceValue('moneiTestSigningSecret', 'fixture_signing_secret');
  });

  save();

  expect(site.preferences.custom).toMatchObject({
    moneiTestAccountId: 'connected-account',
    moneiTestApiKey: 'mk_test_fixture_connected',
    moneiTestSigningSecret: 'fixture_signing_secret',
    moneiTransactionType: 'AUTH',
  });
});

test('a GET cannot save settings even with valid CSRF', () => {
  const { context, site, response, save } = fixture();
  context.request.httpMethod = 'GET';
  save();
  expect(response.setStatus).toHaveBeenCalledExactlyOnceWith(403);
  expect(site.preferences.custom).toEqual(savedPreferences);
});

test('an invalid prefix is rejected before contacting MONEI', () => {
  const { site, response, render, save } = fixture({ orderIdPrefix: 'invalid prefix' });
  const exchange = vi.fn();
  LocalServiceRegistry.mockService('monei.http', exchange, apiUrl);
  save();
  expect(exchange).not.toHaveBeenCalled();
  expect(response.setStatus).toHaveBeenCalledExactlyOnceWith(400);
  expect(render).toHaveBeenCalledWith('monei/settings', expect.objectContaining({ errorKey: 'settings.invalid' }));
  expect(site.preferences.custom).toEqual(savedPreferences);
});

test('changing to a mode without a key is refused', () => {
  const { site, render, save } = fixture({ mode: 'live', testApiKey: '' });
  Transaction.wrap(() => site.setCustomPreferenceValue('moneiLiveApiKey', null));
  save();
  expect(render).toHaveBeenCalledWith('monei/settings', expect.objectContaining({ errorKey: 'settings.keyRequired' }));
  expect(site.getCustomPreferenceValue('moneiMode')).toEqual({ value: 'test' });
});

test('a stored active key can recover its missing account ID without a new submission', () => {
  const { site, save } = fixture({ testApiKey: '' });
  Transaction.wrap(() => site.setCustomPreferenceValue('moneiTestAccountId', null));
  const exchange = vi.fn(() => testProbe);
  LocalServiceRegistry.mockService('monei.http', exchange, apiUrl);

  save();

  expect(exchange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    headers: expect.objectContaining({ Authorization: 'pk_test_fixture_old' }),
  }));
  expect(site.getCustomPreferenceValue('moneiTestAccountId')).toBe('new-test-account');
});

test.each([
  { statusCode: 400 },
  { statusCode: 200, text: '{"accountId":"other-mode","livemode":true}' },
])('a probe without a verified account leaves the key and settings unchanged (%j)', (probe) => {
  const { site, response, render, save } = fixture();
  LocalServiceRegistry.mockService('monei.http', () => probe, apiUrl);
  save();
  expect(response.setStatus).toHaveBeenCalledExactlyOnceWith(400);
  expect(render).toHaveBeenCalledWith('monei/settings', expect.objectContaining({ errorKey: 'settings.accountUnverified' }));
  expect(site.preferences.custom).toEqual(savedPreferences);
});

test('a settings commit failure rolls back every preference and skips Apple Pay registration', () => {
  const { site, response, render, save } = fixture();
  PaymentMgr.registerPaymentMethod('MONEI_WALLET');
  const exchange = vi.fn(() => testProbe);
  LocalServiceRegistry.mockService('monei.http', exchange, apiUrl);
  Transaction.conflictOnCommit(1);
  save();
  expect(response.setStatus).toHaveBeenCalledExactlyOnceWith(500);
  expect(render).toHaveBeenCalledWith('monei/settings', expect.objectContaining({ errorKey: 'settings.saveFailed' }));
  expect(site.preferences.custom).toEqual(savedPreferences);
  expect(exchange).toHaveBeenCalledOnce();
});
