# ADR 0008 — Consolidação dos módulos em poucos arquivos

- **Status:** aceito
- **Data:** 2026-12-10

## Contexto
As camadas dos ADRs 0006 e 0007 melhoraram a separação de responsabilidades, mas multiplicaram arquivos pequenos: 47 arquivos JS no servidor e 18 no painel. Para um projeto distribuído como pasta portátil (e copiado inteiro para a imagem Docker), o custo de navegar e manter dezenas de arquivos passou a superar o benefício da divisão fina. O teto de 500 linhas por arquivo foi descartado: com 9 arquivos no servidor e 8 no painel, ele seria impossível sem cortar funcionalidade.

## Decisão
Manter as mesmas camadas lógicas e contratos, mas consolidar cada camada em um arquivo:

- `servidor/lib.js` — configuração, tempo, validação, senhas, parsing de rede/LDAP e probe.
- `servidor/db.js` — esquema, migrações, abertura/recuperação e manutenção do SQLite.
- `servidor/models.js` — configurações, auditoria, abas, verificações, unidades, usuários e instalação.
- `servidor/services.js` — alertas/webhook, domínio (LDAP/net user), coletor e relatórios.
- `servidor/http.js` — utilidades HTTP, limites, roteador, estáticos, segurança, sessões e composição.
- `servidor/routes.js` — rotas da API na mesma ordem de registro.
- `servidor/servidor.js` — bootstrap e composição.
- `servidor/supervisor.js` — processo separado de controle.
- `servidor/manutencao.js` — reset da senha do admin e seed da base de Caieiras.

No painel, os 18 scripts viraram 8: `ui.js` (util + interface + tooltip), `base-caieiras.js`, `units.js` (planilhas + base + editor), `monitor.js` (quedas + supervisor + saúde + verificação + eventos + relatório + TV), `auth.js`, `users.js`, `app.js` e `admin.js`. As factories e a ordem de carregamento foram preservadas; `report.js` e `tv.js` só inicializam quando os elementos da própria página existem.

## Consequências
- O servidor passa de 47 para 9 arquivos JS e o painel de 18 para 8, sem mudar rotas, seletores, IDs, textos ou comportamento.
- Os testes continuam cobrindo as mesmas regras; imports foram apontados para os arquivos consolidados.
- Arquivos maiores exigem navegação por cabeçalhos de seção, mas reduzem o custo de distribuição e o número de imports.
- A separação lógica permanece: novas regras devem entrar na seção correspondente do arquivo da camada, e não no bootstrap.
- O caminho de execução (`node servidor/servidor.js`), o Docker e a pasta `servidor/` copiada inteira não mudam.
