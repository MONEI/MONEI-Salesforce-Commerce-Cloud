import { statSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const cartridges = join(root, 'cartridges');
const stubs = join(root, 'test/stubs');
const dw = join(root, 'test/dw');

function cartridgePath(importer = '') {
  if (/(?:cartridges|test\/unit)\/int_monei_sfra\//.test(importer)) return ['int_monei_sfra', 'int_monei'];
  if (/(?:cartridges|test\/unit)\/bm_monei\//.test(importer)) return ['bm_monei', 'int_monei'];
  return ['int_monei'];
}

function findModule(directory: string, name: string) {
  const file = join(directory, name);
  return [file, `${file}.js`, join(file, 'index.js')].find(
    (candidate) => statSync(candidate, { throwIfNoEntry: false })?.isFile(),
  );
}

export function resolveCartridgeModule(specifier: string, importer?: string) {
  if (specifier === 'server') return join(stubs, 'server.js');
  if (specifier.startsWith('dw/')) return findModule(dw, specifier.slice(3));
  if (!specifier.startsWith('*/cartridge/')) return undefined;

  const name = specifier.slice(2);
  for (const cartridge of cartridgePath(importer)) {
    const file = findModule(join(cartridges, cartridge), name);
    if (file) return file;
  }
  return findModule(stubs, name);
}

export function registerCartridgeModules(overrides: Readonly<Record<string, string>> = {}) {
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      const file = overrides[specifier] ?? resolveCartridgeModule(specifier, context.parentURL);
      if (!file) return nextResolve(specifier, context);
      return { url: pathToFileURL(file).href, shortCircuit: true };
    },
    load(url, context, nextLoad) {
      const source = nextLoad(url, context);
      if (source.format !== 'commonjs' || !url.startsWith('file:')) return source;
      const filename = fileURLToPath(url).replaceAll('\\', '/');
      const controller = /\/cartridges\/int_monei_sfra\/(cartridge\/controllers\/[^/]+\.js)$/.exec(filename)?.[1];
      const base = controller && findModule(stubs, controller);
      if (!base) return source;

      // The platform exposes the next controller on the cartridge path as module.superModule.
      return {
        ...source,
        source: `'use strict'; Object.defineProperty(module, 'superModule', { get: () => require(${JSON.stringify(base)}) });\n`
          + readFileSync(filename, 'utf8'),
      };
    },
  });
}
