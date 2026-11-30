import { fileURLToPath } from 'node:url';
import urlUtils from '../dw/web/URLUtils.js';
import { registerCartridgeModules } from '../resolver.ts';

const routes = new Map([['Monei-Return', '/return'], ['Monei-Notify', '/notify']]);

function mappedUrl(route: string, params: string[]) {
  const path = routes.get(route);
  if (!path) return undefined;

  const origin = process.env.SFCC_HARNESS_TUNNEL_URL;
  if (!origin) throw new Error('Harness tunnel URL is missing');
  const destination = new URL(path, origin);
  for (let index = 0; index < params.length; index += 2) {
    destination.searchParams.append(params[index], params[index + 1]);
  }
  return destination.href;
}

export function url(route: string, ...params: string[]) {
  return mappedUrl(route, params) ?? urlUtils.url(route, ...params);
}

export function https(route: string, ...params: string[]) {
  return mappedUrl(route, params) ?? urlUtils.https(route, ...params);
}

registerCartridgeModules({
  'dw/svc/LocalServiceRegistry': fileURLToPath(new URL('./svc.ts', import.meta.url)),
  'dw/web/URLUtils': fileURLToPath(import.meta.url),
});
