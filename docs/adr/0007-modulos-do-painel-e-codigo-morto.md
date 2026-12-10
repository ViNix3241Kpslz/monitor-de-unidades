# ADR 0007 — Módulos do painel e remoção de código morto

> **Nota (ADR 0008):** os módulos citados abaixo foram consolidados em `ui.js`, `units.js`, `monitor.js` e `base-caieiras.js`; as factories e os contratos permanecem. Os nomes de arquivo citados são históricos.

- **Status:** aceito
- **Data:** 2026-12-09

## Contexto
Depois da separação do servidor (ADR 0006), o maior arquivo restante era `app/app.js`, com quase 3 mil linhas. Ele misturava estado, renderização, modais, importação/exportação de planilhas, base de Caieiras e relatório de quedas. Havia ainda funções duplicadas ou nunca chamadas e uma configuração derivada sem uso.

## Decisão
Extrair blocos coesos do painel para scripts carregados antes de `app.js`, cada um exposto como uma factory:

- `app/outages.js` — resumo diário, relatório de quedas e TXT.
- `app/spreadsheet.js` — leitura de Excel/CSV, detecção automática, prévia e exportação.
- `app/base-panel.js` — base de Caieiras (aplicar, completar contatos e listar).
- `app/check.js` — ping pelo servidor em lotes, aplicação de resultados e varredura automática.
- `app/events.js` — cliques, teclado, arrastar-e-soltar, busca, modais e atalhos.
- `app/health.js` — cartões de saúde, gráfico de latência e estatísticas do topo.
- `app/unit-editor.js` — modal de unidade, lista de IPs e exclusões.
- `app/tooltip.js` — tooltip de contatos e IPs ao passar o mouse/focar.
- `app/ui.js` — avisos, som, notificações do navegador e modais.
- `app/server-control.js` — supervisor local (ligar, desligar e reiniciar).
- `app/util.js` — `esc`, `fetchWithTimeout` e `isPublicIp` compartilhados.

As factories recebem estado, DOM, API e modais por injeção. As abas são lidas por getter (`getCategories`/`getLabel`) para acompanhar abas criadas no admin sem recarregar a página. O restante de `app.js` usa os retornos desestruturados, então os nomes e o comportamento existentes não mudam.

No servidor, `services/reports.js` foi dividido em `services/reports/` (`daily`, `outage`, `incidents`, `history` e `index`).

Também foram removidos:
- a função `fmtDate` duplicada em `app.js` (a segunda declaração já prevalecia por hoisting);
- `isValidIpv4`, `USERNAME_RE` e `fmtTime` sem chamadas;
- `LDAP_ENABLED`, calculado e exportado sem consumidores;
- regras CSS sem nenhum uso literal (`drag-over`, `dragging`, `ip-name`, `ip-tag`, `field-row-contact` e `user-meta`), mantendo apenas as classes montadas dinamicamente (`cat-*` e `flash-*`).

## Consequências
- O painel ficou menor e cada bloco pode ser testado no Node com dependências simuladas (`test/unit-web-modules.test.js`), sem navegador.
- Importar, exportar, abrir a base, verificar IPs e editar unidades continuam com o mesmo contrato visual e de API.
- `isPublicIp` passou a excluir também a faixa de documentação `192.0.2.0/24` (TEST-NET-1), que antes aparecia como pública.
- A ordem dos `<script>` no `index.html` passa a fazer parte da composição: os módulos precisam vir antes de `app.js`.
- Novos blocos do painel devem seguir o mesmo padrão de factory e ficar fora do `app.js`.
