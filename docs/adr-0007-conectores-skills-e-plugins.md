# ADR 0007: Conectores, skills e plugins

Status: proposto (2026-12-10). Escopo e ordem decididos em 2026-12-10 (seção seguinte). A fase 1, skills e menu `/`, foi implementada no mesmo dia (veja "Fase 1 implementada"). Conectores com login, ferramentas sob demanda e plugins ainda não existem.

## Decisões tomadas (2026-12-10)

1. **Skills de outras ferramentas começam ligadas.** O Claudio lê `~/.claude/skills/`, `~/.agents/skills/` e as pastas de skills do projeto sem pedir, porque são arquivos da própria pessoa, como os arquivos de instrução que já vão no prompt. Ajustes → Plugins mostra de onde veio cada skill e tem um botão para desligar cada origem.
2. **Hooks de plugin ficam fora da primeira versão.** Voltam a ser avaliados depois do sandbox (item 5 de "O que falta") ou com uma confirmação por hook na instalação. Antes disso, contar quantos plugins publicados dependem de hooks.
3. **Ordem.** O teste com modelos reais (item 1 de "O que falta") vem primeiro. Só as skills com o menu `/` andam ao mesmo tempo que ele, porque mexem pouco no Runner. Depois vêm os conectores com OAuth e os plugins. As ferramentas sob demanda só entram se a aba Atividade mostrar que as definições das ferramentas pesam.
4. **O catálogo começa com Linear, Sentry e Notion.** São muito usados por devs, e a pesquisa indica que os três têm servidor MCP remoto com OAuth e plano grátis, o que permite testar o login sem custo. Isso precisa ser conferido junto com os endereços. Figma, Atlassian, Supabase, Vercel, Stripe e Slack entram depois, cada um conferido na documentação do fornecedor. O GitHub fica para depois, porque o Claudio já cobre CI, issues e PRs pelo `gh`.

## Fase 1 implementada (2026-12-10)

Skills e menu `/`, como na seção 1, com estas diferenças e acréscimos:

- **Registro de atividade:** a entrada `skill` só é gravada quando a pessoa usa `/nome`. Quando o modelo carrega uma skill, a entrada `tool` de `use_skill` já registra o nome.
- **Argumentos:** só `$ARGUMENTS` e `$ARGUMENTS[N]` são trocados. `$N` sozinho fica como está, porque trechos de shell nas instruções usam `$1`.
- **Campos a mais do Claude Code:** `when_to_use` vai junto da descrição, e `user-invocable: false` tira a skill do menu `/`.
- **A aba Plugins** já substitui "Ferramentas MCP". "Adicionar" oferece "Servidor MCP" (o JSON e os atalhos de antes) e "Nova skill", que cria o `SKILL.md` na pasta do Claudio e abre no editor do sistema. Os conectores da lista são os servidores MCP de hoje, ainda sem botão de ligar e desligar, catálogo ou login, que vêm na fase 2.
- **Testes:** `CLAUDIO_HOME_DIR` troca a pasta pessoal, e o e2e a aponta para a pasta de dados do teste, para as skills de quem roda os testes não entrarem.
- **Não verificado:** um modelo real escolhendo uma skill pela descrição, "Nova skill" e o botão de abrir no editor (o e2e não abre o editor do sistema), e as pastas no macOS e no Linux.
- As telas desenhadas antes da implementação ficaram em `.preview/prototipos/claudio-plugins.html`, fora do Git.

## Contexto

O Claude Desktop organiza suas extensões em três tipos ([documentação da Anthropic](https://claude.com/docs/extend/overview)):

- **Conector:** uma conexão com um servidor MCP, com uma ficha na tela (nome, ícone, editora) e um jeito de entrar na conta do serviço. Todo conector é MCP.
- **Skill:** uma pasta com `SKILL.md`, instruções que o modelo carrega quando o pedido precisa delas. Não acessa dados sozinha.
- **Plugin:** um pacote instalável que junta skills, conectores, comandos e agentes. Nem todo plugin tem conector.

### O que o Claudio já tem

- Cliente MCP por stdio e HTTP (com queda para SSE), configurado colando o JSON `mcpServers` em Ajustes → Ferramentas MCP, com atalhos prontos (Chrome, Chrome DevTools, Claude Code, Codex, sistema de arquivos) que só preenchem esse JSON (`MCP_PRESETS` em `Settings.tsx`).
- A lista inteira de servidores fica cifrada num blob só (`SettingsFile.mcp`). A tela recebe só os nomes dos segredos.
- Toda ferramenta MCP tem risco `external` e pede confirmação. A anotação de "só leitura" do servidor é ignorada de propósito.
- MCP remoto só com cabeçalhos fixos. Sem OAuth (item 9 de "O que falta"), sem reconexão automática, sem resources e prompts do MCP.
- Nada de skills, comandos de barra ou plugins. Subagentes só existem como proposta (ADR 0003).

### Regras do código que esta proposta precisa respeitar

- **Unicidade:** o que for instalado vale para qualquer modelo, inclusive os que não têm MCP nem skills próprios.
- **O prompt de sistema é escrito uma vez por conversa** (`thread.system`) e o histórico só cresce. Qualquer coisa que entre no prompt congela com ele.
- **A lista de ferramentas é montada a cada execução e ordenada por nome** (`runAgent`). Um servidor que conecta insere ferramentas no meio da lista, e isso muda o prefixo do cache do provedor. Por isso as ferramentas do GitHub ficam sempre na lista.
- `read_file` e as outras ferramentas de arquivo ficam presas à pasta do projeto (`resolveInside`).
- Toda chamada de ferramenta precisa de resposta, os argumentos são validados com Ajv, e nos modos Plano e Somente leitura só roda o que está em `READ_ONLY_TOOLS`.

### O que já existe fora do Claudio

Os devs que o Claudio quer atrair já têm skills e plugins escritos para outras ferramentas:

- Skills no padrão aberto Agent Skills ([especificação](https://agentskills.io/specification)), em `.claude/skills/` e `~/.claude/skills/` (Claude Code) e em `.agents/skills/` e `~/.agents/skills/` (Codex e outros).
- Plugins e marketplaces no formato do Claude Code ([plugins](https://code.claude.com/docs/en/plugins-reference), [marketplaces](https://code.claude.com/docs/en/plugin-marketplaces)).

Ler esses formatos é a mesma ideia de ler `AGENTS.md`, `CLAUDE.md` e `GEMINI.md`: o que foi escrito para uma ferramenta passa a valer para todos os modelos.

## Decisão proposta

### Nomes na tela

- **Conector** passa a ser o nome de todo servidor MCP. O JSON colado continua existindo, como "Servidor MCP (avançado)".
- A aba **Ferramentas MCP** de Ajustes vira **Plugins**, como no Claude Desktop: busca, filtros **Todos**, **Conectores** e **Skills**, e o botão **Adicionar**.
- Cada linha mostra ícone, nome, descrição, tipo e origem ("Conector · Por Notion", "Skill · Projeto", "Skill · Plugin superpowers"), estado e um botão de ligar e desligar.

### 1. Skills

**Formato.** O padrão Agent Skills: `name` (minúsculas, números e hífens, até 64 caracteres, igual ao nome da pasta) e `description` (até 1024 caracteres) no frontmatter YAML, instruções no corpo, e pastas opcionais `scripts/`, `references/` e `assets/`. Do Claude Code, o Claudio lê também:

- `disable-model-invocation: true`: a skill não entra no índice e só roda pelo menu `/`.
- `argument-hint` e `$ARGUMENTS` (com `$ARGUMENTS[N]` e `$N`), para skills chamadas com argumentos.

São ignorados: `allowed-tools` (nunca dispensa confirmação, pela mesma razão que a anotação de só leitura do MCP é ignorada), os campos que pedem subagente e os hooks no frontmatter.

**Onde o Claudio procura.** Só nestas pastas, um nível abaixo (`<pasta>/<nome>/SKILL.md`):

| Origem | Pastas |
|---|---|
| Você | `<userData>/skills/`, `~/.agents/skills/`, `~/.claude/skills/` |
| Projeto | `.agents/skills/` e `.claude/skills/` na raiz do projeto |
| Plugin | `skills/` e `commands/` de cada plugin ligado, com o nome `plugin:skill` |

- Todas as origens começam ligadas (decisão 1).
- Com o mesmo nome, a skill da pessoa vence a do projeto. Assim, um repositório clonado não substitui uma skill em que a pessoa confia. A que perdeu aparece na tela como "substituída".
- Cada origem e cada skill podem ser desligadas (`Preferences.skillSources`, `Preferences.disabledSkills`).
- As skills do projeto têm a mesma confiança dos arquivos de instrução, que já vão no prompt.

**Como o modelo fica sabendo.** No primeiro envio, `buildSystemPrompt` acrescenta um índice `<available_skills>` com nome, origem e descrição de cada skill ligada, depois dos arquivos de instrução e antes da memória.

- O índice congela com `thread.system`. `Thread.skills` guarda o que foi listado (nome, origem, caminho e hash do `SKILL.md`), como `thread.contextFiles` faz com os arquivos de instrução.
- Uma skill nova só aparece em conversas novas, como a memória. A tela diz isso.
- O índice tem um teto fixo de caracteres (16 mil, a calibrar). Acima dele, as descrições são encurtadas e depois omitidas, os nomes ficam, e a conversa avisa, como faz com arquivo de instrução cortado. O teto não pode depender do modelo, porque o prompt é o mesmo para todos.

**A ferramenta `use_skill`.** Campos `name` e, opcionalmente, `file`.

- Risco `read`, entra em `READ_ONLY_TOOLS` (funciona no modo Plano) e fica sempre na lista, para ela não mudar no meio da conversa.
- Sem `file`, devolve o corpo do `SKILL.md` sem o frontmatter (até 32 mil caracteres, o limite dos arquivos de instrução), o caminho absoluto da pasta da skill e a lista dos arquivos dela.
- Com `file`, lê um arquivo de texto da pasta da skill, com `resolveInside` nessa pasta, a regra de arquivos sensíveis e o limite de 1 MB dos anexos de texto.
- Scripts da skill rodam por `run_command`, que continua pedindo confirmação.
- O conteúdo entra no histórico uma vez, como resultado de ferramenta, e não muda depois. Uma skill apagada depois de listada devolve "indisponível".
- Uma ferramenta própria evita abrir `read_file` para pastas fora do projeto.

**Chamar pelo menu `/`.** Uma `/` no começo da caixa de mensagem abre a lista de skills e comandos, com `argument-hint`.

- Ao enviar `/nome argumentos`, o corpo da skill, já com os argumentos, vai na própria mensagem da pessoa como uma parte com `appContext: 'skill'`, gravada como está e nunca reexpandida.
- Funciona também com modelos sem ferramentas, porque o histórico em texto (`flattenHistory`) leva a parte junto.
- A tela mostra "/nome" com o conteúdo recolhido. A mensagem continua abrindo tarefa e entrando em Gastos como hoje.

**Registro de atividade.** Nova entrada `type: 'skill'`: nome, origem e se foi o modelo ou a pessoa que chamou. Nunca o conteúdo.

**Criar uma skill.** "Adicionar → Skill" cria `<userData>/skills/<nome>/SKILL.md` com o frontmatter preenchido e abre o arquivo no editor, ou importa uma pasta.

**Dependência nova:** um leitor de YAML (o pacote `yaml`, sem dependências), porque o frontmatter aceita mapas e textos de várias linhas.

### 2. Conectores

Constrói em cima do `McpManager`, sem trocar o que já funciona.

**Catálogo.** `src/shared/connectors.ts` com id, nome, editora, descrição, ícone local (a CSP bloqueia imagens remotas), transporte, endereço ou comando, tipo de entrada (`oauth`, `token` ou nenhum) e link da documentação.

- Começa com Linear, Sentry e Notion, além dos atalhos de hoje (decisão 4). Figma, Atlassian, Supabase, Vercel, Stripe e Slack vêm depois, e o GitHub fica por último, porque o `gh` já cobre CI, issues e PRs.
- Cada endereço é conferido na documentação do fornecedor antes de entrar, com a data registrada em `docs/estado-do-projeto.md`. Os atalhos de hoje continuam marcados como não testados.

**Entrar com OAuth** (item 9 de "O que falta"). O SDK instalado (`@modelcontextprotocol/sdk` 1.32.2) já traz `OAuthClientProvider`, PKCE e os dois jeitos de registrar o cliente. O Claudio implementa o provedor:

- O login abre no navegador do sistema (`shell.openExternal`), nunca numa janela do app, para a pessoa ver o endereço real (RFC 8252).
- O retorno vem para `http://127.0.0.1:<porta>/callback`, aberto só durante o login. Aceita um único pedido com o `state` esperado e fecha em 5 minutos.
- Registro do cliente: Client ID Metadata Document (`clientMetadataUrl`), com o JSON publicado no site do Claudio (`site/`). Quando o servidor de autorização não aceitar, cai para o registro dinâmico (DCR).
- Tokens e dados do cliente ficam cifrados pelo `vault` num campo próprio (`SettingsFile.mcpAuth`), para a renovação do token não regravar as configurações. Nunca chegam à tela, aos logs nem ao registro de atividade.
- "Sair" apaga os tokens e os revoga quando o servidor oferece revogação.

**Estados e reconexão.**

- `McpStatus` ganha o estado `needs-auth`. Um 401 durante o uso vira "Entre de novo" em Ajustes → Plugins e um aviso na conversa, em vez de um erro que se repete.
- Reconexão automática para servidores remotos e para processos stdio que caíram, com espera crescente (1 s, 5 s, 30 s) e depois só pelo botão. Pode resolver a falha intermitente do e2e de MCP descrita em `docs/estado-do-projeto.md`.
- Ligar e desligar um conector (`McpServerConfig.enabled`) sem perder a configuração nem o login.

**Permissão.** Não muda: risco `external`, confirmação a cada uso e "Sempre nesta conversa". A anotação de só leitura continua ignorada.

**Fora desta fase:** resources e prompts do MCP. Os prompts poderiam virar itens do menu `/` depois.

### 3. Ferramentas sob demanda

Conectores como Notion e Slack trazem dezenas de ferramentas cada. Hoje todas as definições vão em todo pedido, e ligar um conector no meio da conversa muda a lista ordenada e perde o cache. `docs/desempenho-e-tokens.md` já lista o problema e pede medição antes de agir.

Proposta, ligada só quando as ferramentas MCP passarem de um limite (por exemplo 20 ferramentas, a calibrar pela aba Atividade):

- As ferramentas MCP saem da lista, e entram duas fixas.
- `find_tools {query}`: risco `read`. Devolve nome, descrição e schema das ferramentas dos conectores ligados que combinam com a busca.
- `call_tool {name, arguments}`: o risco, a confirmação e o "sempre permitir" são os da ferramenta de verdade. A prévia mostra o nome real, e o Ajv valida contra o schema real.
- A lista enviada ao modelo nunca muda. O registro de atividade grava o nome real.

Riscos: modelos usam ferramentas indiretas pior que as diretas, e o subconjunto de JSON Schema do Gemini (`toGeminiSchema`) precisa aceitar `arguments` como objeto livre. Os dois precisam de teste com modelo real.

### 4. Plugins

**Formato.** O do Claude Code: `.claude-plugin/plugin.json` (opcional), `skills/`, `commands/`, `agents/`, `hooks/hooks.json`, `.mcp.json`, e marketplaces em `.claude-plugin/marketplace.json`. Assim, plugins já publicados instalam sem que o autor escreva nada para o Claudio.

| Componente | No Claudio |
|---|---|
| `skills/` | Sim, como `plugin:skill` (seção 1) |
| `commands/` | Sim, como skills que só rodam pelo menu `/` |
| `.mcp.json` e `mcpServers` | Sim, como conectores do plugin, com `${CLAUDE_PLUGIN_ROOT}` e `${CLAUDE_PLUGIN_DATA}` trocados pelo caminho real |
| `userConfig` | Sim: formulário na instalação. Valores `sensitive` vão para o `vault`, e `${user_config.KEY}` só é trocado na configuração MCP e, sem os sensíveis, nas skills |
| `agents/` | Não, até existir subagente (ADR 0003) |
| Hooks | Não na primeira versão (decisão 2): rodariam comandos a cada evento sem a pessoa ver cada um |
| `bin/`, LSP, estilos de saída, monitores, canais, temas, workflows | Não |

A página do plugin lista o que não foi carregado, para a pessoa saber por que ele pode funcionar só em parte. O Superpowers (`obra/superpowers`), por exemplo, aparece no Claude Desktop como "Hook e skills": no Claudio, só as skills funcionariam.

**Instalação.**

- Origens: pasta local, repositório Git e marketplace por endereço Git ou `dono/repo`. O Git usa as mesmas regras de `cloneRepository` (só HTTPS e SSH, endereço depois de `--`, `GIT_TERMINAL_PROMPT=0`). As origens npm, arquivo zip e comando ficam de fora, porque rodam código na instalação.
- A cópia fica em `<userData>/plugins/<nome>/<commit>/`, presa ao commit. Os dados do plugin ficam em `<userData>/plugin-data/<nome>/` e sobrevivem às atualizações.
- Antes de instalar, a tela lista cada comando que vai rodar na máquina (a linha completa de cada servidor stdio), cada endereço remoto, as skills e os comandos, o que vai ser perguntado e os componentes ignorados. O aviso é o de hoje: rodam com as suas permissões.
- Atualizar é só por clique, como o app. Antes de aplicar, a tela mostra o que mudou nesses mesmos itens, como um comando ou endereço novo.
- Desligar tira as skills e os comandos do menu `/` e do índice das conversas novas e desconecta os servidores MCP do plugin. Remover apaga a pasta, os dados e os tokens, com segundo clique.
- Plugins são da pessoa, não do projeto: um repositório não pode fazer o app instalar código.

### Dados que mudam

- `McpServerConfig`: `enabled`, `auth`, `catalogId` e `plugin`.
- `McpStatus`: estado `needs-auth` e a origem (catálogo, JSON ou plugin).
- `SettingsFile`: `mcpAuth` (cifrado) e o registro de plugins (origem, commit, ligado, data).
- `Preferences`: `skillSources` e `disabledSkills`.
- `Thread.skills`, `appContext: 'skill'` e a entrada de atividade `skill`.
- Conversas antigas, sem esses campos, continuam funcionando.

### Ordem

A ordem de execução segue a decisão 3, e não a numeração das seções:

1. **Skills e menu `/`** (seção 1). É a menor parte, não roda código novo na máquina, serve a qualquer modelo e é a peça principal dos plugins. Anda ao mesmo tempo que o item 1 de "O que falta" (modelos reais editando arquivos), porque mexe pouco no Runner: uma ferramenta e um índice no prompt.
2. **Conectores** (seção 2): catálogo, OAuth, `needs-auth`, reconexão, ligar e desligar, e a aba Plugins. Começa depois do item 1.
3. **Plugins** (seção 4): pasta local e Git primeiro, marketplace depois.
4. **Ferramentas sob demanda** (seção 3), só quando os números da aba Atividade pedirem. Mudam o que os modelos recebem, então também precisam do item 1 resolvido.

Depois: hooks, agentes de plugin (depois do ADR 0003), prompts do MCP no menu `/`.

### Testes

- **Unidade:** leitura do `SKILL.md` (frontmatter, regras do nome, limites), precedência entre origens, corte do índice, `use_skill` com `resolveInside` e arquivos sensíveis, leitura do manifesto de plugin e troca de variáveis, provedor OAuth contra um servidor de autorização simulado (`tests/fixtures/`) e um servidor MCP HTTP que exige token, e a reconexão.
- **E2e:** a skill aparece em Plugins, o modelo simulado chama `use_skill`, o menu `/` envia o conteúdo expandido, "Entrar" num conector com o servidor de autorização simulado (abrir o navegador trocado por variável de ambiente, como `CLAUDIO_GH_COMMAND`) e a instalação de um plugin de uma pasta local, com a tela de confirmação.
- **Com APIs reais (não verificável aqui):** um conector OAuth com uma conta de verdade, um plugin publicado do Claude Code e modelos de fornecedores diferentes escolhendo uma skill pela descrição.

## Alternativas descartadas

- **Skills nativas de cada fornecedor** (a API de Skills da Anthropic, por exemplo): valeriam para um fornecedor só, contra a unicidade.
- **Índice de skills na descrição de `use_skill`:** a descrição mudaria quando uma skill aparecesse, e o cache se perderia.
- **Abrir `read_file` para as pastas de skills:** enfraquece uma regra de segurança para ganhar pouco.
- **Formato próprio de plugin:** ninguém publicaria para ele, e os plugins que os devs já usam ficariam de fora.
- **Hooks na primeira versão:** rodam comandos sem confirmação a cada evento. Fora do modo Ignorar permissões, hoje só o comando de verificação do projeto roda assim, e ele é digitado pela própria pessoa.
- **Login OAuth numa janela do app:** a pessoa não vê o endereço, e um site falso ficaria igual ao verdadeiro.
- **Confiar em `allowed-tools` ou nas anotações do servidor:** são declarações de quem escreveu a skill ou o servidor, não da pessoa.

## Consequências

- O prompt de sistema cresce com o índice. O padrão estima uns 100 tokens por skill, e o teto fixo limita o total.
- Uma dependência nova (`yaml`).
- Plugins aumentam o código de terceiros rodando na máquina. A confirmação com a lista completa, o commit fixo e a atualização por clique reduzem o risco, mas não há sandbox (item 5 de "O que falta").
- Este ADR é o item 9 de "O que falta", que antes cobria só o OAuth para MCP remoto.

## O que falta conferir

- Os endereços MCP de cada conector do catálogo.
- Se os servidores de autorização desses conectores aceitam Client ID Metadata Document, e se aceitam retorno em `127.0.0.1` com porta variável quando o cliente é registrado assim. Fontes de terceiros dizem que uma revisão da especificação de 2026 marcou o DCR como obsoleto. Conferir na especificação antes de implementar.
- Quantos plugins publicados dependem de hooks para funcionar.
- Como modelos que não são da Anthropic escolhem skills pela descrição.

## Fontes

- [Connectors, skills, and plugins](https://claude.com/docs/extend/overview), documentação do Claude: os três tipos e como se combinam.
- [Agent Skills: especificação](https://agentskills.io/specification): campos do frontmatter, limites e carregamento em etapas.
- [Skills no Claude Code](https://code.claude.com/docs/en/skills): pastas, `disable-model-invocation`, `argument-hint`, `$ARGUMENTS` e nomes `plugin:skill`.
- [Plugin manifest reference](https://code.claude.com/docs/en/plugins-reference) e [Plugin marketplaces](https://code.claude.com/docs/en/plugin-marketplaces): layout, `userConfig`, variáveis e origens.
- [MCP Authorization, especificação 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization) e [Evolving OAuth Client Registration](https://blog.modelcontextprotocol.io/posts/client_registration/): OAuth 2.1, PKCE, Client ID Metadata Document e DCR.
- [RFC 8252, OAuth para apps nativos](https://www.rfc-editor.org/rfc/rfc8252): navegador do sistema e retorno por loopback.

Conteúdo das fontes reescrito com outras palavras, por restrições de licença.
