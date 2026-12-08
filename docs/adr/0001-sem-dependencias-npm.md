# ADR 0001 — Sem dependências npm

- **Status:** aceito
- **Data:** 2026-12-08

## Contexto
O sistema é entregue em uma pasta portátil, usada em máquinas Windows sem acesso garantido à internet nem permissão para instalar pacotes. A avaliação técnica pediu previsibilidade de build e menos superfície de suprimentos.

## Decisão
Manter o projeto em **Node.js puro + `node:sqlite`**, sem `dependencies` ou `dev-dependencies`. Utilitários de terceiros que já vêm prontos para o navegador (SheetJS) ficam versionados em `vendor/`.

## Consequências
- Não há `npm install`; o pacote roda com o `node.exe` incluído.
- A checagem estática é feita com `node --check` (`npm run check`).
- Qualquer nova biblioteca precisa de justificativa e revisão de licença/segurança; preferir implementações pequenas e testáveis.
