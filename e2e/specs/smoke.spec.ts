import { expect, test } from '@playwright/test';
import '../../test/harness/loader.ts';
import { testApiKey } from '../utils/preflight.ts';

test.use({ trace: 'off' });

test('the synchronous service bridge reaches the MONEI HTTPS API', async () => {
  const registry = await import('dw/svc/LocalServiceRegistry') as typeof import('../../test/harness/svc.ts');
  const service = registry.createService('monei.http', {
    createRequest(svc) {
      svc.setURL(`${svc.getURL()}allowed-payment-methods`);
      svc.setRequestMethod('GET');
      svc.addHeader('Authorization', testApiKey());
    },
    parseResponse(_svc, client) {
      return client.statusCode;
    },
  });
  const result = service.call();
  expect({ ok: result.ok, status: result.object ?? result.error }).toEqual({ ok: true, status: 200 });
});

test('the preference endpoint requires the harness control token', async ({ baseURL }) => {
  const path = new URL('/_test/pref/set', baseURL);
  const body = JSON.stringify({ name: 'moneiOrderIdPrefix', value: '' });
  const post = (headers: Record<string, string> = {}) => fetch(path, {
    method: 'POST', body, headers: { 'Content-Type': 'application/json', ...headers },
  });
  expect((await post()).status).toBe(404);
  expect((await post({ Authorization: `Bearer ${'0'.repeat(64)}` })).status).toBe(404);
  expect((await post({ Authorization: `Bearer ${process.env.SFCC_HARNESS_TOKEN}` })).status).toBe(204);
});
