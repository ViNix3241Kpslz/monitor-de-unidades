# 🖥️ Monitor de Unidades — Unidades e IPs Online

Sistema de monitoramento de unidades. Cada unidade tem **nome, categoria, telefone, endereço e observação** e pode ter **vários IPs** (com porta e rótulo). O painel verifica quem está online/offline, mantém histórico e exporta tudo para Excel.

> **Base de Caieiras inclusa:** 93 unidades com **nome e categoria**. As unidades vêm **sem IP** e, nesta **versão pública**, também **sem endereço e telefone** (contatos removidos para não publicar dados das unidades). O administrador preenche os contatos ou importa uma planilha em **Unidades e IPs**. Na primeira abertura a base é carregada sozinha; o botão **🌐** no topo permite mesclar ou completar contatos sem sobrescrever nada.

> **Sem instalação:** o projeto já inclui o runtime e o banco; basta dar duplo clique em `iniciar-servidor.bat`. A biblioteca de Excel fica em `vendor/` (funciona offline). O painel **sempre** fala com o servidor: não há mais modo `file://` nem gravação pelo navegador.
>
> **Versão da interface:** **UI 3.8**. Se o cabeçalho/rodapé não mostrar **UI 3.8**, você está abrindo uma pasta antiga — use a pasta/arquivo novo.
>
> **Novidades da 3.0:** o modelo passou a ser **unidade → vários IPs**. As 93 unidades de Caieiras continuam cadastradas mesmo **sem IP**, e o perfil Admin pode incluir, editar e exportar os IPs de cada unidade. O ping nativo, o modo TV, o relatório e o add-in do Excel continuam funcionando.
>
> **Novidade da 3.1:** cada IP agora tem **protocolo de verificação** — **Automático**, **TCP**, **ICMP** ou **SMTP**. Use SMTP para monitorar servidores de e-mail (portas 25, 587 ou 465) sem enviar mensagem. O protocolo aparece no card, no admin e na exportação.
>
> **Novidade da 3.2:** as **abas do painel passaram a ser dinâmicas**. Além de **UBS, Escolas, Social e Sistemas**, o sistema já vem com a aba **Switchs Gerenciáveis**, e o administrador pode criar, renomear e excluir abas em **Admin → Abas**. O campo **porta** saiu da tela de cadastro: o sistema usa a porta padrão de cada protocolo e, para equipamentos especiais, basta digitar `IP:porta` (ex.: `203.0.113.10:9000`).
>
> **Novidade da 3.4:** **busca unificada** por nome, IP (com ou sem pontos), telefone, endereço, rótulo, protocolo e aba, com contador de resultados, destaque do trecho encontrado e atalhos **Ctrl+K** / **/**. Segurança reforçada (escritas autenticadas na rede, CORS restrito, CSP, lista explícita de arquivos, `/api/ping` só para alvos cadastrados, webhook sem SSRF) e pacote pronto para **Docker + CI + testes** (`npm test`).
>
> **Novidade da 3.5:** histórico de **7 e 30 dias** agora usa um **resumo por hora** no banco (`checks_hourly`), sem varrer milhões de linhas. O banco ganhou **migrações versionadas** (`schema_version`) e **chaves estrangeiras com exclusão em cascata**; o painel deixou de ter modo `file://`, o `esc()` foi unificado em `app/util.js` e a interpretação do ping virou uma função pura testável (`servidor/lib/ping-parse.js`).
>
> **Novidade da 3.6:** o **login do painel passou para o servidor**. As contas e senhas agora ficam na tabela `panel_users` do SQLite, a sessão é um cookie `HttpOnly` (`psid`) e a gestão de usuários exige uma sessão **admin real**. Usuários e hashes antigos do navegador são migrados automaticamente no primeiro login; as senhas antigas continuam valendo e são reforçadas com **scrypt**.
>
> **Novidade da 3.7:** **token dedicado do add-in** (`MONITOR_ADDIN_TOKEN`) para escrita em servidor central, **consulta de domínio por LDAP** (`MONITOR_LDAP_*`, funciona também fora do Windows), **logs em JSON** (`MONITOR_LOG_JSON=1`) para Docker/coleta externa e testes do parser LDIF. A verificação continua 100% no servidor: o painel não tenta mais sonda HTTP pelo navegador.
>
> **Novidade da 3.8:** botão **Relatório TXT** no topo. Ele mostra e baixa um relatório com **quantas vezes cada unidade caiu** (e cada IP), do início — ou dos últimos 24h/7/30 dias — até o momento em que o relatório é gerado. O TXT inclui totais, quedas em aberto, tempo fora do ar e a data/hora exata da geração.
>
> **Novidade da 3.9:** o relatório de quedas ganhou **período personalizado** (de/até, além de 3/6/12 meses), **tempo online** por unidade/IP e o **detalhe de cada queda** (início, fim e duração). O resumo horário passou a ser mantido por **400 dias** (~13 meses) para viabilizar relatórios longos, sem guardar as amostras cruas por mais de 30 dias.
>
> **Prefere dentro do Excel?** Veja [`office-addin/README.md`](office-addin/README.md) — há um **Add-in Office.js real** com botões na faixa do Excel para importar da planilha e exportar o status de volta.

---

## 📂 Estrutura

```
Projeto Padrão/
├── index.html               # Painel principal
├── admin.html               # Painel administrativo (banco de dados)
├── tv.html                  # Modo TV (painel de parede)
├── relatorio.html           # Relatório imprimível (PDF)
├── app/
│   ├── styles.css           # Visual (claro/escuro, responsivo)
│   ├── app.js               # Núcleo do painel: constantes, estado, API, render e eventos
│   ├── base-panel.js        # Base de Caieiras: aplicar, completar contatos e listar
│   ├── check.js             # Ping em lotes, progresso e varredura automática
│   ├── events.js            # Cliques, teclado, busca, modais e atalhos
│   ├── health.js            # Cartões de saúde, latência e estatísticas do topo
│   ├── outages.js           # Resumo diário e relatório de quedas (TXT)
│   ├── server-control.js    # Supervisor local: ligar, desligar e reiniciar
│   ├── spreadsheet.js       # Importação e exportação de planilhas (Excel/CSV)
│   ├── tooltip.js           # Tooltip com contatos e IPs ao passar o mouse
│   ├── ui.js                # Avisos, som, notificações e modais
│   ├── unit-editor.js       # Modal de unidade, edição de IPs e exclusões
│   ├── util.js              # Escape, fetch com prazo e classificação de IP público
│   ├── auth.js              # Login do painel (UI) e regras de acesso; valida no servidor
│   ├── auth.css             # Tela de login, menu do usuário e modo leitura
│   ├── users.js             # Gerenciador de usuários (somente Admin)
│   ├── users.css            # Visual do gerenciador de usuários
│   ├── base-caieiras.js     # Dados das 93 unidades (sem contatos na versão pública)
│   ├── admin.css            # Visual do painel administrativo
│   └── admin.js             # Lógica do painel administrativo
├── servidor/
│   ├── servidor.js          # Bootstrap: abre o banco, monta modelos/serviços e sobe o HTTP
│   ├── config.js            # Variáveis de ambiente, caminhos e limites
│   ├── db/
│   │   ├── schema.js        # Esquema base do SQLite
│   │   ├── migrations.js    # Migrações versionadas e migração do modelo antigo
│   │   └── index.js         # Abertura/recuperação, retenção e limpeza do histórico
│   ├── models/
│   │   ├── index.js         # Montagem dos modelos
│   │   ├── units.js         # Unidades, IPs, importação e base inicial
│   │   ├── users.js         # Usuários do painel e hashes de senha
│   │   ├── categories.js    # Abas do painel
│   │   ├── checks.js        # Amostras, incidentes e estado do coletor
│   │   ├── settings.js      # Configurações chave/valor
│   │   ├── audit.js         # Trilha de auditoria
│   │   └── install.js       # Primeiro uso e sementes
│   ├── services/
│   │   ├── reports/
│   │   │   ├── index.js     # Composição dos relatórios
│   │   │   ├── daily.js     # Resumo do dia e da semana
│   │   │   ├── outage.js    # Quedas por unidade/bloco + disponibilidade
│   │   │   ├── incidents.js # Incidentes recentes
│   │   │   └── history.js   # Histórico agregado por IP
│   │   ├── alerts.js        # Webhooks e resumo diário
│   │   ├── sampler.js       # Coletor periódico
│   │   └── domain.js        # Active Directory (LDAP ou net user)
│   ├── http/
│   │   ├── app.js           # Composição da API e do servidor HTTP
│   │   ├── router.js        # Roteador mínimo
│   │   ├── sessions.js      # Sessões do admin e do painel
│   │   ├── security.js      # CSRF, token do add-in e autorização de gravação
│   │   ├── rate-limit.js    # Limites por IP
│   │   ├── util.js          # JSON, cookies e leitura de corpo
│   │   ├── static.js        # Arquivos estáticos permitidos
│   │   └── routes/          # Rotas por domínio (status, units, reports, auth, admin…)
│   ├── lib/                 # Funções puras (ping, LDAP, net, tempo, validação, senha, probe)
│   ├── supervisor.js        # Controle em 8788 (ligar/desligar/reiniciar + log)
│   ├── seed-caieiras.js     # Grava a base de Caieiras no banco
│   ├── resetar-senha.js     # Gera senha temporária do admin (respeita MONITOR_DB)
│   ├── node.exe             # Runtime portátil (não precisa instalar Node)
│   ├── iniciar.bat          # Atalho para subir o servidor
│   └── banco.db             # Banco de dados (um único arquivo, com a base inicial)
├── scripts/check.js         # Valida a sintaxe de todos os JS do projeto
├── test/                    # Integração (servidor real) + testes unitários (unit-*)
├── .github/workflows/ci.yml # CI: testes + build/health da imagem
├── package.json             # Scripts start/test/check
├── Dockerfile               # Imagem Node 24 non-root com ICMP
├── docker-compose.yml       # Volume /data, rede restrita, healthcheck
├── .env.example             # Modelo de configuração do Compose
├── docker/                  # Atalhos, importar banco, migrar de PC, subir/parar no Windows
├── DEPLOY-DOCKER.md         # Passo a passo de deploy/backup/HTTPS
├── SEGURANCA.md             # Mapa das correções S1–S12 e variáveis de segurança
├── docs/adr/                # Decisões de arquitetura (sem dependências npm, login, LDAP…)
├── .editorconfig            # Formatação básica sem Prettier
├── vendor/
│   └── xlsx.full.min.js     # SheetJS 0.20.3 (leitura/escrita de Excel, offline)
├── office-addin/            # Add-in do Excel (HTTPS em Node + proxy /api)
│   ├── servir.js            # Servidor HTTPS local (porta 3000)
│   ├── iniciar-addin.bat    # Atalho para iniciar o add-in
│   ├── confiar-certificado.bat # Instala o certificado local no usuário
│   └── certs/               # Certificado local (CA:FALSE, só localhost)
├── iniciar-servidor.bat     # Atalho na raiz do projeto
└── README.md
```

---

## 🚀 Como usar

### 1. Abrir o painel
Dê duplo clique em **iniciar-servidor.bat** e abra **http://127.0.0.1:8787/**. O ping é feito pelo servidor (TCP + ICMP + SMTP), o histórico fica no SQLite e a coleta automática roda mesmo com o painel fechado.

> Abrir **index.html** por duplo clique (`file://`) não funciona mais de propósito: o painel avisa para usar o servidor. Todos os dados ficam em um único lugar — o banco do servidor.

### 1.1 Entrar (login e perfis)
Antes de abrir o painel aparece a tela de login. Digite o usuário, a senha e clique em **Entrar**:

| Perfil | Usuário padrão | Senha | O que pode fazer |
|---|---|---|---|
| **Admin** | `admin` | definida na instalação (troque no primeiro acesso) | Tudo: cadastrar unidades, incluir/editar/excluir IPs, importar, exportar, base de Caieiras, configurações e servidor |
| **Teste** | `teste` | definida na instalação (troque no primeiro acesso) | **Somente visualizar**: status, latência, uptime, contatos, histórico e relatórios |

> 🔐 **As senhas não são publicadas neste README.** Elas ficam apenas como hash no banco (`panel_users`). No primeiro acesso, troque as senhas em **Gerenciar usuários → ✎**. O `admin.html` tem senha própria, validada no servidor, e avisa quando ainda está na senha padrão.

- O perfil **Teste** entra em **modo visualização**: os botões **Adicionar unidade**, **Importar Excel**, **Exportar tudo**, **+ Unidade / ImportList / ExportList** das colunas, **✎ / ✕** dos cards, **base de Caieiras**, **Configurações** e **Servidor** desaparecem. Nenhuma alteração é gravada.
- No topo direito fica apenas um selo redondo com as iniciais (**AD** Admin ou **TX** Teste), sem exibir o nome do usuário. Clique nele para **👥 Gerenciar usuários** (Admin), **🔒 Bloquear tela**, **🔄 Trocar de usuário** ou **🚪 Sair**.
- **Manter conectado** guarda a sessão no navegador; sem marcar, a sessão dura só enquanto a aba estiver aberta.
- **Bloqueio rápido de tela:** pressione **Ctrl + Shift + L** (ou use **🔒 Bloquear tela** no menu da conta). O painel fica borrado ao fundo, o monitoramento continua rodando e, para voltar, basta digitar a senha do usuário logado. Funciona como uma trava de privacidade ao sair da mesa — **Sair da conta** fica disponível na própria tela de bloqueio.
- A sessão expira em **8 horas**. Por inatividade, o Admin sai em **30 minutos** e o Teste em **2 horas**.
- Após **5 tentativas erradas** o usuário fica bloqueado por **30 segundos** (o contador aparece na tela).
- As senhas do painel ficam no servidor, na tabela `panel_users`, como hash **scrypt** com salt. O navegador não guarda senha nem hash: ele só mantém o resultado da sessão para pintar a tela. Toda gravação passa pelo servidor: pela rede, é exigida uma sessão **admin do painel** (cookie `psid`) ou do `admin.html` (cookie `sid`); na própria máquina, a gravação continua liberada para o operador local (`MONITOR_TRUST_LOCAL`).
- Para trocar as senhas, use **Gerenciar usuários → ✎** (inclusive `admin` e `teste`). A lista é gravada no banco e vale para qualquer navegador que acesse o mesmo servidor.

### 1.2 Gerenciar usuários (somente Admin)
Com o perfil **Admin** conectado, clique no selo de iniciais no topo direito → **👥 Gerenciar usuários**.

- **Criar usuário:** informe o nome, o perfil (**Admin** ou **Somente leitura**) e a senha (o botão **🎲** gera uma senha forte). O nome de acesso é sugerido automaticamente (ex.: `maria.souza`) e não pode ser alterado depois.
- **Credenciais na tela:** ao criar, aparece um resumo com usuário, senha e perfil e o botão **📋 Copiar credenciais** — a senha não fica salva em texto, então entregue/anote antes de fechar.
- **Editar / bloquear / excluir:** use **✎** na lista. Bloquear impede o login na hora; excluir remove o acesso (com confirmação). Os usuários padrão `admin` e `teste` podem ser editados ou bloqueados, mas **não excluídos**. O sistema impede bloquear a si mesmo e ficar sem nenhum administrador ativo.
- **Vínculo com o domínio (Active Directory):** no formulário, a seção **Vínculo com o domínio** permite buscar a pessoa pelo nome/login, usar a conta deste computador ou digitar a conta manualmente (`PREFEITURA\joao.silva`, `joao.silva` ou o e-mail corporativo).
  - Com o servidor local ligado e o PC dentro do domínio, **Buscar no domínio** e **Validar** consultam o AD pelo comando nativo `net user` (somente leitura), sem PowerShell. Em Linux/Docker ou para não depender do Windows, configure `MONITOR_LDAP_URL` e `MONITOR_LDAP_BASE` para usar `ldapsearch`.
  - Sem domínio/servidor, o vínculo pode ser salvo manualmente — o botão **Validar** apenas avisa que não foi possível confirmar.
  - O vínculo serve como **login alternativo**: a pessoa pode entrar digitando `joao.silva`, `PREFEITURA\joao.silva` ou o e-mail. A senha continua sendo a **senha do painel** (o AD não autentica o painel).
  - A conta vinculada aparece no menu e na lista com o selo **🔗**.
- **Onde os usuários ficam:** no **banco de dados do servidor** (tabela `panel_users`). A lista vale para qualquer navegador/computador que use o mesmo servidor. Para backup ou transferência, use **⬇ Exportar usuários** e, no destino, **⬆ Importar usuários** (o arquivo contém os hashes das senhas, não as senhas em texto).
  - Na primeira vez após atualizar para a 3.6, os usuários que estavam no `localStorage` do navegador são migrados automaticamente quando o Admin entra. O login do `admin.html` (banco) continua separado do login do painel.
- **Proteções:** o gerenciador só abre para Admin (o perfil Teste não vê o item no menu), fecha ao bloquear a tela e não permite editar o próprio perfil para "somente leitura".

### 2. Base de Caieiras (já incluída)
- Na **primeira abertura** (sem dados salvos), o painel carrega automaticamente **93 unidades** com **nome, endereço e telefone**. As unidades ficam **sem IP**; o administrador cadastra os IPs depois em **Unidades e IPs**.
- O botão **🌐** no topo abre a base a qualquer momento. Você escolhe:
  - **Adicionar unidades que faltam** — mescla a base com a lista atual e completa telefone/endereço das unidades já existentes;
  - **Só completar contatos** — não adiciona unidades novas, apenas preenche contatos vazios.
- **Nada é sobrescrito:** nomes, observações e contatos já preenchidos são preservados. **Nenhum IP é importado junto com a base.**
- **Contatos reais:** telefones e endereços vieram do site da Prefeitura de Caieiras, Carta de Serviços 2026, CNES/DATASUS, Google Maps e páginas oficiais. **87 unidades** têm telefone e/ou endereço; as 6 restantes ficaram em branco em vez de inventar dados (Fisioterapia, Abrigo, Almoxarifado do Desenvolvimento Social, Oficina Municipal, Almoxarifado Assis Crema e Abrigo de Parques e Praças).
- **Tooltip do nome:** passe o mouse ou use **Tab** sobre o nome da unidade para ver telefone, endereço, a lista de IPs, observação e atalhos para **mapa** e **editar unidade**.
- **Só públicos:** o botão no topo mostra apenas unidades que tenham pelo menos um IP público. O selo **🌐** marca cada IP público; **🔒** marca os privados.
- A busca encontra por **nome, telefone, endereço, IP, rótulo, protocolo e aba**. O IP pode ser digitado **com ou sem pontos** (`203.0.113.10` ou `203011310`). A barra mostra quantas unidades e IPs foram encontrados, destaca o trecho e pode ser limpa com **Esc** ou com o botão **✕**.

### 3. Importar unidades e IPs
- Clique em **Importar Excel** (no topo) ou em **ImportList** de uma coluna específica.
- Escolha um arquivo `.xlsx`, `.xls`, `.csv` ou `.ods` (você também pode arrastar a planilha para a tela).
- O sistema detecta sozinho as colunas **IP**, **Nome/Unidade**, **Categoria**, **Porta** e **Observação**. Confira o mapeamento e a prévia, depois clique em **Importar IPs**.
- **Várias linhas da mesma unidade:** se duas linhas tiverem o mesmo nome e categoria, elas viram **uma unidade com vários IPs**. No **painel administrativo**, linhas sem IP também podem ser importadas e criam a unidade sem IP.
- **Prévia padronizada:** cada linha da prévia usa os mesmos campos do cadastro manual e é **editável** — ajuste **Unidade, Nome, IP, Porta e Observação** direto na lista antes de importar. Use o **✕** da linha para descartar um registro que veio errado.
- **Sem tabela “estranha”:** a lista de prévia tem cabeçalho fixo, colunas alinhadas e rolagem própria.
- **Detecção automática:** se a planilha só tiver o **nome da unidade e o IP na mesma linha/célula** (ex.: `UBS Centro 10.10.0.11`), o sistema liga sozinho a opção **Detectar IPs automaticamente** e já separa nome + IP. Você também pode marcar/desmarcar essa opção na mão.
- **Separar por unidade:** cada linha tem um seletor **Unidade** — troque manualmente se precisar. Use **Aplicar a todos** para definir a categoria de uma vez.
- **Acentos:** CSVs em UTF-8 são lidos corretamente (ç, ã, é…); arquivos em ANSI continuam funcionando pelo modo de compatibilidade.
- **ImportList de uma coluna** já abre a importação com aquela categoria pré-selecionada.
- **ExportList de uma coluna** gera uma planilha com os IPs da categoria e outra com os dados das unidades.

Use **Baixar modelo de planilha (.xlsx)** dentro do modal para gerar um arquivo no formato correto.

### 4. Formato da planilha
| Unidade | IP | Porta | Categoria | Observacao |
|---|---|---|---|---|
| UBS Centro | 10.10.0.11 | 80 | UBS | Roteador principal |
| EMEF Municipal | 10.10.1.20 | 80 | Escolas | Portaria |
| CRAS Centro | 10.10.2.10 | 80 | Social | Recepção |
| Servidor de Banco | 10.10.9.5 | 80 | Sistemas | TI |

Também funciona com o **nome e o IP juntos**, sem cabeçalho de coluna:

| Lista de IPs |
|---|
| UBS Centro 10.10.0.11 |
| EMEF Municipal — 10.10.1.20 |
| CRAS Centro, 10.10.2.10 |
| `10.10.9.5` (sem nome → usa o próprio IP como nome) |

> Nesse modo o painel varre todas as células da planilha procurando IPv4 (`10.0.0.1` ou `10.0.0.1:8080`) e usa o texto restante da linha como nome da unidade.

**Cabeçalhos reconhecidos:** `IP`, `Endereço`, `Host`, `Nome`, `Unidade`, `Descrição`, `Categoria`, `Grupo`, `Setor`, `Porta`, `Observação`.
**Valores de categoria aceitos:** `UBS`, `Posto de Saúde`, `Escola`, `EMEF`, `CRAS`, `CREAS`, `Social`, `Sistemas`, `Servidor`, `TI`, `Rede`, etc. (acentos e maiúsculas/minúsculas não importam).

### 5. Monitorar
- O monitoramento inicia **ativo**, verificando a cada **30 segundos** (configurável).
- **Verificar agora** (ou `F5`) força uma varredura imediata.
- Cada IP mostra: ponto de status, latência e horário da última checagem.
- Botões em cada IP: **▶** testar agora, **✎** editar a unidade e **✕** excluir só aquele IP.
- **ExportList** baixa um `.xlsx` com a aba da categoria e a aba **Unidades**; **Exportar tudo** no topo gera as abas **Unidades**, **Todos os IPs** e uma aba por categoria. A exportação inclui **Protocolo**, **Rótulo**, **Telefone**, **Endereco**, status, latência e última verificação.

### 6. Adicionar, editar e excluir unidades/IPs
- **Adicionar unidade:** use **+ Unidade** no rodapé de cada coluna (ou **Adicionar unidade** no topo). Preencha nome, categoria, telefone, endereço e observação. No modal, **+ Adicionar IP** inclui quantos IPs quiser; cada IP tem porta e rótulo opcionais.
- **Editar:** clique no **✎** do card. O modal permite alterar os contatos e incluir, editar ou remover IPs.
- **Excluir:** o **✕** do card exclui a unidade inteira; o **✕** de cada IP remove só aquele IP. As duas ações pedem confirmação.
- **IP repetido:** o sistema bloqueia o mesmo IP em outra unidade (o IP é único no banco).
- **Unidade sem IP:** é permitida e aparece no painel com o aviso “Sem IP cadastrado”.
- **Na revisão da importação:** remova linhas com **✕** e restaure todas com **↺ Restaurar removidas**.

### 7. Exportar tudo
Use **Exportar tudo** no topo ou o **ExportList** de cada coluna. A planilha traz a aba **Unidades** (nome, quantidade de IPs, contatos) e as abas de IPs com status, latência e última verificação. O painel administrativo também exporta em **Unidades e IPs → ⬇ Exportar .xlsx**.

### 7.1 Relatório de quedas em TXT
O botão **Relatório TXT** no topo abre o resumo de quedas e a disponibilidade por unidade, e permite baixar um `.txt`. Cada card de unidade também tem o botão **📄**, que abre o mesmo relatório já **filtrado para aquela unidade**, e cada bloco (aba) tem o botão **📄 Relatório do bloco**, que mostra apenas as unidades daquele bloco. O botão **Ver todas as unidades** volta ao relatório geral.

- **Período:** todo o histórico, últimas 24 horas, 7/30 dias, **3, 6 ou 12 meses** ou um **intervalo personalizado** com data **de** e **até** (o "até" inclui o dia inteiro). O histórico horário é mantido por até **13 meses** (`MONITOR_HOURLY_RETENTION_DAYS`, padrão 400 dias).
- **O que conta como queda:** cada incidente registrado (duas falhas seguidas). Uma unidade com vários IPs soma as quedas dos IPs.
- **Lista enxuta:** o relatório mostra **apenas as unidades que tiveram queda** (incluindo as que estão em aberto agora). As unidades que ficaram online no período aparecem só no rodapé, como “N unidade(s) sem quedas”, com o tempo online delas quando houver amostras.
- **De que dia a qual dia:** o modal mostra o intervalo analisado, e cada unidade pode ser expandida para ver **início → fim e a duração de cada queda**, por IP.
- **Tempo online:** percentual de verificações online no período, com tempo estimado online (ex.: `99,2% · 29d 3h de 30d`). O relatório recorta quedas que começaram antes do período, contando só o tempo dentro da janela.
- **Conteúdo do TXT:** período (de/até), totais, quedas em aberto, tempo fora do ar, tempo online e uma linha por unidade (com detalhe por IP e a lista de cada queda).
- **Abrir relatório de disponibilidade:** o mesmo modal tem o atalho para o `relatorio.html` com o histórico de 7 dias.

### 8. Interface pensada para listas grandes
- **As colunas têm altura estável e rolam por dentro** — cada card de unidade mostra seus IPs sem comprimir os demais.
- **Anel de disponibilidade** no canto de cada coluna: mostra o total de unidades e o percentual de IPs online (verde).
- **Pílulas de status** com online, offline e quantos IPs ainda aguardam a primeira verificação.
- **Densidade:** o botão **☰** no topo alterna entre o modo **confortável** (contatos e horário) e o **compacto** (mais IPs visíveis; a escolha fica salva).
- **Copiar IP:** clique no endereço (`10.10.0.11:80`) para copiar na hora.
- **Histórico no cartão:** com o banco conectado, cada IP mostra uma faixa das últimas 24h (verde online / vermelho offline / cinza sem dado) — passe o mouse para ver o uptime.
- **Ações sempre visíveis** em cada IP: **▶** testar, **✎** editar a unidade e **✕** excluir o IP.

---

## 🗄️ Banco de dados + Painel administrativo

O painel usa **um único modo**: o servidor local + banco SQLite.

| Como abrir | Onde os dados ficam |
|---|---|
| `iniciar-servidor.bat` e `http://127.0.0.1:8787/` | `servidor/banco.db` (SQLite) |

No topo aparece o selo **💾 Banco conectado**. Se o servidor estiver parado, o selo fica **📴 Servidor offline** e o painel não lê nem grava dados até religar pelo supervisor.

### Como subir o servidor
1. Dê duplo clique em **`iniciar-servidor.bat`** (na raiz do projeto).
2. O servidor abre o painel sozinho em `http://127.0.0.1:8787/` **quando o banco já está conectado** (não abre mais cedo).
3. **Primeiro acesso ao painel admin:** `http://127.0.0.1:8787/admin.html` — use a senha definida na instalação. Se ainda estiver na padrão, o painel abre **Configurações** e pede a troca. Esqueceu? Rode `servidor\resetar-senha.bat`.
4. A janela do servidor mostra o caminho do banco, quantas unidades foram encontradas e a página de controle em `http://127.0.0.1:8788/` (ligar/desligar/reiniciar e log).

> O runtime do Node já vem junto (`servidor/node.exe`), então **não precisa instalar XAMPP, PHP ou Node**. O banco é um arquivo SQLite único (`servidor/banco.db`), sem serviço para configurar.

Para regravar a base de Caieiras no banco (com o servidor desligado), rode:

```bat
servidor\node.exe servidor\seed-caieiras.js
```

O script cria um backup automático `banco.db.bak-AAAAMMDD-HHMMSS`, substitui as unidades pela base de **93 unidades sem IP** e preserva as demais configurações do banco. Depois, cadastre os IPs em **Unidades e IPs** no painel principal (Admin) ou no `admin.html`.

### Testes e verificação

```bash
node --test --test-concurrency=1 "test/**/*.test.js"   # suíte completa (servidor real + unitários)
node --test --test-concurrency=1 "test/unit-*.test.js" # só modelos/funções, com banco em memória
node scripts/check.js                                  # sintaxe de todos os JS do projeto
```

Os mesmos comandos estão em `npm test`, `npm run test:unit` e `npm run check`.

A suíte não usa dependências e cobre status/páginas, arquivos internos e path traversal, escrita sem sessão, CORS/CSRF, login/cookie, **login e usuários do painel no servidor**, **token do add-in**, **parsers LDIF/LDAP e `net user`**, **relatório de quedas por unidade**, limite de corpo, CRUD de unidades/IPs, importação, histórico/incidentes, resumo horário de 30 dias, rotas do admin e a interpretação do ping (Windows/Linux, 0%/50%/100% de perda).

Além da integração, os testes `unit-*` exercitam diretamente os modelos e funções puras: validação de IPs, datas/durações, hashes de senha, limites por IP, cookies/CORS, probe TCP, coletor, ciclo de incidentes, relatórios, importação e migrações — tudo com banco SQLite em memória e sem abrir porta de rede. Os módulos do painel (`outages.js`, `spreadsheet.js`, `base-panel.js`, `check.js`, `unit-editor.js` e `util.js`) também são testados no Node com dependências simuladas, sem navegador. A interface (`ui.js`) e o controle do servidor (`server-control.js`) são exercitados nos testes de integração e no navegador. A ordem dos scripts no `index.html` é verificada por teste de integração, porque as factories são montadas antes do `app.js`.

### Docker (servidor Linux/rede)

```bash
cp .env.example .env     # no Windows: Copy-Item .env.example .env
docker compose up -d --build
```

O guia completo (instalação, primeira subida, migração do banco atual, volume, backup, HTTPS, firewall, variáveis e problemas comuns) está em [`DEPLOY-DOCKER.md`](DEPLOY-DOCKER.md). O `docker-compose.yml` já sobe com `MONITOR_TRUST_LOCAL=0`, volume `/data`, healthcheck em `/api/health` e `NET_RAW` para ICMP.

No Windows, o jeito mais simples é o atalho **Monitor de Unidades** na Área de Trabalho (ou `docker\Iniciar Monitor de Unidades.bat`): ele abre o Docker Desktop se necessário, sobe o container, espera o healthcheck e abre o painel. Para parar sem perder dados, use o atalho **Parar Monitor de Unidades** (`docker\Parar Monitor de Unidades.bat`).

Para **migrar tudo para outro PC**, use `docker\Migrar para Outro PC.bat`: no PC antigo a opção **1** exporta o banco atual do volume para `servidor\banco.db`; depois de copiar a pasta, a opção **2** no PC novo instala WSL/Docker, constrói a imagem, importa o banco, sobe o painel e recria os atalhos. O passo a passo está em [`DEPLOY-DOCKER.md`](DEPLOY-DOCKER.md#31-migrar-para-outro-pc-script).

No Docker o supervisor local é desativado (`MONITOR_SUPERVISOR=0`): o botão de ligar/desligar do painel não aparece. Use `docker compose restart monitor` para reiniciar e `docker compose stop monitor` para parar.

### CI (GitHub Actions)

O workflow `.github/workflows/ci.yml` roda `npm run check`, `npm test` no Node 24 e compila a imagem Docker, esperando o healthcheck responder. Funciona em repositório **privado**.

### Levar o projeto para outro computador
O banco é **um único arquivo**: `servidor/banco.db`. A pasta pode ser copiada inteira (pendrive, rede, zip) — não há caminho absoluto nem instalação.

- **Copiou a pasta toda?** É só abrir `iniciar-servidor.bat` no destino. O painel lê as mesmas unidades, IPs, contatos, histórico e configurações do servidor.
- **Copiou só o `banco.db`?** Também funciona: no Windows o banco fica em modo **journal DELETE**, então **não existem `banco.db-wal`/`-shm`** com dados pendentes. No Docker (WAL), pare o contêiner antes de copiar o volume.
- **Não copiou o banco (ou ele veio vazio)?** O servidor cria `servidor/banco.db` e **carrega sozinho as 93 unidades de Caieiras** na primeira execução, sem IP. Se o administrador apagar tudo de propósito, a base **não** volta sozinha (a marca `base_seeded` fica gravada).
- **Banco corrompido ou travado?** O servidor preserva o arquivo antigo como `banco.db.corrompido-AAAAMMDD-HHMMSS`, cria um novo e recarrega a base. Se nem isso for possível, ele sobe com um banco temporário em memória e avisa no console — o painel continua abrindo.
- **Confira no painel admin:** **Visão geral** mostra o caminho do arquivo, o tamanho, o modo (`arquivo`, `recuperado` ou `memoria`) e se a base inicial foi carregada.
- **Porta ocupada:** se outra máquina/serviço estiver na 8787, o console avisa. Feche o outro processo ou use `set MONITOR_PORT=8899` antes de iniciar.
- **Usuários do painel:** ficam no banco do servidor e valem para qualquer navegador/PC. Para backup ou para levar a lista a outro servidor, use **Gerenciar usuários → Exportar/Importar**.
- **Ao copiar com o servidor ligado:** prefira fechar o servidor antes. Mesmo com ele aberto o arquivo é consistente, mas o backup mais seguro é pelo admin → **Configurações → Baixar backup**.
- **Não iniciou no destino?** Execute **`diagnostico.bat`** na pasta do projeto. Ele gera **`diagnostico.txt`** com a versão do Windows, o teste do `node.exe`, permissões da pasta, portas 8787/8788 e as últimas linhas do `servidor.log`.

### O que o painel administrativo faz
- **Visão geral:** total de unidades e IPs, distribuição por categoria, disponibilidade 24h, tamanho do banco, tempo no ar e último evento.
- **Unidades e IPs:** listar, buscar, criar, editar e excluir unidades; incluir vários IPs por unidade; exportar tudo em `.xlsx` (abas **IPs** e **Unidades**).
- **Abas:** criar, renomear, trocar o ícone e excluir as abas (categorias) exibidas no monitor. A aba **Switchs Gerenciáveis** vem pronta; abas com unidades só podem ser excluídas depois de mover ou excluir essas unidades.
- **Disponibilidade:** uptime por IP em **24h / 7 dias / 30 dias**, número de verificações, última amostra e gráfico do período (piores primeiro).
- **Importar:** envia uma planilha (`.xlsx`, `.csv`, `.ods`…) direto para o banco, com **Mesclar**, **Substituir os IPs das categorias** ou **Substituir tudo**. Linhas sem IP criam a unidade sem IP.
- **Configurações:** nome do sistema, porta padrão (usada quando o IP não informa porta), **permitir/bloquear gravação pelo painel**, troca de senha e **backup do banco**.
- **Auditoria:** histórico de logins, importações, exclusões, backup etc.
- **Zona de risco:** apagar todos os IPs (mantendo as unidades) ou apagar também as unidades, com confirmação digitada.

### Sobre a sincronização
- Ao abrir o painel com o servidor ligado, ele **lê as unidades e os IPs do banco**.
- Na primeira vez, se o banco estiver vazio e você já tiver unidades no navegador, elas são **migradas automaticamente** para o banco.
- Qualquer alteração no painel (cadastrar unidade, incluir/editar/excluir IP, importar) é gravada no banco na hora, por rotas específicas — não há mais sincronização da lista inteira.
- Evite editar a mesma unidade em duas janelas ao mesmo tempo: a última alteração salva prevalece.

### Histórico de disponibilidade
- Cada verificação feita pelo painel (automática a cada 30s ou manual no **▶**/**Verificar agora**) é enviada ao banco quando o servidor está ligado. Se a **coleta automática do servidor** estiver ativa, o painel só lê o resultado e não duplica amostras.
- Cada IP mostra uma **faixa das últimas 24h**: verde = online, vermelho = offline, cinza = sem verificação no período.
- O painel admin tem a aba **Disponibilidade**, com uptime % por IP em 24h/7d/30d e o gráfico do período.
- As amostras cruas são mantidas por **30 dias** (limpeza automática) e aparecem no *tooltip* da faixa (uptime + nº de verificações). O **resumo horário** usado pelo relatório de quedas fica por **400 dias** (~13 meses), configurável em `MONITOR_HOURLY_RETENTION_DAYS`.
- Sem o servidor ligado o painel **não lê nem grava** dados; use o supervisor para religar.

### Modo TV e relatório
- **Modo TV** (`tv.html`): painel de parede em tela cheia, fundo escuro, relógio grande e um cartão por IP com status, latência, uptime 24h e a faixa de histórico. Atualiza a cada **10s**; tecla **F** (ou o botão ⛶) entra em tela cheia.
- **Relatório** (`relatorio.html`): documento pronto para impressão/PDF com resumo (unidades, IPs, online agora, uptime 24h e 7 dias, quedas do dia/semana, tempo fora do ar), tabela de IPs e lista de incidentes dos últimos 7 dias. Botão **Imprimir / Salvar PDF** usa o layout A4.
- Os dois ficam linkados no topo do painel administrativo (**Modo TV** e **Relatório**).

> **Histórico por IP:** no modo **Mesclar**, o histórico acompanha o IP (mesmo id) quando a planilha atualiza a porta/rótulo. No modo **Substituir os IPs das categorias**, os IPs daquelas categorias são recriados e o histórico antigo deles é limpo.

### Coleta automática, incidentes e alertas
- **Coleta pelo servidor:** em **Configurações → Coleta automática**, o próprio servidor verifica os IPs (TCP na porta + `ping` como alternativa), mesmo com o painel fechado. Intervalo de **30 a 3600 segundos**.
  - Em **instalações novas** já vem **ligada**; bancos antigos mantêm a escolha do administrador. Ative quando este computador estiver na mesma rede dos IPs — fora da rede, tudo aparece offline.
  - Com a coleta ligada, o painel **não envia** amostras duplicadas — o servidor é a fonte da verdade.
- **Incidentes:** após **2 falhas seguidas**, o sistema abre um incidente com início e duração; quando o IP volta, fecha o incidente. A lista fica na aba **Disponibilidade** (com incidentes *em andamento*).
- **Alertas por webhook:** informe uma URL (Discord, Slack ou endpoint genérico) e ative os alertas para receber mensagem quando um IP **cair** e quando **voltar**. O botão **Testar webhook** envia uma mensagem de teste na hora.
  - O corpo enviado é JSON `{"content": "...", "text": "..."}` — funciona direto em webhooks do Discord e do Slack.
- **Escudo contra queda geral:** se **80% ou mais** dos IPs (com pelo menos 5 cadastrados) ficarem offline juntos, o sistema entende que é perda de conectividade local/VPN e **não abre 20 incidentes falsos**. As amostras continuam sendo registradas.
- **Resumo do expediente (17:00):**
  - No painel, o selo **📉 Hoje: N · Semana: M** mostra as quedas do dia e o acumulado da semana (clique para abrir o resumo).
  - A partir das **17h**, o painel abre sozinho o **Resumo do expediente** uma vez por dia: total de quedas, unidades afetadas, tempo fora do ar e o acumulado da semana.
  - Com webhook configurado, o servidor envia esse mesmo resumo no horário escolhido (**Configurações → Resumo diário**, padrão 17:00) — mesmo com o painel fechado. O botão **Enviar agora** dispara na hora.

### Segurança
> 📋 O mapa completo das correções (S1–S12) está em [`SEGURANCA.md`](SEGURANCA.md).
- Por padrão o servidor escuta **apenas em `127.0.0.1`**. No Docker/rede interna, use `MONITOR_HOST=0.0.0.0` atrás de proxy/firewall e `MONITOR_TRUST_LOCAL=0`.
- **Escritas protegidas:** `POST/PUT/DELETE` exigem, pela rede, uma sessão **admin** do painel (cookie `psid`) ou do `admin.html` (cookie `sid`). Na própria máquina, o operador local continua podendo gravar. Isso fecha o antigo furo de qualquer PC da rede apagar a base.
- **CSRF/CORS:** o CORS só responde à própria origem; origens externas são recusadas. Além do cookie, o servidor confere `Sec-Fetch-Site`/`Origin` nas escritas.
- **Atrás de proxy reverso:** defina `MONITOR_TRUST_PROXY=1` para que o limite de login e a detecção de origem usem `X-Forwarded-For`/`X-Forwarded-Proto` (sem essa variável, cabeçalhos encaminhados são ignorados).
- O painel administrativo usa **senha + sessão** (cookie `HttpOnly`, `SameSite=Strict`, `Secure` quando em HTTPS, expira em 8h) e bloqueia após várias tentativas erradas.
- **Cabeçalhos de segurança:** `Content-Security-Policy` e `X-Frame-Options: DENY` (bloqueia clickjacking), `Referrer-Policy` e `Permissions-Policy`.
- **Servidor só entrega o necessário:** HTMLs, `app/` e `vendor/` por lista explícita. Banco, runtime, logs, certificados e `.git` ficam inacessíveis também em `%2F`, maiúsculas/minúsculas e path traversal.
- **`/api/ping` pela rede só sonda IPs já cadastrados** e tem limite por minuto; o `/api/status` não expõe caminho do banco, hostname nem versões do sistema.
- **Webhook:** só aceita `http/https` público, sem usuário/senha na URL e bloqueando localhost/metadados (SSRF). Para a rede interna, defina `MONITOR_ALLOW_PRIVATE_WEBHOOKS=1`.
- **Senha do admin:** a padrão e a temporária do reset são marcadas para troca; o painel abre **Configurações** e avisa até serem substituídas. Enquanto isso, as **alterações administrativas** (abas, importação, limpeza, webhook) ficam bloqueadas — leitura e a troca de senha continuam liberadas.
- O admin pode **bloquear a gravação** pelo painel principal a qualquer momento (o painel continua só leitura).
- O `servidor/` (runtime e banco) **não é servido** por HTTP.
- **Add-in em servidor central:** defina `MONITOR_ADDIN_TOKEN` (segredo longo) no servidor e no proxy do add-in (`office-addin/servir.js` envia `Authorization: Bearer ...`). Sem o token, o add-in local continua funcionando pela confiança de loopback.
- **Domínio fora do Windows:** configure `MONITOR_LDAP_URL` e `MONITOR_LDAP_BASE` (opcionalmente `MONITOR_LDAP_BIND_DN`/`MONITOR_LDAP_BIND_PASSWORD`) para consultar o AD via `ldapsearch`. Sem isso, a busca usa `net user` e só funciona no Windows.
- **Logs estruturados:** `MONITOR_LOG_JSON=1` grava cada linha em JSON (`ts`, `level`, `msg`) para Docker/coleta externa.

### Backup e restauração
- **Backup:** painel admin → **Configurações → Baixar backup** gera um `.db` do estado atual.
- **Cópia manual:** com o servidor desligado, copiar `servidor/banco.db` já é um backup completo (não há `-wal`/`-shm` para levar junto).
- **Restaurar:** pare o servidor, substitua `servidor/banco.db` pelo arquivo baixado e suba de novo. Se houver um `banco.db-wal` antigo na pasta, apague-o antes de iniciar.

---

## 📡 Métodos de verificação

O servidor faz o trabalho pesado: cada IP tem um **protocolo** (Automático, TCP, ICMP ou SMTP). No modo Automático ele testa a porta TCP e, se não houver serviço, usa **ICMP nativo** (`ping.exe` do Windows) com 2 pacotes por alvo. As consultas rodam em paralelo (até 20 por lote) e geram latência e perda de pacotes.

| Protocolo | Como funciona | Indicado para |
|---|---|---|
| **Automático** *(padrão)* | TCP primeiro; se a porta não responder, ICMP | DVRs, rádios, computadores e serviços em geral |
| **TCP** | Só abre conexão na porta configurada | Equipamentos que bloqueiam ping, como DVRs Intelbras na porta 9000 |
| **ICMP** | Só ping real, sem testar porta | Roteadores, switches e hosts sem serviço |
| **SMTP** | Abre a conexão, lê o banner e envia `EHLO`; qualquer resposta SMTP válida confirma o serviço. Na porta 465 usa TLS | Servidores de e-mail (portas 25, 587 ou 465) |

### Como o ping funciona
- **Sem agente e sem PowerShell.** O servidor chama o `ping` nativo do sistema via `execFile`, com timeout configurável e limite de processos simultâneos.
- **Latência:** média das respostas ICMP, tempo do handshake TCP ou tempo até o banner SMTP.
- **Perda de pacotes:** calculada pelos 2 pacotes ICMP; no TCP e no SMTP, 0% quando o serviço responde.
- **Sem fallback local:** o painel depende do servidor. Se ele estiver desligado, as verificações e gravações param; abra o supervisor para religar.
- **Histórico:** cada verificação grava `online`, `ms`, `loss` e `via` no SQLite. O painel mostra 24h/7d/30d, uptime, latência e perda; 7/30 dias usam o resumo horário.

> Para monitorar sem deixar o painel aberto, use a **Coleta automática** no admin (`admin.html` → Configurações). Em instalações novas ela já vem ligada; o servidor verifica sozinho no intervalo definido.

---

## 💾 Dados e privacidade

- **Banco de dados:** as unidades, os IPs, os contatos e o histórico ficam em `servidor/banco.db` (SQLite). O servidor escuta **apenas em `127.0.0.1`** — nada sai para a internet.
- **Navegador:** guarda apenas preferências visuais (tema, densidade) e uma cópia da sessão para pintar a tela. Não há banco paralelo em `localStorage`; usuários e senhas ficam no SQLite.
- **Contatos da base:** são dados públicos de unidades municipais (telefone e endereço institucional), usados apenas para facilitar o contato e a localização no mapa. Ficam no próprio computador; nenhum dado é enviado a serviços externos (o link do mapa só abre quando você clica).
- O servidor e o motor de ping escutam apenas em `127.0.0.1` (localhost). O add-in HTTPS também fica em `127.0.0.1:3000`.
- Use **Zona de risco** (admin) para apagar os dados; não existe mais limpeza de “modo local”.
- **Esqueceu a senha do admin?** Rode `servidor\resetar-senha.bat`. Ele gera uma **senha temporária aleatória**, mostra no console e exige a troca no próximo login, sem apagar as unidades e os IPs.

---

## ⌨️ Atalhos

| Tecla | Ação |
|---|---|
| `F5` | Forçar varredura |
| `Ctrl + K` | Focar a busca |
| `Ctrl + Z` | Desfazer a última exclusão |
| `Esc` | Fechar janela aberta |

---

## 🛠️ Solução de problemas

- **"Servidor offline"**: o painel depende do `iniciar-servidor.bat` aberto. Sem ele, não há leitura, gravação nem ping nativo.
- **Todos os IPs aparecem offline**: o dispositivo pode não responder na porta padrão. Use o protocolo **TCP** com `IP:porta` no cadastro, **SMTP** para e-mail ou **ICMP** para equipamentos que respondem a ping. Tudo é verificado pelo servidor; mantenha-o ligado.
- **ICMP bloqueado**: alguns firewalls bloqueiam ping. Nesse caso use o modo Automático (TCP), confirme a porta do serviço ou escolha **SMTP** quando for servidor de e-mail.
- **Planilha com acentos estranhos**: prefira `.xlsx`; para `.csv`, salve como **CSV UTF-8**.
- **Nada carrega**: confirme que `vendor/xlsx.full.min.js` está na pasta `vendor/`.
- **Selo "📴 Servidor offline"**: o servidor do banco não está rodando — execute `iniciar-servidor.bat`. Passe o mouse no selo: quando conectado, ele mostra a quantidade de unidades e IPs.
- **"O banco não vinculou" no outro computador**: confirme que `servidor/banco.db` veio junto (ou deixe o servidor criar um novo — ele carrega as 93 unidades sozinho), que a janela do servidor está aberta e que o painel foi aberto por `http://127.0.0.1:8787/`. No admin, **Visão geral → Arquivo do banco** mostra exatamente qual arquivo está em uso.
- **Usuário criado não aparece**: confirme que está no mesmo servidor (as contas agora ficam no banco, não no navegador). Se o servidor foi trocado, use **Exportar/Importar** para levar a lista.
- **"Não aparece Gerenciar usuários"**: o item só existe no perfil **Admin**. Confira o selo do menu (deve estar **ADMIN**) ou entre novamente com `admin`.
- **"Não foi possível validar" a conta do domínio**: é esperado quando este PC não está no domínio ou o servidor local está desligado. O vínculo digitado manualmente continua valendo; para buscar/validar automaticamente, rode o servidor em um PC ingressado no domínio.
- **Servidor não inicia em outro computador**: o `node.exe` incluído é de **64 bits** e o Node 24 exige **Windows 10 ou 11**. Em Windows 7/8 (ou Windows de 32 bits) ele não executa. Rode **`diagnostico.bat`** e veja o `diagnostico.txt`: o item *node.exe* mostra se o problema é o sistema, o antivírus ou um arquivo faltando.
- **"Já existe um Monitor de Unidades rodando"**: há outra janela/instância aberta (o inicializador agora avisa em vez de dar erro de porta). Feche a janela antiga e abra `iniciar-servidor.bat` de novo. O controle fica em `http://127.0.0.1:8788/`.
- **Windows bloqueou o `node.exe`**: clique com o botão direito no arquivo → **Propriedades** → marque **Desbloquear** (acontece quando a pasta veio de um `.zip` baixado da internet).
- **Apareceu um `banco.db.corrompido-...`**: é a recuperação automática — o arquivo antigo foi preservado e um banco novo (com a base de Caieiras) foi criado. Se precisar dos dados antigos, guarde esse arquivo e tente abri-lo com uma ferramenta SQLite.
- **"A porta 8787 já está em uso"**: já existe um servidor aberto. Feche a outra janela do servidor ou inicie com outra porta: `set MONITOR_PORT=8899` antes de rodar.
- **Não abre o painel admin**: use `http://127.0.0.1:8787/admin.html` (não o caminho do arquivo).

---

Feito para monitorar UBS, escolas, unidades sociais e sistemas de forma simples, visual e sem dependências externas. 🚀
