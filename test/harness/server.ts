import './loader.ts';
import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { installRequestGlobals } from '../dw/index.js';
import OrderMgr from '../dw/order/OrderMgr.js';
import Site from '../dw/system/Site.js';

const token = process.env.SFCC_HARNESS_TOKEN;
const localUrl = process.env.SFCC_HARNESS_URL;
if (!token || !localUrl) throw new Error('Run pnpm e2e:start to configure the harness');

const authorization = Buffer.from(`Bearer ${token}`);
const localPort = Number(new URL(localUrl).port);
installRequestGlobals();
Site.current.setCustomPreferenceValue('moneiMode', 'test');
Site.current.setCustomPreferenceValue('moneiTestApiKey', process.env.MONEI_TEST_API_KEY?.trim());
Site.current.setCustomPreferenceValue('moneiTestAccountId', process.env.MONEI_TEST_ACCOUNT_ID?.trim());

function send(response: ServerResponse, status: number, body?: object) {
  response.writeHead(status, body ? { 'Content-Type': 'application/json' } : {});
  response.end(body ? JSON.stringify(body) : undefined);
}

async function readPreference(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 16_384) return null;
    chunks.push(chunk);
  }

  try {
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (typeof payload?.name === 'string' && /^monei[A-Z][a-zA-Z0-9]*$/.test(payload.name) && 'value' in payload) {
      return payload as { name: string; value: unknown };
    }
  } catch {
    return null;
  }
  return null;
}

async function handle(request: IncomingMessage, response: ServerResponse) {
  const { pathname, searchParams } = new URL(request.url ?? '/', localUrl);
  if (pathname === '/notify' && request.method === 'POST') return send(response, 200);
  if (pathname === '/return' && request.method === 'GET') return send(response, 200);

  const supplied = Buffer.from(request.headers.authorization ?? '');
  if (!pathname.startsWith('/_test/') || supplied.length !== authorization.length || !timingSafeEqual(supplied, authorization)) {
    return send(response, 404);
  }

  if (pathname === '/_test/order/read' && request.method === 'GET') {
    const orderNo = searchParams.get('orderNo');
    const order = orderNo && OrderMgr.getOrder(orderNo);
    if (!order) return send(response, 404);
    return send(response, 200, {
      orderNo: order.orderNo,
      status: order.status.value,
      paymentStatus: order.paymentStatus.value,
      confirmationStatus: order.confirmationStatus.value,
      exportStatus: order.exportStatus.value,
    });
  }
  if (pathname === '/_test/pref/set' && request.method === 'POST') {
    const preference = await readPreference(request);
    if (!preference) return send(response, 400);
    Site.current.setCustomPreferenceValue(preference.name, preference.value);
    return send(response, 204);
  }
  return send(response, 404);
}

const server = createServer((request, response) => {
  void handle(request, response).catch(() => send(response, 500));
});
server.on('error', () => {
  process.stderr.write('Unable to listen on the harness port\n');
  process.exitCode = 1;
});
server.listen(localPort, '127.0.0.1', () => process.stdout.write('Harness listening\n'));
