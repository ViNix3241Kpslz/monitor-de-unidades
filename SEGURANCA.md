# 🔐 Segurança — Monitor de Unidades 3.12

Este documento resume as correções aplicadas sobre os achados da avaliação técnica.
A suíte `node --test --test-concurrency=1 "test/**/*.test.js"` cobre boa parte delas.

## Achados da avaliação 3.10 (A1–A8)

| Item | Situação | Como foi resolvido |
|---|---|---|
| **A1** Leituras sem autenticação | ✅ Corrigido | `PUBLIC_API` explícita em `http.js`; qualquer outro `/api/*` exige `psid`, `sid` admin ou token do add-in. `/api/status` público só devolve versão/hora. |
| **A2** Busca no AD sem login | ✅ Corrigido | `/api/domain/search` e `/api/domain/check` exigem `requirePanelAdmin`. |
| **A3** `X-Forwarded-For` falsificável | ✅ Corrigido | Usa o **último** IP da lista; requisição com XFF nunca é tratada como loopback. |
| **A4** `TRUST_LOCAL` ligado por padrão | ✅ Corrigido | Padrão `0`; só `MONITOR_TRUST_LOCAL=1` libera o loopback. |
| **A5** Senha mínima de 4 caracteres | ✅ Corrigido | Mínimo 10, recusa senhas comuns e o nome de usuário (`passwordProblem`). |
| **A6** Bloqueio só por IP | ✅ Corrigido | Bloqueio progressivo por conta (15 s dobrando até 30 min) além do limite por IP. |
| **A7** Supervisor sem `Origin`/token | ✅ Corrigido | Token local `servidor/supervisor.token` (0600), `Origin` obrigatório e proxy autenticado no servidor principal. |
| **A8** Erro interno devolvido ao cliente | ✅ Corrigido | 500 responde mensagem genérica; detalhe vai para o log. |

## Achados da avaliação 3.9 (S1–S12)

| Item | Situação em 3.8 | Como foi resolvido |
|---|---|---|
| **S1** Escrita sem autenticação | ✅ Corrigido | `writeGate`: `POST/PUT/PATCH/DELETE` pela rede exigem sessão **admin** do painel (cookie `psid`) ou do `admin.html` (cookie `sid`); na própria máquina, só com `MONITOR_TRUST_LOCAL=1`. CSRF por `Origin`/`Sec-Fetch-Site`. |
| **S2** Login do painel só no navegador | ✅ Corrigido | Contas e senhas agora ficam na tabela `panel_users` do SQLite. O login é `POST /api/auth/login`, a sessão é um cookie `HttpOnly` `psid` validado em cada requisição e a gestão de usuários exige sessão admin real. Hashes antigos são aceitos e regravados com **scrypt**. |
| **S3** CORS `*` | ✅ Corrigido | CORS restrito à própria origem (ou `MONITOR_ALLOWED_ORIGINS`). Origem externa não recebe `Access-Control-Allow-Origin`. |
| **S4** Senhas expostas | ✅ Corrigido | Senhas removidas do README/admin; senha padrão e temporária exigem troca e, na sessão do painel, **bloqueiam leitura e escrita** até a troca. Reset gera senha aleatória. |
| **S5** Path traversal / `/SERVIDOR` | ✅ Corrigido | Lista explícita de HTMLs + `public/app/` + `public/vendor/`; `..`, `%2F` e variações são recusados. Banco, logs, certs, `.git` e `package.json` não são servidos. |
| **S6** `/api/ping` como scanner | ✅ Corrigido | Pela rede, só sonda IPs já cadastrados; mantém limite por minuto. Na máquina local ainda permite testar um IP novo antes de salvar. |
| **S7** Certificado do add-in era CA raiz | ✅ Corrigido | Novo certificado `CA:FALSE`, restrito a `localhost`/`127.0.0.1`/`::1`, com `serverAuth`. O antigo foi removido da raiz confiável do usuário. |
| **S8** SheetJS 0.18.5 com CVEs | ✅ Corrigido | Atualizado para **0.20.3** (`public/vendor/xlsx.full.min.js`, SHA-256 verificado no CI). |
| **S9** `/api/status` expunha dados internos | ✅ Corrigido | Removidos caminho do banco, hostname, plataforma, versão do Node e tamanho do banco. Administrador autenticado ainda vê o caminho no admin. |
| **S10** Sem CSP/X-Frame-Options | ✅ Corrigido | `Content-Security-Policy`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`. |
| **S11** Cookie sem Secure / rate limit sem limpeza | ✅ Corrigido | `Secure` quando HTTPS/`MONITOR_SECURE_COOKIES=1`; mapas de limite são limpos periodicamente; suporte a `X-Forwarded-For` com `MONITOR_TRUST_PROXY=1`. |
| **S12** Webhook SSRF | ✅ Corrigido | Só `http/https` público, sem credenciais; bloqueia localhost, rede privada e metadados. `MONITOR_ALLOW_PRIVATE_WEBHOOKS=1` libera a rede interna conscientemente. |

## Outras melhorias

- **Usuários do painel no servidor (migração 4):** tabela `panel_users`, login com sessão `HttpOnly` e gestão de usuários exigindo admin autenticado. Os usuários antigos do navegador são migrados no primeiro acesso.
- **Senha de fábrica temporária (3.12):** o login com `C00l3r@`/`admin123` só libera a troca; a API do painel responde `403 mustChangePassword` para leitura e escrita até o admin definir a própria senha. O `admin.html` mostra um modal bloqueante e o servidor bloqueia alterações.
- **SMTP opcional (3.12):** alertas e resumo por e-mail usam `MONITOR_SMTP_*`; a senha fica somente no ambiente, nunca no SQLite ou na interface. STARTTLS é exigido por padrão.
- **Token dedicado do add-in:** `MONITOR_ADDIN_TOKEN` autentica `Bearer` em qualquer escrita, sem depender de loopback. O proxy do add-in injeta o token automaticamente e o segredo é comparado em tempo constante.
- **Domínio por LDAP (opcional):** com `MONITOR_LDAP_URL` e `MONITOR_LDAP_BASE`, a busca/validação usa `ldapsearch` (AD e outros diretórios) em vez de `net user`. Se o utilitário não existir, o servidor cai no comportamento antigo do Windows.
- **Logs em JSON:** `MONITOR_LOG_JSON=1` formata cada linha como `{ts, level, msg}` para Docker/coleta externa, sem alterar o log legível padrão.
- **Relatório de quedas em TXT:** o painel consulta `/api/report/outages` (períodos de 24h a 12 meses ou intervalo `from`/`to`) e baixa um `.txt` com quedas por unidade/IP, tempo online, e o início/fim/duração de cada queda. A janela é recortada, então uma queda que começou antes do período não infla o total.
- **Coleta única no servidor:** instalações novas já vêm com o coletor ligado; com ele ativo, o painel não grava amostras duplicadas.
- **Histórico por hora (`checks_hourly`):** consultas de 7/30 dias leem o resumo, não milhões de amostras.
- **Migrações versionadas:** `schema_version` aplica cada mudança uma vez e guarda um backup antes de alterar banco com dados.
- **Chaves estrangeiras:** `checks`, `checks_hourly` e `incidents` usam `ON DELETE CASCADE`; excluir um IP não deixa histórico órfão.
- **Modo `file://` removido:** o painel é sempre servido pelo servidor; abrir o HTML direto mostra instruções em vez de uma tela sem dados.
- **`esc()` único:** o escape de HTML ficou em `public/app/ui.js`, usado por painel, admin, relatório e usuários.
- **Ping testável:** a interpretação da saída virou `servidor/lib.js` (testes de Windows/Linux, português/inglês, 0%/50%/100%). A ficha e a lista do `net user` e o LDIF/LDAP também estão no mesmo arquivo.
- **Supervisor portátil:** os controles só aparecem quando o painel está na máquina do servidor; em acesso remoto eles são ocultados.
- **Body limit** devolve `413` em vez de derrubar a conexão.
- **JSON inválido** devolve `400` (antes podia virar `500`).
- **IP duplicado na mesma unidade** agora é recusado com `409`.
- **Rota desconhecida** devolve `404` (antes o gate de admin transformava em `401`).
- **Supervisor** usa `process.execPath` quando `node.exe` não existe (Linux/Docker).
- **Docker/WAL:** `MONITOR_JOURNAL=WAL` no Compose; `DELETE` continua no Windows local.
- **Testes e CI:** `package.json`, `node:test`, Dockerfile, Compose e GitHub Actions.

## Variáveis de segurança

| Variável | Padrão | Uso |
|---|---|---|
| `MONITOR_TRUST_LOCAL` | `0` | `1` libera escrita no loopback (máquina única, consciente). O `servidor/iniciar.bat` de instalação local define `1`. |
| `MONITOR_TRUST_PROXY` | `0` | `1` só com proxy reverso seu (usa o último `X-Forwarded-For`) |
| `MONITOR_SECURE_COOKIES` | `0` | `1` atrás de HTTPS |
| `MONITOR_ALLOWED_ORIGINS` | vazio | Origens extras do add-in/painel |
| `MONITOR_ALLOW_PRIVATE_WEBHOOKS` | `0` | `1` para webhook na rede interna |
| `MONITOR_JOURNAL` | `DELETE` | `WAL` em servidor/Docker |
| `MONITOR_ADDIN_TOKEN` | vazio | Token `Bearer` do add-in/serviço para escrita em servidor central |
| `MONITOR_LOG_JSON` | `0` | `1` grava logs em JSON (`ts`, `level`, `msg`) |
| `MONITOR_LDAP_URL` | vazio | URL do diretório (ex.: `ldap://dc01.prefeitura.local:389`) |
| `MONITOR_LDAP_BASE` | vazio | Base de busca (ex.: `DC=prefeitura,DC=local`) |
| `MONITOR_LDAP_BIND_DN` | vazio | Conta de bind somente leitura (opcional) |
| `MONITOR_LDAP_BIND_PASSWORD` | vazio | Senha da conta de bind (opcional) |
| `MONITOR_LDAP_DOMAIN` | vazio | Nome do domínio exibido (opcional) |
| `MONITOR_BACKUP_DIR` | ao lado do banco | destino do backup diário |
| `MONITOR_BACKUP_RETENTION_DAYS` | `7` | cópias mantidas |
| `MONITOR_BACKUP_HOUR` | `2` | hora local do backup |
| `MONITOR_AUDIT_RETENTION_DAYS` | `365` | retenção da auditoria (LGPD); `0` desliga |
| `MONITOR_METRICS_TOKEN` | vazio | Bearer do `/api/metrics` (sem token, só loopback) |
| `MONITOR_SUPERVISOR_TOKEN` | arquivo 0600 | token do supervisor local |

## O que ainda merece evolução

1. **HTTPS obrigatório** quando o painel sair do loopback (use proxy reverso e `MONITOR_SECURE_COOKIES=1`).
2. **Login via AD como autenticação** (não só vínculo): hoje a senha do painel continua sendo a credencial; validar no LDAP e autorizar por grupo é o próximo passo.
3. **Coletor em processo separado** (`worker_threads` ou processo filho) para uma varredura pesada não competir com a API.
4. **Playwright** para fluxos de navegador (login, somente leitura, importação, bloqueio de tela) — hoje há testes de módulos simulados, não de tela real.
5. **Licença** do software a definir pelo órgão (hoje `UNLICENSED`).

> O add-in do Excel continua funcionando localmente sem token. Em Docker/servidor central, defina `MONITOR_ADDIN_TOKEN` no servidor principal e no proxy do add-in (`office-addin/servir.js` injeta o `Bearer`).
