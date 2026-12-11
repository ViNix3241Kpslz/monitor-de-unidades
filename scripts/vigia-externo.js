'use strict';
/* =========================================================================
   Vigia externo do Monitor de Unidades.
   -------------------------------------------------------------------------
   Roda em OUTRA máquina (ou no mesmo host, mas fora do processo monitorado)
   e alerta por webhook quando /api/health para de responder. O processo do
   monitor não consegue avisar que ele mesmo caiu; este script cobre isso.

   Uso:
     npm run vigia -- --url http://10.0.0.10:8787 --webhook https://...
     npm run vigia -- --url https://monitor.exemplo --loop 300
   ========================================================================= */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function arg(name, fallback = '') {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const base = arg('--url', process.env.MONITOR_EXTERNO_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const webhook = arg('--webhook', process.env.MONITOR_EXTERNO_WEBHOOK || '');
const nome = arg('--nome', process.env.MONITOR_EXTERNO_NOME || 'Monitor de Unidades');
const timeout = Math.max(1000, Number(arg('--timeout', '5')) * 1000 || 5000);
const lembrar = Math.max(1, Number(arg('--lembrar', '60')) || 60) * 60 * 1000;
const loopSec = Number(arg('--loop', '0')) || 0;
const loop = loopSec > 0 ? Math.max(30, loopSec) * 1000 : 0;
const estadoPath = path.resolve(arg('--estado', path.join(ROOT, 'monitor-externo.estado.json')));
const logPath = path.resolve(arg('--log', path.join(ROOT, 'monitor-externo.log')));

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);
  try { fs.appendFileSync(logPath, line + '\n'); } catch (_) { /* log opcional */ }
}

function readState() {
  try { return JSON.parse(fs.readFileSync(estadoPath, 'utf8')) || {}; } catch (_) { return {}; }
}

function writeState(state) {
  try {
    fs.mkdirSync(path.dirname(estadoPath), { recursive: true });
    fs.writeFileSync(estadoPath, JSON.stringify(state, null, 2) + '\n');
  } catch (err) { log(`aviso: não consegui gravar o estado (${err.message})`); }
}

async function alertar(text) {
  if (!webhook) return false;
  try {
    const r = await fetch(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: text, text }),
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) log(`webhook respondeu ${r.status}`);
    return r.ok;
  } catch (err) {
    log(`webhook falhou: ${err.message}`);
    return false;
  }
}

async function verificar() {
  const started = Date.now();
  try {
    const r = await fetch(`${base}/api/health`, {
      headers: { 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(timeout),
    });
    const data = await r.json().catch(() => ({}));
    if (r.ok && data && data.ok === true) {
      return { ok: true, ms: Date.now() - started };
    }
    return { ok: false, ms: Date.now() - started, erro: `HTTP ${r.status}` };
  } catch (err) {
    return { ok: false, ms: Date.now() - started, erro: err.message };
  }
}

async function rodada() {
  const now = Date.now();
  const state = readState();
  const result = await verificar();
  const anterior = state.status || 'desconhecido';

  if (result.ok) {
    if (anterior === 'down') {
      const desde = state.since ? new Date(state.since).toLocaleString('pt-BR') : 'há algum tempo';
      await alertar(`✅ ${nome} voltou ao ar.\nFicou indisponível desde ${desde}.\n${base}`);
      log(`recuperado após ${Math.round((now - (state.since || now)) / 1000)}s`);
    } else {
      log(`ok (${result.ms} ms)`);
    }
    writeState({ status: 'up', since: now, checkedAt: now, lastError: '' });
    return true;
  }

  const first = anterior !== 'down';
  const repeat = !first && now - Number(state.lastAlert || 0) >= lembrar;
  if (first || repeat) {
    await alertar(`🚨 ${nome} está FORA DO AR.\n${result.erro}\n${base}\n${new Date(now).toLocaleString('pt-BR')}`);
    state.lastAlert = now;
    log(`falha: ${result.erro}${repeat ? ' (lembrete)' : ''}`);
  } else {
    log(`falha: ${result.erro}`);
  }
  writeState({
    status: 'down',
    since: first ? now : (state.since || now),
    checkedAt: now,
    lastAlert: state.lastAlert || 0,
    lastError: result.erro,
  });
  return false;
}

async function main() {
  if (!/^https?:\/\//i.test(base)) {
    console.error('Informe uma URL http(s) em --url.');
    process.exit(2);
  }
  if (!loop) {
    process.exitCode = (await rodada()) ? 0 : 1;
    return;
  }
  log(`vigia iniciado em ${base} (a cada ${Math.round(loop / 1000)}s)`);
  for (;;) {
    await rodada().catch(err => log(`erro inesperado: ${err.message}`));
    await new Promise(r => setTimeout(r, loop));
  }
}

main().catch(err => {
  log(`ERRO: ${err.message}`);
  process.exit(1);
});
