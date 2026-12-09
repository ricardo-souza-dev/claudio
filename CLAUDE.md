# Claudio

App desktop em Electron para desenvolvedores que reúne vários provedores de IA em torno do conceito de **unicidade**: uma só conversa, memória e caixa de ferramentas, com qualquer modelo assumindo no meio do trabalho, sempre dentro de uma pasta de projeto.

**Meta do produto:** ser a ferramenta preferida dos desenvolvedores. Na hora de priorizar, pese o que faz um dev confiar e adotar: instalação, poder desfazer, sessões longas e custo visível.

**Situação em 2026-12-09:** versão publicada 1.3.0 (2026-12-09). Quase tudo foi testado só contra o servidor simulado; o roteiro `docs/validacao-com-apis-reais.md` prova com modelos reais. **Com APIs reais, há confirmação de pouco:** listar modelos da Anthropic e da OpenAI, modelos da OpenAI lendo o projeto e rodando comandos, e o Nemotron 3 Ultra (NVIDIA) editando um projeto mínimo, o primeiro modelo real a editar arquivos.

## Comandos

```bash
npm install          # também baixa o binário do Electron (postinstall)
npm run dev          # interface com recarga automática; o app reinicia se o processo principal mudar
npm run build        # compila para out/
npm start            # roda a versão compilada
npm run typecheck
npm test             # testes de unidade e integração (Vitest)
npm run test:e2e     # compila e dirige o Electron real (Playwright)
npm run icons        # regenera resources/icon.png e icon.ico
npm run dist:win     # instalador NSIS para Windows x64, em dist/
npm run site:dev     # site estático em site/ (site:build gera dist/site/)
```

O e2e em Linux precisa de display: `xvfb-run -a npm run test:e2e -- --trace off`. Detalhes de release, site e atualizações estão em `docs/distribuicao.md`.

Variáveis de ambiente usadas para isolar e testar:

- `CLAUDIO_DATA_DIR=<pasta>` isola os dados do app, inclusive conversas e chaves.
- `CLAUDIO_MODEL_FACTS_URL=<url>` troca a origem do catálogo de modelos.
- `CLAUDIO_GH_COMMAND='["node","script"]'` troca o comando do GitHub CLI.
- `E2E_SHOTS=<pasta>` faz o `test:e2e` salvar capturas de tela.

Nenhum teste chama API real nem gera custo.

## Organização do código

O mapa de pastas e arquivos está em `docs/organizacao-do-codigo.md`: leia quando precisar achar onde algo mora. O núcleo fica em `src/main` (processo principal: agente, provedores, ferramentas, Git), `src/renderer/src` (interface em React) e `src/shared` (tipos e regras usados pelos dois). Os testes ficam em `tests/`, com os e2e em `tests/e2e/app.spec.ts` e os simuladores em `tests/fixtures/`.

## Regras de que o código depende

Estas decisões não são óbvias lendo o código, e quebrá-las causa falhas só com APIs reais.

### Projeto

- **Toda conversa tem uma pasta de projeto, e o Git é opcional.** O processo principal recusa enviar mensagem sem projeto. Conversas antigas sem pasta continuam legíveis, mas não podem seguir.
- **Clonar para começar:** a tela de escolha também clona um repositório (`cloneRepository` em `git.ts`). Só aceita endereços HTTPS, SSH e `file://` (nunca `ext::` ou algo que comece com `-`), a pessoa escolhe a pasta onde ele fica, o endereço vai depois de `--` e nunca sobrescreve uma pasta existente. Credenciais no endereço são removidas da mensagem de erro. **Não verificado:** clonar de um GitHub real, inclusive repositório privado (depende do gerenciador de credenciais do Git, porque `GIT_TERMINAL_PROMPT=0`).
- **Uma subpasta de repositório abre a raiz dele,** porque o contexto é o projeto inteiro.
- **O modelo começa sabendo do projeto:** pasta, branch, endereço do repositório sem credenciais, nomes de arquivos de dois níveis e README (`describeProject`). O conteúdo do código só chega pelas ferramentas.
- **Arquivos de instrução** (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`) vão no prompt de sistema sem repetir conteúdo igual, cada um cortado em 32 mil caracteres (`MAX_INSTRUCTION_CHARS`), com aviso na conversa.

### Histórico e troca de modelo

- **O histórico só cresce.** Nunca edite, reordene ou remova mensagens antigas. O raciocínio assinado da Anthropic é invalidado se algo anterior mudar, e o cache de prompt se perde.
- **Toda mensagem tem duas formas.** As partes canônicas servem a qualquer modelo. O campo `raw` guarda o formato original e é reenviado sem alteração quando o mesmo provedor continua. A Anthropic aceita `raw` entre modelos dela; OpenAI e Gemini, só para o mesmo modelo.
- **O prompt de sistema é escrito uma vez por conversa** e fica em `thread.system`. Não coloque nele nome de modelo nem dados que mudam a cada pedido. Por isso a pasta só muda antes da primeira mensagem, e a memória editada só vale para conversas novas.
- **Toda chamada de ferramenta precisa de resposta**, senão os provedores rejeitam o histórico. O agente grava o resultado ao cancelar, e `contextOf` cobre o caso de o app fechar no meio.
- **Turnos recusados ficam marcados com `excluded`:** aparecem na tela, mas nunca voltam para modelo nenhum.
- **Sem ferramentas, o histórico vira texto** (`flattenHistory`), e `raw` não é enviado. Isso vale para modelos que rejeitam ferramentas. O que a pessoa escreveu e anexou continua como está.

### Provedores

- **A lista vem da API de cada provedor.** Exceção de curadoria: a integração `openai` só oferece os IDs `gpt-6-luna`, `gpt-6.1-terra`, `gpt-6.1-sol` e `gpt-5.6` que a API retornar (`OPENAI_SELECTION`). O Luna aparece uma vez e usa o controle separado de força. A integração `anthropic` só oferece Sonnet 5.5, Haiku 5.5, Opus 5.5, Fable 5.1, Haiku 4.5 e Sonnet 4.6: IDs-base e sufixos de data com oito dígitos (`SELECTABLE_MODELS`). A integração `nvidia` só oferece os sete de `NVIDIA_SELECTION` (os mais fortes para programação), ou a lista inteira se nenhum aparecer. Os filtros não afetam provedores personalizados e não impedem a resolução de referências antigas de conversas. O que a API não informa vem do models.dev, com a API sempre tendo prioridade. Sem o catálogo (offline, por exemplo), tudo continua funcionando, só sem limites, preços e escolha automática.
- **Use os SDKs oficiais** dos três fornecedores. Os construtores fixam `authToken`, `organization` e `vertexai` para que variáveis de ambiente não mudem a conexão nem vazem dados para outro endereço.
- **Anthropic:** usa `client.beta.messages.stream`, raciocínio adaptativo com `display: "summarized"`, `prefix_mismatch_behavior: "drop_block"` e esforço padrão `high`. O fallback de recusa (`fallbacks: "default"`) só é ligado no endpoint oficial, nos modelos listados em `MODELS_WITH_SERVER_FALLBACK`.
- **OpenAI oficial:** usa Responses com `store: false`, reenviando os itens de raciocínio criptografados. O prompt de sistema vai como primeira mensagem `developer`, porque a partir do GPT-6.2 `instructions` é cobrado sem cache. Outros servidores do protocolo recebem `instructions` (`buildResponsesRequest`).
- **Gemini:** aceita só um subconjunto de JSON Schema (`toGeminiSchema`). Chamadas vindas de outro modelo levam a assinatura `context_engineering_is_the_way_to_go`, documentada pelo Google.
- **Força do modelo:** um único ajuste vira `output_config.effort`, `reasoning.effort`, `reasoning_effort` ou `thinkingConfig`, conforme o protocolo. `clampEffort` usa o nível mais próximo aceito. Se o provedor rejeitar, o turno segue sem o ajuste, com aviso, porque o catálogo pode errar.
- **NVIDIA** (`integrate.api.nvidia.com`): ajustes em `ChatQuirks`. Força só `medium` e `high`, os níveis documentados, e `max_tokens: 32768` limitado pelo `maxOutput`, porque sem ele a resposta para em 16 mil tokens, raciocínio incluído. Se o limite for recusado, o pedido sai de novo sem ele.
- **Seletor de modelos** (`shared/model-guide.ts`): nome, empresa, uso (rotina, geral ou complexo), parâmetros só quando divulgados e para que serve melhor, segundo os fabricantes. IDs crus ganham nome (`displayName`); o ID fica no `title`. Sem custo, tempo, força nem contexto.
- **Ids e nomes de ferramenta:** `safeToolId` é determinístico, para o mesmo histórico gerar sempre os mesmos bytes, e a Mistral exige 9 caracteres. `mcpToolName` respeita o limite de 64 caracteres. Na tela, resultados são associados pela posição, porque há servidores que podem repetir ids.
- **Ao interromper,** o SDK da OpenAI encerra a iteração sem lançar erro, então o adaptador de chat confere `signal.aborted` depois do laço.

### Modelo automático

`chooseAutoModel` pesa o pedido (`weighTask`) pelo texto, pelo tamanho do contexto e pelas ferramentas usadas há pouco, e escolhe por preço entre modelos recentes com ferramentas: o mais barato, o do meio ou o mais forte até US$ 30 por milhão de tokens de saída. `unfitReason` descarta quem não comporta o contexto ou não lê as imagens anexadas. **Nunca desce de modelo dentro da conversa,** porque trocar perde o cache de prompt. Em uma conversa sem resposta ainda, não há o que perder, então essa regra não vale. O motivo da escolha aparece na conversa.

**Perfis:** `economy`, `balanced` e `performance` (`AutoModelOptions.profile`; `economyMode` antigo vira `economy`). Economia escolhe uma faixa mais barata e pode descer de modelo em trabalho leve ou normal quando o ativo custa mais que o dobro. Desempenho usa o mais forte dentro do teto. **Só no automático com perfil econômico** o pedido leva a instrução de resposta compacta (`COMPACT_RESPONSE_CONTEXT`) e a saída de comandos é reduzida. A força do modelo é independente do perfil.

O seletor usa a mesma regra para recomendar, desabilita modelos que não cabem (com a razão e quantos tokens faltam, via `contextShortfall`) e avisa antes de o contexto chegar ao limite. `estimateTurn` calcula custo e tempo aproximados. A velocidade vem das respostas reais de cada modelo (`recordSpeed`). A classificação é por palavras-chave e tamanho, então é simples de propósito.

### Preços e custo

- `ModelPricing` pode ter `cacheWrite` e `tiers` (`above`: acima desse tamanho de prompt, vale o preço da faixa; a faixa mais alta aplicável ganha). O prompt inteiro é cobrado na faixa, não só o excedente. `usageCost` e `estimateTurn` usam `effectivePrice`.
- `Usage.input` já inclui os tokens lidos do cache e os escritos nele; `cached` e `cacheWrite` são partes dele, cobradas a preço próprio. A Anthropic e a OpenAI (`cache_write_tokens`, cobrado a 1,25 vez a entrada a partir do GPT-5.6) informam `cacheWrite`.
- **`estimateTurn` conta o cache:** o modelo da última resposta (`promptCacheOf`: só com sinal de cache e sem compactação depois) lê o prompt anterior a preço de cache por até 5 minutos. Os outros escrevem tudo, a no mínimo o preço de entrada.
- O medidor de contexto avisa a partir de 80% do caminho até uma faixa de preço mais cara, e depois de passá-la (`tierNotice`).
- O catálogo (`trimCatalog`) lê `cache_write`, `tiers` (formato `tier: { type: 'context', size }`) e o antigo `context_over_200k`. Mudou o que se guarda, então `FACTS_VERSION` subiu para 2 e o cache antigo é refeito.
- `prefs.priceOverrides` (chave `modelKey`) vale mais que a API e o catálogo, e é editado em Ajustes → Custos (só entrada, saída e cache lido; faixas e escrita de cache não são editáveis na tela). Mudar emite `models-changed`.
- **Gastos (Ajustes → Gastos):** detalhes em `docs/gastos.md`. Os preços de hoje valem para respostas antigas, modelo sem preço marca o total como "parcial" em vez de contar zero, e respostas recusadas entram, porque foram cobradas.
- **Não verificado:** preços e faixas vêm do models.dev e não foram conferidos contra a fatura de nenhum provedor.

### Compactação de conversa

- **`thread.messages` nunca muda.** `thread.compactions` (só de acréscimo) diz que `[0, upTo)` está coberto por um resumo, e `viewOf(thread)` monta o que os modelos recebem: as mensagens de `upTo` em diante, com o resumo no começo da primeira (sempre uma mensagem do usuário). Desenho em `docs/adr-0002-compactacao-de-conversa.md`.
- **O corte é sempre no começo de uma mensagem do usuário** (a última, que fica inteira), então nenhuma chamada de ferramenta se separa da resposta. Uma conversa de uma única execução enorme não pode ser compactada ainda.
- O Runner usa `viewOf(thread)` a cada passo e `compact()` segura o mesmo bloqueio de uma execução. O resumo é escrito sem ferramentas, com a conversa como dado (nunca instrução). O custo da chamada entra em `summarizeUsage`, e o medidor mostra uma estimativa do contexto até a próxima resposta real.
- Hoje é só manual (botão no medidor de contexto) e com o modelo escolhido pela pessoa. Compactar sozinho e usar um modelo barato ficam para depois. **A qualidade do resumo não foi verificada com modelo real.**

### Verificação do projeto

- `prefs.projectChecks` guarda um comando por projeto, com a pasta exatamente como `thread.workspace` a guarda (sem normalizar: os dois lados leem do mesmo campo). A pessoa digita no painel do projeto (escudo no cabeçalho, `CheckSettings`), com sugestões de `suggestChecks` (`project.ts`), que só lê manifestos e nunca executa nada.
- O Runner (`checkProject`) roda o comando **quando o modelo responde sem chamar ferramentas e algum arquivo mudou desde a última verificação** (`executeCalls` devolve quantas alterações houve). Não roda nos modos Plano e Somente leitura. Usa `runCommand` com 5 minutos de limite. Roda sem aprovação porque o comando foi escrito pela pessoa.
- Se falhar, entra uma mensagem `user` só com `appContext: 'check'` (`checkFeedback`, em inglês), e o laço continua. No máximo `MAX_CHECK_ROUNDS` (2) rodadas por execução; depois disso, só um aviso. Cada rodada conta nos 40 passos.
- `isAppMessage` (`shared/types.ts`) marca essas mensagens: elas **não abrem tarefa** (desfazer por tarefa e Gastos ignoram) e aparecem como uma linha "Verificação do projeto falhou" no fluxo do agente, não como mensagem da pessoa. O registro de atividade ganha `type: 'check'` (comando, passou, rodada, duração), nunca a saída.
- **Não verificado:** um modelo real lendo a falha e corrigindo. O teste usa o servidor simulado, que obedece ao texto da saída.

### Registro de atividade

- Um arquivo `activity/<threadId>.jsonl` por conversa, só de acréscimo, fora do JSON da conversa e **nunca enviado a modelos**. Desenho em `docs/adr-0001-registro-de-atividade.md`.
- Grava decisões (`auto`, `approved`, `approved-always`, `denied`, `blocked`, `invalid`), não conteúdo: textos longos viram `[N caracteres]` e, para risco `sensitive`, só o `path` é gravado. Falha de gravação nunca derruba o agente.
- Apagar apaga o registro; arquivar o mantém. A aba **Atividade** (painel do projeto) lê as últimas 2000 entradas por `activity.list`: resumo (execuções, ferramentas por decisão, arquivos alterados e desfeitos), custo por modelo com os preços de cada um (inclui a chamada do resumo da compactação) e linha do tempo com filtro para negadas, bloqueadas e erros. Recusas e bloqueios não entram na conta de "erros", porque já têm contagem própria. Conversas anteriores ao registro aparecem vazias.
- **Cache no resumo:** parte da entrada lida do cache, parte da saída no custo e respostas que perderam o cache (leram menos da metade do prompt anterior, acima de 1024 tokens), com a causa: troca de modelo, compactação, pausa de mais de 5 minutos ou outro motivo. Só contam modelos que já mostraram cache.

### Pontos de restauração

- `write_file` e `edit_file` devolvem `changes` (caminho, hash antes e depois). O Runner grava um evento `change` por arquivo, e o conteúdo anterior vai para `restore/<sha256>` (`RestoreStore`).
- **Desfazer só toca no arquivo se ele ainda tem o hash gravado pelo agente.** Se a pessoa editou depois, é `changed-since` e nada é sobrescrito. Percorre o registro do fim para o começo.
- **Arquivos de segredo nunca são copiados** (`restorable: false`). `run_command` não é desfeito.
- **Cada alteração tem `id` próprio, e é ele que o desfazer usa.** O `callId` das ferramentas pode se repetir entre turnos (o servidor simulado e alguns provedores fazem isso), então usá-lo como chave desfazia arquivos errados.
- **Por tarefa:** tarefa é cada mensagem da pessoa. `groupByTask` (`src/renderer/src/changes.ts`) dá cada alteração à última mensagem da pessoa com `createdAt` até o `at` da alteração. É por tempo, não por `callId`, que se repete. Os dois horários vêm do relógio do processo principal. Com mais de uma tarefa, o painel tem "Desfazer última tarefa" e agrupa os arquivos por tarefa, cada uma com o próprio botão. Com uma só, fica apenas "Desfazer tudo". Desfazer uma tarefa antiga cujo arquivo uma tarefa posterior mudou dá `changed-since`, e nada é sobrescrito.
- IPC `restore.list` e `restore.revert` (recusa enquanto a conversa roda). `ChangesPanel.tsx` fica acima da caixa de mensagem: uma linha por arquivo, "Desfazer" com segundo clique para confirmar, e aviso do que não pôde ser desfeito e por quê.

### Anexos

- Os bytes ficam em `attachments/<sha256>`, fora do JSON da conversa, que é regravado a cada etapa. A conversa guarda só a referência.
- `AttachmentStore.load` preenche os bytes a cada pedido. Por serem nomeados pelo conteúdo, o reenvio é sempre idêntico.
- O que um modelo não consegue ler vira uma nota em texto, sem erro, e o arquivo continua disponível para o próximo modelo.
- Limites: imagem 5 MB, PDF 20 MB, texto 1 MB e 10 arquivos por mensagem. Binários são recusados.

### Segurança

- As chaves nunca chegam à interface. Variável de ambiente só é usada no endereço oficial do fornecedor dela.
- Ferramentas ficam presas à pasta de trabalho (`resolveInside`), inclusive contra links simbólicos.
- Comandos não recebem variáveis `*_API_KEY`, `*_AUTH_TOKEN` e `*_SECRET` do ambiente.
- Arquivos que costumam guardar segredos sempre pedem confirmação. Nem o modo do agente nem um "sempre permitir" anterior dispensam a pergunta.
- Argumentos de ferramenta são validados com Ajv antes de rodar. Chamadas de uma resposta cortada ou recusada nunca rodam.
- O cartão de aprovação não recebe foco: um Enter destinado à caixa de mensagem não pode aprovar uma ação.
- A CSP entra só no build de produção e bloqueia imagens remotas, para que o texto de um modelo não consiga enviar dados para fora. HTML escrito por um modelo nunca é renderizado.
- Remova credenciais de endereços de repositório antes de enviá-los a um modelo (`withoutCredentials`).

### Git

- O painel executa o que a pessoa clica. Modelos só chegam ao Git por `run_command`, que pede confirmação, e ao GitHub pelas ferramentas de leitura da seção seguinte.
- Argumentos nunca passam por um shell. Nomes de branch são validados com `git check-ref-format`, e caminhos vêm depois de `--`.
- **Nada é forçado:** push sem `--force`, e pull só com `--ff-only`. Descartar alterações pede um segundo clique. Arquivo em conflito não tem "Descartar", que escolheria um lado sem dizer.
- **Alterações locais no caminho do pull:** `status().overlap` cruza `git diff --name-only HEAD @{u}` com os alterados, e o sync para antes do `pull`. "Guardar, trazer e reaplicar" (`stash-and-sync`) guarda só esses caminhos (arquivos novos num stash à parte, mantido se diferir do que chega), faz `merge --ff-only` no commit conferido e reaplica. Num conflito, o stash fica e o painel o reencontra pela tag `[claudio-sync …]` (`reapply`). Cancelar usa `reset --keep`. Nada disso roda com o agente trabalhando.
- O status vem de `git status --porcelain=v2 -z`, que trata caminhos com espaços (`parseStatus`).
- `GIT_TERMINAL_PROMPT=0` evita travar esperando credenciais em um terminal que não existe.
- PRs usam o GitHub CLI. Sem ele instalado, o painel explica como instalar, e o resto funciona normalmente.
- Submódulos e repositórios dentro da pasta aparecem separados, cada um com seus controles (`discoverRepositories`). Um submódulo não baixado aparece na lista de arquivos, mas é uma pasta vazia.
- **A mensagem de commit só vai ao modelo quando a pessoa clica.** Ele recebe o que está preparado, ou tudo quando nada está, sem ferramentas e com o diff tratado como dado (`changesForMessage`). Arquivos que costumam guardar segredos são citados pelo nome, e o conteúdo fica de fora.

### GitHub (CI, issues e revisão)

Desenho em `docs/adr-0006-ciclo-do-github.md`. Tudo passa pelo `gh` (`GitHubService`); sem ele, ou fora do GitHub, CI e issues somem.

- **O agente lê e rascunha, nunca publica.** `read_ci`, `read_pull_request` e `comment_on_pull_request` são de leitura (`READ_ONLY_TOOLS`) e estão sempre na lista, para ela não mudar no meio da conversa. Os rascunhos ficam em `review-drafts.json` (`ReviewDrafts`) e só vão ao GitHub quando a pessoa clica em "Publicar revisão", que relê o PR e recusa rascunho em linha que saiu do diff.
- **Comentário só em linha que aparece no diff:** `RIGHT` usa o número novo, `LEFT` o antigo (`parsePrDiff`, `commentable`).
- "Consertar com o agente", "Trabalhar nesta issue" e "Revisar com o agente" só preenchem a caixa de mensagem: a pessoa lê e envia. O log da CI vai limpo e cortado no fim (`cleanFailedLog`; o `gh` atual não diz a etapa). A issue cria ou reusa a branch `issue-N-…` e é recusada com o agente trabalhando no projeto. Texto de issue e de PR vai como dado.

### Terminais e atualizações

- **Comandos no Windows** rodam no Windows PowerShell 5.1, sem `&&` e `||`: `translateForPowerShell` (`shared/powershell.ts`) traduz o bash dos modelos (`&&`, `||`, `/dev/null`, `\` no fim da linha) fora de aspas, comentários e blocos, e o resto fica como está.
- **Terminais são só da pessoa:** `TerminalService` não é ferramenta do agente. Blocos de comando de uma resposta terminada têm um botão que, **só no clique**, abre um terminal novo na pasta do projeto e executa o bloco (`isCommand` em `Markdown.tsx`; blocos com caracteres de controle não ganham botão). O ambiente do shell perde `*_API_KEY`, `*_AUTH_TOKEN`, `*_SECRET`, `ELECTRON_*` e `CLAUDIO_*`. O diretório inicial passa por `resolveInside`, o limite é de 16 sessões e elas acompanham a conversa: fecham quando o projeto muda.
- **Atualização é por clique:** `autoDownload` e `autoInstallOnAppQuit` ficam desligados, pré-lançamentos e rascunhos não entram no canal, e a instalação é recusada enquanto qualquer agente trabalha, inclusive durante a gravação final da conversa.
- **Release:** a tag precisa ser `v` + a versão estável do `package.json`. Iniciado à mão, o workflow cria a tag **só depois** de typecheck, testes e build passarem, e só ele publica (campo **Publicar como**); a tag enviada à mão cria só o rascunho, e nenhum asset é sobrescrito. Detalhes e o que não foi verificado em `docs/distribuicao.md`.

### Processos e prévia do app

Desenho em `docs/adr-0005-previa-do-app.md`.

- `ProcessService` (`processes.ts`) roda comandos que não terminam, como `npm run dev`, iniciados pela pessoa ou pelo agente (`start_process`, que pergunta), com o ambiente dos terminais e `BROWSER=none`. A porta vem da saída (`detectLocalUrl`), nunca de varredura. Processos não pertencem à conversa e param quando o app fecha, que espera a árvore terminar.
- A prévia é um `WebContentsView` por projeto (`PreviewService`, `app-preview.ts`): sessão própria, sandbox, sem preload, permissões, janelas novas e downloads negados, só `http(s)`. A tela informa o retângulo (`preview.place`) e envia `null` sob diálogos modais, que a camada nativa cobriria.
- `open_preview` abre endereço local sem perguntar; outro é `external`. `read_process`, `read_preview_logs` e `screenshot_preview` entram em `READ_ONLY_TOOLS`. O console mostra só a página atual, e o agente pode pedir as anteriores.
- **Imagens em resultados de ferramenta** (`ToolResultPart.images`, inclusive de MCP) ficam em `attachments/`. No Chat Completions vão numa mensagem `user` logo depois dos resultados. Modelo que não lê imagem recebe uma nota.

### Execução na tela

- `update_plan` é a lista de tarefas que o modelo mantém. Ela aparece fixa acima da caixa de mensagem, não como ferramenta na conversa, e não volta para os modelos.
- O tempo da execução para enquanto uma aprovação ou pergunta espera a pessoa (`RunStatus` em `LivePanel.tsx`). As respostas não mostram mais a linha de tempo, tokens e custo: isso fica no medidor de contexto e em Gastos.
- **Saída ao vivo de comandos:** `Tool.run` recebe `onOutput`, e o Runner junta os pedaços a cada 120 ms num evento `tool-output`. É só para a tela: não fica na conversa nem vai para modelos ou para o registro; o modelo recebe o resultado compactado no fim. A tela guarda os últimos 24 mil caracteres por chamada, zera a cada execução (ids podem se repetir) e mostra só na mensagem mais recente, sem abrir o grupo. `readableOutput` (`format.ts`) tira cores e aplica `\r` como um terminal.
- Mensagens na fila saem sozinhas quando a execução termina bem. Depois de erro ou interrupção, esperam por "Enviar agora".
- **Botões Sim e Não** (`asksYesOrNo`, `yes-no.ts`): só sob a última mensagem, uma resposta terminada bem (`stop: 'end'`) cuja última frase pede sim ou não; frases que abrem com palavra interrogativa ("Qual…?") ficam de fora. É um palpite pelo texto, de propósito. O clique envia a palavra como mensagem digitada. Somem enquanto algo roda, depois de erro e com mensagem na fila, e não recebem foco, como o cartão de aprovação.
- **Estado por conversa e notificações:** a barra lateral marca cada conversa: esperando você, trabalhando ou, se terminou com a conversa fechada, terminou ou parou com erro (`state.unseen`, limpo ao abrir). O evento `run` com `running: false` leva `outcome` (`completed`, `aborted`, `error`) nas execuções, não na compactação. `Notifier` só avisa com a janela **fora** de foco e `prefs.notifications` diferente de `false`. **A notificação leva o título da conversa e uma frase fixa, nunca conteúdo.** Interromper não notifica; o clique emite `open-thread`. **Não verificado:** o aviso nativo de cada sistema operacional.
- O painel do projeto tem 360 px e abas numa linha própria, que não cabem ao lado dos controles da janela do Windows. Abaixo de 1100 px só abre quando pedido; até 980 px flutua sobre a conversa.

## Convenções

- Textos da interface e documentação em português do Brasil. Código e comentários em inglês.
- Instruções enviadas aos modelos ficam em inglês, em `src/main/agent/context.ts`, e pedem resposta no idioma do usuário.
- Mudança de comportamento leva teste. Fluxo visível na tela leva teste em `tests/e2e/app.spec.ts`.
- Antes de considerar pronto: `npm run typecheck`, `npm test` e `npm run test:e2e`.
- **Este arquivo precisa caber em 32 mil caracteres** (um teste confere): histórico vai para `docs/estado-do-projeto.md`, e detalhes de um assunto, para `docs/`.

## O que não foi verificado

O que já foi feito, o histórico do que foi verificado e as falhas intermitentes em aberto estão em `docs/estado-do-projeto.md`. Registre lá cada nova verificação, com data e versão.

- **Modelos reais editando arquivos:** só o Nemotron 3 Ultra (NVIDIA) chamou `edit_file`, num projeto de dois arquivos. Ninguém chamou `write_file`, e faltam um projeto de verdade e os modelos da Anthropic, OpenAI e Gemini. Continua o maior risco.
- **Ferramentas com Anthropic e Gemini, e troca de modelo com ferramentas no meio:** nunca rodaram contra a API real.
- **Anexos em APIs reais:** o envio foi provado até o pedido ao servidor simulado. A resposta real de um modelo a uma imagem ou PDF ainda falta.
- **Mensagem de commit com um modelo real.**
- **Força do modelo nas APIs reais:** em especial os níveis do Gemini.
- **Atalhos de MCP (Chrome, Claude Code e Codex):** não testados; vêm de pesquisa (detalhes em `docs/estado-do-projeto.md`).
- **GitHub CLI real:** só a CI (`run list`, `run view --log-failed`), `pr diff` e a API de comentários rodaram contra o GitHub. Issues, `pr view`, criar PR e publicar revisão, só com o substituto. Nenhum modelo real revisou PR nem consertou a CI.
- **Fetch, pull e push em um remoto de verdade:** os testes usam um repositório local como remoto, inclusive "Guardar, trazer e reaplicar".
- **MCP por HTTP e SSE:** só o transporte stdio foi exercitado contra um servidor real.
- **Fallback de recusa:** só o formato do pedido foi testado, não a resposta real da API.
- **macOS:** o app nunca rodou nele. **Linux:** só os testes automáticos rodaram; não há instalador nem uso manual.
- **Workflow de site, e atualizador entre versões instaladas:** nunca conferidos; o de release já rodou no GitHub (histórico e falhas em `docs/estado-do-projeto.md`). O app não é assinado.
- **Terminais no macOS e Linux:** o painel foi pensado para PowerShell, e o `node-pty` só foi exercitado pelos testes.
- **Processos e prévia:** nenhum modelo real usou as ferramentas novas nem recebeu imagem em resultado de ferramenta. No Windows, só os testes da CI, sem uso manual.
- **Cache com APIs reais:** `cache_write_tokens` da OpenAI, o sistema como mensagem `developer` e as medições de cache da aba Atividade só rodaram contra o servidor simulado, que não informa cache.

## O que falta

Em ordem de prioridade:

1. **Testar a edição com mais modelos reais,** num projeto de verdade e com Anthropic, OpenAI e Gemini (o Nemotron 3 Ultra já editou um projeto mínimo). Vem primeiro porque pode invalidar partes do que já existe.
2. **Desfazer alterações.** Pontos de restauração para reverter o que um modelo mudou, inclusive sem Git. Sem isso, ninguém deixa um agente editar sem supervisão.
3. **Conversas longas.** A compactação manual existe (ADR 0002). Falta compactar sozinho por perfil, modelo barato para o resumo, compactar dentro de uma execução, desfazer uma compactação e validar a qualidade do resumo com modelo real. Um subagente de exploração só de leitura, num modelo mais barato, está proposto em `docs/adr-0003-subagentes.md` e espera o item 1. O que falta sobre cache e tokens (limpar resultados antigos de ferramentas, cache de 1 hora, ferramentas MCP sob demanda) está em `docs/desempenho-e-tokens.md`.
4. **Chrome de primeira classe.** Validar os atalhos e avaliar uma extensão própria, com permissão por site. A prévia do app (ADR 0005) já cobre o servidor local do projeto.
5. **Sandbox para comandos.** Hoje um comando aprovado roda com as permissões do usuário.
6. **Distribuição, o que falta.** Assinar o app e validar macOS e Linux.
7. **Uso pelo terminal.** Uma versão em linha de comando sobre o mesmo núcleo, porque é onde boa parte dos devs trabalha.
8. **Git mais completo.** Merge e rebase com conflitos no painel (hoje só a reaplicação depois do pull tem esse fluxo), responder a comentários de revisão e editar arquivos direto no painel.
9. **OAuth para MCP remoto.** Hoje só há cabeçalhos fixos, e muitos servidores remotos exigem OAuth.
10. **Outros tipos de modelo.** Geração de imagem, áudio e vídeo. Faz parte do pedido original de reunir todos os tipos de modelo.
11. **Mais conexões nativas.** Amazon Bedrock, Vertex AI e Azure, que hoje dependem de um gateway compatível, além de suporte ao proxy do sistema.

**Ajustes menores:**
- O Electron avisa que `safeStorage.encryptString` e `decryptString` serão removidos. É preciso migrar para as versões assíncronas.
- A lista de modelos só aparece quando todos os provedores respondem, então um provedor lento atrasa os outros.
- O resumo de raciocínio da OpenAI não é pedido nem exibido.
- A classificação do modelo automático é simples e precisa ser avaliada com uso real.
- `window.uni`, `UniApi` e `UniEvent` são nomes internos que vieram do nome antigo do projeto.

## Decisões em aberto

- **Protótipos de tela:** o foco está definido: prototipar telas do sistema de cada projeto (site, aplicativo, painel administrativo), com o design system a serviço disso e acabamento premium por padrão. A proposta está em `docs/adr-0004-prototipos-de-tela.md`. Espera o item 1 de "O que falta" e ainda não tem lugar na ordem de prioridades.
- **Licença:** o repositório é público e não tem licença, então ninguém pode usar o código legalmente. Precisa ser escolhida antes de divulgar.
- **Nome:** "Claudio" é muito parecido com "Claude", marca da Anthropic, e o produto é neutro entre fornecedores. Vale consultar um especialista em marcas antes de divulgar. O `README.md` já diz que o projeto é independente.
