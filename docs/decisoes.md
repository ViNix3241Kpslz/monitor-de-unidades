# Decisões de arquitetura

Documento único que substitui os antigos arquivos `docs/adr/0001`–`0008`. As
decisões continuam válidas, exceto quando indicado como substituídas.

## 0001 — Sem dependências npm de runtime

- **Status:** aceito (ajustado pela ADR 0015)
- **Data:** 2026-12-08

### Contexto
O sistema é entregue em uma pasta portátil, usada em máquinas Windows sem acesso
garantido à internet nem permissão para instalar pacotes. A avaliação técnica pediu
previsibilidade de build e menos superfície de suprimentos.

### Decisão
Manter o projeto em **Node.js puro + `node:sqlite`**, sem `dependencies` de
runtime. Ferramentas de desenvolvimento (ESLint e cobertura de testes) podem
ficar em `devDependencies` e não são necessárias para executar o sistema (ADR
0015). Utilitários de terceiros que já vêm prontos para o navegador (SheetJS)
ficam versionados em `public/vendor/`.

### Consequências
- O pacote roda com o `node.exe` incluído, sem `npm install`.
- `npm install` só é necessário para lint/cobertura no desenvolvimento e na CI.
- A checagem estática usa `node --check` (`npm run check`) e, opcionalmente,
  `npm run lint`.
- Qualquer nova biblioteca de runtime precisa de justificativa e revisão de
  licença/segurança; preferir implementações pequenas e testáveis.

## 0002 — Login e usuários do painel no servidor

- **Status:** aceito
- **Data:** 2026-12-08

### Contexto
A versão 3.5 guardava contas e hashes no `localStorage`, então qualquer pessoa com
acesso ao navegador podia adulterar o controle de acesso. A avaliação técnica
classificou o item como falha (S2).

### Decisão
Persistir os usuários na tabela `panel_users` do SQLite, autenticar por
`POST /api/auth/login` e manter a sessão em cookie **`HttpOnly` + `SameSite=Strict`
(`psid`)**. Senhas novas usam **scrypt**; hashes legados `sha256$...` continuam
válidos e são regravados no primeiro login. A gestão de usuários exige sessão
**admin real**, inclusive em loopback.

### Consequências
- Reiniciar o servidor encerra as sessões (o gate reaparece), o que é aceitável e
  mais seguro.
- O login do `admin.html` (banco) permanece separado, com o cookie `sid`.
- Usuários antigos do navegador são migrados uma vez por `migrateLocalUsers()`.

## 0003 — Token dedicado do add-in

- **Status:** aceito
- **Data:** 2026-12-08

### Contexto
O add-in do Excel funciona na mesma máquina do servidor e se apoia na confiança de
loopback (`MONITOR_TRUST_LOCAL`). Em servidor central, essa confiança não existe e o
proxy do add-in não tem uma sessão de navegador.

### Decisão
Aceitar `Authorization: Bearer <token>` nas escritas quando `MONITOR_ADDIN_TOKEN`
estiver definido, com comparação em tempo constante (`crypto.timingSafeEqual`). O
`office-addin/servir.js` injeta o token no proxy. O token **não** substitui a sessão
das rotas `/api/admin/*` (gestão do banco).

### Consequências
- O add-in funciona em servidor central sem abrir a gestão administrativa.
- O segredo deve ser longo, exclusivo do add-in e rotacionável.
- Sem a variável, o comportamento local permanece inalterado.

## 0004 — LDAP opcional para o domínio

- **Status:** aceito
- **Data:** 2026-12-08

### Contexto
A validação de contas usava `net user`, disponível apenas no Windows e dependente da
conta que executa o servidor. Em Linux/Docker isso impedia a busca no AD.

### Decisão
Quando `MONITOR_LDAP_URL` e `MONITOR_LDAP_BASE` existem, consultar o diretório com
`ldapsearch` (somente leitura, bind opcional) e interpretar o LDIF em
`servidor/lib.js`. Se o utilitário não estiver instalado, cair automaticamente no
`net user`. A imagem Docker inclui `ldap-utils`.

### Consequências
- A mesma API (`/api/domain/check`, `/api/domain/search`) funciona em Windows, Linux
  e Docker.
- O filtro é escapado conforme RFC 4515; a conta de bind deve ser somente leitura.
- Sem LDAP configurado, o comportamento antigo é preservado.

## 0005 — Verificação sempre no servidor

- **Status:** aceito
- **Data:** 2026-12-08

### Contexto
O painel e o add-in tinham uma “sonda HTTP” no navegador como alternativa quando o
servidor estava desligado. A CSP bloqueava as conexões, o navegador não consegue medir
ICMP e o resultado podia marcar unidades como offline sem serviço HTTP.

### Decisão
Toda verificação (TCP, ICMP, SMTP) é feita pelo servidor. Sem servidor, o painel
mostra os dados do banco e informa que a verificação está indisponível; os cards
voltam para **desconhecido** em vez de falso offline. O add-in segue a mesma regra.

### Consequências
- Menos ruído no console e nenhum erro de CSP/mixed content.
- O servidor passa a ser dependência explícita para verificar; o supervisor ajuda a
  mantê-lo no ar.
- O histórico e os incidentes ficam consistentes, sem amostras geradas pelo navegador.

## 0006 — Separação em modelos, serviços e rotas

- **Status:** aceito
- **Data:** 2026-12-09

### Contexto
O servidor cresceu em um único `servidor/servidor.js` com mais de 3 mil linhas,
misturando acesso ao banco, regras de negócio, HTTP e tarefas periódicas. A suíte era
quase toda de integração (subia o processo real), o que tornava lento testar uma regra
isolada e difícil localizar responsabilidades.

### Decisão
Separar o servidor em camadas, mantendo Node puro e sem dependências:

- **Dados** — esquema, migrações versionadas e manutenção do arquivo SQLite.
- **Modelos** — regras persistidas (unidades/IPs, usuários, abas, configurações,
  auditoria e verificações), criadas por factories que recebem `db` e dependências,
  permitindo testar com `:memory:`.
- **Serviços** — regras que orquestram modelos ou rede (relatórios, alertas, coletor
  e domínio).
- **HTTP** — sessões, segurança, roteador, arquivos estáticos e rotas por domínio.
- **Bootstrap** — abre o banco, monta o grafo de dependências e sobe o servidor.

Os testes foram divididos entre integração (HTTP real) e `unit-*` (modelos e funções
puras, em memória).

### Consequências
- Regras de negócio passam a ser testáveis sem abrir porta nem criar arquivo temporário.
- `npm run check` valida todos os JS via `scripts/check.js`, inclusive os novos módulos.
- O caminho de execução (`node servidor/servidor.js`) e a imagem Docker não mudam, pois
  a pasta `servidor/` continua sendo copiada inteira.
- Novas rotas devem entrar no arquivo de rotas do domínio correspondente; novas regras
  persistidas, no modelo correspondente — evitando voltar a concentrar lógica no bootstrap.

## 0007 — Módulos do painel e remoção de código morto

- **Status:** aceito (nomes de arquivo históricos)
- **Data:** 2026-12-09

### Contexto
Depois da separação do servidor, o maior arquivo restante era `app/app.js`, com quase
3 mil linhas. Ele misturava estado, renderização, modais, importação/exportação de
planilhas, base de Caieiras e relatório de quedas. Havia ainda funções duplicadas ou
nunca chamadas e uma configuração derivada sem uso.

### Decisão
Extrair blocos coesos do painel para scripts carregados antes de `app.js`, cada um
exposto como uma factory: quedas, planilhas, base, verificação, eventos, saúde, editor
de unidade, tooltip, utilidades, controle do servidor e interface. As factories recebem
estado, DOM, API e modais por injeção. As abas são lidas por getter
(`getCategories`/`getLabel`) para acompanhar abas criadas no admin sem recarregar a
página. O restante de `app.js` usa os retornos desestruturados, então os nomes e o
comportamento existentes não mudam.

Também foram removidos a função `fmtDate` duplicada, `isValidIpv4`, `USERNAME_RE`,
`fmtTime` sem chamadas, `LDAP_ENABLED` sem consumidores e regras CSS sem uso literal.

### Consequências
- O painel ficou menor e cada bloco pode ser testado no Node com dependências
  simuladas (`test/unit-web-modules.test.js`), sem navegador.
- Importar, exportar, abrir a base, verificar IPs e editar unidades continuam com o
  mesmo contrato visual e de API.
- A ordem dos `<script>` no HTML passa a fazer parte da composição: os módulos precisam
  vir antes do arquivo de entrada.
- Novos blocos do painel devem seguir o mesmo padrão de factory.

## 0008 — Consolidação dos módulos em poucos arquivos (substituída)

- **Status:** substituída pelo ADR 0009
- **Data:** 2026-12-10

### Contexto
As camadas dos ADRs 0006 e 0007 melhoraram a separação de responsabilidades, mas
multiplicaram arquivos pequenos: 47 arquivos JS no servidor e 18 no painel. Para um
projeto distribuído como pasta portátil, o custo de navegar e manter dezenas de
arquivos passou a superar o benefício da divisão fina. Na época, o teto de 500 linhas
por arquivo foi descartado por ser considerado incompatível com a funcionalidade.

### Decisão
Manter as mesmas camadas lógicas e contratos, mas consolidar cada camada em um arquivo:
`lib.js`, `db.js`, `models.js`, `services.js`, `http.js`, `routes.js`, e os arquivos de
bootstrap/controle/manutenção no servidor; `ui.js`, `units.js`, `monitor.js`, `auth.js`,
`users.js`, `app.js`, `admin.js` e `base-caieiras.js` no painel.

### Consequências
- O servidor passou de 47 para 9 arquivos JS e o painel de 18 para 8, sem mudar rotas,
  seletores, IDs, textos ou comportamento.
- Os arquivos resultantes chegaram a ~1.500 linhas, dificultando revisão e navegação —
  motivando a revisão do ADR 0009.

## 0009 — Teto de 500 linhas por arquivo (atual)

- **Status:** aceito (substitui o ADR 0008)
- **Data:** 2026-12-10

### Contexto
A consolidação do ADR 0008 reduziu a contagem de arquivos, mas produziu arquivos
grandes (`monitor.js` com ~1.500 linhas, `models.js` com ~1.070, `services.js` com
~927). O custo de revisão, o risco de conflitos e a dificuldade de localizar uma seção
voltaram a crescer. Foi definido um limite objetivo e verificável.

### Decisão
Nenhum arquivo do projeto passa de **500 linhas**. Quando um arquivo se aproxima do
limite, ele é dividido por seção/coesão, preservando contratos:

- APIs exportadas continuam disponíveis nos arquivos de entrada por reexportação
  (`lib.js`, `db.js`, `models.js`, `services.js`, `http.js`, `routes.js`).
- No navegador, os scripts clássicos do mesmo HTML compartilham o escopo lexical
  top-level; nomes em colisão são prefixados (`u$`, `uesc`, `U_API_BASE`).
- Arquivos de dados puros podem ser compactados (um item por linha) em vez de divididos.
- Páginas carregam os módulos na ordem correta, antes do arquivo de entrada.

Estrutura resultante:

| Área | Arquivos |
|---|---|
| Servidor | `lib.js` + `lib-net.js`; `db.js` + `db-migrations.js`; `models.js` + `models-units.js` + `models-users.js`; `services.js` + `reports.js`; `http.js` + `http-core.js`; `routes.js` + `routes-admin.js`; `servidor.js`; `supervisor.js`; `manutencao.js` |
| Painel | `ui.js`; `base-caieiras.js`; `auth.js` + `auth-login.js`; `users.js` + `users-view.js` + `users-domain.js`; `monitor-outages.js` + `monitor-health.js` + `monitor-events.js`; `units.js` + `units-export.js` + `units-ui.js`; `app.js` + `app-view.js` + `app-data.js`; `admin.js` + `admin-units.js` + `admin-meta.js` |
| CSS | `styles.css` + `styles-extra.css`; `auth.css` + `auth-extra.css`; `admin.css`, `users.css`, `report.css` |
| Add-in | `taskpane.js` + `taskpane-actions.js` |

### Consequências
- Nenhum arquivo JS, CSS ou HTML ultrapassa 500 linhas; a contagem pode ser conferida
  com um comando simples de shell.
- Rotas, seletores, IDs, textos, classes e a ordem de carregamento foram preservados.
- A divisão aumenta a contagem de arquivos, mas cada um tem uma responsabilidade clara
  e cabe em uma revisão.
- Testes de integração e unitários, `scripts/check.js` e a validação no navegador
  garantem que os reexports e as factories continuam com o mesmo contrato.

## 0010 — Remoção do modo TV e dos últimos resíduos

- **Status:** aceito
- **Data:** 2026-12-10

### Contexto
O modo TV (`tv.html`) era uma tela separada, mantida por três arquivos
(`tv.html`, `app/monitor-tv.js` e `app/tv.css`). O uso foi descontinuado e a tela
passou a ser código morto: não havia link no painel principal e o recurso duplicava
consultas e estilos já usados pelo painel e pelo relatório.

### Decisão
Remover o modo TV por completo:

- excluir `tv.html`, `app/monitor-tv.js` e `app/tv.css`;
- retirar o link **Modo TV** do `admin.html`;
- retirar `tv.html` da lista de páginas estáticas de `servidor/http.js` e do
  `COPY` do Dockerfile;
- retirar as referências do README, `SEGURANCA.md`, testes e documentação.

Na mesma revisão, remover resíduos de código morto: a lista `ROUTE_MODULES`
(exportada e nunca consumida) e as variáveis CSS `--panel-2` e `--brand-2`
(declaradas nos dois temas e sem nenhum `var()`).

### Consequências
- Menos três arquivos no pacote e nenhuma rota órfã para `/tv.html` (responde 404).
- O painel administrativo mantém o link do relatório e o restante do menu intacto.
- Nenhuma rota de API foi removida: as consultas usadas pela TV continuam em uso
  pelo painel e pelo relatório.
- A suíte de testes segue cobrindo a lista explícita de arquivos servidos.

## 0011 — Leitura da API exige sessão

- **Status:** aceito
- **Data:** 2026-12-11

### Contexto
A avaliação 3.10 (A1) mostrou que `GET /api/units`, `/api/history` e afins
respondiam sem login. O inventário de IPs e a disponibilidade das unidades
formavam um mapa pronto de reconhecimento da rede municipal.

### Decisão
Toda rota `/api/*` nasce fechada e passa por uma allowlist explícita
(`PUBLIC_API`) com apenas: `/api/health`, `/api/status` mínimo, `/api/metrics`
e as rotas de login/logout/sessão. O resto exige cookie `psid`, `sid` admin ou
token do add-in. `/api/status` público devolve só versão/hora; contadores e
coletor aparecem apenas com sessão.

### Consequências
- Esquecer uma rota nova resulta em `401`, não em exposição.
- Integrações antigas que liam a API sem login precisam de sessão ou
  `MONITOR_ADDIN_TOKEN` (documentado em `docs/api.md`).
- A tela de login continua funcionando porque só usa as rotas públicas.

## 0012 — Sessões no SQLite e login do admin unificado

- **Status:** aceito
- **Data:** 2026-12-11

### Contexto
As sessões ficavam em `Map` na memória: reiniciar o servidor desconectava
todos e o sistema não podia rodar em mais de um processo. O `admin.html` tinha
senha própria e cookie `sid`, separado do painel (`psid`).

### Decisão
Guardar as sessões na tabela `sessions` (migração 5) com hash SHA-256 do token,
tipo, usuário, perfil e expiração. O login do `admin.html` aceita a conta admin
do painel (com fallback para a senha legada) e cria `psid` **e** `sid`; uma
sessão admin do painel também vale para `/api/admin/*`. Trocar a senha no admin
atualiza as duas credenciais.

### Consequências
- Sessões sobrevivem a reinícios e podem ser revogadas no banco.
- O logout do admin encerra os dois cookies.
- A senha legada do `admin.html` continua válida até a primeira troca.
- A tabela cresce com expiração; o `sweep()` remove as vencidas.

## 0013 — Operação: métricas, backup e retenção

- **Status:** aceito
- **Data:** 2026-12-11

### Contexto
Faltava responder “quem monitora o monitor”, não havia backup agendado e a
auditoria crescia sem prazo (LGPD).

### Decisão
- `/api/metrics` em formato Prometheus; sem `MONITOR_METRICS_TOKEN`, só loopback.
- Backup diário com `VACUUM INTO` após `MONITOR_BACKUP_HOUR`, retenção de
  `MONITOR_BACKUP_RETENTION_DAYS` e registro na auditoria.
- Limpeza de auditoria conforme `MONITOR_AUDIT_RETENTION_DAYS`.
- Alerta de coleta parada (3× o intervalo) pelo webhook, uma vez por hora.

### Consequências
- Prometheus/Zabbix/cron podem alertar quando a coleta ou o processo pararem.
- Backup no mesmo disco não substitui cópia externa; o teste trimestral de
  restauração está em `docs/operacao.md`.
- O prazo da auditoria precisa ser acordado com o DPO.

## 0014 — Páginas em `public/` e `.bat` em `scripts/windows/`

- **Status:** aceito
- **Data:** 2026-12-11

### Contexto
A raiz do repositório misturava páginas, scripts Windows e documentos. O
servidor entregava arquivos a partir da raiz, com uma lista de permitidos.

### Decisão
Mover `index.html`, `admin.html`, `relatorio.html`, `app/` e `vendor/` para
`public/`, que passa a ser a única raiz estática. Os `.bat` de operação vão
para `scripts/windows/` e calculam a raiz do projeto com `%~dp0..\..`.

### Consequências
- O que é servido ao navegador fica separado do código e dos scripts.
- `config.PUBLIC_DIR` substitui `config.ROOT` no servidor estático; o Docker
  copia apenas `public/`.
- Atalhos antigos na área de trabalho precisam apontar para o novo caminho.

## 0015 — ESLint e cobertura como ferramentas de desenvolvimento

- **Status:** aceito
- **Data:** 2026-12-11

### Contexto
A avaliação 3.10 apontou ausência de linter e de medição de cobertura. O
sistema precisa continuar rodando em máquinas Windows sem internet, apenas com
o `node.exe` e o banco SQLite.

### Decisão
Adicionar **ESLint** como `devDependency` e os scripts `lint` e
`test:coverage`. O runtime continua sem dependências npm: `npm start`, o
Docker e o pacote Windows não executam `npm install`. O `package-lock.json` é
versionado para reprodutibilidade da CI, e as actions do GitHub são fixadas
por SHA.

### Consequências
- Desenvolvedores e CI rodam `npm ci`; a instalação de produção não.
- `npm test` e `npm run check` continuam funcionando sem dependências
  instaladas (apenas `node`).
- O ESLint pega `no-undef`, chaves duplicadas e código inalcançável; os
  scripts clássicos do painel mantêm `no-undef` desligado por compartilharem
  escopo global.
- A atualização do SheetJS continua manual, com SHA-256 verificado no
  `scripts/check.js`.

## 0016 — Testes de navegador com Playwright

- **Status:** aceito
- **Data:** 2026-12-11

### Contexto
A suíte cobre API e funções puras, mas não prova que login, painel e
`admin.html` continuam funcionando no navegador. A avaliação sugeriu testes de
ponta a ponta para os fluxos críticos.

### Decisão
Usar **Playwright** (`@playwright/test`) como segunda devDependency. O job
`e2e` da CI sobe uma instância isolada (`e2e/start-server.js`, banco temporário
e porta própria), instala o Chromium e roda três fluxos: login/logout do
painel, leitura sem sessão retornando 401 e login do `admin.html`. As animações
são desligadas no teste para evitar instabilidade de clique.

### Consequências
- `npm test` continua sem dependências; `npm run test:e2e` exige
  `npm ci` e `npm run test:e2e:install`.
- O pacote Windows e a imagem Docker não carregam navegador nem Playwright.
- Falhas guardam trace, screenshot e vídeo em `test-results/` por 7 dias.

## 0017 — Licença MIT

- **Status:** aceito
- **Data:** 2026-12-11

### Contexto
O `package.json` declarava `UNLICENSED`, mas o repositório é público. A
avaliação apontou a inconsistência e sugeriu uma licença de software público.

### Decisão
Adotar **MIT**, com copyright dos contribuidores do projeto. O titular pode ser
ajustado pelo órgão sem mudar os termos.

### Consequências
- Uso, cópia, modificação e redistribuição são permitidos, mantendo o aviso de
  copyright e sem garantia.
- `LICENSE` acompanha o repositório e o pacote Windows.
- Se o órgão exigir reciprocidade, a licença pode ser trocada (por exemplo,
  GPL-3.0) em uma decisão posterior.

## 0018 — Coletor opcional em processo separado

- **Status:** aceito
- **Data:** 2026-12-11

### Contexto
Coletor e HTTP no mesmo processo fazem uma varredura pesada competir com a
API. A avaliação sugeriu `worker_threads` ou processo filho como evolução.

### Decisão
Manter o coletor interno como padrão e oferecer `servidor/coletor.js` para
execução separada. `MONITOR_SAMPLER=0` desliga o agendamento no servidor; o
processo standalone usa `keepAlive` para não encerrar e compartilha o SQLite
em WAL. Métricas, painel e alerta de coleta parada consultam `MAX(ts_ms)` da
tabela `checks` quando o estado local está vazio. No Compose, o serviço
`coletor` fica atrás do perfil `coletor`.

### Consequências
- Quem não configurar nada continua com um único processo.
- O modo separado exige dois processos e um banco compartilhado; rodar dois
  coletores no mesmo banco duplicaria amostras.
- O alerta de coleta parada funciona nos dois modos.
- `worker_threads` não foi adotado para manter o processo isolado e simples de
  operar com systemd/Docker.

## 0019 — Primeiro acesso, SMTP nativo e operação externa

- **Status:** aceito
- **Data:** 2026-12-11

### Contexto
A senha de fábrica do admin continuava válida e abria o painel inteiro. Faltava
um caminho simples para gerar tokens, enviar alertas por e-mail e vigiar o
serviço de outra máquina.

### Decisão
- Tratar a senha de fábrica como **temporária**: o login só libera a troca; a
  sessão do painel fica bloqueada até a nova senha, e o servidor também impede
  leitura/escrita com ela.
- Gerar tokens com `scripts/segredos.js` no `.env` (nunca no banco).
- Implementar SMTP mínimo em `servidor/smtp.js`, sem dependências, para
  queda/retorno e resumo diário.
- Oferecer `scripts/backup-externo.js` e `scripts/vigia-externo.js` para rodar
  em outra máquina, com SHA-256, estado e webhook.
- Oferecer um perfil Compose com Caddy para HTTPS automático.

### Consequências
- Instalações existentes trocam a senha no próximo login, sem migração de
  banco.
- SMTP é opcional; sem `MONITOR_SMTP_*`, o webhook continua sendo o canal.
- O vigia e o backup externo dependem de agendamento no host (cron/Task
  Scheduler), fora do processo monitorado.
