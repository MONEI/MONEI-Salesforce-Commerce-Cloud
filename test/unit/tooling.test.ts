import { ESLint } from 'eslint';
import { expect, test } from 'vitest';

test('server lint rejects async functions and accepts arrow functions supported by SFCC', async () => {
  const eslint = new ESLint();
  const options = { filePath: 'cartridges/int_monei/cartridge/scripts/compatibility-fixture.js' };

  const [unsupported] = await eslint.lintText('module.exports = async function () { return 42; };', options);
  expect(unsupported.messages.map(({ ruleId }) => ruleId)).toEqual(['es-x/no-async-functions']);

  const [supported] = await eslint.lintText('module.exports = () => 42;', options);
  expect(supported.messages).toEqual([]);
});
