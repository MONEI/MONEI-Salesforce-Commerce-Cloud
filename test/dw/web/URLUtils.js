const Site = require('../system/Site');

function buildUrl(base, route, params) {
  const search = new URLSearchParams();
  for (let index = 0; index < params.length; index += 2) {
    search.append(params[index], params[index + 1]);
  }
  return `${base}/${route}${search.size ? `?${search}` : ''}`;
}

module.exports = {
  url: (route, ...params) => buildUrl('', route, params),
  https: (route, ...params) => buildUrl(`https://${Site.current.httpsHostName}`, route, params),
};
