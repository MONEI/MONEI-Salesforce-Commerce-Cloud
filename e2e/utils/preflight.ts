import { pathToFileURL } from 'node:url';

const requiredMethods = ['card', 'bizum', 'paypal'];

export function testApiKey() {
  const key = process.env.MONEI_TEST_API_KEY?.trim();
  if (!key?.startsWith('pk_test_') || key.length === 'pk_test_'.length) {
    throw new Error('Set MONEI_TEST_API_KEY to a pk_test_ key in e2e/.env or the environment');
  }
  return key;
}

async function preflight() {
  const key = testApiKey();
  let response: Response;
  try {
    response = await fetch('https://api.monei.com/v1/allowed-payment-methods', {
      headers: { Authorization: key },
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Error('MONEI allowed-payment-methods preflight failed to connect');
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`MONEI allowed-payment-methods preflight failed (HTTP ${response.status})`);
  }

  const allowed = await response.json().catch(() => null) as {
    livemode?: boolean; accountId?: string; paymentMethods?: string[];
  } | null;
  if (allowed?.livemode !== false || !Array.isArray(allowed.paymentMethods)) {
    throw new Error('MONEI preflight expected a test account and a list of payment methods');
  }
  const accountId = process.env.MONEI_TEST_ACCOUNT_ID?.trim();
  if (accountId && accountId !== allowed.accountId) {
    throw new Error('MONEI_TEST_ACCOUNT_ID does not match the test key’s account');
  }

  const { paymentMethods } = allowed;
  const missing = requiredMethods.filter((method) => !paymentMethods.includes(method));
  if (missing.length) throw new Error(`MONEI test account does not offer: ${missing.join(', ')}`);
  process.stdout.write(`MONEI test account offers ${requiredMethods.join(', ')}\n`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    await preflight();
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    process.exitCode = 1;
  }
}
