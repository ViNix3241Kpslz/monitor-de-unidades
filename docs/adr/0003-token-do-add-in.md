# ADR 0003 — Token dedicado do add-in

- **Status:** aceito
- **Data:** 2026-12-08

## Contexto
O add-in do Excel funciona na mesma máquina do servidor e se apoia na confiança de loopback (`MONITOR_TRUST_LOCAL`). Em servidor central, essa confiança não existe e o proxy do add-in não tem uma sessão de navegador.

## Decisão
Aceitar `Authorization: Bearer <token>` nas escritas quando `MONITOR_ADDIN_TOKEN` estiver definido, com comparação em tempo constante (`crypto.timingSafeEqual`). O `office-addin/servir.js` injeta o token no proxy. O token **não** substitui a sessão das rotas `/api/admin/*` (gestão do banco).

## Consequências
- O add-in funciona em servidor central sem abrir a gestão administrativa.
- O segredo deve ser longo, exclusivo do add-in e rotacionável.
- Sem a variável, o comportamento local permanece inalterado.
