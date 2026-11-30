import { expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

type PaymentMethod = 'MONEI_CARD' | 'MONEI_BIZUM' | 'MONEI_PAYPAL' | 'MONEI_WALLET';
type Order = { orderNo: string; paymentId: string; transactionType: 'SALE' | 'AUTH'; returnUrl: string };

const scripts = new URL('../../cartridges/int_monei_sfra/cartridge/static/default/js/', import.meta.url);

function escapeAttribute(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

export async function openOnsite(page: Page, method: PaymentMethod) {
  const response = await fetch(new URL('/_test/order/create', process.env.SFCC_HARNESS_URL), {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.SFCC_HARNESS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ method }),
  });
  expect(response.status, 'the harness created and authorized an order').toBe(201);
  const order = await response.json() as Order;
  expect(order.paymentId, 'MONEI returned a payment ID').toBeTruthy();

  const body = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Complete your payment</title>
    <form id="monei-onsite"
      data-monei-payment-id="${escapeAttribute(order.paymentId)}"
      data-monei-method="${method}"
      data-monei-language="en"
      data-monei-transaction-type="${order.transactionType}"
      data-monei-return-url="${escapeAttribute(order.returnUrl)}">
      ${method === 'MONEI_CARD' ? `
        <label for="monei-cardholder-name">Name on card</label>
        <input id="monei-cardholder-name" type="text" required pattern=".*\\S.*" />
        <div id="monei-card-input"></div>
        <button type="submit" disabled>Pay</button>` : '<div id="monei-component"></div>'}
      <div id="monei-onsite-error" role="alert"></div>
      <div id="monei-load-error" role="alert" hidden>The payment form could not load.</div>
    </form>
    <script src="https://js.monei.com/v3/monei.js" defer></script>
    <script src="/moneiPay.js" defer></script></html>`;

  const onsiteUrl = new URL('/onsite', order.returnUrl).href;
  const bundleUrl = new URL('/moneiPay.js', onsiteUrl).href;
  await page.route(bundleUrl, (route) => route.fulfill({
    contentType: 'text/javascript', body: readFileSync(new URL('moneiPay.js', scripts), 'utf8'),
  }));
  await page.route(onsiteUrl, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body }));
  await page.goto(onsiteUrl, { waitUntil: 'domcontentloaded' });
  return { ...order, onsiteUrl };
}
