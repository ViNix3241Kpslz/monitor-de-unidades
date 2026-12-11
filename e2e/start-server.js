'use strict';
/* Sobe uma instância isolada do monitor para os testes de navegador.
   Banco temporário, porta própria e sem supervisor/coletor automático de
   unidades (a base inicial não tem IPs). O Playwright encerra o processo no
   fim da suíte. */

const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monitor-e2e-'));
process.env.MONITOR_DB = path.join(dir, 'banco.db');
process.env.MONITOR_PORT = process.env.E2E_PORT || '8799';
process.env.MONITOR_HOST = '127.0.0.1';
process.env.MONITOR_OPEN = '0';
process.env.MONITOR_SUPERVISOR = '0';
process.env.MONITOR_TRUST_LOCAL = '0';
process.env.MONITOR_LOG_JSON = '0';

require('../servidor/servidor.js');
