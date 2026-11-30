import { createRequire } from 'node:module';
import { expect, test } from 'vitest';
import Encoding from 'dw/crypto/Encoding';

const loadCartridgeModule = createRequire(import.meta.url);

test('Mac produces a real HMAC-SHA256 so a no-op cannot mask broken signature verification', () => {
  const Mac = loadCartridgeModule('dw/crypto/Mac');
  const digest = new Mac(Mac.HMAC_SHA_256).digest('a', 'k');
  expect(Encoding.toHex(digest)).toBe('78da91511e675587f5b9df78bedebaf5560da2abb88162ee875dcdf744951d9e');
});
