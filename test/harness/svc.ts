import { MessageChannel, Worker, isMainThread, receiveMessageOnPort, workerData } from 'node:worker_threads';

const services = new Map([
  ['monei.http', { url: 'https://api.monei.com/v1/', timeout: 30_000 }],
  ['monei.oauth', { url: 'https://oauth.monei.com/', timeout: 40_000 }],
]);

type Client = { statusCode: number; text: string; errorText: string | null };
type Request = { url: string; method: string; headers: Record<string, string>; body?: string };
type Callbacks<Params extends unknown[], Result> = {
  createRequest: (service: Service, ...params: Params) => string | null | undefined;
  parseResponse: (service: Service, client: Client) => Result;
};
type Service = {
  getURL: () => string;
  setURL: (url: string) => void;
  getRequestMethod: () => string;
  setRequestMethod: (method: string) => void;
  setAuthentication: (authentication: string) => void;
  addHeader: (name: string, value: string) => void;
  getConfiguration: () => { getCredential: () => { getURL: () => string } };
};

async function runWorker() {
  const { request, timeout, signal, port } = workerData;
  let client: Client | null = null;
  try {
    const { url, ...options } = request as Request;
    if (new URL(url).protocol !== 'https:') throw new Error('Harness services require HTTPS');
    const response = await fetch(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(timeout) });
    const text = await response.text();
    client = { statusCode: response.status, text, errorText: response.ok ? null : text };
  } catch {
    // Keep errors from the HTTP client out of logs and test reports.
  } finally {
    port.postMessage(client);
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
    port.close();
  }
}

if (!isMainThread && workerData?.port) void runWorker();

function exchange(request: Request, timeout: number): Client | null {
  const signal = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { request, timeout, signal, port: port2 }, transferList: [port2],
  });
  worker.on('error', () => {});
  try {
    // The worker queues the result before releasing the caller, so no event loop turn is needed.
    if (Atomics.wait(signal, 0, 0, timeout) === 'timed-out') return null;
    return receiveMessageOnPort(port1)?.message ?? null;
  } finally {
    port1.close();
    void worker.terminate();
  }
}

export function createService<Params extends unknown[], Result>(id: string, callbacks: Callbacks<Params, Result>) {
  const config = services.get(id);
  if (!config) throw new Error('Unknown harness service ID');

  let url = config.url;
  let method = 'GET';
  const headers: Record<string, string> = {};
  const service = {
    getURL: () => url,
    setURL: (value: string) => { url = value; },
    getRequestMethod: () => method,
    setRequestMethod: (value: string) => { method = value; },
    setAuthentication: (value: string) => {
      if (value !== 'NONE') throw new Error('Harness services do not use credential authentication');
    },
    addHeader: (name: string, value: string) => { headers[name] = value; },
    getConfiguration: () => ({ getCredential: () => ({ getURL: () => config.url }) }),
    call(...params: Params) {
      const body = callbacks.createRequest(service, ...params) ?? undefined;
      const client = exchange({ url, method, headers, body }, config.timeout);
      if (!client) return { ok: false, status: 'ERROR', error: 0, errorMessage: null, object: null };
      if (client.errorText !== null) {
        return { ok: false, status: 'ERROR', error: client.statusCode, errorMessage: client.errorText, object: null };
      }
      return { ok: true, status: 'OK', error: 0, errorMessage: null, object: callbacks.parseResponse(service, client) };
    },
  };
  return service;
}
