import { createRequire } from 'node:module';
import { afterEach, expect, test, vi } from 'vitest';

const load = createRequire(import.meta.url);
const { runRoute } = load('server');
const { createRequestContext, withRequest } = load('../../dw');
const controller = load('*/cartridge/controllers/Monei');
const notify = load('*/cartridge/scripts/monei/notify');

afterEach(() => vi.restoreAllMocks());

test('Notify forwards the unmodified request body and signature and sends an empty retry response', () => {
  const context = createRequestContext({ storefront: true });
  const rawBody = '{ "id": "fixture-payment" }';
  const header = 't=1794643200,v1=fixture';
  context.request.httpParameterMap.requestBodyAsString = rawBody;
  context.request.httpHeaders = { 'MONEI-Signature': header };
  const handle = vi.spyOn(notify, 'handle').mockReturnValue({ status: 503, path: 'verified' });

  const response = withRequest(context, () => runRoute(controller, 'Notify'));

  expect(handle).toHaveBeenCalledExactlyOnceWith(rawBody, header);
  expect(response.statusCode).toBe(503);
  expect(response.body).toBeUndefined();
  expect(response.template).toBeUndefined();
});
