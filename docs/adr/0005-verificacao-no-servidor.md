# ADR 0005 — Verificação sempre no servidor

- **Status:** aceito
- **Data:** 2026-12-08

## Contexto
O painel e o add-in tinham uma “sonda HTTP” no navegador como alternativa quando o servidor estava desligado. A CSP bloqueava as conexões, o navegador não consegue medir ICMP e o resultado podia marcar unidades como offline sem serviço HTTP.

## Decisão
Toda verificação (TCP, ICMP, SMTP) é feita pelo servidor. Sem servidor, o painel mostra os dados do banco e informa que a verificação está indisponível; os cards voltam para **desconhecido** em vez de falso offline. O add-in segue a mesma regra.

## Consequências
- Menos ruído no console e nenhum erro de CSP/mixed content.
- O servidor passa a ser dependência explícita para verificar; o supervisor ajuda a mantê-lo no ar.
- O histórico e os incidentes ficam consistentes, sem amostras geradas pelo navegador.
