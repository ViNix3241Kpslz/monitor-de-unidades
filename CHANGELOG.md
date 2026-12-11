# Changelog

Formato baseado em [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/).
Versionamento semântico a partir da 3.9.

## [3.12.0] — 2026-12-11

### Segurança

- A senha de fábrica do admin passa a ser **temporária**: o login só abre a
  troca de senha; leitura e escrita do painel ficam bloqueadas até a troca.
  A regra vale para a conta `admin` do painel e para o `admin.html`.
- `/api/auth/password` permite que qualquer usuário troque a própria senha;
  a troca do admin sincroniza os dois logins e encerra a marca de senha
  temporária.
- `npm run segredos` gera `MONITOR_ADDIN_TOKEN` e `MONITOR_METRICS_TOKEN` no
  `.env` (fora do Git).

### Adicionado

- Alertas e resumo diário por **SMTP** (`MONITOR_SMTP_*`), com STARTTLS/TLS,
  AUTH LOGIN/PLAIN, múltiplos destinatários e botão **Testar e-mail**.
- `npm run backup:externo` copia os backups com SHA-256 e retenção.
- `npm run vigia` monitora `/api/health` de outra máquina e alerta por webhook
  na queda, no retorno e em lembretes periódicos.
- Perfil `docker-compose.https.yml` + `docker/Caddyfile` para HTTPS automático.
- Testes do bloqueio de senha de fábrica e da montagem de mensagens SMTP.

## [3.11.1] — 2026-12-11

### Corrigido

- Sonda SMTP na porta 465 usa validação TLS normal; certificado inválido
  (CA própria, expirado) conta como serviço online porque o handshake prova
  que existe um listener. Não há mais `rejectUnauthorized: false`.
- Senha temporária do `manutencao reset-senha` usa `crypto.randomInt`, sem
  viés de módulo.
- Code scanning sem alertas abertos; o hash SHA-256 legado foi dispensado com
  justificativa (migração para scrypt no primeiro login).

## [3.11.0] — 2026-12-11

### Adicionado

- Coletor opcional em processo separado (`servidor/coletor.js`,
  `npm run coletor`, `MONITOR_SAMPLER=0` e perfil `coletor` no Compose).
- Métricas, painel e alerta de coleta parada usam a última amostra do banco
  quando o coletor roda em outro processo.
- Teste unitário do resumo da última coleta e documentação de operação.

## [3.10.0] — 2026-12-11

### Segurança

- `GET /api/*` passa a exigir sessão; ficam públicos apenas `/api/health`,
  `/api/status` (mínimo), `/api/metrics` e as rotas de login.
- `/api/domain/search` e `/api/domain/check` exigem perfil admin.
- `X-Forwarded-For` usa o **último** IP da lista; requisição via proxy não é
  mais considerada loopback confiável.
- `MONITOR_TRUST_LOCAL` passa a valer `0` por padrão.
- Senha mínima de 10 caracteres, recusa de senhas comuns e do nome de usuário.
- Bloqueio progressivo por conta (além do bloqueio por IP).
- Supervisor local exige token (`servidor/supervisor.token`, 0600) e o painel
  acessa por proxy autenticado; a porta 8788 não é mais chamada pelo navegador.
- Erros 500 devolvem mensagem genérica; detalhe só no log.

### Adicionado

- Licença **MIT** (`LICENSE`) e versão do Node fixada em `.nvmrc`/`.node-version`.
- Sessões persistidas no SQLite (migração 5), sobrevivendo a reinícios.
- Login do `admin.html` unificado com a conta admin do painel (cookie `psid`
  criado junto com `sid`).
- `/api/metrics` no formato Prometheus e alerta de coleta parada no webhook.
- Backup diário consistente (`VACUUM INTO`), retenção de cópias e de auditoria
  (LGPD), com variáveis `MONITOR_BACKUP_*` e `MONITOR_AUDIT_RETENTION_DAYS`.
- ESLint (devDependency), cobertura de testes e scripts `lint`/`test:coverage`.
- Testes de navegador com Playwright (`npm run test:e2e`): login, painel,
  `admin.html` e leitura sem sessão; job próprio na CI.
- CI com Dependabot, CodeQL, Trivy, ações fixadas por SHA e publicação no GHCR
  em tags `v*`.
- Documentação separada: `CHANGELOG.md`, `docs/manual-usuario.md`,
  `docs/api.md`, `docs/operacao.md` e `CONTRIBUTING.md`.

### Corrigido

- README sem contradições (runtime, base sem contatos, nome do repositório).
- Hash do SheetJS 0.20.3 verificado no `scripts/check.js`.
- `/api/status` público não expõe mais contadores nem estado do coletor.

## [3.9.0] — 2026-12-10

- Relatório de quedas com período personalizado, tempo online e detalhe de
  cada queda; resumo horário mantido por 400 dias.
- Remoção do modo TV e dos resíduos; teto de 500 linhas automatizado.
- Servidor consolidado em módulos e painel dividido em arquivos.

## [3.8.0] — 2026-12-09

- Relatório TXT de quedas por unidade/IP.
- Correções de segurança S1–S12 (escrita autenticada, login no servidor, CORS,
  traversal, ping restrito, certificado do add-in, SheetJS, CSP, SSRF).

## [3.7.0]

- Token do add-in (`MONITOR_ADDIN_TOKEN`), LDAP opcional, logs JSON.
- Verificação 100% no servidor.

## [3.6.0]

- Login e usuários do painel no servidor (`panel_users`), sessão `psid`,
  hashes scrypt e migração dos usuários antigos do navegador.

## [3.5.0]

- `checks_hourly`, migrações versionadas, chaves estrangeiras em cascata,
  remoção do modo `file://`, `esc()` único e parser de ping testável.

## [3.4.0]

- Busca unificada, escritas autenticadas na rede, CORS restrito, CSP,
  lista explícita de estáticos, `/api/ping` restrito e webhook sem SSRF.
- Docker, CI e testes (`npm test`).

## [3.2.0] — [3.3.0]

- Abas dinâmicas e protocolo por IP (Automático/TCP/ICMP/SMTP).

## [3.0.0] — [3.1.0]

- Modelo unidade → vários IPs; base de Caieiras com 93 unidades.
- Ping nativo TCP + ICMP; relatório e add-in do Excel.
