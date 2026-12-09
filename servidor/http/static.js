'use strict';
/* Servidor de arquivos estáticos com lista de permitidos.
   Apenas o que o painel precisa é servido: isso elimina path traversal,
   acesso ao banco/logs e a arquivos internos do servidor. */

const fs = require('fs');
const path = require('path');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

const STATIC_FILES = new Set([
  '/index.html', '/admin.html', '/tv.html', '/relatorio.html',
]);
const STATIC_DIRS = ['/app/', '/vendor/'];

function createStaticHandler(options = {}) {
  const root = options.root;
  const json = options.json;

  return function serveStatic(req, res, url) {
    let rel;
    try { rel = decodeURIComponent(url.pathname); } catch (_) {
      return json(res, 400, { ok: false, error: 'Caminho inválido.' });
    }
    if (rel === '/' || rel === '') rel = '/index.html';
    if (rel === '/admin') rel = '/admin.html';
    rel = rel.replace(/\\/g, '/');

    if (rel.includes('\0') || rel.includes('..')) {
      return json(res, 403, { ok: false, error: 'Acesso negado.' });
    }
    const allowed = STATIC_FILES.has(rel) || STATIC_DIRS.some(d => rel.startsWith(d));
    if (!allowed) {
      return json(res, 404, { ok: false, error: 'Arquivo não encontrado.' });
    }

    const full = path.join(root, rel);

    fs.stat(full, (err, st) => {
      if (err || !st.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end('<h1>404</h1><p>Arquivo não encontrado. <a href="/">Voltar ao painel</a></p>');
      }
      const ext = path.extname(full).toLowerCase();
      const type = MIME[ext] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': st.size,
        'Cache-Control': ext === '.html' ? 'no-store' : 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
      fs.createReadStream(full).pipe(res);
    });
  };
}

module.exports = {
  createStaticHandler,
  MIME,
  STATIC_FILES,
  STATIC_DIRS,
};
