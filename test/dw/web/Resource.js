const { globSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { currentContext } = require('../state');

const cartridges = join(__dirname, '../../../cartridges');

function msg(key, bundle, defaultMessage) {
  const locale = currentContext().request.locale;
  for (const variant of [...new Set([locale, locale?.split('_')[0], undefined])]) {
    const filename = variant ? `${bundle}_${variant}.properties` : `${bundle}.properties`;
    for (const file of globSync(`*/cartridge/templates/resources/${filename}`, { cwd: cartridges })) {
      for (const line of readFileSync(join(cartridges, file), 'utf8').split(/\r?\n/)) {
        const equals = line.indexOf('=');
        if (equals !== -1 && line.slice(0, equals).trim() === key) return line.slice(equals + 1).trim();
      }
    }
  }
  return defaultMessage ?? key;
}

function msgf(key, bundle, defaultMessage, ...values) {
  return msg(key, bundle, defaultMessage).replace(/\{(\d+)\}/g, (match, index) => (
    index < values.length ? String(values[index]) : match
  ));
}

module.exports = { msg, msgf };
