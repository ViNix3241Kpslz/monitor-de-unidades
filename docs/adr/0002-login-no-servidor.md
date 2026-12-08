# ADR 0002 — Login e usuários do painel no servidor

- **Status:** aceito
- **Data:** 2026-12-08

## Contexto
A versão 3.5 guardava contas e hashes no `localStorage`, então qualquer pessoa com acesso ao navegador podia adulterar o controle de acesso. A avaliação técnica classificou o item como falha (S2).

## Decisão
Persistir os usuários na tabela `panel_users` do SQLite, autenticar por `POST /api/auth/login` e manter a sessão em cookie **`HttpOnly` + `SameSite=Strict` (`psid`)**. Senhas novas usam **scrypt**; hashes legados `sha256$...` continuam válidos e são regravados no primeiro login. A gestão de usuários exige sessão **admin real**, inclusive em loopback.

## Consequências
- Reiniciar o servidor encerra as sessões (o gate reaparece), o que é aceitável e mais seguro.
- O login do `admin.html` (banco) permanece separado, com o cookie `sid`.
- Usuários antigos do navegador são migrados uma vez por `migrateLocalUsers()`.
