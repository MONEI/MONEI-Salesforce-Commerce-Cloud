import { createRequire } from 'node:module';
import { expect, test } from 'vitest';

const loadCartridgeModule = createRequire(import.meta.url);
const signature = loadCartridgeModule('*/cartridge/scripts/monei/signature');

const timestamp = 't=1794643200';
const body = '{"id": "fixture-payment", "livemode": false}';
const manual = { apiKey: 'pk_test_signature_fixture' };
const connect = { apiKey: 'mk_test_signature_fixture', signingSecret: 'mksec_previous_signature_fixture' };
const currentSecret = 'mksec_current_signature_fixture';

// HMAC-SHA256 fixtures generated independently with Python's hmac module.
const v1 = 'ef6613307a2a07acdfb8a634792b62150cafb0d8db42797efe226ae4c33590fc';
const previousV2 = '8d5eedfd4dda8c97c8dc99d85f2cec8fb153bcd76f50da0ad113477b995f9739';
const currentV2 = '2c27b0dc2a63cb8c9c4122bd42c0332d5c940e7a667385eaf560e13d81fc807d';
const rotationHeader = `${timestamp},v2=${currentV2},v2=${previousV2}`;

test('a manual store verifies v1 over the original body including JSON whitespace', () => {
  expect(signature.verify(body, `${timestamp},v1=${v1}`, manual)).toEqual({ ok: true });
});

test('a Connect store still on the previous secret can verify the second v2 in a rotation header', () => {
  expect(signature.verify(body, rotationHeader, connect)).toEqual({ ok: true });
});

test('a Connect store on the current secret can verify the first v2 in a rotation header', () => {
  expect(signature.verify(body, rotationHeader, { ...connect, signingSecret: currentSecret })).toEqual({ ok: true });
});

test('a valid v2 cannot make up for an invalid v1 on a manual store', () => {
  const header = `${timestamp},v1=${v1.slice(0, -1)}0,v2=${previousV2}`;

  expect(signature.verify(body, header, { ...manual, signingSecret: connect.signingSecret })).toEqual({ ok: false });
});

test('a Connect store requires v2 even if v1 matches its signing secret', () => {
  expect(signature.verify(body, `${timestamp},v1=${previousV2}`, connect)).toEqual({ ok: false });
});

test('changing one byte in the body invalidates an otherwise valid v1', () => {
  expect(signature.verify(body.replace('fixture-payment', 'fixture-paymenX'), `${timestamp},v1=${v1}`, manual))
    .toEqual({ ok: false });
});

test('an absent signature header returns a failed result', () => {
  expect(signature.verify(body, undefined, manual)).toEqual({ ok: false });
});

test('a timestamp alone cannot verify a manual callback', () => {
  expect(signature.verify(body, timestamp, manual)).toEqual({ ok: false });
});

test('a bare v1 field invalidates the header even if another v1 would verify', () => {
  expect(signature.verify(body, `${timestamp},v1=${v1},v1`, manual)).toEqual({ ok: false });
});

test('non-ASCII characters in the body are verified as UTF-8 bytes', () => {
  const utf8Body = '{"id":"fixture-payment","customer":{"name":"José Peña"}}';
  const utf8V1 = 'd297fbce63c06aa4867efdf59c7aedc8fd3dc1aaf14c56632d53b78d6756dd71';

  expect(signature.verify(utf8Body, `${timestamp},v1=${utf8V1}`, manual)).toEqual({ ok: true });
});
