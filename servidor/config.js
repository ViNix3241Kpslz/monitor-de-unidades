'use strict';
/* =========================================================================
   Configuração do servidor — lida do ambiente uma única vez.
   Nenhuma regra de negócio mora aqui: apenas caminhos, limites e chaves.
   ========================================================================= */

const path = require('path');

const SERVER_DIR = __dirname;
const ROOT = path.resolve(__dirname, '..');
const HOST = process.env.MONITOR_HOST || '127.0.0.1';
const PORT = Number(process.env.MONITOR_PORT || 8787);
const DB_PATH = process.env.MONITOR_DB
  ? path.resolve(process.env.MONITOR_DB)
  : path.join(__dirname, 'banco.db');
const VERSION = '3.9.0';
const STARTED_AT = Date.now();
const SESSION_MS = 8 * 60 * 60 * 1000;
const MAX_BODY = 10 * 1024 * 1024;

/* Segurança: por padrão só a própria máquina (loopback) grava sem sessão.
   Em Docker/rede, use MONITOR_TRUST_LOCAL=0 e autentique no admin. */
const TRUST_LOCAL = process.env.MONITOR_TRUST_LOCAL !== '0';
const SECURE_COOKIES = process.env.MONITOR_SECURE_COOKIES === '1';
/* Só confie em X-Forwarded-For quando houver um proxy reverso seu na frente. */
const TRUST_PROXY = process.env.MONITOR_TRUST_PROXY === '1';
/* Token dedicado do add-in/serviço para servidor central (Bearer). Vazio =
   desligado; o add-in local continua usando a confiança de loopback. */
const ADDIN_TOKEN = String(process.env.MONITOR_ADDIN_TOKEN || '').trim();

/* LDAP opcional: quando URL e BASE existem, a consulta ao domínio usa
   `ldapsearch` (Linux/Windows) em vez do `net user`. */
const LDAP_URL = String(process.env.MONITOR_LDAP_URL || '').trim();
const LDAP_BASE = String(process.env.MONITOR_LDAP_BASE || '').trim();
const LDAP_BIND_DN = String(process.env.MONITOR_LDAP_BIND_DN || '').trim();
const LDAP_BIND_PASSWORD = String(process.env.MONITOR_LDAP_BIND_PASSWORD || '');
const LDAP_DOMAIN = String(process.env.MONITOR_LDAP_DOMAIN || '').trim();
const LDAP_ENABLED = !!(LDAP_URL && LDAP_BASE);

/* WAL melhora leitura+escrita simultâneas em servidor/Docker. No Windows
   local o padrão continua DELETE para facilitar copiar a pasta. */
const JOURNAL_MODE = String(process.env.MONITOR_JOURNAL || '').toUpperCase() === 'WAL' ? 'WAL' : 'DELETE';
const EXTRA_ORIGINS = String(process.env.MONITOR_ALLOWED_ORIGINS || '')
  .split(',').map(s => s.trim()).filter(Boolean);

/* Abas padrão. O administrador pode criar, renomear e excluir abas; a lista
   real fica na tabela `categories` e é lida em tempo de execução. */
const DEFAULT_CATEGORIES = [
  { key: 'ubs',       label: 'UBS',                  icon: '🏥', sort: 10 },
  { key: 'escolas',   label: 'Escolas',              icon: '🎓', sort: 20 },
  { key: 'social',    label: 'Social',               icon: '🤝', sort: 30 },
  { key: 'sistemas',  label: 'Sistemas',             icon: '🖥️', sort: 40 },
  { key: 'switches',  label: 'Switches Gerenciáveis', icon: '🔀', sort: 50 },
];

/* Protocolo de verificação por IP. Vazio = automático (TCP e, se falhar, ICMP).
   'smtp' faz o diálogo SMTP (banner + EHLO) e serve para servidores de e-mail. */
const PROBE_MODES = ['tcp', 'icmp', 'smtp'];

/* Retenção do histórico: amostras cruas por 30 dias; resumo horário por
   400 dias, o que permite relatórios de quedas de até ~13 meses. */
const RAW_RETENTION_DAYS = Math.max(1, Number(process.env.MONITOR_RAW_RETENTION_DAYS) || 30);
const HOURLY_RETENTION_DAYS = Math.max(RAW_RETENTION_DAYS, Number(process.env.MONITOR_HOURLY_RETENTION_DAYS) || 400);

/* Webhooks: por padrão só endereços públicos (evita SSRF para a rede local). */
const ALLOW_PRIVATE_WEBHOOKS = process.env.MONITOR_ALLOW_PRIVATE_WEBHOOKS === '1';

module.exports = {
  SERVER_DIR,
  ROOT,
  HOST,
  PORT,
  DB_PATH,
  VERSION,
  STARTED_AT,
  SESSION_MS,
  MAX_BODY,
  TRUST_LOCAL,
  SECURE_COOKIES,
  TRUST_PROXY,
  ADDIN_TOKEN,
  LDAP_URL,
  LDAP_BASE,
  LDAP_BIND_DN,
  LDAP_BIND_PASSWORD,
  LDAP_DOMAIN,
  LDAP_ENABLED,
  JOURNAL_MODE,
  EXTRA_ORIGINS,
  DEFAULT_CATEGORIES,
  PROBE_MODES,
  RAW_RETENTION_DAYS,
  HOURLY_RETENTION_DAYS,
  ALLOW_PRIVATE_WEBHOOKS,
};
