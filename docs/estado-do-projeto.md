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
- Skills (Agent Skills) do Claude e do Codex para qualquer modelo: lidas do Claudio, de `~/.claude/skills`, de `~/.agents/skills` e de `.claude/skills` e `.agents/skills` do projeto, com atalhos para os catálogos da Anthropic e da OpenAI, instaladas por pasta, `.zip`/`.skill` ou Git com prévia do `SKILL.md`, e carregadas pela ferramenta `use_skill` (ADR 0007)

## O que foi verificado

**Verificado no Windows (até 2026-11-07):** 144 testes de unidade e integração e 14 de ponta a ponta no Electron real, passando pelos SDKs oficiais contra o servidor simulado, com `git` real em repositórios temporários. Também foram confirmados `npm ci` em pasta vazia e `npm run dev`.

**Verificado em Linux (container de nuvem, 2026-11-22, versão 1.0.18):** `npm run typecheck` sem erros. `npm test`: 193 passaram e 22 foram pulados (os do script de release e do upload, que exigem Windows PowerShell). `npm run test:e2e` com `xvfb-run`: 27 passaram, 1 foi pulado (scripts PowerShell) e 1 falhou, o de MCP (veja abaixo). Os testes e2e do Linux provam a interface no Electron real, não o uso do app por uma pessoa.

**Verificado em Linux (container de nuvem, 2026-12-09, versão 1.2.2 mais a prévia do app):** `npm run typecheck` sem erros. `npm test`: 358 passaram e 22 foram pulados (PowerShell). `npm run test:e2e` com `xvfb-run`: 48 passaram e 1 foi pulado (PowerShell). O teste novo da prévia inicia o servidor de um projeto pelo painel, confere que a página abre sozinha dentro da janela com a largura certa, que o erro de console e o 404 aparecem com contador, que a largura de 390 px chega à página, que um diálogo esconde a vista, e que o agente (Anthropic simulado) recebe a captura como imagem, lê o console, inicia um processo com aprovação e reabre o painel. Uma captura da tela do `xvfb` confirmou a página desenhada sobre o painel. Nada disso rodou com modelo real, no Windows ou no macOS.

**Verificado em Linux (container de nuvem, 2026-12-09, versão 1.2.2 mais o ciclo do GitHub):** `npm run typecheck` sem erros. `npm test`: 378 passaram e 22 foram pulados (PowerShell). `npm run test:e2e` com `xvfb-run`: 49 passaram e 1 foi pulado (PowerShell); depois do último ajuste, os testes do GitHub e do painel do projeto rodaram de novo e passaram. O teste novo põe o log de uma falha da CI na caixa de mensagem. Na revisão do PR, a pessoa comenta numa linha, o agente (Anthropic simulado) rascunha outro comentário, nada vai ao GitHub antes do clique, e "Publicar revisão" envia os dois; o `gh` substituto confere o JSON enviado (commit, tipo, linha e lado). A recusa de linha fora do diff e a edição de rascunhos são cobertas pelos testes de unidade. Depois, "Trabalhar nesta issue" cria a branch e abre uma conversa nova com o texto da issue na caixa de mensagem, sem enviar.

**Verificado no Windows (CI do GitHub, `windows-latest`, 2026-12-09, versão 1.3.0 mais a tradução de bash para PowerShell):** o workflow novo **Testes no Windows** roda a cada push de branch. Na execução 48337264315, 14 dos 16 comandos no estilo dos modelos passaram no Windows PowerShell 5.1 real; os dois que redirecionavam o stderr para `/dev/null` falharam. A causa: o Windows PowerShell transforma em erro cada linha que um programa escreve num stderr redirecionado e põe `$?` em falso mesmo com saída 0. Isso também fazia `npm run build 2>&1` parecer falha sempre que o programa avisava algo. Com o redirecionamento, agora vale o código de saída do programa. Na execução 48338298595: typecheck, `npm test` (os 18 comandos do corpus passaram, entre eles `&&`, `||`, `|| true`, `cd` seguido de outro comando, códigos de saída, `/dev/null`, aspas, comentário, continuação de linha e `npm`) e `npm run test:e2e` (50 passaram, inclusive o botão do terminal executando um bloco em bash com `&&` e `||`). Não verificado: se os modelos reais erram menos com a descrição nova do shell, e comandos de bash que não são traduzidos (`rm -rf`, `mkdir -p`, `export`, `VAR=valor comando`), que continuam falhando e dependem do modelo ler a descrição.

**GitHub CLI real (gh 2.89, neste repositório, 2026-12-09):** `GitHubService` leu as execuções da CI (`run list` e `run view --json`) e o log de uma falha real (`run view --log-failed`). O `gh` atual devolve todas as linhas como `UNKNOWN STEP` e o job inteiro, com a limpeza do runner no fim; `cleanFailedLog` passou a tratar isso, e o agente recebe a falha sem o ruído. `gh pr diff` de três PRs passou por `parsePrDiff` com as mesmas contagens de linhas do diff, e `gh api repos/{owner}/{repo}/pulls/N/comments` respondeu. Não rodaram: `gh issue list`, `gh issue view` e `gh pr view`, que usam GraphQL, bloqueado neste ambiente (não para quem usa o app), e publicar uma revisão, que escreveria no GitHub.

**NVIDIA com a API real (container de nuvem, 2026-12-09, Nemotron 3 Ultra, chave do usuário):** o endpoint aceitou `stream_options`, `max_tokens` de 32.768 (e também 65.536, acima do máximo documentado) e `reasoning_effort` `medium` (e também `low`, que a documentação não lista). Devolveu o raciocínio em `reasoning_content` durante o streaming e chamou ferramentas no formato da OpenAI. O agente do Claudio (Runner e ferramentas reais, modo Perguntar com aprovação automática, fora da interface) recebeu dois pedidos num projeto de dois arquivos com Git. No primeiro, leu `calc.js` e `test.js` numa chamada só, corrigiu `a - b` com `edit_file`, rodou `node test.js` e confirmou. No segundo, acrescentou `multiplica` e o teste dela (duas edições na mesma resposta) e rodou o teste de novo. Diff correto, teste passando, sem erros nem avisos, 8 pedidos em 32 s. **Foi a primeira vez que um modelo real editou arquivos pelo Claudio.** O cache veio sempre zerado (`cached_tokens: 0`). Para o Node usar o proxy do container foi preciso `NODE_USE_ENV_PROXY=1`, o que confirma a falta de suporte ao proxy do sistema (item 11 de "O que falta"). Com o provedor no código, `npm run typecheck` ficou sem erros, `npm test` teve 385 testes passando e 22 pulados (PowerShell), e `npm run test:e2e` teve 49 passando e 1 pulado.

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

**Release 1.3.1 (2026-12-09, execução 48355911597, commit `1ed4a47`):** no Windows, typecheck, testes de unidade, e2e e build passaram. O workflow criou a tag v1.3.1 e o release com `Claudio-Setup-1.3.1-x64.exe`, o `.blockmap` e o `latest.yml` (versão 1.3.1), mas **como rascunho**, porque o campo **Publicar como** ficou no padrão `rascunho`. Foi publicado à mão depois, como versão normal.

**Verificado em Linux (container de nuvem, 2026-12-09, versão 1.3.1 mais a curadoria da NVIDIA e o guia de modelos):** `npm run typecheck` sem erros. `npm test`: 427 passaram e 22 foram pulados (PowerShell). `npm run test:e2e` com `xvfb-run`: 49 passaram e 1 foi pulado (só roda no Windows). O e2e do seletor confere a lista da NVIDIA, os nomes, a empresa, os parâmetros, o uso indicado, a linha "melhor para" e que não há estimativas de custo.

**Verificado no Windows (CI do GitHub, `windows-latest`, 2026-12-09):** o workflow **Testes no Windows** passou na curadoria da NVIDIA (execução 48360132991, commit `04a4d26`) e no seletor simplificado (execução 48362064190, commit `139617c`): typecheck, testes de unidade e e2e.

**Release 1.3.2 (2026-12-09):** a primeira tentativa (execução 48388439117, commit `f2a2795`) parou nos testes de unidade no Windows: `tests/tools.test.ts`, "counts tokens written to the cache apart", recebeu um campo a mais no uso do que o teste esperava. Nenhuma tag foi criada. A segunda (execução 48401679902, commit `22bc8bf`) passou typecheck, testes de unidade, e2e e build, criou a tag `v1.3.2` e publicou como versão normal, com `Claudio-Setup-1.3.2-x64.exe`, o `.blockmap` e o `latest.yml` (versão 1.3.2). Entram o seletor de modelos simplificado e a curadoria da NVIDIA.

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

**Skills, verificado em Linux (container de nuvem, 2026-12-09, versão 1.3.2 mais as skills):** `npm run typecheck` sem erros. `npm test`: 461 passaram e 22 foram pulados (PowerShell); os 20 de `tests/skills.test.ts` cobrem a leitura do `SKILL.md`, a ordem entre as origens, ligar e desligar, instalar de pasta, `.skill` e repositório Git local (`file://`), o zip que tenta gravar fora da pasta, `use_skill` presa à pasta da skill e o Runner listando as skills e rodando `use_skill` no modo Plano. `npm run test:e2e` com `xvfb-run`: 51 passaram e 1 foi pulado (só roda no Windows) na primeira suíte completa; na segunda, 50 passaram e falhou `welcome: the thread starts at the mark` (ver falhas intermitentes). O e2e novo instala uma skill pela tela, desliga uma do Claude Code e confere o prompt e o resultado que chegam ao modelo simulado. **Não verificado:** um modelo real decidindo chamar `use_skill` e o diálogo de arquivo no Windows e no macOS.

**Skills no Windows (CI do GitHub, 2026-12-09):** a execução 48429465202 (commit `d427ae1`) falhou num teste de `tests/skills.test.ts` que comparava a lista de uma pasta sem ordenar, e o Windows devolve outra ordem. O teste passou a ordenar a lista; os outros 490 testes de unidade passaram. Com a correção e as skills do Codex, a execução 48430838292 (commit `07a31de`) passou: 493 testes de unidade e 52 e2e, inclusive o das skills.

**Skills do Codex e catálogos reais (Linux, 2026-12-09):** os repositórios `github.com/anthropics/skills` e `github.com/openai/skills` foram clonados e lidos pelo Claudio: as 20 skills da Anthropic e 43 das 44 da OpenAI ficaram instaláveis (a que sobra, `openai-docs`, aparece em duas pastas do repositório). Pela tela do app, os atalhos dos dois catálogos clonaram do GitHub, as listas chegaram sem nada marcado, o filtro achou `playwright` e `pdf`, e as duas foram instaladas com todos os arquivos. Os testes de unidade cobrem `~/.agents/skills`, `.agents/skills` do projeto e o `agents/openai.yaml` com `allow_implicit_invocation: false`.

## Falhas intermitentes em aberto

**MCP:** em `MCP: a real server becomes available to any model, with approval`, a suíte completa no Linux falhou uma vez em `getByText('2 ferramentas')` no passo em que o app é reaberto e o servidor MCP salvo precisa reconectar (`tests/e2e/app.spec.ts:804`). Sozinho, o teste passou 3 de 3. A causa não foi investigada: pode ser corrida na reconexão sob carga ou o tempo de 20 s. Se aparecer em uso real, o sintoma seria o servidor não voltar depois de reabrir o app.

**Tela inicial:** em `welcome: the thread starts at the mark, with the project context and ways to begin`, a conferência de que a marca fica alinhada ao nó da caixa de mensagem (diferença menor que 1,5 px, `tests/e2e/app.spec.ts:379`) falhou 2 vezes em 26 no Linux (2026-12-09, com as skills): uma na suíte completa e uma em 8 repetições; depois passou 16 de 16. Sem as skills, passou 12 de 12. As skills não mexem nessa tela, então a suspeita é a medida feita enquanto a janela ainda se ajusta ao novo tamanho. A causa não foi confirmada.

**Ctrl+K:** em `one thread through four providers`, o `Ctrl+K` não abriu a busca de modelos uma vez na suíte completa. A causa não foi identificada. O erro não voltou em 40 repetições, e agora o teste registra o estado da tela se falhar.
