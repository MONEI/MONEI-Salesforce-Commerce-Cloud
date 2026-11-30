import { expect, test, type Page } from '@playwright/test';
import { setTimeout } from 'node:timers/promises';
import { answerChallenge, getPayment, harness, matchesReturn, openHosted, payCardOnHostedPage, readOrder } from '../fixtures/hosted.ts';
import { testApiKey } from '../utils/preflight.ts';

// Hosted payment requests can carry tokens.
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

async function setTransactionType(value: 'AUTH' | 'SALE') {
  const response = await harness('/_test/pref/set', { name: 'moneiTransactionType', value });
  expect(response.status).toBe(204);
}

async function payCard(page: Page, transactionType: 'AUTH' | 'SALE') {
  await setTransactionType(transactionType);
  let order;
  try {
    order = await openHosted(page, 'MONEI_CARD');
  } finally {
    await setTransactionType('SALE');
  }

  await payCardOnHostedPage(page);
  const [response] = await Promise.all([
    page.waitForResponse((response) => matchesReturn(new URL(response.url()), order.returnUrl)
      && response.request().frame() === page.mainFrame(), { timeout: 90_000 }),
    answerChallenge(page, 'complete'),
  ]);
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ outcome: 'placed' });
  const expected = transactionType === 'AUTH' ? 'AUTHORIZED' : 'SUCCEEDED';
  expect((await getPayment(order.paymentId)).status).toBe(expected);
  expect((await readOrder(order.orderNo)).moneiStatus).toBe(expected);
  return order;
}

async function refundAmounts(id: string) {
  // The REST payment contains only the total. GraphQL returns one event per refund.
  const response = await fetch('https://graphql.monei.com', {
    method: 'POST',
    headers: { Authorization: testApiKey(), 'Content-Type': 'application/json', 'User-Agent': 'salesforce-monei-e2e' },
    body: JSON.stringify({
      query: 'query ($id: ID!) { chargeEvents(chargeId: $id, size: 100) { items { type createdAt object { lastRefundAmount } } } }',
      variables: { id },
    }),
  });
  const body = await response.json().catch(() => null) as {
    data?: { chargeEvents: { items: { type: string; createdAt: number; object: { lastRefundAmount: number } }[] } };
  } | null;
  if (!response.ok || !body?.data) throw new Error(`MONEI refund events could not be read (HTTP ${response.status})`);
  return body.data.chargeEvents.items
    .filter((event) => event.type === 'charge.refunded' || event.type === 'charge.partially_refunded')
    .sort((first, second) => first.createdAt - second.createdAt)
    .map((event) => event.object.lastRefundAmount);
}

async function runOperation(action: 'capture' | 'cancel' | 'refund', orderNo: string, amountMinor?: number) {
  const response = await harness(`/_test/op/${action}`, { orderNo, amountMinor });
  const outcome = await response.json() as { ok: boolean; messageKey: string };
  expect(response.status, outcome.messageKey).toBe(200);
  expect(outcome.ok).toBe(true);
}

test('capturing an AUTH card payment marks the Salesforce order paid', async ({ page }) => {
  const order = await payCard(page, 'AUTH');
  expect((await readOrder(order.orderNo)).paymentStatus).toBe(0);

  await runOperation('capture', order.orderNo);

  expect((await getPayment(order.paymentId)).status).toBe('SUCCEEDED');
  expect(await readOrder(order.orderNo)).toMatchObject({ paymentStatus: 2, moneiStatus: 'SUCCEEDED' });
});

test('canceling an AUTH card payment releases the MONEI hold', async ({ page }) => {
  const order = await payCard(page, 'AUTH');

  await runOperation('cancel', order.orderNo);

  expect((await getPayment(order.paymentId)).status).toBe('CANCELED');
  expect(await readOrder(order.orderNo)).toMatchObject({ paymentStatus: 0, moneiStatus: 'CANCELED' });
});

test('two equal refunds of a SALE card payment appear separately in MONEI', async ({ page }) => {
  const order = await payCard(page, 'SALE');

  await runOperation('refund', order.orderNo, 618);
  const firstRefundAt = Date.now();
  expect(await getPayment(order.paymentId)).toMatchObject({ status: 'PARTIALLY_REFUNDED', refundedAmount: 618 });
  expect((await readOrder(order.orderNo)).moneiStatus).toBe('PARTIALLY_REFUNDED');

  // Equal refund amounts are deduplicated by MONEI within three seconds.
  await setTimeout(Math.max(0, firstRefundAt + 4_000 - Date.now()));
  await runOperation('refund', order.orderNo, 618);

  expect(await getPayment(order.paymentId)).toMatchObject({ status: 'REFUNDED', refundedAmount: 1236 });
  expect((await readOrder(order.orderNo)).moneiStatus).toBe('REFUNDED');
  await expect.poll(() => refundAmounts(order.paymentId), { timeout: 60_000 }).toEqual([618, 618]);
});
