# ADR 0007 — Módulos do painel e remoção de código morto

- **Status:** aceito
- **Data:** 2026-12-09

## Contexto
Depois da separação do servidor (ADR 0006), o maior arquivo restante era `app/app.js`, com quase 3 mil linhas. Ele misturava estado, renderização, modais, importação/exportação de planilhas, base de Caieiras e relatório de quedas. Havia ainda funções duplicadas ou nunca chamadas e uma configuração derivada sem uso.

## Decisão
Extrair blocos coesos do painel para scripts carregados antes de `app.js`, cada um exposto como uma factory:

- `app/outages.js` — resumo diário, relatório de quedas e TXT.
- `app/spreadsheet.js` — leitura de Excel/CSV, detecção automática, prévia e exportação.
- `app/base-panel.js` — base de Caieiras (aplicar, completar contatos e listar).

As factories recebem estado, DOM, API e modais por injeção. As abas são lidas por getter (`getCategories`/`getLabel`) para acompanhar abas criadas no admin sem recarregar a página. O restante de `app.js` usa os retornos desestruturados, então os nomes e o comportamento existentes não mudam.

No servidor, `services/reports.js` foi dividido em `services/reports/` (`daily`, `outage`, `incidents`, `history` e `index`).

Também foram removidos:
- a função `fmtDate` duplicada em `app.js` (a segunda declaração já prevalecia por hoisting);
- `isValidIpv4`, `USERNAME_RE` e `fmtTime` sem chamadas;
- `LDAP_ENABLED`, calculado e exportado sem consumidores.

## Consequências
- O painel ficou menor e cada bloco pode ser testado no Node com dependências simuladas (`test/unit-web-modules.test.js`), sem navegador.
- Importar, exportar e abrir a base continuam com o mesmo contrato visual e de API.
- A ordem dos `<script>` no `index.html` passa a fazer parte da composição: os módulos precisam vir antes de `app.js`.
- Novos blocos do painel devem seguir o mesmo padrão de factory e ficar fora do `app.js`.
