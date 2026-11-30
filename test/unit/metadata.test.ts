import { globSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { expect, test } from 'vitest';

const read = (file: string) => readFileSync(file, 'utf8');
const uncommentXml = (source: string) => source.replace(/<!--[\s\S]*?-->/g, '');
const xml = (file: string) => uncommentXml(read(file));
const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

function xmlIds(source: string, element: string, attribute: string) {
  const pattern = new RegExp('<' + element + '(?=\\s)[^>]*?\\s' + attribute + '\\s*=\\s*(["\'])(.*?)\\1', 'g');
  return [...source.matchAll(pattern)].map((match) => match[2]);
}

const systemTypes = xml('metadata/meta/system-objecttype-extensions.xml');
const customTypes = xml('metadata/meta/custom-objecttype-definitions.xml');
const sitePreferences = /<type-extension\s[^>]*\btype-id\s*=\s*(["'])SitePreferences\1[^>]*>([\s\S]*?)<\/type-extension>/
  .exec(systemTypes)?.[2] ?? '';
const definitions = {
  preference: xmlIds(sitePreferences, 'attribute-definition', 'attribute-id'),
  attribute: [
    ...xmlIds(systemTypes, 'attribute-definition', 'attribute-id'),
    ...xmlIds(customTypes, '(?:attribute|key)-definition', 'attribute-id'),
  ],
  object: xmlIds(customTypes, 'custom-type', 'type-id'),
  service: xmlIds(xml('metadata/services.xml'), 'service', 'service-id'),
};

const objectMethods = new Set([
  'createCustomObject', 'describe', 'getAllCustomObjects', 'getCustomObject', 'queryCustomObject', 'queryCustomObjects',
]);
const bundles = {
  monei: ['int_monei_sfra', 'monei.properties', 'monei_es.properties', 'monei_pt.properties'],
  monei_bm: ['bm_monei', 'monei_bm.properties', 'monei_bm_es.properties'],
};

type Reference = { kind: keyof typeof definitions; id: string; file: string }
  | { kind: 'message'; id: string; bundle: string; file: string };

function literal(node: ts.Node | undefined) {
  return node && ts.isStringLiteralLike(node) ? node.text : undefined;
}

function receiverName(node: ts.Expression) {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require') {
    return literal(node.arguments[0])?.split('/').at(-1);
  }
}

function templateScripts(source: string) {
  return [...uncommentXml(source).replace(/<iscomment>[\s\S]*?<\/iscomment>/gi, '')
    .matchAll(/<isscript>([\s\S]*?)<\/isscript>|\$\{([\s\S]*?)\}/gi)]
    .map((match) => match[1] ?? '(' + match[2] + ');')
    .join('\n');
}

const references: Reference[] = [];
for (const file of globSync('cartridges/*/cartridge/**/*.{js,isml}', { exclude: ['**/static/**'] }).sort()) {
  const source = read(file);
  const script = file.endsWith('.isml') ? templateScripts(source) : source;
  const tree = ts.createSourceFile(file, script, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const imports = new Map<string, string>();

  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer)) {
      const imported = receiverName(node.initializer);
      if (imported) imports.set(node.name.text, imported);
    }

    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const attribute = ts.isPropertyAccessExpression(node) ? node.name.text : literal(node.argumentExpression);
      if (attribute && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'custom') {
        references.push({ kind: 'attribute', id: attribute, file });
      }
    }

    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      const receiver = receiverName(node.expression.expression) ?? '';
      const api = imports.get(receiver) ?? receiver;
      const id = literal(node.arguments[0]);
      const bundle = literal(node.arguments[1]);
      if (id !== undefined && method === 'getCustomPreferenceValue') {
        references.push({ kind: 'preference', id, file });
      } else if (id !== undefined && api === 'CustomObjectMgr' && objectMethods.has(method)) {
        references.push({ kind: 'object', id, file });
      } else if (id !== undefined && api === 'LocalServiceRegistry' && method === 'createService') {
        references.push({ kind: 'service', id, file });
      } else if (id !== undefined && bundle && api === 'Resource' && method === 'msg' && Object.hasOwn(bundles, bundle)) {
        references.push({ kind: 'message', id, bundle, file });
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(tree);
}

test.each([
  ['preference', 'site preference reads use IDs declared on SitePreferences'],
  ['attribute', 'custom attributes are defined in the import metadata'],
  ['object', 'custom object lookups use types defined in the import metadata'],
  ['service', 'service calls use IDs defined in services.xml'],
] as const)('%s drift gate: %s', (kind) => {
  const missing = references.filter((ref) => ref.kind === kind && !definitions[kind].includes(ref.id));
  expect(missing).toEqual([]);
});

test('MONEI message references have a key in the default bundle and each translation', () => {
  const missing = [];
  for (const [bundle, [cartridge, ...properties]] of Object.entries(bundles)) {
    const messages = references.filter((ref) => ref.kind === 'message' && ref.bundle === bundle);
    for (const name of properties) {
      const file = join('cartridges', cartridge, 'cartridge/templates/resources', name);
      const keys = isFile(file)
        ? new Set([...read(file).matchAll(/^[ \t]*([^#!:\s=][^:\s=]*)(?:[ \t]*[=:]|\s|$)/gm)].map((match) => match[1]))
        : new Set();
      for (const message of messages) {
        if (!keys.has(message.id)) missing.push({ key: message.id, referencedBy: message.file, missingFrom: file });
      }
    }
  }
  expect(missing).toEqual([]);
});

function scriptExists(path: string) {
  return isFile(path) || isFile(path + '.js') || isFile(path + '.ds');
}

test('each hooks.json is registered in its cartridge package.json', () => {
  for (const file of globSync('cartridges/*/hooks.json')) {
    const pkg = join(dirname(file), 'package.json');
    expect(JSON.parse(read(pkg)).hooks, pkg).toBe('./hooks.json');
  }
});

test('hook registrations point to existing cartridge scripts', () => {
  for (const file of globSync('cartridges/*/hooks.json')) {
    const { hooks } = JSON.parse(read(file)) as { hooks: { script: string }[] };
    for (const { script } of hooks) {
      expect(scriptExists(join(dirname(file), script)), file + ' → ' + script).toBe(true);
    }
  }
});

test('job steps point to existing script modules', () => {
  const file = 'metadata/jobs.xml';
  if (!isFile(file)) return;
  const steps = xml(file).matchAll(/<step\s([^>]*\btype\s*=\s*(["'])ExecuteScriptModule\2[^>]*)>([\s\S]*?)<\/step>/g);
  for (const [, attributes, , parameters] of steps) {
    const path = /<parameter\s[^>]*\bname\s*=\s*(["'])ExecuteScriptModule\.Module\1[^>]*>([^<]*)<\/parameter>/
      .exec(parameters)?.[2].trim();
    expect(path && scriptExists(join('cartridges', path)), file + ' → ' + (path || attributes)).toBe(true);
  }
});

test('the version used by the MONEI User-Agent matches the package version', () => {
  const require = createRequire(import.meta.url);
  const version = require('../../cartridges/int_monei/cartridge/scripts/monei/version.js');
  expect(version).toBe(JSON.parse(read('package.json')).version);
});
