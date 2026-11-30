import { defineConfig } from 'vitest/config';
import { resolveCartridgeModule } from './test/resolver.ts';

export default defineConfig({
  plugins: [{
    name: 'sfcc-cartridge-modules',
    resolveId(specifier, importer) {
      return resolveCartridgeModule(specifier, importer);
    },
  }],
  test: {
    environment: 'node',
    include: ['test/unit/**/*.test.ts'],
    setupFiles: ['./test/setup.ts'],
  },
});
