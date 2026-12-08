# 📗 Add-in do Excel — Monitor de Unidades

Extensão **Office.js real**: cria a aba **Monitor de Unidades** na faixa do Excel com três botões e um painel de tarefas.

| Botão | O que faz |
|---|---|
| **Importar IPs** | Lê a planilha ativa (detecta colunas IP / Nome / Categoria / Porta ou varre nome+IP na mesma célula) e separa os IPs por unidade |
| **Verificar agora** | Usa o **ping nativo do servidor** (TCP + ICMP) e mostra online/offline com latência e perda |
| **Exportar status** | Cria/atualiza a aba **Monitoramento** (e uma aba por unidade) com status, latência e horário |

### 🔀 Importar/exportar por unidade

Cada unidade no painel (**UBS, Escolas, Social, Sistemas**) tem seus próprios botões:

- **⬆ Importar para esta unidade** — lê a planilha e coloca os IPs lidos naquela unidade. Por padrão **soma** aos existentes (sem apagar o que já estava lá); marque **Substituir a lista ao importar** para trocar.
- **⬇ Exportar esta unidade** — gera/atualiza só a aba `Monitoramento - <Unidade>`.

No botão global **Exportar status**, o add-in cria a aba `Monitoramento` completa **e** uma aba separada por unidade (`Monitoramento - UBS`, `Monitoramento - Escolas`, etc.).

### ✏️ Gerenciar IPs no painel

| Controle | O que faz |
|---|---|
| **＋ Adicionar IP manualmente** | Abre o formulário (nome, IP, porta e unidade) — funciona mesmo depois de importar |
| **✎** em cada IP | Edita nome, IP, porta ou troca de unidade |
| **✕** em cada IP | Exclui na hora com opção **Desfazer** no aviso |
| **▶** em cada IP | Testa somente aquele IP |
| **🔎 Filtrar** | Mostra só os IPs que batem com o nome ou endereço |
| **🗑** | Limpa a lista inteira (pede confirmação e permite desfazer) |

> A importação **não apaga** os IPs que você adicionou à mão: por padrão ela soma, ignora duplicados e mantém o restante da lista.

---

## ⚙️ Instalação no Windows (5 minutos)

O add-in usa o **Node.js portátil** que já vem em `servidor/node.exe`. Não é preciso instalar Node, nem executar PowerShell.

### 1. Ligue o servidor principal

Na pasta raiz do projeto, execute:

```bat
iniciar-servidor.bat
```

Deixe a janela aberta. O painel fica em `http://127.0.0.1:8787/`.

### 2. Confie no certificado local (uma vez)

Na pasta `office-addin`, execute **como usuário normal**:

```bat
confiar-certificado.bat
```

Ele instala `certs/localhost.cer` no repositório **Usuário → Autoridades de Certificação Raiz Confiáveis**. Não precisa de Administrador. O certificado vale **somente para `localhost`/`127.0.0.1`** e **não é uma CA** (`CA:FALSE`), portanto não pode ser usado para emitir certificados de outros sites. O script remove a versão antiga antes de instalar a nova.

### 3. Inicie o servidor HTTPS do add-in

Na mesma pasta, execute:

```bat
iniciar-addin.bat
```

Deve aparecer `https://localhost:3000/taskpane.html`. Abra no navegador: o cadeado deve aparecer sem aviso. O add-in encaminha `/api/*` para o servidor principal, então o ping é feito pelo servidor — sem agente e sem mixed content.

> **Servidor central:** se o servidor principal estiver em outra máquina, defina `MONITOR_HOST`/`MONITOR_PORT` no proxy do add-in e o mesmo `MONITOR_ADDIN_TOKEN` nos dois lados. O `servir.js` injeta `Authorization: Bearer ...` e o servidor libera a escrita sem depender de loopback.

### 4. Instale o manifesto no Excel (sideload)

1. Crie uma pasta, por exemplo `C:\Suplementos`.
2. Copie **`manifest.xml`** para essa pasta.
3. No Excel: **Arquivo → Opções → Central de Confiabilidade → Configurações da Central de Confiabilidade → Catálogos de Suplementos Confiáveis**.
4. Clique em **Adicionar**, informe `C:\Suplementos` e marque **Mostrar no menu**. OK, OK.
5. **Feche e reabra o Excel.**
6. **Inserir → Meus Suplementos → Pasta Compartilhada → Monitor de Unidades → Adicionar.**

A aba **Monitor de Unidades** aparecerá na faixa. ✅

> Para atualizar depois de editar os arquivos: recarregue a página do painel (`Ctrl+R` dentro do painel) ou reinicie o Excel.

---

## 📄 Formato esperado da planilha

A primeira linha deve ter cabeçalhos. O add-in reconhece, entre outros:

| Coluna | Exemplos de cabeçalho |
|---|---|
| IP | `IP`, `Endereço IP`, `Host`, `IP da unidade` |
| Nome | `Nome`, `Unidade`, `Descrição`, `Estabelecimento` |
| Categoria | `Categoria`, `Grupo`, `Setor`, `Tipo` |
| Porta | `Porta`, `Port` |
| Observação | `Obs`, `Observação`, `Nota` |

Se a planilha tiver **nome + IP na mesma célula** (ex.: `UBS Centro 10.10.0.11`), o add-in separa automaticamente.

---

## 🔧 Solução de problemas

| Problema | Solução |
|---|---|
| **Aviso de certificado** | Execute `confiar-certificado.bat` e reabra o navegador/Excel. Confira se `certs/localhost.cer` existe. |
| **“Servidor offline — a verificação depende dele”** | Ligue o `iniciar-servidor.bat` na pasta raiz. O add-in precisa dele em `127.0.0.1:8787`. |
| **Todos os IPs offline** | Confirme a porta configurada. O servidor testa TCP primeiro; se não houver serviço, usa ICMP (ping). Firewalls podem bloquear ICMP. |
| **Porta 3000 ocupada** | Feche o outro processo ou inicie com `set ADDIN_PORT=3001` antes de `iniciar-addin.bat` (ajuste o manifesto). |
| **Excel não mostra a aba** | Confira o caminho do catálogo confiável, feche e reabra o Excel e adicione o suplemento em **Meus Suplementos**. |

---

## 📁 Arquivos

| Arquivo | Função |
|---|---|
| `servir.js` | Servidor HTTPS + proxy `/api` para o servidor principal |
| `iniciar-addin.bat` | Atalho para iniciar o servidor do add-in |
| `confiar-certificado.bat` | Instala o certificado de desenvolvimento no usuário |
| `certs/localhost.crt` / `.key` | Certificado de desenvolvimento para `localhost` |
| `manifest.xml` | Manifesto do suplemento do Excel |
| `taskpane.html` / `.js` / `.css` | Interface do painel do add-in |
