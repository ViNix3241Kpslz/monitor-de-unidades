/* =========================================================================
   Supervisor — liga/desliga o servidor do Monitor de Unidades
   -------------------------------------------------------------------------
   - Fica sempre ativo na porta 8788 (página de controle)
   - Inicia o servidor (8787) junto com ele
   - Se o servidor cair sozinho, reinicia automaticamente
   - Expõe /start, /stop, /restart para o painel principal
   Uso: supervisor.js   (ou servidor\iniciar.bat)
   ========================================================================= */
'use strict';

const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const DIR = __dirname;
/* Usa o node.exe que vem junto no Windows; no Linux/Docker usa o próprio Node. */
const BUNDLED_NODE = path.join(DIR, 'node.exe');
const NODE = process.env.MONITOR_NODE ||
  (fs.existsSync(BUNDLED_NODE) ? BUNDLED_NODE : process.execPath);
const SERVER = path.join(DIR, 'servidor.js');
const LOGFILE = path.join(DIR, 'servidor.log');
const SUP_PORT = Number(process.env.SUPERVISOR_PORT || 8788);
const SERVER_PORT = Number(process.env.MONITOR_PORT || 8787);
const TOKEN_FILE = path.join(DIR, 'supervisor.token');

/* Token local do supervisor (A7): gerado na primeira execução e gravado com
   permissão só do usuário do serviço. As ações exigem o cabeçalho
   X-Supervisor-Token; a página de controle pede o token e não o embute. */
function loadToken() {
  const fromEnv = String(process.env.MONITOR_SUPERVISOR_TOKEN || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const saved = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    if (saved.length >= 32) return saved;
  } catch (_) { /* ainda não existe */ }
  const token = require('crypto').randomBytes(32).toString('hex');
  try { fs.writeFileSync(TOKEN_FILE, token, { mode: 0o600 }); } catch (_) { /* sem disco gravável */ }
  return token;
}
const SUP_TOKEN = loadToken();

const ALLOWED_ORIGINS = new Set([
  `http://127.0.0.1:${SERVER_PORT}`,
  `http://localhost:${SERVER_PORT}`,
  `http://127.0.0.1:${SUP_PORT}`,
  `http://localhost:${SUP_PORT}`,
]);

let child = null;
let startedAt = 0;
let manualStop = false;
let restarts = 0;
let fastFails = 0;
let lastExit = '';
const lines = [];

function log(msg) {
  const line = `[${new Date().toLocaleString('pt-BR')}] ${msg}`.trim();
  lines.push(line);
  if (lines.length > 300) lines.shift();
  try { fs.appendFileSync(LOGFILE, line + '\n'); } catch (_) {}
}

function startServer() {
  if (child) return false;
  manualStop = false;
  child = spawn(NODE, [SERVER], {
    cwd: DIR,
    env: { ...process.env, MONITOR_PORT: String(SERVER_PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  startedAt = Date.now();
  log(`servidor iniciado (pid ${child.pid}) na porta ${SERVER_PORT}`);

  child.stdout.on('data', d => { log(String(d).trim()); process.stdout.write(d); });
  child.stderr.on('data', d => { log('[erro] ' + String(d).trim()); process.stderr.write(d); });

  child.on('exit', (code, signal) => {
    lastExit = `code=${code} signal=${signal || '-'}`;
    log(`servidor encerrou (${lastExit})`);
    const lived = Date.now() - startedAt;
    child = null;
    if (!manualStop) {
      // Evita reiniciar para sempre quando há um erro permanente (porta ocupada, etc.).
      fastFails = lived < 5000 ? fastFails + 1 : 0;
      if (fastFails >= 5) {
        log('5 falhas seguidas logo ao iniciar — reinícios automáticos pausados.');
        log('Veja o log acima/servidor.log e corrija o problema antes de ligar de novo.');
        return;
      }
      restarts++;
      log('reiniciando em 2s...');
      setTimeout(() => { if (!manualStop) startServer(); }, 2000);
    }
  });
  return true;
}

function stopServer() {
  return new Promise((resolve) => {
    manualStop = true;
    if (!child) return resolve(true);
    const target = child;
    const timer = setTimeout(() => resolve(false), 4000);
    target.once('exit', () => { clearTimeout(timer); resolve(true); });
    target.kill();
    log('parada solicitada');
  });
}

function status() {
  return {
    running: !!child,
    pid: child ? child.pid : null,
    startedAt: child ? startedAt : 0,
    uptime: child ? Math.round((Date.now() - startedAt) / 1000) : 0,
    restarts,
    serverPort: SERVER_PORT,
    supervisorPort: SUP_PORT,
    lastExit,
    log: lines.slice(-12),
  };
}

/* ------------------------------ HTTP ---------------------------------- */
function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}
function originOk(req) {
  const origin = req.headers.origin;
  /* Requisição de navegador sempre traz Origin; chamadas locais sem Origin
     são recusadas (A7). */
  if (!origin) return false;
  return ALLOWED_ORIGINS.has(origin);
}
function tokenOk(req) {
  const got = String(req.headers['x-supervisor-token'] || '');
  const want = SUP_TOKEN;
  if (!got || got.length !== want.length) return false;
  return require('crypto').timingSafeEqual(Buffer.from(got), Buffer.from(want));
}
function authorized(req) {
  return originOk(req) && tokenOk(req);
}
function applyCors(req, res) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Supervisor-Token');
}

const PAGE = `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Controle do servidor — Monitor de Unidades</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
    font-family: "Segoe UI", system-ui, sans-serif; color: #eef0f6;
    background: radial-gradient(1000px 500px at 50% -10%, rgba(79,70,229,.22), transparent 60%), #0d0e13;
  }
  .card { width: min(560px, 100%); background: #171922; border: 1px solid #2c2f3c; border-radius: 18px; padding: 26px; }
  h1 { margin: 0 0 4px; font-size: 20px; }
  p.sub { margin: 0 0 18px; font-size: 12.5px; color: #a0a5b5; }
  .state { display: flex; align-items: center; gap: 10px; padding: 14px 16px; border-radius: 12px; background: #1c1f29; border: 1px solid #2c2f3c; margin-bottom: 16px; }
  .dot { width: 12px; height: 12px; border-radius: 50%; background: #6b7280; }
  .dot.on { background: #4ade80; box-shadow: 0 0 0 4px rgba(74,222,128,.16); }
  .dot.off { background: #f87171; box-shadow: 0 0 0 4px rgba(248,113,113,.16); }
  .state b { font-size: 15px; display: block; }
  .state small { color: #a0a5b5; font-size: 11.5px; }
  .btns { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; }
  button, a.btn {
    border: 1px solid #2c2f3c; background: #1c1f29; color: #eef0f6; border-radius: 10px;
    padding: 10px 16px; font-size: 13px; font-weight: 650; cursor: pointer; text-decoration: none;
    display: inline-flex; align-items: center; gap: 6px;
  }
  button:hover, a.btn:hover { border-color: #818cf8; }
  button.primary { background: #4f46e5; border-color: #4f46e5; }
  button.primary:hover { background: #4338ca; }
  button.danger:hover { border-color: #f87171; color: #f87171; }
  button:disabled { opacity: .45; cursor: not-allowed; }
  .token { display: flex; gap: 8px; margin-bottom: 16px; }
  .token input { flex: 1; min-width: 0; border: 1px solid #2c2f3c; background: #0f1117; color: #eef0f6; border-radius: 10px; padding: 10px 12px; font-size: 12.5px; }
  .token input:focus { outline: none; border-color: #818cf8; }
  pre { background: #0f1117; border: 1px solid #2c2f3c; border-radius: 10px; padding: 12px; font-size: 10.5px; color: #a0a5b5; max-height: 150px; overflow: auto; margin: 0 0 16px; white-space: pre-wrap; }
  .foot { font-size: 11px; color: #6f7484; }
  .foot a { color: #818cf8; }
</style></head>
<body>
  <div class="card">
    <h1>Controle do servidor</h1>
    <p class="sub">Mantenha esta janela aberta. O painel fica em <b>http://127.0.0.1:${SERVER_PORT}/</b>.</p>

    <div class="token">
      <input id="token" type="password" placeholder="Token do supervisor" autocomplete="off" spellcheck="false">
      <button id="btnToken" type="button">Usar token</button>
    </div>

    <div class="state">
      <span class="dot" id="dot"></span>
      <div>
        <b id="stateText">Verificando…</b>
        <small id="stateSub">—</small>
      </div>
    </div>

    <div class="btns">
      <button class="primary" id="btnStart" type="button">▶ Ligar servidor</button>
      <button class="danger" id="btnStop" type="button">■ Desligar</button>
      <button id="btnRestart" type="button">↻ Reiniciar</button>
      <a class="btn" id="btnOpen" href="#" target="_blank" rel="noopener">Abrir painel ↗</a>
    </div>

    <pre id="log">—</pre>
    <p class="foot">Dica: depois de desligar, o painel principal mostra o botão <b>Ligar</b> de novo. Log completo em <code>servidor/servidor.log</code>.</p>
  </div>

  <script>
    const $ = (s) => document.querySelector(s);
    let TOKEN = sessionStorage.getItem('monitorSupToken') || '';
    const H = () => ({ 'X-Supervisor-Token': TOKEN });
    let busy = false;

    async function refresh() {
      if (!TOKEN) {
        $('#dot').className = 'dot';
        $('#stateText').textContent = 'Informe o token';
        $('#stateSub').textContent = 'Leia servidor/supervisor.token e cole acima.';
        $('#btnStart').disabled = true;
        $('#btnStop').disabled = true;
        $('#btnRestart').disabled = true;
        $('#btnOpen').style.opacity = .45;
        return;
      }
      try {
        const r = await fetch('/status', { cache: 'no-store', headers: H() });
        if (r.status === 403) {
          $('#dot').className = 'dot';
          $('#stateText').textContent = 'Token inválido';
          $('#stateSub').textContent = 'Confira o conteúdo de servidor/supervisor.token.';
          $('#btnStart').disabled = true;
          $('#btnStop').disabled = true;
          $('#btnRestart').disabled = true;
          return;
        }
        const s = await r.json();
        $('#dot').className = 'dot ' + (s.running ? 'on' : 'off');
        $('#stateText').textContent = s.running ? 'Servidor em execução' : 'Servidor parado';
        $('#stateSub').textContent = s.running
          ? 'pid ' + s.pid + ' · porta ' + s.serverPort + ' · no ar há ' + fmt(s.uptime) + (s.restarts ? ' · ' + s.restarts + ' reinício(s)' : '')
          : (s.lastExit ? 'última saída: ' + s.lastExit : 'nenhuma execução ainda');
        $('#btnStart').disabled = s.running || busy;
        $('#btnStop').disabled = !s.running || busy;
        $('#btnRestart').disabled = !s.running || busy;
        $('#btnOpen').style.opacity = s.running ? 1 : .45;
        $('#btnOpen').href = 'http://127.0.0.1:' + s.serverPort + '/';
        $('#log').textContent = (s.log || []).join('\\n') || '—';
      } catch (e) {
        $('#stateText').textContent = 'Supervisor sem resposta';
        $('#stateSub').textContent = e.message;
      }
    }
    function fmt(s) {
      if (s < 60) return s + 's';
      const m = Math.floor(s / 60);
      if (m < 60) return m + 'min';
      return Math.floor(m / 60) + 'h ' + (m % 60) + 'min';
    }
    async function action(path) {
      if (!TOKEN) return;
      busy = true; refresh();
      try { await fetch(path, { method: 'POST', headers: H() }); } catch (_) {}
      busy = false;
      await refresh();
    }
    $('#btnToken').addEventListener('click', () => {
      TOKEN = $('#token').value.trim();
      if (!TOKEN) return;
      sessionStorage.setItem('monitorSupToken', TOKEN);
      $('#token').value = '';
      refresh();
    });
    $('#btnStart').addEventListener('click', () => action('/start'));
    $('#btnStop').addEventListener('click', () => action('/stop'));
    $('#btnRestart').addEventListener('click', () => action('/restart'));
    refresh();
    setInterval(refresh, 2000);
  </script>
</body></html>`;

const server = http.createServer(async (req, res) => {
  applyCors(req, res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  const p = new URL(req.url, 'http://127.0.0.1').pathname;

  if (p === '/' || p === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(PAGE);
  }
  if (!tokenOk(req)) return json(res, 403, { ok: false, error: 'Token do supervisor inválido.' });
  if (p === '/status') return json(res, 200, status());
  if (p === '/logs') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(lines.join('\n'));
  }
  if (p === '/start' && req.method === 'POST') {
    if (!originOk(req)) return json(res, 403, { ok: false, error: 'Origem não permitida.' });
    fastFails = 0;
    startServer();
    return json(res, 200, { ok: true, ...status() });
  }
  if (p === '/stop' && req.method === 'POST') {
    if (!originOk(req)) return json(res, 403, { ok: false, error: 'Origem não permitida.' });
    const ok = await stopServer();
    return json(res, 200, { ok, ...status() });
  }
  if (p === '/restart' && req.method === 'POST') {
    if (!originOk(req)) return json(res, 403, { ok: false, error: 'Origem não permitida.' });
    await stopServer();
    fastFails = 0;
    setTimeout(() => { if (!child) { manualStop = false; startServer(); } }, 600);
    return json(res, 200, { ok: true, restarting: true });
  }
  return json(res, 404, { ok: false, error: 'Rota não encontrada.' });
});

server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE'
    ? `\n[ERRO] A porta ${SUP_PORT} já está em uso — o supervisor já está rodando.\nAbra http://127.0.0.1:${SUP_PORT}/\n`
    : `\n[ERRO] ${e.message}\n`);
  process.exit(1);
});

server.listen(SUP_PORT, '127.0.0.1', () => {
  console.log('='.repeat(58));
  console.log(' Monitor de Unidades — supervisor');
  console.log(`  Controle:  http://127.0.0.1:${SUP_PORT}/`);
  console.log(`  Painel:    http://127.0.0.1:${SERVER_PORT}/`);
  console.log('='.repeat(58));
  startServer();
});

function shutdown() {
  manualStop = true;
  if (child) { try { child.kill(); } catch (_) {} }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGBREAK', shutdown);
