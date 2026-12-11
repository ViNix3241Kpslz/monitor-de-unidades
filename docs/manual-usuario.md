# Manual do usuário — Monitor de Unidades

Este manual descreve o uso diário do painel. Para instalação e operação, veja
[`operacao.md`](operacao.md) e [`../DEPLOY-DOCKER.md`](../DEPLOY-DOCKER.md).

## 1. Entrar no painel

Abra `http://127.0.0.1:8787/` (ou o endereço do servidor na rede). A tela de
login pede **usuário** e **senha**.

| Perfil | O que pode fazer |
|---|---|
| **Admin** | Tudo: cadastrar unidades, IPs, importar, exportar, configurações, usuários e servidor |
| **Somente leitura** | Ver status, latência, uptime, contatos, histórico e relatórios |

- A senha inicial é definida na instalação e deve ser trocada no primeiro
  acesso, em **Gerenciar usuários → ✎** (Admin).
- Senhas novas precisam de **10 a 128 caracteres**, não podem ser comuns
  (`admin123`, `1234567890` etc.) nem conter o nome de usuário.
- **Manter conectado** guarda a sessão no navegador; sem marcar, ela dura
  enquanto o navegador estiver aberto.
- A sessão expira em **8 horas**. No navegador, após 30 minutos sem interação o
  Admin sai automaticamente, e o perfil de leitura após 2 horas.
- **Ctrl + Shift + L** bloqueia a tela sem encerrar o monitoramento.
- Tentativas erradas são limitadas por IP e por conta, com espera progressiva.

## 2. Gerenciar usuários (somente Admin)

No selo de iniciais → **👥 Gerenciar usuários**:

- **Criar:** nome, perfil e senha (o botão 🎲 gera uma senha forte).
- **Editar:** nome, perfil, vínculo com o domínio e senha.
- **Bloquear/excluir:** bloqueio encerra a sessão na hora; os usuários padrão
  não podem ser excluídos.
- **Vínculo com o Active Directory:** busca/validação por `net user` (Windows)
  ou LDAP (`MONITOR_LDAP_*`). A senha do painel continua sendo a senha usada
  para entrar; o vínculo serve como login alternativo.
- **Exportar/importar:** o arquivo contém hashes, nunca senhas em texto.

## 3. Base de Caieiras

Na primeira abertura, 93 unidades são carregadas com **nome e categoria**. A
versão pública não inclui endereço/telefone; o Admin pode preencher ou importar
uma planilha. O botão **🌐** permite mesclar a base ou completar contatos sem
sobrescrever o que já existe. Nenhum IP é importado junto com a base.

## 4. Importar unidades e IPs

1. **Importar Excel** → escolha `.xlsx`, `.xls`, `.csv` ou `.ods`.
2. Confira a prévia e o mapeamento automático de colunas.
3. Escolha o modo:
   - **Mesclar:** adiciona/atualiza sem apagar o que existe.
   - **Substituir IPs das categorias:** troca os IPs das abas selecionadas.
   - **Substituir tudo:** apaga o cadastro atual antes de importar.

O sistema detecta “nome + IP na mesma célula”, valida IPv4/hostname/porta e
recusa o mesmo IP em duas unidades. O modelo de planilha está no próprio painel.

## 5. Monitorar

- A coleta é feita **pelo servidor** no intervalo configurado (padrão 120 s),
  independentemente de haver aba aberta.
- **Verificar agora** dispara uma coleta sob demanda; cada IP também pode ser
  verificado individualmente.
- Protocolos: **Automático** (TCP e, se falhar, ICMP), **TCP**, **ICMP** e
  **SMTP** (confirma o serviço sem enviar mensagem).
- O anel de disponibilidade mostra o uptime; o tooltip da unidade mostra
  contatos, IPs, mapa e atalho de edição.
- IPs públicos e privados são identificados; o filtro **Só públicos** mostra
  apenas unidades com IP público.

## 6. Histórico, incidentes e relatórios

- Histórico bruto de **30 dias**; resumo horário mantido por **400 dias**.
- Um incidente abre após **2 falhas seguidas** e fecha quando o IP volta.
- Quedas generalizadas (≥80% offline) são tratadas como problema da rede local
  e não geram dezenas de incidentes falsos.
- **Relatório TXT:** quedas por unidade/IP, tempo online, início/fim/duração de
  cada queda, em períodos de 24h a 12 meses ou intervalo personalizado.
- **Relatório imprimível/PDF:** resumo, tabela de IPs e incidentes de 7 dias.
- **Resumo diário:** enviado pelo webhook no horário configurado (padrão 17h).

## 7. Painel administrativo (`admin.html`)

Senha própria do administrador (a mesma conta admin do painel na 3.10), sessão
de 8 horas e bloqueio após tentativas erradas. Funções:

- Visão geral, disponibilidade de 24h/7/30 dias e auditoria.
- Unidades e IPs, importação e abas/categorias.
- Configurações: nome do app, porta padrão, webhook, resumo diário, modo
  somente leitura e senha do admin.
- **Backup:** baixa um `.db` consistente do estado atual.
- **Limpeza:** remove IPs ou todo o cadastro, com confirmação digitada.

## 8. Atalhos

| Atalho | Ação |
|---|---|
| `Ctrl + K` ou `/` | Focar a busca |
| `Esc` | Limpar a busca / fechar modal |
| `Ctrl + Shift + L` | Bloquear a tela |
| `Tab` sobre o nome | Abrir o tooltip da unidade |

## 9. Problemas comuns

- **“Sem servidor” / dados não carregam:** confira se o servidor está ligado
  (`/api/health`) e se você está logado.
- **Login bloqueado:** aguarde o tempo indicado; o bloqueio é por IP e por conta.
- **Planilha não importa:** confira o formato e o mapeamento na prévia.
- **Alertas não chegam:** teste o webhook no admin; por padrão só URLs públicas
  são aceitas (`MONITOR_ALLOW_PRIVATE_WEBHOOKS=1` libera a rede interna).
