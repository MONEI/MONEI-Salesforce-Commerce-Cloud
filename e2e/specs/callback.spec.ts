import { expect, test } from '@playwright/test';
import { answerChallenge, getPayment, matchesReturn, openHosted, payCardOnHostedPage, readOrder } from '../fixtures/hosted.ts';

// Hosted payment requests can carry tokens.
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

test('the real signed callback places the order with the buyer’s Return blocked', async ({ page }) => {
  const order = await openHosted(page, 'MONEI_CARD');
  let blocked = false;
  // Return also syncs the order and would mask a broken callback.
  await page.route((url) => matchesReturn(url, order.returnUrl), async (route) => {
    blocked = true;
    await route.abort();
  });

  await payCardOnHostedPage(page);
  await answerChallenge(page, 'complete');
  await expect.poll(() => blocked, { timeout: 90_000 }).toBe(true);
  expect((await getPayment(order.paymentId)).status).toBe('SUCCEEDED');

  await expect.poll(async () => {
    const { status, paymentStatus, notifyPaths } = await readOrder(order.orderNo);
    return { status, paymentStatus, notifyPaths: [...new Set(notifyPaths)] };
  }, { timeout: 90_000 }).toEqual({ status: 3, paymentStatus: 2, notifyPaths: ['verified'] });
});
