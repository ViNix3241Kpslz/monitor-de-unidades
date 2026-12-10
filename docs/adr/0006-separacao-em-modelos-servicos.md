# ADR 0006 — Separação em modelos, serviços e rotas

> **Nota (ADR 0008):** as camadas descritas aqui continuam valendo, mas cada uma foi consolidada em um único arquivo (`db.js`, `models.js`, `services.js`, `http.js`, `routes.js`). Os caminhos de pasta citados abaixo são históricos.

- **Status:** aceito
- **Data:** 2026-12-09

## Contexto
O servidor cresceu em um único `servidor/servidor.js` com mais de 3 mil linhas, misturando acesso ao banco, regras de negócio, HTTP e tarefas periódicas. A suíte era quase toda de integração (subia o processo real), o que tornava lento testar uma regra isolada e difícil localizar responsabilidades.

## Decisão
Separar o servidor em camadas, mantendo Node puro e sem dependências:

- `db/` — esquema, migrações versionadas e manutenção do arquivo SQLite.
- `models/` — regras persistidas (unidades/IPs, usuários, abas, configurações, auditoria e verificações). Cada modelo é criado por uma factory que recebe `db` e dependências, permitindo testar com `:memory:`.
- `services/` — regras que orquestram modelos ou rede (relatórios, alertas, coletor e domínio).
- `http/` — sessões, segurança, roteador, arquivos estáticos e rotas por domínio.
- `servidor.js` — apenas o bootstrap: abre o banco, monta o grafo de dependências e sobe o servidor.

Os testes foram divididos entre integração (HTTP real) e `unit-*` (modelos e funções puras, em memória).

## Consequências
- Regras de negócio passam a ser testáveis sem abrir porta nem criar arquivo temporário.
- `npm run check` valida todos os JS via `scripts/check.js`, inclusive os novos módulos.
- O caminho de execução (`node servidor/servidor.js`) e a imagem Docker não mudam, pois a pasta `servidor/` continua sendo copiada inteira.
- Novas rotas devem entrar em `http/routes/` e novas regras persistidas em `models/`, evitando voltar a concentrar lógica no bootstrap.
