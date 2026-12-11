# Estado do projeto

O que já foi feito e o histórico do que foi verificado, com data. Saiu do `CLAUDE.md` para que ele caiba inteiro no prompt de sistema, porque o Claudio corta arquivos de instrução em 32 mil caracteres. O que ainda não foi verificado, as prioridades e as decisões em aberto continuam no `CLAUDE.md`.

## O que já foi feito

**Modelos**
- 13 provedores prontos: Anthropic, OpenAI, Google Gemini, xAI, DeepSeek, Mistral, Groq, Together AI, OpenRouter, NVIDIA (2026-12-09), COM4, Ollama e LM Studio
- Provedores personalizados em qualquer um dos quatro protocolos, sem escrever código
- Troca de modelo no meio da conversa, com histórico, instruções e ferramentas preservados
- Modelo automático ou manual, e força do modelo de Baixa a Máxima
- Seletor que recomenda um modelo e mostra, para cada um, nome, empresa, uso indicado (tarefas rotineiras, uso geral ou trabalhos complexos), parâmetros quando divulgados e para que serve melhor (2026-12-09). Custo, força, tempo e contexto saíram do seletor nessa data, a pedido do dono do produto; o custo continua no medidor de contexto, em Gastos e no aviso antes de enviar
- Lista curada da NVIDIA: 7 dos 33 modelos que a API lista, os mais fortes para programação (2026-12-09)
- Perfis econômico, equilibrado e desempenho no modelo automático, e avisos antes de o contexto acabar
- Modelos sem suporte a ferramentas continuam só com texto, com aviso

**Agente e ferramentas**
- `read_file`, `list_dir`, `search`, `write_file`, `edit_file`, `run_command` e `update_plan`
- Modos Perguntar, Editar sem perguntar e Somente leitura, mais "sempre nesta conversa"
- Prévia do comando ou da alteração antes de aprovar
- Interrupção que preserva o que já foi escrito e mata a árvore de processos
- Cliente MCP por stdio e HTTP, com configuração colada no formato `mcpServers`
- Atalhos de MCP para Chrome, Claude Code e Codex
- Skills (2026-12-10, fase 1 do ADR 0007): `SKILL.md` lidos da pasta do Claudio, de `~/.agents/skills`, de `~/.claude/skills` e das mesmas pastas do projeto, com as da pessoa vencendo as do projeto; índice congelado no prompt de sistema; ferramenta `use_skill`, só de leitura; menu `/` na caixa de mensagem, que manda as instruções junto com a mensagem; aba Ajustes → Plugins (antes Ferramentas MCP), com busca, filtro, "Nova skill" e botões para desligar cada skill e cada pasta

**Execução**
- Medidor de contexto com limite máximo, tokens de entrada, saída e cache, e custo estimado
- Tempo, tokens e atividade atual enquanto o modelo trabalha
- Lista de tarefas e fila de mensagens
- Anexos por clipe, arrastar ou colar um print, disponíveis para qualquer modelo seguinte

**Projeto e Git**
- Toda conversa em uma pasta, com contexto geral enviado a todos os modelos
- Conversas agrupadas por projeto, com projetos recentes
- Alterações, diff, preparar, descartar e commit
- Mensagem de commit escrita por um modelo, em Conventional Commits
- Submódulos e outros repositórios dentro da pasta
- Branches, fetch, pull e push
- Sincronizar com alterações locais: aviso antes do clique quando os commits que chegam mudam arquivos seus, "Guardar, trazer e reaplicar", e escolha por arquivo (sua versão, a do remoto ou o agente) quando a reaplicação conflita, com Concluir e Cancelar
- Lista de PRs, criação e troca para a branch do PR
- Ciclo do GitHub (2026-12-09, ADR 0006): estado da CI no painel e nos PRs, com "Consertar com o agente", que põe o log limpo da falha na caixa de mensagem; issues abertas com "Trabalhar nesta issue", que cria a branch `issue-N-…` e a conversa com o texto da issue; revisão de PR com comentários na linha, da pessoa e do agente, guardados como rascunho até a pessoa publicar (Comentar, Aprovar ou Pedir alterações)
- Ferramentas do agente para o GitHub, todas de leitura: `read_ci`, `read_pull_request` e `comment_on_pull_request`, que só guarda rascunho
- Árvore de arquivos com filtro e visualizador
- Visualizador e editor de arquivos (2026-12-10): imagens desenhadas no próprio visualizador (SVG também, como imagem, com o código a um clique); HTML de qualquer pasta na janela isolada dos protótipos, servido só da pasta do arquivo e sem "Implementar no projeto"; PDF no leitor de PDF do app; Markdown formatado. O resto abre num editor com números de linha, Tab e recuo automático, e só grava quando a pessoa clica em Salvar ou usa Ctrl+S. A gravação é recusada se o arquivo mudou no disco depois de aberto (pelo agente, por exemplo), comparando o SHA-256 lido. Arquivos binários, maiores que 300 kB ou fora de UTF-8 só são lidos. As quebras de linha CRLF voltam como estavam
- Iniciar Git em uma pasta sem repositório
- Terminais interativos com saída ao vivo, várias abas, ao lado do painel do projeto
- Painel Prévia (2026-12-09): processos do projeto (`npm run dev` e afins) com estado, saída ao vivo e porta detectada pela saída, sugestões lidas dos manifestos, e a página do app dentro da janela, com larguras de celular, tablet e desktop e console de erros do console, da rede e do carregamento (ADR 0005)
- Ferramentas do agente para ver o app rodando: `start_process`, `read_process`, `stop_process`, `open_preview`, `read_preview_logs` e `screenshot_preview`
- Imagens em resultados de ferramenta nos quatro protocolos, inclusive as de servidores MCP, que antes eram omitidas

**Distribuição**
- Instalador NSIS para Windows x64, por usuário, e atualizador com verificação 20 s após abrir e a cada 6 h
- Workflows de release (por tag) e de site, rascunho único de release com assets verificados por SHA-256
- Site estático com downloads lidos do GitHub Releases (Vercel ou Pages)

**Interface**
- Renomear conversas na barra lateral
- Conversas persistentes, com gravação atômica, e tema claro e escuro conforme o sistema, em cinzas neutros com destaque azul
- Ícone próprio em todos os tamanhos
- Linha contínua que marca onde cada modelo assumiu
- Erros com "Tentar de novo" e "Trocar de modelo"
- Botões Sim e Não sob a resposta que termina com uma pergunta de sim ou não
- Card "Crie o design system do projeto" na conversa nova, para projetos com interface ou vazios (ADR 0004)
- Chaves e segredos do MCP criptografados com `safeStorage`

## O que foi verificado

**Verificado no Windows (até 2026-11-07):** 144 testes de unidade e integração e 14 de ponta a ponta no Electron real, passando pelos SDKs oficiais contra o servidor simulado, com `git` real em repositórios temporários. Também foram confirmados `npm ci` em pasta vazia e `npm run dev`.

**Verificado em Linux (container de nuvem, 2026-11-22, versão 1.0.18):** `npm run typecheck` sem erros. `npm test`: 193 passaram e 22 foram pulados (os do script de release e do upload, que exigem Windows PowerShell). `npm run test:e2e` com `xvfb-run`: 27 passaram, 1 foi pulado (scripts PowerShell) e 1 falhou, o de MCP (veja abaixo). Os testes e2e do Linux provam a interface no Electron real, não o uso do app por uma pessoa.

**Verificado em Linux (container de nuvem, 2026-12-09, versão 1.2.2 mais a prévia do app):** `npm run typecheck` sem erros. `npm test`: 358 passaram e 22 foram pulados (PowerShell). `npm run test:e2e` com `xvfb-run`: 48 passaram e 1 foi pulado (PowerShell). O teste novo da prévia inicia o servidor de um projeto pelo painel, confere que a página abre sozinha dentro da janela com a largura certa, que o erro de console e o 404 aparecem com contador, que a largura de 390 px chega à página, que um diálogo esconde a vista, e que o agente (Anthropic simulado) recebe a captura como imagem, lê o console, inicia um processo com aprovação e reabre o painel. Uma captura da tela do `xvfb` confirmou a página desenhada sobre o painel. Nada disso rodou com modelo real, no Windows ou no macOS.

**Verificado em Linux (container de nuvem, 2026-12-09, versão 1.2.2 mais o ciclo do GitHub):** `npm run typecheck` sem erros. `npm test`: 378 passaram e 22 foram pulados (PowerShell). `npm run test:e2e` com `xvfb-run`: 49 passaram e 1 foi pulado (PowerShell); depois do último ajuste, os testes do GitHub e do painel do projeto rodaram de novo e passaram. O teste novo põe o log de uma falha da CI na caixa de mensagem. Na revisão do PR, a pessoa comenta numa linha, o agente (Anthropic simulado) rascunha outro comentário, nada vai ao GitHub antes do clique, e "Publicar revisão" envia os dois; o `gh` substituto confere o JSON enviado (commit, tipo, linha e lado). A recusa de linha fora do diff e a edição de rascunhos são cobertas pelos testes de unidade. Depois, "Trabalhar nesta issue" cria a branch e abre uma conversa nova com o texto da issue na caixa de mensagem, sem enviar.

**Verificado no Windows (CI do GitHub, `windows-latest`, 2026-12-09, versão 1.3.0 mais a tradução de bash para PowerShell):** o workflow novo **Testes no Windows** roda a cada push de branch. Na execução 48337264315, 14 dos 16 comandos no estilo dos modelos passaram no Windows PowerShell 5.1 real; os dois que redirecionavam o stderr para `/dev/null` falharam. A causa: o Windows PowerShell transforma em erro cada linha que um programa escreve num stderr redirecionado e põe `$?` em falso mesmo com saída 0. Isso também fazia `npm run build 2>&1` parecer falha sempre que o programa avisava algo. Com o redirecionamento, agora vale o código de saída do programa. Na execução 48338298595: typecheck, `npm test` (os 18 comandos do corpus passaram, entre eles `&&`, `||`, `|| true`, `cd` seguido de outro comando, códigos de saída, `/dev/null`, aspas, comentário, continuação de linha e `npm`) e `npm run test:e2e` (50 passaram, inclusive o botão do terminal executando um bloco em bash com `&&` e `||`). Não verificado: se os modelos reais erram menos com a descrição nova do shell, e comandos de bash que não são traduzidos (`rm -rf`, `mkdir -p`, `export`, `VAR=valor comando`), que continuam falhando e dependem do modelo ler a descrição.

**GitHub CLI real (gh 2.89, neste repositório, 2026-12-09):** `GitHubService` leu as execuções da CI (`run list` e `run view --json`) e o log de uma falha real (`run view --log-failed`). O `gh` atual devolve todas as linhas como `UNKNOWN STEP` e o job inteiro, com a limpeza do runner no fim; `cleanFailedLog` passou a tratar isso, e o agente recebe a falha sem o ruído. `gh pr diff` de três PRs passou por `parsePrDiff` com as mesmas contagens de linhas do diff, e `gh api repos/{owner}/{repo}/pulls/N/comments` respondeu. Não rodaram: `gh issue list`, `gh issue view` e `gh pr view`, que usam GraphQL, bloqueado neste ambiente (não para quem usa o app), e publicar uma revisão, que escreveria no GitHub.

**NVIDIA com a API real (container de nuvem, 2026-12-09, Nemotron 3 Ultra, chave do usuário):** o endpoint aceitou `stream_options`, `max_tokens` de 32.768 (e também 65.536, acima do máximo documentado) e `reasoning_effort` `medium` (e também `low`, que a documentação não lista). Devolveu o raciocínio em `reasoning_content` durante o streaming e chamou ferramentas no formato da OpenAI. O agente do Claudio (Runner e ferramentas reais, modo Perguntar com aprovação automática, fora da interface) recebeu dois pedidos num projeto de dois arquivos com Git. No primeiro, leu `calc.js` e `test.js` numa chamada só, corrigiu `a - b` com `edit_file`, rodou `node test.js` e confirmou. No segundo, acrescentou `multiplica` e o teste dela (duas edições na mesma resposta) e rodou o teste de novo. Diff correto, teste passando, sem erros nem avisos, 8 pedidos em 32 s. **Foi a primeira vez que um modelo real editou arquivos pelo Claudio.** O cache veio sempre zerado (`cached_tokens: 0`). Para o Node usar o proxy do container foi preciso `NODE_USE_ENV_PROXY=1`, o que confirma a falta de suporte ao proxy do sistema (item 11 de "O que falta"). Com o provedor no código, `npm run typecheck` ficou sem erros, `npm test` teve 385 testes passando e 22 pulados (PowerShell), e `npm run test:e2e` teve 49 passando e 1 pulado.

**Cache com a OpenAI real (conversas do usuário, 2026-12-09 e 10, versões 1.3.x a 1.4.1):** 7 conversas e 584 respostas do GPT-6 Luna, GPT-6.1 Terra e GPT-6.1 Sol, medidas por um script que repete `summarizeActivity` e `usageCost` sobre os arquivos salvos (não pela aba Atividade). 98% da entrada veio do cache. O custo estimado, pelos preços do models.dev, foi de US$ 3,36: releitura 42%, escrita de cache 35% e saída 20%. `cache_write_tokens` veio em todas as respostas, e toda a entrada sem cache veio como escrita. O cache sobreviveu a pausas de até 27 min e se perdeu numa de 106 min, o que confirma os 30 min assumidos do GPT-5.6 em diante. Das 8 perdas, 3 vieram de compactação, 2 de troca de modelo, 1 de pausa e 2 ficaram sem causa no registro. Uma delas coincide com a mudança da definição de `ask_user` (commit `22bc8bf`). Na outra, a entrada encolheu 2,7 mil tokens apesar da mensagem nova, o que aponta para um servidor MCP ainda conectando. Daí a espera pelos servidores MCP antes de enviar e os campos `tools` e `effort` no início da execução. Depois de compactar, o contexto real ficou de 38% a 73% acima da estimativa, porque `estimateContextAfter` não conta as definições de ferramentas. 4 das 39 execuções usaram os 40 passos.

**Com APIs reais, feito pelo usuário:** listagem de modelos da Anthropic (13) e da OpenAI (50). O gpt-4o e o gpt-6.1-sol, pelo protocolo Responses, chamaram `list_dir`, `read_file`, `search`, `run_command` e `update_plan` (64 chamadas, todas com resultado gravado), contadas nas conversas salvas.

**Release pelo disparo manual:** rodou no GitHub com rascunho (v1.1.0 e v1.1.1, 2026-12-07/08, ambas ainda como rascunho). Na v1.1.1 o passo de publicar foi pulado, provavelmente porque o campo ficou em `rascunho`; o log não mostrava o valor, então o passo "Conferir versão" passou a escrevê-lo.

**Releases publicadas pela tag:** v1.0.2, v1.0.5, v1.0.11 e v1.0.18. Pelo disparo manual (o workflow cria a tag): v1.3.0. Em 2026-12-09, a limpeza do log da CI (`cleanFailedLog`) leu as falhas do workflow "Instalador Windows" e achou a causa de cada uma; em todas, a execução seguinte passou:

- v1.0.14 e v1.0.15: `Get-FileHash` não reconhecido no PowerShell, nos testes de `upload-release.test.ts`.
- v1.0.17: o e2e "choosing a model: recommendation for the moment…" falhou no Windows.
- Disparo manual de 2026-12-07: `upload-release.test.ts` não achou `calls.jsonl` na pasta temporária (`C:\Users\RUNNER~1\…`).
- Disparo manual da v1.1.1 (2026-12-08): o script recusou sobrescrever `Claudio-Setup-1.1.1-x64.exe`, que já existia com outro tamanho, como manda a regra de nunca sobrescrever assets.
- v1.2.0: `prototypes.test.ts:86` esperava o caminho curto da pasta temporária (`RUNNER~1`) e recebeu o longo (`runneradmin`).

As execuções de v1.2.0, v1.2.1 e v1.2.2 das 20:59 de 2026-12-08 foram canceladas.

**Release 1.3.0, primeira tentativa (2026-12-09, disparo manual no commit `0ca2f21`):** falhou nos testes do Windows, antes de criar a tag. Foi a primeira vez que os processos rodaram no Windows. Três causas: `powershell.exe -Command` devolve 1 para qualquer falha, e o código do programa (3) se perdia (agora `powershellScript` o repassa, nos processos e no `run_command`); parar um processo não esperava a árvore inteira terminar, e a pasta ficava presa (`EBUSY`) — `killTree` agora resolve quando o encerramento termina, e `stop` e `dispose` esperam; e o `CLAUDE.md` no checkout do Windows tem `\r\n` e passava de 32 mil caracteres — `instructionText` troca por `\n` antes do corte, o que também vale para os projetos de quem usa o app no Windows.

**Release 1.3.0, segunda e terceira tentativas (2026-12-09):** a segunda usou "Re-run jobs", que repete o commit antigo, e falhou igual. A terceira, no commit `bc1852d`, passou typecheck e testes de unidade no Windows e parou no e2e: o teste da prévia passou, mas fechar o app travou até o limite de 90 s, e o encerramento do worker também. O Playwright no Windows abre o Electron por `cmd.exe`, e os canais extras que ele passa ficam herdáveis no Electron, então todo processo que o app inicia os herda. O `npm run dev` deixado rodando ainda estava vivo quando o Electron saiu, porque o encerramento no Windows é feito por um processo auxiliar e a saída não o esperava, e segurava esses canais. Agora a saída do app espera os processos terminarem (com o limite de 5 s de cada um), com a janela já escondida, e o teste confere que o servidor caiu depois de fechar o app. No Linux o `SIGKILL` é imediato, por isso o problema não aparecia. A explicação dos canais é dedução pelo código do Playwright e do libuv, sem um Windows aqui para reproduzir.

**Release 1.3.0 publicada (2026-12-09, execução 48320094739, commit `af140f9`):** no Windows, typecheck, testes de unidade, e2e (inclusive a prévia do app, os processos por `powershell.exe` e a nova checagem de que fechar o app derruba o servidor) e build passaram; o workflow criou a tag `v1.3.0` e publicou como versão normal. A release tem `Claudio-Setup-1.3.0-x64.exe` (140.465.073 bytes), o `.blockmap` e o `latest.yml` com versão 1.3.0 e o mesmo tamanho. A espera na saída resolveu o travamento no Windows; o mecanismo dos canais continua sendo dedução. Não verificado: instalar esse instalador e a atualização de uma 1.2.2 instalada para a 1.3.0.

**Release 1.3.1 (2026-12-09, execução 48355911597, commit `1ed4a47`):** no Windows, typecheck, testes de unidade, e2e e build passaram. O workflow criou a tag v1.3.1 e o release com `Claudio-Setup-1.3.1-x64.exe`, o `.blockmap` e o `latest.yml` (versão 1.3.1), mas **como rascunho**, porque o campo **Publicar como** ficou no padrão `rascunho`. Até alguém publicá-lo, o app instalado não oferece a 1.3.1.

**Verificado em Linux (container de nuvem, 2026-12-09, versão 1.3.1 mais a curadoria da NVIDIA e o guia de modelos):** `npm run typecheck` sem erros. `npm test`: 427 passaram e 22 foram pulados (PowerShell). `npm run test:e2e` com `xvfb-run`: 49 passaram e 1 foi pulado (só roda no Windows). O e2e do seletor confere a lista da NVIDIA, os nomes, a empresa, os parâmetros, o uso indicado, a linha "melhor para" e que não há estimativas de custo.

**Verificado no Windows (CI do GitHub, `windows-latest`, 2026-12-09):** o workflow **Testes no Windows** passou na curadoria da NVIDIA (execução 48360132991, commit `04a4d26`) e no seletor simplificado (execução 48362064190, commit `139617c`): typecheck, testes de unidade e e2e.

**Curadoria da NVIDIA (2026-12-09):** dos 33 modelos de `integrate.api.nvidia.com/v1/models`, 19 são de texto e 7 ficaram, pelas descrições dos próprios fabricantes:

- Kimi K3.1 Pro (Moonshot AI): agente de programação para tarefas longas, 1M de contexto, cerca de 2,8T de parâmetros com 104B ativos (fichas de terceiros); a Moonshot informa 65,7% no Terminal-Bench 4.0.
- Nemotron 3 Ultra (NVIDIA): topo da família, 550B com 55B ativos, para raciocínio de agentes longos. Foi o modelo real que editou arquivos no Claudio.
- Mistral Large 4: pesos abertos, cerca de 1T de parâmetros, que a Mistral apresenta como o melhor modelo aberto para programação.
- Nemotron 3.5 Super VL (NVIDIA): 120B com 12B ativos, lê imagem e vídeo, derivado do Ultra; a NVIDIA o indica para testar e corrigir código.
- Inkling 2 Small (Thinking Machines): 594B com 17B ativos, lê imagens, voltado a trabalho autônomo longo.
- GLM-5.3 Flash (Z.ai): 320B com 18B ativos, 1M de contexto, rápido e barato.
- Laguna XS 2.1 (Poolside): 33B com 3B ativos, agente de programação compacto; a Poolside informa 63,1% no SWE-bench Multilingual.

Ficaram de fora modelos antigos ou pequenos (StarCoder2, Gemma 3, Nemotron 3 Nano Omni, Nemotron 3.5 Bolt e Lightning, Inkling 2 Mini), modelos para outro trabalho (Cosmos Reason2, de robótica; Ising Calibration, sem ferramentas; o roteador pplx-decider), além de MiniMax M3.1 Flash e Step 5 Preview, que são versões rápidas ou de prévia de concorrentes já cobertos. Os números são dos fabricantes, não medidos aqui. Se a NVIDIA renomear todos os sete, a lista inteira volta.

**Atalhos de MCP, de onde vieram (não testados):** os de Chrome baixariam pacotes via `npx`; nomes e opções vêm de pesquisa, e `--autoConnect` do Chrome DevTools só tem fontes de terceiros. Os de Claude Code e Codex (`claude mcp serve` e `codex mcp-server`) vieram de fontes da comunidade, e os dois CLIs não estavam instalados aqui.

**Verificado no Windows (máquina local, 2026-12-10, versão 1.4.3 mais a fase 1 das skills):** `npm run typecheck` sem erros. `npm test`: 498 de 501 passaram. Falharam um teste de submódulos (veja "Submódulos" abaixo) e dois do script de release, que passaram sozinhos, 25 de 25. `npm run test:e2e`: 53 passaram, inclusive o novo de skills, que lê uma skill de `~/.claude/skills`, mostra em Plugins, envia por `/revisar-pr 482` com o argumento no lugar, deixa o modelo simulado carregá-la sem pedir confirmação e a tira do menu ao ser desligada. Nenhum modelo real usou skills.

**Site na Vercel (2026-12-11, versão 1.4.6):** antes desta atualização, `index.html`, `style.css`, `releases.js`, `experience.js` e `app-screenshot.png` publicados em claudio-mu.vercel.app eram idênticos ao `npm run site:build` da `main` (SHA-256, ignorando fim de linha), e o botão de download apontava para a v1.4.6. O texto do site não mudava desde 9/11 e dizia que não havia desfazer, saída ao vivo nem compactação. O texto e a captura foram refeitos. O `make-site-screenshot.mjs` passou a abrir a lista de commits, que agora começa fechada, e a mostrar a versão do `package.json` em vez da do Electron. O workflow do GitHub Pages continua nunca conferido.

## Falhas intermitentes em aberto

**Submódulos no Windows local (2026-12-10):** `keeps the parent and its other repositories working when a submodule is broken` (`tests/git.test.ts`) passou do limite de 15 s em 3 de 3 execuções nesta máquina, inclusive numa cópia do HEAD sem as skills. Na suíte completa, `reports submodules not downloaded yet, and can download them` também falhou uma vez, sem a mensagem ter sido conferida. A causa não foi investigada; a máquina estava com outros processos `git` rodando.

**MCP:** em `MCP: a real server becomes available to any model, with approval`, a suíte completa no Linux falhou uma vez em `getByText('2 ferramentas')` no passo em que o app é reaberto e o servidor MCP salvo precisa reconectar (`tests/e2e/app.spec.ts:804`). Sozinho, o teste passou 3 de 3. A causa não foi investigada: pode ser corrida na reconexão sob carga ou o tempo de 20 s. Se aparecer em uso real, o sintoma seria o servidor não voltar depois de reabrir o app.

**Ctrl+K:** em `one thread through four providers`, o `Ctrl+K` não abriu a busca de modelos uma vez na suíte completa. A causa não foi identificada. O erro não voltou em 40 repetições, e agora o teste registra o estado da tela se falhar.

**Melhorias de desempenho e custo a partir de 11 conversas reais (2026-12-10):** 14 execuções bateram nos 40 passos e "Continue de onde parou." foi digitado 12 vezes. Agora o Runner estende a execução em blocos de 40, até 3 blocos, enquanto o último lote de ferramentas não teve erro (`lastBatchSucceeded`). A saída de comandos perde o cabeçalho `NativeCommandError` do PowerShell 5.1 (`stripNativeErrorNoise`, cerca de 600 caracteres por resultado em 23 casos). `edit_file` sem correspondência aponta a linha parecida (`closestLineHint`), `read_file` em pasta sugere `list_dir`, e arquivos `.tmp` órfãos de `threads/` são apagados ao iniciar. **Também feito:** o campo `raw` das mensagens sai do JSON da conversa para `raw/<sha256>.json` (nomeado pelo conteúdo, gravado antes do arquivo da conversa; arquivo ausente só custa o cache e o raciocínio assinado daquela mensagem, e conversas antigas migram na próxima gravação). Um `read_file` idêntico a uma leitura que ainda está na visão do modelo (`viewOf`, então após compactação o texto volta) devolve uma nota curta (`withoutRepeatedRead`, a partir de 1500 caracteres). **Não verificado:** efeito com modelo real. Nesta máquina, `release-script.test.ts` e 2 testes de `git.test.ts` estouram o tempo; o resto passou.
