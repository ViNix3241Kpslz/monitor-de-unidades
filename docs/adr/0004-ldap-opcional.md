# ADR 0004 — LDAP opcional para o domínio

- **Status:** aceito
- **Data:** 2026-12-08

## Contexto
A validação de contas usava `net user`, disponível apenas no Windows e dependente da conta que executa o servidor. Em Linux/Docker isso impedia a busca no AD.

## Decisão
Quando `MONITOR_LDAP_URL` e `MONITOR_LDAP_BASE` existem, consultar o diretório com `ldapsearch` (somente leitura, bind opcional) e interpretar o LDIF em `servidor/lib/ldap-parse.js`. Se o utilitário não estiver instalado, cair automaticamente no `net user`. A imagem Docker inclui `ldap-utils`.

## Consequências
- A mesma API (`/api/domain/check`, `/api/domain/search`) funciona em Windows, Linux e Docker.
- O filtro é escapado conforme RFC 4515; a conta de bind deve ser somente leitura.
- Sem LDAP configurado, o comportamento antigo é preservado.
