# Estado do projeto

O que já foi feito e o histórico do que foi verificado, com data. Saiu do `CLAUDE.md` para que ele caiba inteiro no prompt de sistema, porque o Claudio corta arquivos de instrução em 32 mil caracteres. O que ainda não foi verificado, as prioridades e as decisões em aberto continuam no `CLAUDE.md`.

## O que já foi feito

**Modelos**
- 12 provedores prontos: Anthropic, OpenAI, Google Gemini, xAI, DeepSeek, Mistral, Groq, Together AI, OpenRouter, COM4, Ollama e LM Studio
- Provedores personalizados em qualquer um dos quatro protocolos, sem escrever código
- Troca de modelo no meio da conversa, com histórico, instruções e ferramentas preservados
- Modelo automático ou manual, e força do modelo de Baixa a Máxima
- Seletor que recomenda um modelo e mostra custo, força e tempo aproximados, com velocidade medida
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

## O que foi verificado

**Verificado no Windows (até 2026-11-07):** 144 testes de unidade e integração e 14 de ponta a ponta no Electron real, passando pelos SDKs oficiais contra o servidor simulado, com `git` real em repositórios temporários. Também foram confirmados `npm ci` em pasta vazia e `npm run dev`.

**Verificado em Linux (container de nuvem, 2026-11-22, versão 1.0.18):** `npm run typecheck` sem erros. `npm test`: 193 passaram e 22 foram pulados (os do script de release e do upload, que exigem Windows PowerShell). `npm run test:e2e` com `xvfb-run`: 27 passaram, 1 foi pulado (scripts PowerShell) e 1 falhou, o de MCP (veja abaixo). Os testes e2e do Linux provam a interface no Electron real, não o uso do app por uma pessoa.

**Verificado em Linux (container de nuvem, 2026-12-09, versão 1.2.2 mais a prévia do app):** `npm run typecheck` sem erros. `npm test`: 358 passaram e 22 foram pulados (PowerShell). `npm run test:e2e` com `xvfb-run`: 48 passaram e 1 foi pulado (PowerShell). O teste novo da prévia inicia o servidor de um projeto pelo painel, confere que a página abre sozinha dentro da janela com a largura certa, que o erro de console e o 404 aparecem com contador, que a largura de 390 px chega à página, que um diálogo esconde a vista, e que o agente (Anthropic simulado) recebe a captura como imagem, lê o console, inicia um processo com aprovação e reabre o painel. Uma captura da tela do `xvfb` confirmou a página desenhada sobre o painel. Nada disso rodou com modelo real, no Windows ou no macOS.

**Com APIs reais, feito pelo usuário:** listagem de modelos da Anthropic (13) e da OpenAI (50). O gpt-4o e o gpt-6.1-sol, pelo protocolo Responses, chamaram `list_dir`, `read_file`, `search`, `run_command` e `update_plan` (64 chamadas, todas com resultado gravado), contadas nas conversas salvas.

**Release pelo disparo manual:** rodou no GitHub com rascunho (v1.1.0 e v1.1.1, 2026-12-07/08, ambas ainda como rascunho). Na v1.1.1 o passo de publicar foi pulado, provavelmente porque o campo ficou em `rascunho`; o log não mostrava o valor, então o passo "Conferir versão" passou a escrevê-lo.

## Falhas intermitentes em aberto

**MCP:** em `MCP: a real server becomes available to any model, with approval`, a suíte completa no Linux falhou uma vez em `getByText('2 ferramentas')` no passo em que o app é reaberto e o servidor MCP salvo precisa reconectar (`tests/e2e/app.spec.ts:804`). Sozinho, o teste passou 3 de 3. A causa não foi investigada: pode ser corrida na reconexão sob carga ou o tempo de 20 s. Se aparecer em uso real, o sintoma seria o servidor não voltar depois de reabrir o app.

**Ctrl+K:** em `one thread through four providers`, o `Ctrl+K` não abriu a busca de modelos uma vez na suíte completa. A causa não foi identificada. O erro não voltou em 40 repetições, e agora o teste registra o estado da tela se falhar.
