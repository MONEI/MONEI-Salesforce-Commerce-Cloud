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

test('server lint rejects default parameters, rest parameters, and spread', async () => {
  const eslint = new ESLint();
  const [result] = await eslint.lintText(
    'module.exports = (value = 1, ...rest) => [value, ...rest];',
    { filePath: 'cartridges/int_monei/cartridge/scripts/compatibility-fixture.js' },
  );
  expect(result.messages.map(({ ruleId }) => ruleId).sort()).toEqual([
    'es-x/no-default-parameters', 'es-x/no-rest-parameters', 'es-x/no-spread-elements',
  ]);
});
