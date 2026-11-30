import { createRequire } from 'node:module';
import { expect, test } from 'vitest';
import Encoding from 'dw/crypto/Encoding';

const loadCartridgeModule = createRequire(import.meta.url);

test('Mac produces a real HMAC-SHA256 so a no-op cannot mask broken signature verification', () => {
  const Mac = loadCartridgeModule('dw/crypto/Mac');
  const digest = new Mac(Mac.HMAC_SHA_256).digest('a', 'k');
  expect(Encoding.toHex(digest)).toBe('78da91511e675587f5b9df78bedebaf5560da2abb88162ee875dcdf744951d9e');
});

test('persistent setters reject writes outside a transaction', () => {
  const Order = loadCartridgeModule('dw/order/Order');
  const Site = loadCartridgeModule('dw/system/Site');
  const order = new Order('00001234');
  const instrument = order.createPaymentInstrument('MONEI_CARD', order.totalGrossPrice);

  expect(() => order.setPaymentStatus(Order.PAYMENT_STATUS_PAID)).toThrow('requires an active transaction');
  expect(() => instrument.paymentTransaction.setTransactionID('fixture')).toThrow('requires an active transaction');
  expect(() => Site.current.setCustomPreferenceValue('moneiMode', 'test')).toThrow('requires an active transaction');
  expect(order.paymentStatus.value).toBe(Order.PAYMENT_STATUS_NOTPAID);
  expect(instrument.paymentTransaction.transactionID).toBeNull();
  expect(Site.current.getCustomPreferenceValue('moneiMode')).toBeNull();
});
