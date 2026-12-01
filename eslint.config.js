import js from '@eslint/js';
import es from 'eslint-plugin-es-x';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const cartridgeServer = 'cartridges/*/cartridge/{controllers,scripts,models}/**/*.js';
const storefrontClient = 'cartridges/*/cartridge/client/**/*.js';

export default [
  { ignores: ['**/static/default/{js,css}/**', 'e2e/.generated/**', '**/playwright-report/**', '**/test-results/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended.map((config) => ({
    ...config,
    files: ['**/*.ts'],
  })),
  {
    files: ['**/*.{js,ts}'],
    ignores: [cartridgeServer, storefrontClient],
    languageOptions: { globals: globals.node },
  },
  {
    files: [storefrontClient],
    languageOptions: { globals: globals.browser },
  },
  {
    ...es.configs['flat/restrict-to-es2015'],
    files: [cartridgeServer],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { dw: 'readonly', empty: 'readonly', request: 'readonly', response: 'readonly', session: 'readonly', customer: 'readonly' },
    },
    rules: {
      ...es.configs['flat/restrict-to-es2015'].rules,
      'es-x/no-classes': 'error',
      'es-x/no-computed-properties': 'error',
      'es-x/no-default-parameters': 'error',
      'es-x/no-modules': 'error',
      'es-x/no-new-target': 'error',
      'es-x/no-promise': 'error',
      'es-x/no-rest-parameters': 'error',
      'es-x/no-spread-elements': 'error',
      // SFCC 22.7 requires a catch binding.
      'no-unused-vars': ['error', { caughtErrors: 'none' }],
      'no-restricted-syntax': ['error', {
        selector: ':matches(ForStatement, ForInStatement, ForOfStatement, WhileStatement, DoWhileStatement) VariableDeclaration[kind="const"]',
        message: 'Use let in loops: Rhino can bind const once per function, so later iterations keep the first value.',
      }],
      // The 22.7 release adds these features to the Rhino runtime.
      'es-x/no-bigint': 'off',
      'es-x/no-exponential-operators': 'off',
      'es-x/no-global-this': 'off',
      'es-x/no-object-entries': 'off',
      'es-x/no-object-fromentries': 'off',
      'es-x/no-object-values': 'off',
    },
  },
];
