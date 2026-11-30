import { expect, test, type Page } from '@playwright/test';
import { readOrder } from '../fixtures/hosted.ts';
import { openOnsite } from '../fixtures/onsite.ts';
import { approveInPayPal, openPayPalFromButton, PAYPAL_TEST_TIMEOUT } from '../utils/paypal.ts';
import { testApiKey } from '../utils/preflight.ts';

// SDK requests can contain a payment token and the PayPal popup contains sandbox credentials.
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

const cardWithChallenge = '4444444444444406';
const mountTimeout = 60_000;
const keystrokeDelay = 40;

async function enterCard(page: Page, number: string) {
  await page.getByLabel('Name on card').fill('Ana Onsite');
  const frame = page.frameLocator('#monei-card-input iframe[title="monei_card_input"]');
  for (const [field, value] of [['card-number-input', number], ['expiry-date-input', '1234'], ['cvc-input', '123']]) {
    const input = frame.getByTestId(field);
    await expect(input).toBeEditable({ timeout: mountTimeout });
    await input.click();
    await input.pressSequentially(value, { delay: keystrokeDelay });
  }
  await expect(frame.getByTestId('expiry-date-input')).toHaveValue('12 / 34');
  await page.getByRole('button', { name: 'Pay', exact: true }).click();
}

async function answerChallenge(page: Page, outcome: 'complete' | 'fail') {
  const button = page.frameLocator('iframe[title="monei_payment_modal"]').frameLocator('iframe').getByTestId(`${outcome}-button`);
  await expect(button, '3DS challenge is displayed').toBeVisible({ timeout: mountTimeout });
  // Keyboard input follows focus into the second cross-origin frame.
  await button.focus();
  await page.keyboard.press('Enter');
}

async function getPayment(id: string) {
  const response = await fetch(`https://api.monei.com/v1/payments/${encodeURIComponent(id)}`, {
    headers: { Authorization: testApiKey() },
  });
  expect(response.status, 'MONEI payment lookup succeeded').toBe(200);
  return await response.json() as { status: string; paymentMethod?: { card?: { cardholderName?: string } } };
}

async function afterReturn(page: Page, url: string, complete: () => Promise<void>) {
  const [response] = await Promise.all([
    page.waitForResponse((response) => response.url() === url && response.request().frame() === page.mainFrame(), {
      timeout: 120_000,
    }),
    complete(),
  ]);
  expect(response.status()).toBe(200);
  return await response.json() as { outcome: string };
}

test('onsite card completes 3DS and submits the cardholder name', async ({ page }) => {
  const order = await openOnsite(page, 'MONEI_CARD');
  await enterCard(page, cardWithChallenge);

  const result = await afterReturn(page, order.returnUrl, () => answerChallenge(page, 'complete'));
  expect(result.outcome).toBe('placed');
  const payment = await getPayment(order.paymentId);
  expect(payment.status).toBe('SUCCEEDED');
  expect(payment.paymentMethod?.card?.cardholderName).toBe('ANA ONSITE');
});

test('failed 3DS still reaches Return and fails the order', async ({ page }) => {
  const order = await openOnsite(page, 'MONEI_CARD');
  await enterCard(page, cardWithChallenge);

  const result = await afterReturn(page, order.returnUrl, () => answerChallenge(page, 'fail'));
  expect(result.outcome).toBe('failed');
});

test('an invalid card number shows the component error without leaving the pay page', async ({ page }) => {
  const order = await openOnsite(page, 'MONEI_CARD');
  await enterCard(page, '4444444444444407');

  await expect(page.locator('#monei-onsite-error')).toContainText(/invalid|incorrect/i);
  await expect(page).toHaveURL(order.onsiteUrl);
});

test('the Bizum modal submits its token and completes the payment', async ({ page }) => {
  const order = await openOnsite(page, 'MONEI_BIZUM');
  const button = page.frameLocator('#monei-component iframe[title="monei_bizum_button"]').getByTestId('bizum-button');
  await expect(button, 'the Bizum component mounted').toBeVisible({ timeout: mountTimeout });
  await button.click();
  const modal = page.frameLocator('iframe[title="monei_bizum"]');
  const phone = modal.getByTestId('bizum-phone-input');
  // The iframe can reset the field during hydration.
  await expect(async () => {
    await phone.fill('');
    await phone.pressSequentially('+34500000000', { delay: keystrokeDelay });
    expect((await phone.inputValue()).replace(/\D/g, '')).toBe('34500000000');
  }).toPass({ timeout: 30_000 });

  await afterReturn(page, order.returnUrl, () => modal.getByTestId('bizum-pay-button').click());
  await expect.poll(async () => (await getPayment(order.paymentId)).status, { timeout: 60_000 }).toBe('SUCCEEDED');
  await expect.poll(async () => (await readOrder(order.orderNo)).status, { timeout: 60_000 }).toBe(3);
});

test.describe('onsite PayPal', () => {
  test.describe.configure({ retries: process.env.CI ? 1 : 0 });

  test('the sandbox approval completes the onsite payment', async ({ page }) => {
    test.setTimeout(PAYPAL_TEST_TIMEOUT);
    const order = await openOnsite(page, 'MONEI_PAYPAL');
    const surface = await openPayPalFromButton(page);
    const result = await afterReturn(page, order.returnUrl, () => approveInPayPal(surface));
    expect(result.outcome).toBe('placed');
    expect((await getPayment(order.paymentId)).status).toBe('SUCCEEDED');
  });
});

test('the wallet component mounts Google Pay in Chromium without an error', async ({ page }) => {
  let storefrontError = false;
  page.on('pageerror', (error) => { if (error.stack?.includes('/moneiPay.js')) storefrontError = true; });
  await openOnsite(page, 'MONEI_WALLET');

  const wallet = page.frameLocator('#monei-component iframe[title="monei_payment_request"]');
  const googlePay = wallet.getByRole('button', { name: 'Google Pay' });
  await expect(googlePay).toBeVisible({ timeout: mountTimeout });
  await expect(googlePay).toBeEnabled({ timeout: mountTimeout });
  await expect(page.locator('#monei-onsite-error')).toBeEmpty();
  expect(storefrontError).toBe(false);
});
