# Operação — Monitor de Unidades

Runbook para quem mantém o sistema no dia a dia. Instalação inicial está em
[`../DEPLOY-DOCKER.md`](../DEPLOY-DOCKER.md).

## 1. Verificações rápidas

| O que | Como |
|---|---|
| Processo/servidor vivo | `curl -fsS http://127.0.0.1:8787/api/health` |
| Painel responde | abrir `/` e fazer login |
| Coleta rodando | `curl http://127.0.0.1:8787/api/status` (com sessão) |
| Última coleta | métrica `monitor_last_collection_timestamp_seconds` |
| Logs | `docker compose logs -f monitor` ou `servidor/servidor.log` |
| Versão | `package.json` / `/api/status` |

## 1.1 Primeiro acesso e segredos

A conta `admin` nasce com senha de fábrica. A partir da 3.12, o login só
libera a tela de troca: até definir uma senha própria, o painel e a API
respondem `403 mustChangePassword`. A troca também atualiza o `admin.html`.

Gere os tokens operacionais com:

```bash
npm run segredos
```

O comando grava `MONITOR_ADDIN_TOKEN` e `MONITOR_METRICS_TOKEN` no `.env`
(fora do Git) sem exibir os valores no terminal. Abra o `.env`, guarde-os no
cofre de senhas e reinicie o serviço.

### SMTP (opcional)

Alertas de queda/retorno e o resumo diário também podem sair por e-mail:

```env
MONITOR_SMTP_HOST=smtp.prefeitura.local
MONITOR_SMTP_PORT=587
MONITOR_SMTP_USER=monitor
MONITOR_SMTP_PASS=...
MONITOR_SMTP_FROM=monitor@prefeitura.local
MONITOR_SMTP_TO=ti@prefeitura.local,gestor@prefeitura.local
```

Porta 587 usa STARTTLS; 465 usa TLS direto (`MONITOR_SMTP_SECURE=1`). Relay
interno sem TLS exige `MONITOR_SMTP_REQUIRE_TLS=0`. Teste em
**Admin → Configurações → Testar e-mail**.

## 2. Métricas e “quem vigia o vigia”

`/api/metrics` expõe (formato Prometheus):

- `monitor_up`, `monitor_uptime_seconds`
- `monitor_units`, `monitor_targets`
- `monitor_sampler_enabled`, `monitor_sampler_interval_seconds`
- `monitor_last_collection_timestamp_seconds` (0 = nunca coletou)
- `monitor_targets_online`
- `monitor_scan_duration_seconds`

Sem `MONITOR_METRICS_TOKEN`, a rota só responde no loopback. Em Docker/rede,
defina o token e use `Authorization: Bearer ...` no Prometheus.

O processo não consegue avisar que ele mesmo caiu. Configure **uma checagem
externa** em outra máquina:

```bash
# cron a cada 5 minutos: falha se /api/health não responder
*/5 * * * * curl -fsS --max-time 5 http://10.0.0.10:8787/api/health >/dev/null || echo "Monitor fora do ar" | mail -s "Monitor de Unidades" ti@prefeitura
```

O projeto inclui um vigia com webhook, estado e lembrete periódico:

```bash
# na máquina externa (Node 24+), uma rodada por execução
npm run vigia -- --url http://10.0.0.10:8787 --webhook https://...

# ou processo contínuo
npm run vigia -- --url http://10.0.0.10:8787 --webhook https://... --loop 300
```

Ele grava `monitor-externo.estado.json` e `monitor-externo.log`, alerta na
transição para fora e no retorno, e repete o aviso enquanto estiver caído.

Alerta de coleta parada (com o processo vivo) já é enviado pelo webhook quando
a última amostra fica 3× o intervalo sem atualizar (uma vez por hora).

## 2.1 Coletor em processo separado (opcional)

Por padrão o coletor roda dentro do servidor. Para isolá-lo (API e painel não
disputam o evento com os pings), desligue-o no servidor e rode o processo
`servidor/coletor.js`:

```bash
# terminal 1 (Linux/macOS)
MONITOR_JOURNAL=WAL MONITOR_SAMPLER=0 npm start
# terminal 2
MONITOR_JOURNAL=WAL npm run coletor
```

No PowerShell:

```powershell
$env:MONITOR_JOURNAL = "WAL"; $env:MONITOR_SAMPLER = "0"; npm start
# em outro terminal
$env:MONITOR_JOURNAL = "WAL"; npm run coletor
```

No Docker, o serviço `coletor` fica atrás do perfil de mesmo nome:

```bash
# .env: MONITOR_SAMPLER=0
docker compose --profile coletor up -d
```

Os dois processos usam o mesmo SQLite (WAL) e o mesmo volume `/data`. O
servidor lê a última amostra do banco para `/api/metrics`, para o painel admin
e para o alerta de coleta parada. **Não rode dois coletores** no mesmo banco:
as amostras seriam duplicadas.

## 3. Backup

### Automático

O servidor roda um backup diário consistente (`VACUUM INTO`) após a hora
configurada (padrão 2h), com retenção de 7 dias:

| Variável | Padrão | Uso |
|---|---|---|
| `MONITOR_BACKUP_DIR` | pasta `backups/` ao lado do banco | destino das cópias |
| `MONITOR_BACKUP_RETENTION_DAYS` | `7` | cópias mantidas |
| `MONITOR_BACKUP_HOUR` | `2` | hora local a partir da qual roda |

Arquivos: `monitor-AAAA-MM-DDTHH-MM-SS.db`. O evento fica na auditoria
(`backup_automatico`/`backup_falhou`).

### Manual

Painel admin → **Configurações → Baixar backup** (ou `GET /api/admin/backup`).
No Docker também é possível copiar o volume:

```bash
docker run --rm -v monitor-unidades_monitor-data:/data:ro \
  -v "$PWD/backups:/backup" alpine:3.20 cp /data/banco.db /backup/banco.db
```

### Fora do servidor

Copie `backups/` para um compartilhamento de rede ou para o sistema de backup
da infraestrutura. Backup no mesmo disco não protege contra perda da VM. O
script `backup:externo` copia, confere SHA-256 e aplica retenção:

```bash
npm run backup:externo -- --destino /mnt/nas/monitor --dias 30
```

```powershell
npm run backup:externo -- --destino "\\nas\backups\monitor" --dias 30
```

Agende diariamente no cron/Agendador de Tarefas. O log fica em
`backup-externo.log`.

### Restauração (teste trimestral)

1. Pare o serviço: `docker compose stop monitor`.
2. Preserve o banco atual: `mv dados/banco.db dados/banco.db.antes`.
3. Copie o backup escolhido para `dados/banco.db`.
4. Remova `banco.db-wal`/`banco.db-shm` antigos, se existirem.
5. Suba: `docker compose start monitor` e confira `/api/health` e o login.
6. Registre a data do teste; backup nunca restaurado não é garantia.

## 4. Retenção e LGPD

| Dado | Retenção | Como mudar |
|---|---|---|
| Amostras cruas (`checks`) | 30 dias | `MONITOR_RAW_RETENTION_DAYS` |
| Resumo horário (`checks_hourly`) | 400 dias | `MONITOR_HOURLY_RETENTION_DAYS` |
| Auditoria (`audit`) | 365 dias | `MONITOR_AUDIT_RETENTION_DAYS` (0 desliga) |
| Backups | 7 dias | `MONITOR_BACKUP_RETENTION_DAYS` |

A limpeza da auditoria roda no ciclo de manutenção (15 min). Registre o prazo
com o encarregado de dados (DPO) da prefeitura. Vínculos com o domínio ficam na
tabela `panel_users` e são removidos junto com o usuário.

## 5. Atualização

```bash
git pull
docker compose build
docker compose up -d
```

As migrações são aplicadas no start e guardam um backup antes de alterar um
banco com dados. Confira o log `[banco] Migração N aplicada`.

## 6. Problemas comuns

| Sintoma | Verifique |
|---|---|
| Painel não abre | processo, porta 8787, firewall, `MONITOR_BIND` |
| “Faça login para acessar” em tudo | cookie `psid` expirado ou navegador bloqueando cookies |
| Login sempre 401 | senha trocada; use **Gerenciar usuários** ou `manutencao reset-senha` |
| 429 no login | bloqueio por IP/conta; aguarde o tempo indicado |
| Sem histórico novo | coletor desligado, intervalo alto ou `last_collection` velho |
| Webhook não chega | URL pública, DNS/HTTPS do destino, `MONITOR_ALLOW_PRIVATE_WEBHOOKS` |
| Supervisor não responde | porta 8788, arquivo `servidor/supervisor.token` (a página pede o token) |
| Métricas 403 | defina `MONITOR_METRICS_TOKEN` ou consulte no loopback |

## 7. Contatos e responsabilidades

Preencha no repositório da prefeitura:

- Responsável efetivo pelo sistema:
- Suplente:
- Infraestrutura/rede:
- DPO/encarregado de dados:
