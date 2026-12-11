# Contribuindo

## Requisitos

- Node.js **24+** (o Docker usa `node:24-bookworm-slim`).
- Nenhuma dependência de runtime. Só para desenvolvimento: `npm ci`
  (ESLint e Playwright).

## Rodar localmente

```bash
npm ci
npm start                 # http://127.0.0.1:8787
npm test                  # integração + unitários
npm run test:unit
npm run test:coverage
npm run test:e2e:install  # baixa o Chromium do Playwright (uma vez)
npm run test:e2e          # login, painel, admin.html e leitura sem sessão
npm run check             # sintaxe, teto de 500 linhas, assets, hash do SheetJS
npm run lint
```

Os testes sobem o servidor real numa porta livre e usam banco temporário por
arquivo (`test/helpers.js`). Nada toca no banco de produção.

## Antes de abrir um Pull Request

1. `npm run check && npm run lint && npm test`.
2. Correção de bug vem com um teste que reproduz o problema.
3. Mudança de esquema = nova migração em `servidor/db-migrations.js`
   (`version` incrementada, nunca editar uma migração já aplicada).
4. Segurança: toda rota nova nasce protegida. Leitura/escrita só entram na
   allowlist (`PUBLIC_API`/`AUTH_WRITES`) com justificativa.
5. Atualize `CHANGELOG.md` e, se mudar comportamento, `docs/api.md`/manual.

## Estilo

- `'use strict'` e CommonJS no servidor/testes; scripts clássicos no painel
  (a ordem está no `index.html` e é coberta por teste).
- Arquivos até **500 linhas** (alerta no `npm run check`); divida por
  responsabilidade, não só por tamanho.
- Não adicione dependência de runtime sem ADR em `docs/decisoes.md`.
- Datas no banco: `ts_ms` para séries e ISO para entidades; não misture em uma
  mesma tabela.

## Fluxo de branches

- `main` protegida: CI verde + 1 revisão.
- Branch por assunto: `corrige/rotas-de-leitura`, `feat/backup-agendado`.
- Commits pequenos: o que mudou e **por quê**.
- PRs para o repositório da prefeitura, não para conta pessoal.

## Release

1. Atualize `package.json` e `servidor/lib.js` (mesma versão).
2. Atualize `CHANGELOG.md`.
3. Crie a tag: `git tag v3.10.0 && git push origin v3.10.0`.
4. O workflow `release.yml` publica a imagem no GHCR e o `.zip` Windows
   (com `node.exe` baixado na hora, fora do repositório).

## Segurança

- Nunca versione `.env`, `banco.db`, `*.log`, certificados ou
  `servidor/supervisor.token`.
- Segredos vêm do ambiente. Senhas de usuário só como hash (scrypt).
- Em caso de falha de segurança, não abra issue pública: avise o responsável
  pelo repositório.

## Estrutura do servidor

```text
servidor.js        composição: banco, serviços, HTTP
lib.js             config, validação, hashes, parsers, sondas
lib-net.js         probe TCP/ICMP/SMTP
db.js              esquema + abertura segura
db-migrations.js   migrações versionadas
models*.js         unidades, usuários, settings, auditoria, checks
services.js        relatórios, alertas, coletor, domínio
reports.js         consultas de histórico/incidentes
http.js/http-core  roteador, estáticos, sessões, segurança
routes*.js         rotas da API
maintenance.js     backup, retenção e coleta parada
supervisor.js      liga/desliga (porta 8788, token local)
```
