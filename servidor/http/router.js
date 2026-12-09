'use strict';
/* Roteador mínimo: rotas literais ou expressões regulares, na ordem de
   registro. Cada handler recebe (req, res, ctx) e responde por conta própria. */

function createRouter() {
  const routes = [];

  function add(method, path, handler) {
    routes.push({ method, path, handler });
    return api;
  }

  function match(path, pathname) {
    if (typeof path === 'string') return path === pathname ? [] : null;
    const m = pathname.match(path);
    if (!m) return null;
    return m.slice(1);
  }

  async function dispatch(req, res, url, ctx = {}) {
    for (const route of routes) {
      if (route.method !== req.method) continue;
      const params = match(route.path, url.pathname);
      if (!params) continue;
      await route.handler(req, res, { ...ctx, url, params, path: url.pathname });
      return true;
    }
    return false;
  }

  function list() {
    return routes.slice();
  }

  const api = {
    add,
    get: (path, handler) => add('GET', path, handler),
    post: (path, handler) => add('POST', path, handler),
    put: (path, handler) => add('PUT', path, handler),
    patch: (path, handler) => add('PATCH', path, handler),
    delete: (path, handler) => add('DELETE', path, handler),
    dispatch,
    list,
  };
  return api;
}

module.exports = { createRouter };
