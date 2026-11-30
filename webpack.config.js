import { globSync } from 'node:fs';
import path from 'node:path';

const cartridge = path.join(import.meta.dirname, 'cartridges/int_monei_sfra/cartridge');

function entries(input, output, extension) {
  const directory = path.join(cartridge, 'client/default', input);
  return globSync(`**/*${extension}`, { cwd: directory }).map((file) => [
    path.posix.join(output, file.split(path.sep).join('/').slice(0, -extension.length)),
    path.join(directory, file),
  ]);
}

export default {
  mode: 'production',
  entry: Object.fromEntries([
    ...entries('js', 'js', '.js'),
    ...entries('scss', 'css', '.scss'),
  ]),
  output: {
    path: path.join(cartridge, 'static/default'),
    filename: '[name].js',
    cssFilename: '[name].css',
  },
  experiments: { css: true },
  module: {
    rules: [{ test: /\.scss$/, type: 'css/global', use: 'sass-loader' }],
  },
};
