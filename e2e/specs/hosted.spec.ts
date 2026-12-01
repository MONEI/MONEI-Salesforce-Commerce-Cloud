import { expect, test, type Page } from '@playwright/test';
import { answerChallenge, getPayment, matchesReturn, openHosted, payCardOnHostedPage, readOrder } from '../fixtures/hosted.ts';
import { approveInPayPal, PAYPAL_TEST_TIMEOUT } from '../utils/paypal.ts';

// Hosted payment requests can carry tokens and PayPal uses sandbox credentials.
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

async function afterReturn(page: Page, returnUrl: string, complete: () => Promise<void>) {
  const [response] = await Promise.all([
    page.waitForResponse((response) => matchesReturn(new URL(response.url()), returnUrl)
      && response.request().frame() === page.mainFrame(), { timeout: 90_000 }),
    complete(),
  ]);
  expect(response.status()).toBe(200);
  return await response.json() as { outcome: string };
}

test('hosted 3DS places and pays the Salesforce order', async ({ page }) => {
  const order = await openHosted(page, 'MONEI_CARD');
  await payCardOnHostedPage(page);

  const result = await afterReturn(page, order.returnUrl, () => answerChallenge(page, 'complete'));
  expect(result.outcome).toBe('placed');
  expect(await readOrder(order.orderNo)).toMatchObject({ status: 3, paymentStatus: 2 });
  const payment = await getPayment(order.paymentId);
  expect(payment.status).toBe('SUCCEEDED');
  expect(payment.traceDetails?.userAgent).toMatch(/^MONEI\/Salesforce\//);
});

test('a hosted 3DS decline fails the order on Return', async ({ page }) => {
  const order = await openHosted(page, 'MONEI_CARD');
  await payCardOnHostedPage(page);

  const result = await afterReturn(page, order.returnUrl, () => answerChallenge(page, 'fail'));
  expect(result.outcome).toBe('failed');
});

test('the hosted back link cancels the payment and fails the order on Return', async ({ page }) => {
  const order = await openHosted(page, 'MONEI_CARD');
  const result = await afterReturn(page, order.returnUrl, () => page.locator('a[href*="/return?orderID="]').click());

  expect(result.outcome).toBe('failed');
  expect((await getPayment(order.paymentId)).status).toBe('CANCELED');
});

test.describe('hosted PayPal', () => {
  test.describe.configure({ retries: process.env.CI ? 1 : 0 });

  test('hosted sandbox approval places the order', async ({ page }) => {
    test.setTimeout(PAYPAL_TEST_TIMEOUT);
    const order = await openHosted(page, 'MONEI_PAYPAL');
    await page.waitForURL(/paypal\.com/, { timeout: 90_000 });

    const result = await afterReturn(page, order.returnUrl, () => approveInPayPal(page));
    expect(result.outcome).toBe('placed');
  });
});
