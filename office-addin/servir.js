/* =========================================================================
   Servidor HTTPS local do add-in do Excel
   -------------------------------------------------------------------------
   - Serve taskpane.html, JS, CSS e ícones em https://localhost:3000
   - Encaminha /api/* para o servidor principal (http://127.0.0.1:8787)
   - Sem PowerShell: usa o Node.js portátil que já acompanha o projeto
   - Certificado de desenvolvimento em certs/localhost.crt/.key
   Uso: iniciar-addin.bat   (ou node servir.js)
   ========================================================================= */
'use strict';

const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const PORT = Number(process.env.ADDIN_PORT || 3000);
const MAIN_HOST = process.env.MONITOR_HOST || '127.0.0.1';
const MAIN_PORT = Number(process.env.MONITOR_PORT || 8787);
const CERT = path.join(ROOT, 'certs', 'localhost.crt');
const KEY = path.join(ROOT, 'certs', 'localhost.key');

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
  '.txt': 'text/plain; charset=utf-8',
};

if (!fs.existsSync(CERT) || !fs.existsSync(KEY)) {
  console.error('[add-in] Certificado não encontrado em office-addin/certs.');
  console.error('[add-in] Rode o servidor uma vez em um computador com o certificado ou gere novamente.');
  process.exit(1);
}

function proxyApi(req, res) {
  const headers = { ...req.headers, host: `${MAIN_HOST}:${MAIN_PORT}` };
  /* Servidor central: injeta o token do add-in para liberar a escrita sem
     depender da confiança de loopback. */
  const token = String(process.env.MONITOR_ADDIN_TOKEN || '').trim();
  if (token) headers.authorization = `Bearer ${token}`;
  const target = http.request({
    host: MAIN_HOST,
    port: MAIN_PORT,
    path: req.url,
    method: req.method,
    headers,
  }, upstream => {
    res.writeHead(upstream.statusCode || 502, upstream.headers);
    upstream.pipe(res);
  });
  target.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    }
    res.end(JSON.stringify({
      ok: false,
      error: 'Servidor principal offline. Abra o iniciar-servidor.bat e tente de novo.',
    }));
  });
  req.pipe(target);
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/taskpane.html';
  const full = path.normalize(path.join(ROOT, rel));
  if (!full.startsWith(ROOT + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Acesso negado.');
  }
  if (rel.startsWith('/certs')) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Acesso negado.');
  }
  fs.stat(full, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<h1>404</h1><p>Arquivo não encontrado. <a href="/taskpane.html">Abrir o add-in</a></p>');
    }
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': ext === '.html' ? 'no-store' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    fs.createReadStream(full).pipe(res);
  });
}

const server = https.createServer({
  cert: fs.readFileSync(CERT),
  key: fs.readFileSync(KEY),
}, (req, res) => {
  try {
    const url = new URL(req.url, `https://localhost:${PORT}`);
    if (url.pathname.startsWith('/api/')) return proxyApi(req, res);
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, url.pathname);
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Método não permitido.');
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Erro interno: ' + e.message);
  }
});

server.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n[add-in] A porta ${PORT} já está em uso. Feche o outro servidor ou use ADDIN_PORT=3001.\n`);
  } else {
    console.error('\n[add-in] Não foi possível iniciar:', err.message, '\n');
  }
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('='.repeat(58));
  console.log(' Add-in do Excel — Monitor de Unidades');
  console.log(`  Add-in:    https://localhost:${PORT}/taskpane.html`);
  console.log(`  Servidor:  http://${MAIN_HOST}:${MAIN_PORT} (proxy /api)`);
  console.log(`  Certificado: ${CERT}`);
  console.log('  Na primeira vez, execute confiar-certificado.bat como usuário.');
  console.log('='.repeat(58));
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGBREAK', shutdown);
