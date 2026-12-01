import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { afterEach, expect, test, vi } from 'vitest';

const load = createRequire(import.meta.url);
const { runRoute } = load('server');
const { createRequestContext, withRequest } = load('../../dw');
const controller = load('*/cartridge/controllers/RedirectURL');

function redirect(origin: string) {
  const context = createRequestContext({ storefront: true });
  context.request.redirectOrigin = origin;
  const print = vi.fn<(body: string) => void>();
  const response = { setStatus: vi.fn(), setContentType: vi.fn(), getWriter: () => ({ print }) };
  vi.stubGlobal('response', response);

  const route = withRequest(context, () => runRoute(controller, 'Start'));
  return { print, response, route };
}

afterEach(() => vi.unstubAllGlobals());

test('the Apple Pay verification origin responds with the exact association bytes and no storefront redirect', () => {
  const { response, print, route } = redirect('/.well-known/apple-developer-merchantid-domain-association');

  expect(response.setStatus).toHaveBeenCalledExactlyOnceWith(200);
  expect(response.setContentType).toHaveBeenCalledExactlyOnceWith('text/plain');
  expect(print).toHaveBeenCalledTimes(1);
  expect(createHash('sha256').update(print.mock.calls[0][0]).digest('hex'))
    .toBe('c61972502afc28bdeb4e78116938306e286ed683a9df590f2a620a6124d7f410');
  expect(route.redirectUrl).toBeUndefined();
});

test('a different redirect origin reaches the base storefront route', () => {
  const { print, route } = redirect('/.well-known/apple-developer-merchantid-domain-association.bak');

  expect(print).not.toHaveBeenCalled();
  expect(route.redirectUrl).toBe('/storefront-redirect');
});
