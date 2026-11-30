const entries = [];

function getLogger(category, prefix = category) {
  return Object.fromEntries(['debug', 'info', 'warn', 'error', 'fatal'].map((level) => [
    level,
    (format, ...args) => {
      const message = format.replace(/\{(\d+)\}/g, (match, index) => (
        index < args.length ? String(args[index]) : match
      ));
      entries.push({ category, prefix, level, message });
    },
  ]));
}

module.exports = { ...getLogger('root'), getLogger, entries, reset: () => { entries.length = 0; } };
