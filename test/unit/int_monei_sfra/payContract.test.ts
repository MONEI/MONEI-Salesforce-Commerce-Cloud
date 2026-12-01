import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const cartridge = new URL('../../../cartridges/int_monei_sfra/cartridge/', import.meta.url);
const template = readFileSync(new URL('templates/default/monei/pay.isml', cartridge), 'utf8');
const script = readFileSync(new URL('client/default/js/moneiPay.js', cartridge), 'utf8');

test('the pay template supplies the storefront bundle’s data attributes', () => {
  const attributes = [...template.matchAll(/\b(data-monei-[\w-]+)=/g)].map((match) => match[1]);
  const dataset = /\{([^}]+)\} = form\.dataset\b/.exec(script)?.[1] ?? '';
  const reads = dataset.split(',').map((key) => `data-${key.trim().replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`);

  expect(attributes.sort()).toEqual(reads.sort());
});

test('the pay template includes every component mount and a submit button disabled until CardInput loads', () => {
  const ids = [...script.matchAll(/getElementById\('([^']+)'\)|\.render\('#([^']+)'\)/g)]
    .map((match) => match[1] ?? match[2]);
  const templateIds = [...template.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
  expect(templateIds.sort()).toEqual(ids.sort());
  expect(script).toContain(`form.querySelector('button[type="submit"]')`);
  expect(template).toMatch(/<button\b[^>]*\btype="submit"[^>]*\sdisabled[\s>]/);
});

test('the PayPal mount does not shadow the SDK’s window property', () => {
  expect(template).not.toMatch(/\bid\s*=\s*['"]monei-paypal['"]/i);
});
