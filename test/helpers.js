'use strict';
/* Utilitários dos testes: sobe o servidor real numa porta livre, com banco
   temporário e sem abrir o navegador. Nenhuma dependência externa. */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

const ROOT = path.resolve(__dirname, '..');
const SERVER_DIR = path.join(ROOT, 'servidor');
const TEST_ADMIN_PASSWORD = 'SenhaTeste#2026';

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

async function startServer(extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monitor-test-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let logs = '';
  const child = spawn(process.execPath, [path.join(SERVER_DIR, 'servidor.js')], {
    cwd: SERVER_DIR,
    env: (() => {
      const env = {
        ...process.env,
        MONITOR_DB: path.join(dir, 'banco.db'),
        MONITOR_PORT: String(port),
        MONITOR_HOST: '127.0.0.1',
        MONITOR_TRUST_LOCAL: '0',
        MONITOR_OPEN: '0',
      };
      for (const [k, v] of Object.entries(extraEnv)) {
        if (v === null || v === undefined) delete env[k];
        else env[k] = String(v);
      }
      return env;
    })(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', d => { logs += d; });
  child.stderr.on('data', d => { logs += d; });

  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) {
        return {
          base,
          dir,
          get logs() { return logs; },
          client() { return createClient(base); },
          async stop() {
            if (child.exitCode !== null) return;
            child.kill();
            await Promise.race([
              new Promise(r => child.once('exit', r)),
              sleep(3000),
            ]);
            for (let k = 0; k < 5; k++) {
              try { fs.rmSync(dir, { recursive: true, force: true }); break; }
              catch (_) { await sleep(120); }
            }
          },
        };
      }
    } catch (_) { /* ainda subindo */ }
    await sleep(100);
  }
  child.kill();
  throw new Error('O servidor de teste não iniciou.\n' + logs.slice(-3000));
}

function createClient(base) {
  let cookie = '';
  async function req(p, opts = {}) {
    const { method = 'GET', body, headers = {}, auth = true } = opts;
    const h = { ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (auth && cookie) h.Cookie = cookie;
    const res = await fetch(base + p, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    let data = null;
    try { data = await res.json(); } catch (_) { /* resposta sem JSON */ }
    return { status: res.status, headers: res.headers, data };
  }
  return {
    req,
    get cookie() { return cookie; },
    async login(password = 'admin123') {
      return req('/api/admin/login', { method: 'POST', body: { password }, auth: false });
    },
    async loginOk(password = 'admin123') {
      let used = password;
      let r = await this.login(password);
      /* Em um mesmo arquivo o primeiro loginOk troca a senha; os próximos
         podem continuar chamando loginOk() com o valor antigo. */
      if (r.status !== 200 && this.adminPassword && this.adminPassword !== password) {
        used = this.adminPassword;
        r = await this.login(used);
      }
      if (r.status !== 200) throw new Error('Falha no login de teste: ' + JSON.stringify(r.data));
      if (r.data && r.data.mustChangePassword) {
        const changed = await req('/api/admin/password', {
          method: 'POST', body: { current: used, next: TEST_ADMIN_PASSWORD },
        });
        if (changed.status !== 200) {
          throw new Error('Falha ao trocar a senha de teste: ' + JSON.stringify(changed.data));
        }
        this.adminPassword = TEST_ADMIN_PASSWORD;
      } else {
        this.adminPassword = used;
      }
      return r;
    },
    adminPassword: 'admin123',
  };
}

module.exports = { ROOT, startServer, sleep, TEST_ADMIN_PASSWORD };
