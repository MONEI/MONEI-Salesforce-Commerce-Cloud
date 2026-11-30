const { EventEmitter } = require('node:events');
const { currentContext } = require('../dw/state');

function https(req, res, next) {
  if (req.https === false) {
    res.setStatusCode(403);
    return;
  }
  next();
}

function createServer() {
  let routes = {};

  function declare(name, method, steps) {
    if (Object.hasOwn(routes, name)) throw new Error(`Route ${name} already exists`);
    routes[name] = { method, steps };
  }

  function update(name, steps, prepend) {
    if (!Object.hasOwn(routes, name)) throw new Error(`Unknown route ${name}`);
    const route = routes[name];
    route.steps = prepend ? [...steps, ...route.steps] : [...route.steps, ...steps];
  }

  return {
    middleware: { https },
    use: (name, ...steps) => declare(name, null, steps),
    get: (name, ...steps) => declare(name, 'GET', steps),
    post: (name, ...steps) => declare(name, 'POST', steps),
    prepend: (name, ...steps) => update(name, steps, true),
    append: (name, ...steps) => update(name, steps, false),
    extend(base) {
      for (const [name, { method, steps }] of Object.entries(base)) declare(name, method, [...steps]);
    },
    exports() {
      const result = routes;
      routes = {};
      return result;
    },
  };
}

function runRoute(controller, name, fields = {}) {
  const route = Object.hasOwn(controller, name) ? controller[name] : null;
  if (!route) throw new Error(`Unknown route ${name}`);
  const { session, request } = currentContext();
  const req = {
    method: route.method,
    https: true,
    querystring: {},
    form: {},
    httpHeaders: request.httpHeaders,
    locale: { id: request.locale },
    session,
    ...fields,
  };
  req.httpMethod = req.method;
  const res = {
    statusCode: 200,
    viewData: {},
    setViewData(data) { Object.assign(this.viewData, data); },
    getViewData() { return this.viewData; },
    json(body) { this.body = body; },
    redirect(url) {
      this.statusCode = 302;
      this.redirectUrl = String(url);
    },
    render(template, data = {}) {
      this.template = template;
      this.setViewData(data);
    },
    setStatusCode(statusCode) { this.statusCode = statusCode; },
  };

  if (route.method && req.method !== route.method) {
    res.setStatusCode(405);
    return res;
  }

  const events = new EventEmitter();
  let completed = false;
  let index = 0;
  events.once('route:Complete', () => {
    if (res.body === undefined && !res.template && !res.redirectUrl) throw new Error(`Route ${name} completed without rendering`);
    completed = true;
  });

  function next(error) {
    if (error) throw error;
    if (completed) return;
    const step = route.steps[index++];
    if (step) {
      step.call(events, req, res, next);
      return;
    }
    events.emit('route:BeforeComplete', req, res);
    if (!completed) events.emit('route:Complete', req, res);
  }

  next();
  return res;
}

module.exports = { ...createServer(), createServer, runRoute };
