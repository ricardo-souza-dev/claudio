# Organização do código

Mapa de pastas e arquivos, com o que cada um tem. Fica fora do `CLAUDE.md` para que ele caiba inteiro no prompt de sistema, porque o Claudio corta arquivos de instrução em 32 mil caracteres. As regras de que o código depende continuam no `CLAUDE.md`.

| Caminho | O que tem |
|---|---|
| `src/shared/types.ts` | Formato canônico da conversa e contrato entre os processos (`UniApi`, `UniEvent`) |
| `src/shared/spending.ts`, `src/renderer/src/SpendingTab.tsx` | Gastos por dia, semana, mês, projeto e tarefa (Ajustes → Gastos; regras em `docs/gastos.md`) |
| `src/shared/usage.ts` | Soma de tokens, contexto em uso e custo estimado (`effectivePrice` escolhe a faixa de preço pelo tamanho do prompt), o cache que a última resposta deixou (`promptCacheOf`) e o aviso de faixa de preço (`tierNotice`) |
| `src/shared/auto-model.ts` | Escolha automática de modelo e estimativas de custo e tempo |
| `src/shared/model-guide.ts` | O que o seletor diz de cada modelo: empresa, uso indicado, parâmetros e para que serve melhor (`modelGuide`, `formatParameters`), e nomes legíveis para IDs crus (`displayName`) |
| `src/main/index.ts` | Janela, segurança do Electron e canais IPC |
| `src/main/store.ts` | Chaves criptografadas, preferências e conversas em JSON |
| `src/main/models.ts` | Lista de modelos de todos os provedores conectados |
| `src/main/model-facts.ts` | Limites, preços e capacidades vindos do models.dev |
| `src/main/project.ts` | Raiz do projeto e contexto geral enviado aos modelos |
| `src/main/git.ts` | Tudo que o painel faz com `git` e a criação de PR pelo `gh`, inclusive achar submódulos e outros repositórios |
| `src/main/github.ts`, `src/shared/github.ts` | GitHub pelo `gh` (`GitHubService`): CI, issues, dados de PR e publicação da revisão; em `shared`, estado das verificações, leitura do diff com números de linha (`parsePrDiff`, `commentable`), limpeza do log da CI (`cleanFailedLog`) e os textos que vão para a caixa de mensagem |
| `src/main/review-drafts.ts` | Rascunhos de comentários de revisão, da pessoa e do agente, até a publicação (`ReviewDrafts`) |
| `src/main/commit-message.ts` | Mensagem de commit escrita por um modelo |
| `src/main/terminals.ts` | Terminais interativos (node-pty) operados só pela pessoa |
| `src/main/environment.ts` | Ambiente dos terminais e dos processos, sem chaves e sem variáveis do Electron e do Claudio |
| `src/main/processes.ts`, `src/shared/processes.ts` | Processos que ficam rodando (`ProcessService`) e, em `shared`, a detecção do endereço local pela saída (`detectLocalUrl`) |
| `src/main/app-preview.ts`, `src/shared/app-preview.ts` | Prévia do app (`PreviewService`): vista nativa isolada, posição, larguras, console, rede e captura; em `shared`, o estado e os endereços aceitos (`previewAddress`) |
| `src/main/notifications.ts` | Notificações do sistema: quando avisar e o que dizer (`Notifier`) |
| `src/main/updates.ts` | Política de atualização (`electron-updater`), testável sem o GitHub |
| `src/main/attachments.ts` | Anexos guardados fora do arquivo da conversa |
| `src/main/agent/compaction.ts`, `src/shared/compaction.ts` | Compactação: onde cortar, o que o modelo recebe (`viewOf`) e o pedido do resumo |
| `src/main/restore.ts` | Cópias do conteúdo anterior por hash e desfazer alterações do agente |
| `src/main/activity.ts`, `src/shared/activity.ts` | Registro de atividade (um JSONL de acréscimo por conversa) e, em `shared`, os tipos, `summarizeActivity` e `describeEntry` |
| `src/renderer/src/ActivityTab.tsx` | Aba Atividade do painel do projeto |
| `src/main/providers/catalog.ts` | Provedores prontos e escolha do adaptador |
| `src/main/providers/history.ts` | Regras de contexto: chamadas sem resposta, histórico em texto e ids |
| `src/main/providers/anthropic.ts` | Protocolo Anthropic Messages |
| `src/main/providers/openai-responses.ts` | Protocolo OpenAI Responses |
| `src/main/providers/openai-chat.ts` | Servidores compatíveis com OpenAI |
| `src/main/providers/gemini.ts` | Protocolo Google Gemini |
| `src/main/agent/runner.ts` | Ciclo do agente e permissões em ação |
| `src/main/agent/context.ts` | Prompt de sistema e arquivos de instrução do projeto |
| `src/main/tools/builtin.ts` | Ferramentas de arquivo, busca, comando e lista de tarefas |
| `src/shared/powershell.ts` | Tradução do bash que os modelos escrevem (`&&`, `||`, `/dev/null`, `\` no fim da linha) para o Windows PowerShell 5.1: script para comandos e processos (`translateForPowerShell`) e linhas curtas para o terminal (`translateForTerminal`) |
| `src/main/tools/app-tools.ts` | Ferramentas do agente para processos e prévia (ADR 0005) |
| `src/main/tools/github-tools.ts` | Ferramentas do agente para ler a CI e PRs e rascunhar comentários de revisão (ADR 0006) |
| `src/main/tools/mcp.ts` | Cliente MCP, inclusive as imagens dos resultados (`mcpResult`) |
| `src/main/skills.ts`, `src/shared/skills.ts` | Skills (ADR 0007): as pastas e a precedência (`skillFolders`, `discoverSkills`), a leitura do `SKILL.md` (`parseSkillFile`, `skillOf`) e o `/nome` de uma mensagem (`invokedSkill`, `withArguments`); em `shared`, o que a tela vê (`SkillInfo`), as origens (`SKILL_SOURCES`) e o menu `/` (`slashQuery`, `slashMatches`). O índice e o texto que vai aos modelos ficam em `agent/context.ts` |
| `src/main/tools/skill-tool.ts` | A ferramenta `use_skill`: instruções, pasta e arquivos de uma skill |
| `src/main/tools/types.ts` | Interface das ferramentas e regra de permissão |
| `src/preload/index.ts` | Ponte estreita entre a interface e o processo principal |
| `src/renderer/src/App.tsx` | Estrutura da tela, projetos, fila e modelo automático |
| `src/renderer/src/Composer.tsx` | Caixa de mensagem, anexos, modelo, força e permissões |
| `src/renderer/src/ModelPicker.tsx` | Seletor de modelos, com recomendação e estimativas |
| `src/renderer/src/ChangesPanel.tsx` | Arquivos alterados pelo agente e botões de desfazer |
| `src/renderer/src/Welcome.tsx`, `starters.ts` | Tela da conversa vazia e da escolha de projeto: marca no fio, contexto do projeto e sugestões que só preenchem a caixa de mensagem (`welcomeStarters` muda com as alterações do Git) e o card de design system (`designSystemStarter`: sem `DESIGN.md` na raiz, com projeto vazio ou sinais de interface na raiz ou um nível abaixo) |
| `src/shared/instructions.ts` | Nomes dos arquivos de instrução lidos no prompt de sistema e mostrados na tela vazia |
| `src/renderer/src/yes-no.ts` | Se a resposta termina com uma pergunta de sim ou não, que ganha os botões Sim e Não |
| `src/renderer/src/LivePanel.tsx` | Tarefas, status e fila durante a execução |
| `src/renderer/src/ContextMeter.tsx` | Medidor de contexto, tokens e custo |
| `src/renderer/src/ProjectPanel.tsx` | Painel direito: Git, PRs, arquivos e visualizador |
| `src/renderer/src/CodeEditor.tsx` | Editor de texto do visualizador: números de linha, Tab e recuo automático |
| `src/renderer/src/GitHubSections.tsx`, `ReviewDialog.tsx`, `PanelSection.tsx` | Seções de CI e issues do painel Git, a janela de revisão de PR com comentários na linha e a seção recolhível que os painéis usam |
| `src/renderer/src/ProfilePicker.tsx`, `EffortPicker.tsx` | Perfil (econômico, equilibrado, desempenho) e força do modelo |
| `src/renderer/src/TerminalPanel.tsx` | Painel de terminais, ao lado do painel do projeto |
| `src/renderer/src/PreviewPanel.tsx` | Painel Prévia: processos, barra de endereço, larguras e console; a página é a vista nativa que o processo principal põe sobre a área reservada |
| `src/renderer/src/columns.ts`, `ColumnResizer.tsx` | Largura das colunas laterais arrastando a borda (`prefs.columnWidths`): limites por coluna, conversa com no mínimo 400 px (as colunas alargadas cedem sem mudar o que foi salvo) e, abaixo de metade do mínimo, a barra lateral compacta (`prefs.sidebarCompact`) e os painéis fecham. Painéis flutuantes não têm borda |
| `src/renderer/src/Settings.tsx`, `Updates.tsx` | Ajustes, a aba Plugins (conectores MCP e skills) e atualizações |
| `resources/` | Ícones, gerados por `scripts/make-icons.mjs` |
| `site/`, `scripts/build-site.mjs`, `vercel.json` | Site estático, com downloads lidos do GitHub Releases |
| `.github/workflows/` | `release.yml` (instalador Windows por tag `v*`) e `site.yml` (Pages) |
| `scripts/upload-release.ps1`, `build-project-win.ps1` | Rascunho único de release, com assets conferidos por tamanho e SHA-256 |
| `docs/distribuicao.md` | Site, instaladores, atualizações e como publicar |
| `tests/fixtures/mock-llm.ts` | Servidor local que simula os quatro protocolos e o catálogo de modelos |
| `tests/fixtures/mcp-server.mjs` | Servidor MCP real usado nos testes |
| `tests/fixtures/fake-gh.mjs` | Substituto do GitHub CLI usado nos testes |
