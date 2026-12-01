import { expect, test, type Page } from '@playwright/test';
import { answerChallenge, getPayment, harness, openHosted, payCardOnHostedPage } from '../fixtures/hosted.ts';

// Hosted payment requests can carry tokens.
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

async function payWithNewCard(page: Page, customerNo: string) {
  const { paymentId } = await openHosted(page, 'MONEI_CARD', customerNo);
  await payCardOnHostedPage(page);
  await answerChallenge(page, 'complete');
  await expect.poll(async () => (await getPayment(paymentId)).status, { timeout: 60_000 }).toBe('SUCCEEDED');
  return getPayment(paymentId);
}

function mapping(customerNo: string) {
  return harness(`/_test/customer/read?customerNo=${encodeURIComponent(customerNo)}`);
}

async function mappedId(customerNo: string) {
  const response = await mapping(customerNo);
  expect(response.status).toBe(200);
  return (await response.json() as { id: string }).id;
}

function remoteCustomer(id: string) {
  return harness(`/_test/customer/read?id=${encodeURIComponent(id)}`);
}

async function deleteProfileAndRunCleanup(customerNo: string) {
  expect((await harness('/_test/profile/delete', { customerNo })).status).toBe(204);
  expect((await harness('/_test/job/customerCleanup', {})).status).toBe(204);
}

let customerNo: string | undefined;

test.beforeEach(async () => {
  customerNo = undefined;
  const response = await harness('/_test/profile/create', {});
  expect(response.status).toBe(201);
  ({ customerNo } = await response.json() as { customerNo: string });
});

test.afterEach(async () => {
  if (customerNo) await deleteProfileAndRunCleanup(customerNo);
});

test('links the signed-in payment to a MONEI customer and cleans it up after the profile is deleted', async ({ page }) => {
  const payment = await payWithNewCard(page, customerNo!);
  const id = await mappedId(customerNo!);
  expect(payment.customerId).toBe(id);
  const remote = await remoteCustomer(id);
  expect(remote.status).toBe(200);
  expect(await remote.json()).toEqual({ id, metadata: { platform: 'salesforce', platformCustomerId: customerNo } });

  await deleteProfileAndRunCleanup(customerNo!);
  expect((await remoteCustomer(id)).status).toBe(404);
  expect((await mapping(customerNo!)).status).toBe(404);
});

test('pays without a customer deleted at MONEI, then links a new one', async ({ page }) => {
  test.slow();
  const first = await payWithNewCard(page, customerNo!);
  const deleted = await mappedId(customerNo!);
  expect(first.customerId).toBe(deleted);
  expect((await harness('/_test/customer/deleteRemote', { id: deleted })).status).toBe(204);

  const second = await payWithNewCard(page, customerNo!);
  expect(second.customerId).toBeFalsy();
  expect((await mapping(customerNo!)).status).toBe(404);

  const third = await payWithNewCard(page, customerNo!);
  const relinked = await mappedId(customerNo!);
  expect(relinked).not.toBe(deleted);
  expect(third.customerId).toBe(relinked);
});
