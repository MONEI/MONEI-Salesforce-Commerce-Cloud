import { expect, type Page } from '@playwright/test';
import { testApiKey } from '../utils/preflight.ts';

type HostedOrder = { orderNo: string; paymentId: string; returnUrl: string };

export async function harness(path: string, body?: object) {
  return fetch(new URL(path, process.env.SFCC_HARNESS_URL), {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${process.env.SFCC_HARNESS_TOKEN}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
}

export async function getPayment(paymentId: string) {
  const response = await fetch(`https://api.monei.com/v1/payments/${encodeURIComponent(paymentId)}`, {
    headers: { Authorization: testApiKey() },
  });
  expect(response.status, 'MONEI payment lookup succeeded').toBe(200);
  return await response.json() as {
    status: string;
    customerId?: string;
    refundedAmount?: number;
    nextAction?: { redirectUrl: string };
    paymentMethod?: { card?: { cardholderName?: string } };
    traceDetails?: { userAgent?: string };
  };
}

export async function openHosted(page: Page, method: 'MONEI_CARD' | 'MONEI_PAYPAL', customerNo?: string, saveCard?: boolean) {
  const response = await harness('/_test/order/create', { method, customerNo, saveCard });
  expect(response.status, 'the harness created and authorized an order').toBe(201);
  const order = await response.json() as HostedOrder;
  expect(order.paymentId, 'MONEI returned a payment ID').toBeTruthy();
  const { nextAction } = await getPayment(order.paymentId);
  if (!nextAction?.redirectUrl) throw new Error('MONEI returned no hosted checkout URL');
  await page.goto(nextAction.redirectUrl, { waitUntil: 'domcontentloaded' });
  return order;
}

export async function readOrder(orderNo: string) {
  const response = await harness(`/_test/order/read?orderNo=${encodeURIComponent(orderNo)}`);
  expect(response.status, 'the harness found the order').toBe(200);
  return await response.json() as { status: number; paymentStatus: number; moneiStatus?: string; notifyPaths: string[] };
}

export async function payCardOnHostedPage(page: Page) {
  await page.getByTestId('cardholder-name-input').fill('Ana Garcia');
  const frame = page.frameLocator('iframe[title="monei_card_input"]');
  for (const [field, value] of [
    ['card-number-input', '4444444444444406'], ['expiry-date-input', '1234'], ['cvc-input', '123'],
  ]) {
    const input = frame.getByTestId(field);
    await expect(input).toBeEditable({ timeout: 60_000 });
    await input.click();
    // MONEI formats the fields and advances on key events.
    await input.pressSequentially(value, { delay: 40 });
  }
  await expect(frame.getByTestId('expiry-date-input')).toHaveValue('12 / 34');
  await page.getByTestId('pay-button').click();
}

export async function answerChallenge(page: Page, outcome: 'complete' | 'fail') {
  const button = page.getByTestId(`${outcome}-button`);
  await expect(button, '3DS challenge is displayed').toBeVisible({ timeout: 60_000 });
  await button.click();
}

export function matchesReturn(url: URL, returnUrl: string) {
  const expected = new URL(returnUrl);
  return url.origin === expected.origin && url.pathname === expected.pathname
    && url.searchParams.get('orderID') === expected.searchParams.get('orderID');
}
