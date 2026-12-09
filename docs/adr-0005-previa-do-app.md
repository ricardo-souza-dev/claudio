# ADR 0005: Processos do projeto e prévia do app

Status: aceito e implementado (2026-12-09). Testado só contra o servidor simulado e em Linux (Electron real com `xvfb`). Nenhum modelo real usou as ferramentas novas.

## Contexto

Para conferir se uma mudança de interface funciona, o dev sai do Claudio: abre um terminal para `npm run dev`, procura a porta na saída, abre o navegador e as ferramentas de desenvolvedor. O agente tem menos ainda: pode rodar um comando, mas `run_command` espera o comando terminar (um servidor nunca termina), e o único jeito de ver uma página era pelos atalhos MCP do Chrome, que não foram validados.

O ADR 0004 já considerava um `WebContentsView` dentro da janela para protótipos. Esta decisão usa a mesma peça para o app do próprio projeto.

## Decisão

### Processos (`src/main/processes.ts`, `ProcessService`)

- Um processo é um comando que fica rodando, iniciado pela pessoa (painel) ou pelo agente (`start_process`), sempre na pasta do projeto. Roda num shell (`bash -c`; `powershell.exe -Command` no Windows), em grupo próprio, para que parar mate a árvore inteira (`killTree`, o mesmo de `run_command`).
- O ambiente é o dos terminais (`terminalEnvironment`, agora em `src/main/environment.ts`): sem `*_API_KEY`, `*_AUTH_TOKEN`, `*_SECRET`, `ELECTRON_*` e `CLAUDIO_*`. Ganha `BROWSER=none`, para que um servidor não abra o navegador da pessoa.
- **A porta vem da saída** (`detectLocalUrl`, em `src/shared/processes.ts`): o primeiro endereço local que o processo escrever (`localhost`, `127.x`, `0.0.0.0`, `[::1]`, `*.localhost`), ou "listening on port N". `0.0.0.0` vira `localhost`. Nada de varrer portas abertas.
- Saída guardada em memória (200 mil caracteres por processo), enviada à tela a cada 100 ms. Nada é gravado em disco.
- Limites: 16 rodando no total, 6 por projeto, 10 terminados guardados por projeto. O mesmo comando não roda duas vezes no mesmo projeto.
- Processos não são da conversa: continuam rodando quando a pessoa troca de conversa ou de projeto, e todos param quando o app fecha.
- Sugestões (`suggestProcesses`, `project.ts`) só leem manifestos, como `suggestChecks`: scripts `dev`, `start`, `serve`, `preview`, `storybook` e `watch` do `package.json` (com o gerenciador de pacotes certo), Django, Rails, Laravel e, para um `index.html` solto, `python -m http.server`.

### Prévia (`src/main/app-preview.ts`, `PreviewService`)

- Um `WebContentsView` por projeto, posto sobre a área da prévia no painel. A interface informa o retângulo (`preview.place`) sempre que o layout muda, e envia `null` quando a prévia some ou um diálogo modal abre, porque uma camada nativa ficaria por cima dele.
- **Isolamento:** sessão própria (`persist:claudio-preview`), sem preload, `sandbox`, `contextIsolation`, sem Node. Todas as permissões negadas (câmera, notificações, dispositivos). Janelas novas, downloads e `<webview>` são bloqueados, e os dois primeiros viram aviso no console da prévia. Só navega para `http` e `https`.
- **Larguras:** Ajustar (preenche o painel), 390, 768 e 1280 px. Uma largura maior que o painel é desenhada menor com zoom, para que a página veja exatamente a largura pedida (`window.innerWidth`).
- **Console da prévia:** mensagens do console, respostas HTTP de 400 para cima e falhas de rede (`webRequest`, filtrado pela `webContentsId`), falhas de carregamento e o processo da página caindo. Até 500 registros. O que veio antes da última navegação pertence à página anterior: a gaveta e o contador mostram só a página atual, como o console de um navegador, e o agente pode pedir tudo.
- A barra de endereço aceita `:3000`, `localhost:5173/login` ou um endereço completo. Endereços locais ganham `http://`, os outros `https://`. "Abrir no navegador" só abre o endereço `http(s)` atual.

### Ferramentas do agente (`src/main/tools/app-tools.ts`)

| Ferramenta | Risco | O que faz |
|---|---|---|
| `start_process` | exec (pergunta) | Inicia um comando e espera até `wait_seconds` (padrão 20) pelo endereço |
| `read_process` | read | Lista os processos do projeto, ou a saída de um |
| `stop_process` | exec (pergunta) | Para um processo |
| `open_preview` | read para endereço local, external para os outros | Abre (ou recarrega) a página, mostra o painel e devolve título e erros |
| `read_preview_logs` | read | Erros e avisos de console, rede e carregamento da página atual (`all` inclui mensagens informativas e páginas anteriores) |
| `screenshot_preview` | read | Captura da página como imagem, numa das larguras |

- `read_process`, `read_preview_logs` e `screenshot_preview` entram em `READ_ONLY_TOOLS`, então funcionam nos modos Plano e Somente leitura. `open_preview` não, porque navegar executa a página.
- **Endereços locais abrem sem perguntar.** A navegação é um GET numa sessão sem os cookies da pessoa, o mesmo que a própria página da prévia já pode fazer. Outros endereços pedem aprovação, porque levam dados do pedido para fora.
- A captura funciona com o painel fechado: a vista é desenhada fora da tela em 1280×800 e capturada com `stayHidden`. O lado maior da imagem fica em até 1568 px.

### Imagens em resultados de ferramenta

- `ToolResult.images` (bytes) vira `ToolResultPart.images` (referências), guardadas em `attachments/<sha256>` como os anexos. O histórico continua só de acréscimo e o reenvio é idêntico.
- Cada protocolo recebe a imagem do seu jeito: Anthropic em `tool_result.content`, OpenAI Responses em `function_call_output.output` (`input_image`), Gemini em `functionResponse.parts` (`inlineData`). No Chat Completions, que não aceita imagem em mensagem `tool`, uma mensagem `user` logo depois leva as imagens (`[Imagens devolvidas por …]`). Sem ferramentas (`flattenHistory`), elas viram anexos.
- Um modelo que não lê imagens recebe uma nota em texto no lugar, como nos anexos.
- A pessoa vê a mesma imagem no detalhe da chamada.

## Alternativas consideradas

- **Janela separada para a prévia:** mais simples de posicionar, mas a pessoa perde a prévia de vista atrás da janela principal, e o agente precisaria trazê-la para frente.
- **iframe na página do Claudio:** a página do projeto rodaria junto de `window.uni` e das conversas, e a CSP do Claudio teria que liberar o endereço dela.
- **Atalhos MCP do Chrome:** continuam disponíveis, mas dependem de um Chrome configurado e de pacotes externos, e não foram validados. A prévia embutida não precisa de nada instalado.
- **Ferramentas de console e rede via protocolo de depuração (`webContents.debugger`):** dariam corpo de resposta e pilha de chamadas, mas anexar o depurador muda o comportamento da página e mostra uma barra de aviso. Os eventos do `WebContents` e do `webRequest` bastam para "deu erro, onde".
- **Detectar a porta varrendo portas abertas:** não diz qual processo é dono dela e depende do sistema operacional.

## Consequências

- O agente consegue fechar o ciclo de uma mudança de interface (iniciar o servidor, abrir a página, ler erros, ver a tela) sem nada fora do Claudio.
- A página é uma camada nativa: menus e diálogos do React nunca aparecem por cima dela. Diálogos modais escondem a prévia, e menus pequenos que abrem sobre o painel podem ficar atrás dela.
- Capturas custam tokens de imagem em todos os pedidos seguintes, porque ficam no histórico. Limpar imagens antigas de ferramentas entra junto com a limpeza de resultados antigos, em `docs/desempenho-e-tokens.md`.

## Não verificado

- Nenhum modelo real chamou as ferramentas novas, nem recebeu uma imagem num resultado de ferramenta em nenhum dos quatro protocolos. O formato segue a documentação de cada um e foi conferido contra o servidor simulado.
- Windows e macOS: o posicionamento da vista, o `powershell.exe` dos processos e a parada da árvore de processos no Windows só foram pensados, não exercitados. Só rodou em Linux com `xvfb`.
- Servidores reais (Vite, Next, Django): a detecção de porta foi testada com o formato da saída deles, não com eles rodando.
