# API — rotas e autenticação

Base: `http://127.0.0.1:8787`. Todas as respostas são JSON, exceto
`/api/metrics` (texto Prometheus). Erros seguem `{ "ok": false, "error": "..." }`.

## Autenticação

| Credencial | Como é enviada | Onde vale |
|---|---|---|
| Sessão do painel | cookie `psid` (HttpOnly, SameSite=Strict) | leituras e escritas |
| Sessão do `admin.html` | cookie `sid` (HttpOnly) | rotas `/api/admin/*` e escritas |
| Token do add-in/serviço | `Authorization: Bearer <MONITOR_ADDIN_TOKEN>` | leituras e escritas, sem cookie |
| Token de métricas | `Authorization: Bearer <MONITOR_METRICS_TOKEN>` | `/api/metrics` |

- **Leituras** exigem sessão ou token, exceto as rotas públicas.
- **Escritas** exigem sessão **admin** (ou token) e passam por checagem de
  `Origin`/`Sec-Fetch-Site` (CSRF). `MONITOR_TRUST_LOCAL=1` libera o loopback.
- **Admin** exige perfil `admin`.

## Rotas públicas

| Método | Rota | Observação |
|---|---|---|
| GET | `/api/health` | `{ ok, time }` — healthcheck |
| GET | `/api/status` | mínimo; contadores só com sessão |
| GET | `/api/metrics` | Prometheus; sem token, só loopback |
| POST | `/api/auth/login` | `{ username, password, remember }` |
| POST | `/api/auth/logout` | encerra a sessão do painel |
| GET | `/api/auth/me` | `{ authenticated, user }` |
| POST | `/api/admin/login` | `{ password }` (conta admin) |
| POST | `/api/admin/logout` | encerra `sid` e `psid` |
| GET | `/api/admin/session` | `{ authenticated }` |

## Leituras autenticadas

| Método | Rota | Perfil |
|---|---|---|
| GET | `/api/units` | qualquer sessão |
| GET | `/api/ips` | qualquer sessão |
| GET | `/api/categories` | qualquer sessão |
| GET | `/api/history?days=1..30` | qualquer sessão |
| GET | `/api/incidents?...` | qualquer sessão |
| GET | `/api/report/daily` | qualquer sessão |
| GET | `/api/report/outages?period=...` | qualquer sessão |
| GET | `/api/domain/whoami` | qualquer sessão |
| GET | `/api/domain/search?q=...` | **admin** |
| POST | `/api/domain/check` | **admin** |

## Escritas

| Método | Rota | Perfil |
|---|---|---|
| POST | `/api/ips` | admin |
| PUT | `/api/ips/:id` | admin |
| DELETE | `/api/ips/:id` | admin |
| POST | `/api/ips/import` | admin |
| POST | `/api/checks` | admin |
| POST | `/api/ping` | admin (ou loopback com `MONITOR_TRUST_LOCAL=1`; só alvos cadastrados) |
| POST/PUT/DELETE | `/api/auth/users[/:username]` | admin |
| GET | `/api/auth/users/export` | admin |
| POST | `/api/auth/users/import` | admin |

## Administração

Todas exigem sessão `sid` ou `psid` de perfil admin.

| Método | Rota |
|---|---|
| GET | `/api/admin/overview` |
| GET | `/api/admin/audit?limit=...` |
| GET/POST | `/api/admin/settings` |
| POST | `/api/admin/categories` |
| POST | `/api/admin/send-digest` |
| POST | `/api/admin/test-webhook` |
| POST | `/api/admin/password` |
| GET | `/api/admin/backup` (download `.db`) |
| POST | `/api/admin/wipe` (`{ confirm: "APAGAR", units?: true }`) |
| GET | `/api/admin/supervisor/status` |
| POST | `/api/admin/supervisor/{start\|stop\|restart}` (proxy local) |

## Exemplos

```bash
# login do painel
curl -c cookies.txt -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"SuaSenhaForte#2026"}' \
  http://127.0.0.1:8787/api/auth/login

# leitura autenticada
curl -b cookies.txt http://127.0.0.1:8787/api/units

# add-in/serviço
curl -H 'Authorization: Bearer SEU_TOKEN' http://127.0.0.1:8787/api/units

# métricas
curl -H 'Authorization: Bearer SEU_TOKEN_METRICAS' http://127.0.0.1:8787/api/metrics
```

## Códigos de resposta

| Código | Significado |
|---|---|
| 200/201 | sucesso |
| 400 | dados inválidos |
| 401 | sem sessão / credencial inválida |
| 403 | perfil insuficiente, origem bloqueada ou escrita desabilitada |
| 404 | rota/registro inexistente (com sessão) |
| 413 | corpo maior que 10 MB |
| 429 | limite de tentativas/consultas |
| 500 | erro interno (mensagem genérica; detalhe no log) |
