# 🖥️ Monitor de Unidades

[![CI](https://github.com/ViNix3241Kpslz/monitor-de-unidades/actions/workflows/ci.yml/badge.svg)](https://github.com/ViNix3241Kpslz/monitor-de-unidades/actions/workflows/ci.yml)
[![CodeQL](https://github.com/ViNix3241Kpslz/monitor-de-unidades/actions/workflows/codeql.yml/badge.svg)](https://github.com/ViNix3241Kpslz/monitor-de-unidades/actions/workflows/codeql.yml)
[![Licença: MIT](https://img.shields.io/badge/licen%C3%A7a-MIT-yellow.svg)](LICENSE)

Sistema interno de monitoramento das unidades da rede municipal: cadastro de
unidades e IPs, verificação TCP/ICMP/SMTP, histórico de disponibilidade,
incidentes, alertas por webhook, relatório de quedas e add-in do Excel.

**Versão:** 3.12.0 · **Node:** 24+ · **Banco:** SQLite embutido · **Dependências
de runtime:** nenhuma.

## Novidades da 3.12

- **Primeiro acesso seguro:** a senha de fábrica do admin só abre a tela de
  troca; leitura e escrita do painel ficam bloqueadas até definir uma senha
  própria. Vale para o painel e para o `admin.html`.
- **Segredos de produção:** `npm run segredos` gera `MONITOR_ADDIN_TOKEN` e
  `MONITOR_METRICS_TOKEN` no `.env` (fora do Git).
- **Alertas por e-mail (SMTP):** `MONITOR_SMTP_*` envia queda/retorno e resumo
  diário sem dependência externa; há botão **Testar e-mail** no admin.
- **Vigia e backup externos:** `npm run vigia` e `npm run backup:externo`
  rodam em outra máquina, com alerta por webhook e verificação SHA-256.
- **HTTPS pronto:** `docker compose -f docker-compose.yml -f docker-compose.https.yml up -d`
  sobe o Caddy com certificado automático.

## Novidades da 3.11

- **Coletor opcional em processo separado:** `MONITOR_SAMPLER=0` no servidor e
  `npm run coletor` (ou `docker compose --profile coletor up -d`). A API, o
  painel e o alerta de coleta parada leem a última amostra do SQLite.

## O que mudou na 3.10

- **Leituras autenticadas:** todo `GET /api/*` exige sessão (exceto
  `/api/health`, `/api/status` mínimo e `/api/metrics`).
- **Proxy confiável corrigido:** `X-Forwarded-For` usa o último IP e uma
  requisição via proxy nunca é tratada como operador local.
- **`TRUST_LOCAL` desligado por padrão.**
- **Senha mínima de 10 caracteres**, bloqueio progressivo por conta e token
  local no supervisor.
- **Sessões no SQLite** (sobrevivem ao reinício) e login do admin unificado com
  o perfil admin do painel.
- **Métricas Prometheus** em `/api/metrics`, backup diário consistente
  (`VACUUM INTO`), retenção de backups e da auditoria (LGPD).
- **CI:** ESLint, cobertura, Dependabot, CodeQL e Trivy; imagem publicada no
  GHCR em tags `v*`.

O histórico completo está em [`CHANGELOG.md`](CHANGELOG.md).

## Início rápido

### Windows (máquina única)

1. Instale o **Node.js 24+** (ou coloque `node.exe` em `servidor/`; o binário
   não é versionado). O banco `servidor/banco.db` também não vem no
   repositório: ele é criado automaticamente no primeiro start, com o esquema
   e as migrações aplicadas.
2. Dê duplo clique em **`scripts\windows\iniciar-servidor.bat`**.
3. Abra <http://127.0.0.1:8787/> e entre com a conta `admin` (a senha inicial é
   definida na instalação e deve ser trocada no primeiro acesso).

> O atalho de máquina única define `MONITOR_TRUST_LOCAL=1` para o add-in local
> continuar gravando sem login. Para exigir login também nessa máquina, remova
> essa linha do `servidor/iniciar.bat` ou suba com `npm start` (padrão `0`).

### Docker (servidor Linux/rede)

```bash
cp .env.example .env
docker compose up -d --build
```

O painel fica em `127.0.0.1:8787` por padrão. Para a rede interna, ajuste
`MONITOR_BIND` e `MONITOR_TRUST_LOCAL=0` no `.env` e coloque um proxy HTTPS na
frente. Passo a passo em [`DEPLOY-DOCKER.md`](DEPLOY-DOCKER.md).

## Documentação

| Documento | Conteúdo |
|---|---|
| [`docs/manual-usuario.md`](docs/manual-usuario.md) | Uso do painel, importação, monitoramento, relatórios |
| [`docs/api.md`](docs/api.md) | Rotas da API e autenticação exigida |
| [`docs/operacao.md`](docs/operacao.md) | Runbook: servidor caiu, backup, restauração, métricas |
| [`docs/decisoes.md`](docs/decisoes.md) | ADRs (decisões de arquitetura) |
| [`SEGURANCA.md`](SEGURANCA.md) | Correções S1–S12 e achados A1–A8 |
| [`DEPLOY-DOCKER.md`](DEPLOY-DOCKER.md) | Implantação, HTTPS, backup e atualização |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Como rodar, testar, revisar e lançar versão |

## Estrutura

```text
servidor/        API, banco, modelos, serviços, coletor e supervisor
public/app/      Módulos do painel (scripts clássicos, ordem no index.html)
public/vendor/   SheetJS 0.20.3 (com hash verificado no CI)
scripts/windows/ Atalhos .bat de operação no Windows
test/            Testes de integração e unitários (node:test)
e2e/             Testes de navegador (Playwright)
office-addin/    Add-in do Excel
docker/          Scripts de instalação/migração no Windows
docs/            Manual, API, operação e ADRs
public/index.html       Painel principal
public/admin.html       Painel administrativo
public/relatorio.html   Relatório imprimível/PDF
```

## Testes

```bash
npm test            # suíte completa (integração + unitários)
npm run test:unit   # apenas funções puras/modelos
npm run test:coverage
npm run test:e2e    # navegador real (requer `npm run test:e2e:install`)
npm run check       # sintaxe + teto de 500 linhas + assets órfãos
npm run lint        # ESLint (devDependency)
```

## Segurança

- Escritas exigem sessão admin (cookie `psid`/`sid`) ou token do add-in.
- Leituras exigem sessão; `/api/status` público não expõe inventário.
- Senhas com scrypt, mínimo de 10 caracteres e bloqueio progressivo por conta.
- CORS restrito à própria origem, CSP, `X-Frame-Options: DENY`.
- Servidor entrega apenas HTMLs, `public/app/` e `public/vendor/` (lista explícita).
- Webhook sem SSRF; `/api/ping` pela rede só sonda alvos cadastrados.
- Supervisor local exige token (arquivo `servidor/supervisor.token`, 0600).

Detalhes e pendências em [`SEGURANCA.md`](SEGURANCA.md).

## Licença

MIT — software público. Veja [`LICENSE`](LICENSE). O copyright pertence aos
contribuidores do projeto; o órgão pode ajustar o titular mantendo a mesma
licença.
