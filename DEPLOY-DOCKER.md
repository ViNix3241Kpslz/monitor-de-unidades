# 🐳 Deploy com Docker

O sistema roda em **um único contêiner** com SQLite no volume `monitor-unidades_monitor-data`. Não há dependências npm.

## 1. Pré-requisitos

### Windows (Docker Desktop)

1. Instale o **Docker Desktop** (precisa de administrador e, em geral, reiniciar):
   ```powershell
   winget install -e --id Docker.DockerDesktop
   ```
2. Abra o Docker Desktop e espere o ícone ficar **verde**.
3. Confirme no PowerShell:
   ```powershell
   docker version
   docker compose version
   ```

> O Docker Desktop usa WSL 2. Se a instalação pedir, habilite a virtualização na BIOS e instale o WSL com `wsl --install`.

### Linux (servidor 24/7 — recomendado)

Instale o **Docker Engine** e o plugin Compose conforme a documentação da distribuição. Exemplo (Ubuntu/Debian, usuário com sudo):

```bash
sudo apt update
sudo apt install -y docker.io docker-compose-v2
sudo usermod -aG docker "$USER"   # saia e entre de novo para valer
```

Confirme:

```bash
docker version
docker compose version
```

## 2. Primeira subida

Na pasta do projeto:

```powershell
# Windows
Copy-Item .env.example .env
notepad .env

docker compose build
docker compose up -d
docker compose ps
docker compose logs -f monitor
```

```bash
# Linux
cp .env.example .env
nano .env

docker compose build
docker compose up -d
docker compose ps
docker compose logs -f monitor
```

Antes de subir, **pare o servidor local** que estiver na porta 8787 (feche a janela do `scripts\windows\iniciar-servidor.bat` ou use o supervisor). O contêiner publica a mesma porta.

> No Windows, depois de instalar o Docker Desktop e **reiniciar o PC**, rode uma vez:
> ```powershell
> .\docker\finalizar-instalacao.ps1
> ```
> Ele abre o Docker Desktop, espera o motor subir, para o servidor local, importa o banco atual (se o volume estiver vazio), sobe o container, espera o healthcheck e abre o painel.
>
> **Uso diário (Windows):** dê duplo clique em **`docker\Iniciar Monitor de Unidades.bat`** (ou no atalho **Monitor de Unidades** da Área de Trabalho). Ele faz tudo sozinho: abre o Docker Desktop se estiver fechado, espera o motor, importa o banco na primeira execução, sobe o container, aguarda o healthcheck e abre o painel no navegador. Para parar sem perder dados, use **`docker\Parar Monitor de Unidades.bat`** (atalho **Parar Monitor de Unidades**). Para reconstruir a imagem após atualizar o código, use **`docker\Atualizar Monitor de Unidades.bat`**. O log fica em `%LOCALAPPDATA%\MonitorUnidades\iniciar.log`.

Painel: `http://127.0.0.1:8787/` · Admin: `http://127.0.0.1:8787/admin.html`.

> No Docker, o botão de ligar/desligar do painel (supervisor local) é escondido. Para reiniciar o servidor use `docker compose restart monitor`; para parar, `docker compose stop monitor`.

No `.env`:

| Ajuste | Para quê |
|---|---|
| `MONITOR_BIND=127.0.0.1` | Só esta máquina (recomendado com proxy HTTPS). |
| `MONITOR_BIND=0.0.0.0` | Acessar de outros PCs da rede interna. |
| `MONITOR_PORT=8787` | Porta publicada no host. |
| `MONITOR_ADDIN_TOKEN=...` | Add-in/serviço gravando em servidor central. |
| `MONITOR_SECURE_COOKIES=1` | Somente quando o acesso for por HTTPS. |

## 3. Levar o banco atual para o volume

Se você já tem unidades, IPs e histórico no `servidor/banco.db`, copie o banco **antes** da primeira subida. O script para o contêiner, cria o volume e copia com o dono correto (`node`, UID 1000).

```powershell
# Windows (pare o servidor local antes)
.\docker\importar-banco.ps1
docker compose up -d --build
```

> Se você acabou de instalar o Docker Desktop, use `.\docker\finalizar-instalacao.ps1`: ele já faz a importação e a primeira subida, com validação.

```bash
# Linux
./docker/importar-banco.sh
docker compose up -d
```

Para usar outro arquivo:

```powershell
.\docker\importar-banco.ps1 -Database "C:\backup\banco.db"
```

O script recusa copiar se existir `banco.db-wal` (sinal de que o banco local não foi fechado corretamente). Nesse caso, pare o servidor local, confirme que o `-wal` sumiu e rode de novo.

> **Sem copiar o banco**, o contêiner começa com um banco novo (abas padrão e sem unidades). A base de Caieiras é carregada pelo painel quando o Admin abre, como no modo local.

## 3.1 Migrar para outro PC (script)

O script `docker\Migrar para Outro PC.bat` faz a migração em duas etapas, sem perder o histórico.

**No PC antigo:** abra `docker\Migrar para Outro PC.bat` e escolha **1 — Preparar**. Ele:

- guarda uma cópia do `servidor\banco.db` atual em `backups\migracao-<data>`;
- sobe o contêiner, se necessário;
- gera uma cópia **consistente** do banco que está no volume Docker (via `VACUUM INTO`, sem parar o monitor);
- grava o resultado em `servidor\banco.db`, pronto para ser copiado.

**Copie a pasta inteira do projeto** para o outro PC (de preferência com o Docker parado). Inclua `servidor\banco.db` e o `.env`; a pasta `backups/` é opcional.

**No PC novo:** abra `docker\Migrar para Outro PC.bat` e escolha **2 — Instalar**. Ele:

- instala o WSL 2 e o Docker Desktop via `winget` (se ainda não existirem);
- abre o Docker Desktop e espera o motor ficar pronto;
- constrói a imagem `monitor-de-unidades:3.12.0` a partir do código (não é preciso exportar imagem);
- importa `servidor\banco.db` para o volume `monitor-unidades_monitor-data`;
- sobe o painel, espera o healthcheck e abre `http://127.0.0.1:8787/`;
- recria os atalhos **Monitor de Unidades** e **Parar Monitor de Unidades** na Área de Trabalho.

> Se o Windows pedir reinício (WSL/Docker recém-instalados), reinicie e escolha a opção 2 de novo. O script é seguro para repetir: se o volume já existir, ele **preserva os dados** e não reimporta.

Para forçar a reimportação (faz backup do volume antes):

```powershell
.\docker\migrar-para-outro-pc.ps1 -Instalar -ReimportarBanco
```

Para reconstruir a imagem após atualizar o código:

```powershell
.\docker\migrar-para-outro-pc.ps1 -Instalar -Rebuild
```

Log da migração: `%LOCALAPPDATA%\MonitorUnidades\migracao.log`.

## 4. Acesso pela rede e HTTPS

Para acessar de outros computadores:

```env
MONITOR_BIND=0.0.0.0
```

Depois recrie o contêiner:

```bash
docker compose up -d
```

Libere a porta no firewall **apenas para a rede interna**. Não publique o painel na internet.

Para HTTPS (recomendado), mantenha `MONITOR_BIND=127.0.0.1` e suba o perfil
`docker-compose.https.yml`, que coloca o **Caddy** na frente com certificado
automático:

```powershell
# .env
# MONITOR_DOMAIN=monitor.prefeitura.local (ou um domínio público)
docker compose -f docker-compose.yml -f docker-compose.https.yml up -d
```

O arquivo `docker/Caddyfile` já encaminha para `monitor:8787`. Para domínio
**interno** sem certificado público, acrescente `tls internal` na primeira
linha do bloco e distribua a CA do Caddy aos navegadores.

Se preferir um Caddy/Nginx no host:

```caddyfile
monitor.prefeitura.local {
    reverse_proxy 127.0.0.1:8787
}
```

No `.env`, ajuste:

```env
MONITOR_SECURE_COOKIES=1
MONITOR_TRUST_PROXY=1
MONITOR_ALLOWED_ORIGINS=https://monitor.prefeitura.local
```

> `MONITOR_TRUST_PROXY=1` só deve ser usado quando existe um proxy reverso **seu** na frente. Sem ele, o servidor ignora `X-Forwarded-For`/`X-Forwarded-Proto`.

## 5. Variáveis de ambiente

| Variável | Padrão | Para que serve |
|---|---|---|
| `MONITOR_BIND` | `127.0.0.1` | Interface publicada no host (`0.0.0.0` para rede) |
| `MONITOR_PORT` | `8787` | Porta publicada no host |
| `MONITOR_HOST` | `0.0.0.0` (no contêiner) | Interface interna do servidor |
| `MONITOR_DB` | `/data/banco.db` | Caminho do SQLite dentro do contêiner |
| `MONITOR_TRUST_LOCAL` | `0` | `0` exige login/sessão admin para gravar, inclusive local |
| `MONITOR_SECURE_COOKIES` | `0` | `1` atrás de HTTPS (cookie `Secure`) |
| `MONITOR_TRUST_PROXY` | `0` | `1` confia em `X-Forwarded-For`/`X-Forwarded-Proto` |
| `MONITOR_JOURNAL` | `WAL` (no Docker) | Melhor concorrência de leitura/gravação |
| `MONITOR_ALLOWED_ORIGINS` | vazio | Origens extras permitidas, separadas por vírgula |
| `MONITOR_ALLOW_PRIVATE_WEBHOOKS` | `0` | `1` libera webhooks para a rede interna |
| `MONITOR_ADDIN_TOKEN` | vazio | Token `Bearer` para o add-in/serviço gravar |
| `MONITOR_LOG_JSON` | `0` | `1` grava logs em JSON para coleta externa |
| `MONITOR_SAMPLER` | `1` | `0` desliga o coletor neste contêiner (use o perfil `coletor`) |
| `MONITOR_LDAP_URL` | vazio | URL do LDAP/AD (ex.: `ldap://dc01.prefeitura.local:389`) |
| `MONITOR_LDAP_BASE` | vazio | Base de busca (ex.: `DC=prefeitura,DC=local`) |
| `MONITOR_LDAP_BIND_DN` | vazio | DN da conta de bind somente leitura (opcional) |
| `MONITOR_LDAP_BIND_PASSWORD` | vazio | Senha da conta de bind (opcional) |
| `MONITOR_LDAP_DOMAIN` | vazio | Nome do domínio exibido no painel (opcional) |
| `MONITOR_RAW_RETENTION_DAYS` | `30` | Dias de amostras cruas (gráficos de 24h/7d/30d) |
| `MONITOR_HOURLY_RETENTION_DAYS` | `400` | Dias do resumo horário (relatório de quedas, até ~13 meses) |
| `MONITOR_AUDIT_RETENTION_DAYS` | `365` | Retenção da auditoria (LGPD); `0` desliga |
| `MONITOR_BACKUP_RETENTION_DAYS` | `7` | Cópias diárias mantidas |
| `MONITOR_BACKUP_HOUR` | `2` | Hora local a partir da qual o backup diário roda |
| `MONITOR_BACKUP_DIR` | ao lado do banco | Destino das cópias (ex.: `/data/backups`) |
| `MONITOR_METRICS_TOKEN` | vazio | Bearer do `/api/metrics`; sem token, só loopback |
| `MONITOR_SMTP_HOST` | vazio | Servidor SMTP para alertas/resumo por e-mail |
| `MONITOR_SMTP_PORT` | `587` | `587` usa STARTTLS; `465` usa TLS direto |
| `MONITOR_SMTP_SECURE` | `0` | `1` para TLS implícito (porta 465) |
| `MONITOR_SMTP_USER` | vazio | Usuário SMTP (opcional em relay interno) |
| `MONITOR_SMTP_PASS` | vazio | Senha SMTP; fica só no ambiente |
| `MONITOR_SMTP_FROM` | usuário | Remetente dos alertas |
| `MONITOR_SMTP_TO` | vazio | Destinatários separados por vírgula |
| `MONITOR_SMTP_REQUIRE_TLS` | `1` | `0` permite relay interno sem STARTTLS |
| `MONITOR_SMTP_ALLOW_SELF_SIGNED` | `0` | `1` aceita certificado interno (evite) |
| `MONITOR_DOMAIN` | `localhost` | Domínio usado pelo Caddy no perfil HTTPS |
| `TZ` | `America/Sao_Paulo` | Fuso dos horários e relatórios |

> **Atenção:** com `MONITOR_TRUST_LOCAL=0`, a gravação pela rede exige sessão admin do painel (`admin`/senha do painel) ou do `admin.html`. Troque a senha padrão do `admin.html` no primeiro acesso.

> **Primeiro acesso (3.12):** a senha de fábrica do admin só abre a tela de
> troca. O painel e a API ficam bloqueados até você definir uma senha própria,
> tanto no painel quanto no `admin.html`. Não é preciso rodar script: o próprio
> login conduz a troca.

> **Segredos:** com Node instalado no host, rode `npm run segredos` para gerar
> `MONITOR_ADDIN_TOKEN` e `MONITOR_METRICS_TOKEN` no `.env`. Para e-mail,
> preencha `MONITOR_SMTP_*` e use **Admin → Configurações → Testar e-mail**.

> **Coletor separado (opcional):** defina `MONITOR_SAMPLER=0` no `.env` e suba
> com `docker compose --profile coletor up -d`. O serviço `coletor` usa o mesmo
> volume e faz os pings; o `monitor` fica só com API/painel. Detalhes em
> [`docs/operacao.md`](docs/operacao.md#21-coletor-em-processo-separado-opcional).

## 6. Dados e backup

- O banco fica no volume **`monitor-unidades_monitor-data`** (`/data/banco.db`).
- **Migrações automáticas:** ao subir uma versão nova, o servidor aplica as migrações pendentes (`schema_version`) e grava um `banco.db.bak-antes-migracao-*` antes de alterar um banco com dados.
- Backup pelo painel admin: **Configurações → Baixar backup**.
- Cópia fria do volume:

```powershell
# Windows
$stamp = Get-Date -Format 'yyyy-MM-dd-HHmm'
docker compose stop monitor
New-Item -ItemType Directory -Force .\backups | Out-Null
docker run --rm -v monitor-unidades_monitor-data:/data:ro -v "${PWD}\backups:/backup" alpine:3.20 cp /data/banco.db /backup/banco-$stamp.db
docker compose start monitor
```

```bash
# Linux
docker compose stop monitor
mkdir -p backups
docker run --rm -v monitor-unidades_monitor-data:/data:ro -v "$PWD/backups:/backup" alpine:3.20 \
  cp /data/banco.db "/backup/banco-$(date +%F-%H%M).db"
docker compose start monitor
```

- **Restaure um backup de verdade** de tempos em tempos numa VM de teste.
- `docker compose down` **preserva** o volume. `docker compose down -v` **apaga** o banco — use só quando quiser começar do zero.

## 7. Atualizar

```bash
docker compose build --pull
docker compose up -d
docker image prune -f
```

O volume é preservado. Faça backup antes de mudanças grandes.

## 8. Verificar ICMP e a saúde

```bash
# Healthcheck HTTP
curl -fsS http://127.0.0.1:8787/api/health

# Ping dentro do contêiner (precisa de NET_RAW, já configurado no Compose)
docker exec monitor-unidades ping -c 2 10.0.0.1
```

Se o ping falhar mas o TCP funcionar, o problema pode ser firewall/ICMP na rede de destino. O modo **Automático** continua testando TCP antes de ICMP.

## 9. Rodar os testes

Com Node 24+:

```bash
npm test
```

A suíte sobe o servidor real numa porta livre, com banco temporário, e cobre: status/páginas, bloqueio de arquivos internos/traversal, escritas sem sessão,
CORS/CSRF, login e cookie, **login/usuários do painel no servidor**, **token do add-in**,
**parser LDIF/LDAP**, **relatório de quedas**, limite de corpo, CRUD de unidades/IPs, importação,
histórico/incidentes, resumo horário de 30 dias, rotas do admin e a interpretação
do ping (Windows/Linux, português/inglês, 0%/50%/100% de perda).

## 10. Problemas comuns

| Sintoma | Causa provável | Solução |
|---|---|---|
| `port is already allocated` | Servidor local ainda na 8787 | Feche o `scripts\windows\iniciar-servidor.bat` ou troque `MONITOR_PORT` no `.env` |
| Container reinicia sozinho | Banco sem permissão ou migração falhou | `docker compose logs monitor`; confira o dono do volume (`node`, UID 1000) |
| Todos os IPs offline | ICMP bloqueado ou rede do contêiner diferente | Teste `docker exec ... ping`; use TCP/SMTP no cadastro |
| Painel abre, mas não grava (401) | `MONITOR_TRUST_LOCAL=0` sem login | Entre no painel ou no `/admin.html` |
| Sessão cai após muito tempo | Expiração de 8h ou bloqueio por inatividade no navegador | Faça login de novo |
| Métricas 403 | Sem token fora do loopback | Defina `MONITOR_METRICS_TOKEN` e use `Authorization: Bearer` |
| Backup não aparece | Hora configurada ainda não chegou | `MONITOR_BACKUP_HOUR`; o evento fica na auditoria |
| Add-in não grava no servidor central | Falta token | Defina o mesmo `MONITOR_ADDIN_TOKEN` no servidor e no proxy do add-in |
| Aviso de senha padrão do admin | `admin.html` ainda com `admin123` | Troque em **Admin → Configurações** |

## 11. Checklist de segurança

- [ ] Trocar a senha padrão do admin no primeiro acesso (a 3.12 força)
- [ ] Rodar `npm run segredos` e guardar os tokens no cofre
- [ ] Configurar SMTP ou webhook e testar o envio
- [ ] `MONITOR_TRUST_LOCAL=0` em qualquer ambiente de rede
- [ ] HTTPS no proxy reverso + `MONITOR_SECURE_COOKIES=1`
- [ ] `MONITOR_BIND=0.0.0.0` somente na rede interna, com firewall
- [ ] Banco e backups fora do repositório Git
- [ ] Backup externo agendado e restauração testada
- [ ] Firewall liberando só ICMP/portas monitoradas
- [ ] Monitorar o próprio monitor (vigia externo em `/api/health`)

## 12. Backup agendado, restauração e métricas

O servidor grava um backup consistente (`VACUUM INTO`) todo dia após
`MONITOR_BACKUP_HOUR` (padrão 2h), em `MONITOR_BACKUP_DIR` (padrão: pasta
`backups/` ao lado do banco), mantendo `MONITOR_BACKUP_RETENTION_DAYS` cópias.
O evento aparece na auditoria como `backup_automatico` ou `backup_falhou`.

**Fora do servidor:** copie a pasta de backups para um compartilhamento de rede
ou para o sistema de backup da infraestrutura. Backup no mesmo disco não
protege contra perda da VM. O projeto traz um copiador com verificação
SHA-256 e retenção:

```bash
# na máquina que enxerga o NAS/compartilhamento
npm run backup:externo -- --destino /mnt/nas/monitor --dias 30
```

No Windows:

```powershell
npm run backup:externo -- --destino "\\nas\backups\monitor" --dias 30
```

Agende no cron (Linux) ou no Agendador de Tarefas (Windows) uma vez por dia.

**Teste de restauração (trimestral):**

```bash
docker compose stop monitor
docker run --rm -v monitor-unidades_monitor-data:/data -v "$PWD/backups:/backup" alpine:3.20 \
  sh -c 'cp /backup/monitor-AAAA-MM-DD*.db /data/banco.db && rm -f /data/banco.db-wal /data/banco.db-shm'
docker compose start monitor
curl -fsS http://127.0.0.1:8787/api/health
```

Registre a data e quem testou. Restaure também em uma VM separada, não só no
servidor de produção.

**Métricas:** `/api/metrics` no formato Prometheus. Sem token, só responde no
loopback. Em rede:

```env
MONITOR_METRICS_TOKEN=um-segredo-longo
```

```yaml
# prometheus.yml
scrape_configs:
  - job_name: monitor-unidades
    authorization:
      credentials: um-segredo-longo
    static_configs:
      - targets: ['10.0.0.10:8787']
```

Alerta sugerido: `time() - monitor_last_collection_timestamp_seconds > 600`.
Configure também uma checagem **externa** de `/api/health` em outra máquina
(cron/Zabbix). O próprio projeto traz um vigia com webhook e estado:

```bash
# uma rodada (exit 1 se estiver fora)
npm run vigia -- --url http://10.0.0.10:8787 --webhook https://discord.com/api/webhooks/...

# processo contínuo, uma checagem a cada 5 minutos
npm run vigia -- --url http://10.0.0.10:8787 --webhook https://... --loop 300
```

O processo do monitor não consegue avisar que ele mesmo caiu; o vigia precisa
rodar em **outra máquina** ou em um agendador externo.

**LGPD:** `MONITOR_AUDIT_RETENTION_DAYS` (padrão 365) limita a auditoria.
Defina o prazo com o DPO e registre em `docs/operacao.md`.

## 13. Atualização para a 3.10

1. Faça backup do volume.
2. `docker compose build && docker compose up -d`.
3. A migração 5 cria a tabela `sessions`; as sessões passam a sobreviver a
   reinícios (antes eram só em memória).
4. O login do `admin.html` usa a conta admin do painel; a senha antiga do
   `admin.html` continua válida até a primeira troca em **Admin → Senha**.
5. `GET /api/*` agora exige sessão. Se algum script/integração lia a API sem
   login, use a sessão do painel ou `MONITOR_ADDIN_TOKEN`.
6. Se o painel estiver atrás de proxy, confira `MONITOR_TRUST_PROXY=1` e
   `MONITOR_SECURE_COOKIES=1`. O `X-Forwarded-For` agora usa o último IP.

## 14. Atualização para a 3.11

1. `docker compose build && docker compose up -d` (sem migração de banco).
2. O coletor continua dentro do servidor por padrão; nada muda.
3. Para isolá-lo, defina `MONITOR_SAMPLER=0` no `.env` e rode
   `docker compose --profile coletor up -d`. O serviço `coletor` usa o mesmo
   volume e a API lê a última amostra do SQLite.
4. Não rode o coletor interno e o externo ao mesmo tempo no mesmo banco.

## 15. Atualização para a 3.12

1. Faça backup do volume e `docker compose build && docker compose up -d`.
2. A senha de fábrica do admin continua valendo **apenas** para o primeiro
   login; o painel exige a troca antes de liberar leitura/escrita. Se você já
   trocou a senha, nada muda.
3. Rode `npm run segredos` (Node no host) para gerar os tokens; reinicie o
   contêiner para ler o `.env`.
4. Para e-mail, preencha `MONITOR_SMTP_*` e use **Testar e-mail** no admin.
5. Para HTTPS gerenciado, suba com
   `docker compose -f docker-compose.yml -f docker-compose.https.yml up -d`.
6. Agende `npm run backup:externo` e `npm run vigia` em outra máquina.
