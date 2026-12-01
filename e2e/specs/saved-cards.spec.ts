import { expect, test } from '@playwright/test';
import { answerChallenge, getPayment, harness, openHosted, payCardOnHostedPage, readOrder } from '../fixtures/hosted.ts';

test.use({ trace: 'off', screenshot: 'off', video: 'off' });

type WalletCard = { uuid: string; last4: string; paymentToken: string };

async function savedCards(customerNo: string): Promise<WalletCard[]> {
  const response = await harness(`/_test/wallet/read?customerNo=${encodeURIComponent(customerNo)}`);
  expect(response.status).toBe(200);
  return response.json();
}

test('saves a card after 3DS, pays with it, and revokes the token on deletion', async ({ page }) => {
  test.slow();
  const profile = await harness('/_test/profile/create', {});
  expect(profile.status).toBe(201);
  const { customerNo } = await profile.json() as { customerNo: string };
  let deletion: Response;
  let cleanup: Response;
  try {
    const first = await openHosted(page, 'MONEI_CARD', customerNo, true);
    await payCardOnHostedPage(page);
    await answerChallenge(page, 'complete');

    await expect.poll(async () => (await savedCards(customerNo)).length, { timeout: 60_000 }).toBe(1);
    const [card] = await savedCards(customerNo);
    expect(card.last4).toBe('4406');
    expect(typeof card.paymentToken === 'string' && card.paymentToken.length > 0, 'MONEI saved a token').toBe(true);
    const paid = await getPayment(first.paymentId);
    expect(paid.status).toBe('SUCCEEDED');
    expect(Boolean(paid.customerId), 'the card has a MONEI customer').toBe(true);

    const response = await harness('/_test/order/create', { method: 'MONEI_CARD', customerNo, savedCardUUID: card.uuid });
    expect(response.status, 'the harness authorized an order using the wallet card').toBe(201);
    const second = await response.json() as { orderNo: string; paymentId: string };
    await expect.poll(async () => (await getPayment(second.paymentId)).status, { timeout: 60_000 }).toBe('SUCCEEDED');
    await expect.poll(async () => (await readOrder(second.orderNo)).status, { timeout: 60_000 }).toBe(3);

    const removed = await harness('/_test/wallet/delete', { customerNo, uuid: card.uuid });
    expect(removed.status).toBe(204);
    expect((await savedCards(customerNo)).length).toBe(0);
    const revoked = await harness('/_test/payment/createWithToken', {
      customerId: paid.customerId,
      paymentToken: card.paymentToken,
    });
    expect(revoked.status).toBe(400);
    expect(await revoked.json()).toEqual({ message: 'Invalid payment method' });
  } finally {
    try {
      deletion = await harness('/_test/profile/delete', { customerNo });
    } finally {
      cleanup = await harness('/_test/job/customerCleanup', {});
    }
  }
  expect(deletion.status).toBe(204);
  expect(cleanup.status).toBe(204);
});
