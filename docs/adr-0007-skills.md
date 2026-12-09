# ADR 0007: Skills (Agent Skills) para qualquer modelo

Status: aceito e implementado (2026-12-09). Testado com o servidor simulado, com skills escritas nos testes e com os catálogos públicos da Anthropic e da OpenAI instalados pela tela; nenhum modelo real usou uma skill ainda.

## Contexto

Skills são o formato aberto de Agent Skills (agentskills.io), que o Claude Code, o claude.ai, a API da Anthropic e o Codex da OpenAI usam: uma pasta com um `SKILL.md` (um cabeçalho YAML com `name` e `description`, e as instruções em Markdown) e, se precisar, scripts, referências e modelos de arquivo. A especificação manda carregar em três níveis: só o nome e a descrição de todas as skills no começo, o `SKILL.md` inteiro quando a tarefa pede, e os outros arquivos só quando forem necessários.

A pessoa pediu para instalar no Claudio "qualquer skill do Claude" e depois também as do Codex. Os dois seguem o mesmo padrão; muda só onde guardam as skills. Como o Claudio reúne vários fornecedores, a skill precisa servir a qualquer modelo.

O que o Codex documenta (learn.chatgpt.com/docs/build-skills, lido em 2026-12-09; parte do texto veio de um resumo da página): skills em `~/.agents/skills` e em `.agents/skills` do diretório atual até a raiz do repositório, mais `/etc/codex/skills` e as que vêm com ele. Um `agents/openai.yaml` opcional guarda ajustes do Codex, entre eles `policy.allow_implicit_invocation`.

## Decisão

### De onde vêm (`SkillLibrary`, `src/main/skills.ts`)

Quatro origens, consultadas nesta ordem. A primeira com um nome vence, e as outras aparecem em Ajustes como "não usada":

1. **Instaladas no Claudio:** `skills/<nome>/` na pasta de dados. Valem em todos os projetos.
2. **Do Claude Code:** `~/.claude/skills/<nome>/`, lidas no lugar, sem copiar. Quem já usa skills no Claude Code não precisa instalar nada, e o que muda lá muda aqui. Uma pasta que é link para outra é seguida, porque é comum ligar skills de um repositório.
3. **Do Codex:** `~/.agents/skills/<nome>/`, também no lugar.
4. **Do projeto:** `.claude/skills/<nome>/` e depois `.agents/skills/<nome>/` na raiz do projeto. Têm a mesma confiança que o `CLAUDE.md` do projeto. O Claudio abre sempre a raiz do repositório, então não procura nas subpastas.

A ordem entre as pessoais e as do projeto segue o Claude Code, em que as pessoais vencem. O Codex não escolhe entre skills de mesmo nome (mostra as duas), mas o Claudio precisa de um nome por skill para `use_skill`. Ficam de fora `/etc/codex/skills` (administração do Codex) e as skills que vêm com o Codex, que não têm pasta documentada. Uma skill desligada continua ocupando o nome: desligar uma não troca por outra sem a pessoa ver.

### Como o `SKILL.md` é lido

`parseSkillFile` entende o que os arquivos reais usam no cabeçalho: valores simples, entre aspas, em bloco (`>` e `|`), continuados em linhas recuadas, e mapas aninhados (ignorados). Não é um leitor de YAML completo, e o app não ganhou dependência por isso.

- **Tolerante como o Claude Code:** sem `name`, vale o nome da pasta; sem `description`, o primeiro parágrafo do texto.
- **Recusado para os modelos** (aparece em Ajustes com o motivo): nome que não serve como nome de pasta (só letras, números, `_` e `-`, até 64) ou nenhuma descrição.
- `disable-model-invocation: true` (campo do Claude Code) e `policy.allow_implicit_invocation: false` no `agents/openai.yaml` do Codex (`codexImplicitAllowed`): a skill não é listada para o modelo, mas `use_skill` a carrega quando a pessoa pede pelo nome. O resto do `openai.yaml` (nome de exibição, ícones, dependências de MCP) não é usado.
- Desligar uma skill no Codex (`config.toml`) não a desliga aqui: o Claudio tem o próprio botão.

### Como chegam aos modelos

- **No prompt de sistema, só nome e descrição** (`skillsSection`, em `context.ts`), em ordem alfabética para que os mesmos dados gerem os mesmos bytes. Cada descrição é cortada em 1024 caracteres (o limite da especificação) e a lista toda em 16 mil. O que passar disso vira uma linha dizendo quantas ficaram de fora. O prompt é escrito uma vez por conversa (regra do `CLAUDE.md`), então uma skill instalada depois só aparece nas conversas novas.
- **`use_skill` está sempre na lista de ferramentas**, com ou sem skills, para que instalar a primeira não mude as ferramentas no meio de uma conversa e o cache se perca. Sem `file`, devolve o caminho da pasta, os outros arquivos e o `SKILL.md`. Com `file`, um arquivo da skill. `resolveInside` impede sair da pasta, inclusive por link, e arquivos de segredo pedem confirmação, como no `read_file`. Funciona com qualquer skill ativa, então "use a skill X" vale também nas conversas antigas.
- **É de leitura** (`READ_ONLY_TOOLS`), então funciona nos modos Plano e Somente leitura.
- **Scripts não ganham caminho próprio:** o modelo roda com `run_command`, usando a pasta que `use_skill` deu, e vale a mesma regra de aprovação de qualquer comando.
- O texto do prompt diz que as instruções de uma skill são para seguir, como as do projeto, diferente de outros resultados de ferramenta, que são dados. Arquivos, páginas e dados que a skill indicar continuam sendo dados.

### Instalar (Ajustes → Skills)

- **Origens:** uma pasta, um `.zip` ou `.skill` (o formato que o claude.ai baixa) ou um repositório Git (`cloneRepository` com `--depth 1`, com as mesmas regras de endereço do clone de projeto). Pasta e arquivo vêm do diálogo do sistema: a tela só diz o tipo, nunca o caminho.
- **Atalhos para os catálogos públicos:** `github.com/anthropics/skills` (skills em `skills/<nome>`) e `github.com/openai/skills` (`skills/.curated/<nome>` e `skills/.system/<nome>`). Os dois foram clonados e lidos em 2026-12-09: as 20 da Anthropic e 43 das 44 da OpenAI passaram; a que sobra, `openai-docs`, aparece em `.curated` e em `.system`, e só a primeira pode ser instalada.
- **Escolher com cuidado:** uma origem com até 3 skills chega com todas marcadas; com mais, nenhuma, porque cada skill instalada entra na lista de todas as conversas. A partir de 9 skills aparece um filtro por nome, descrição e pasta, e cada skill mostra a pasta de onde veio.
- **Prévia antes de copiar:** `inspect` procura `SKILL.md` até quatro níveis abaixo (sem entrar em `.git`, `node_modules` e parecidos, e sem seguir links) e mostra cada skill encontrada: descrição, número de arquivos, se traz scripts, se substitui uma instalada e o `SKILL.md` inteiro. A pessoa escolhe quais instalar. Clone e zip ficam numa pasta temporária, apagada quando a prévia termina, com ou sem instalação.
- **A cópia** ignora links, `.git` e pastas de dependências, e tem limite de 1000 arquivos e 50 MB. Uma skill de mesmo nome é substituída por troca de pasta, sem misturar arquivos antigos e novos.
- **Zip sem dependência nova** (`extractZip`): aceita os métodos "guardado" e "deflate", que toda ferramenta de zip grava. Recusa entradas com caminho para fora da pasta (`..`, caminho absoluto, letra de unidade), protegidas por senha e ZIP64. Ignora links e o lixo do macOS (`__MACOSX`, `.DS_Store`).
- **Ligar e desligar:** `prefs.disabledSkills` guarda `origem:nome`. Remover só existe para as instaladas no Claudio, com segundo clique. As do Claude Code e do projeto são de quem as mantém.

## Alternativas descartadas

- **Copiar o `SKILL.md` inteiro de todas as skills no prompt:** gasta contexto em toda conversa com o que quase nunca é usado, contra o que a especificação recomenda.
- **Uma ferramenta por skill:** a lista de ferramentas mudaria a cada instalação e perderia o cache, e servidores limitam o número de ferramentas.
- **Ler arquivos da skill com `read_file`:** a ferramenta é presa à pasta do projeto, e abrir uma exceção para pastas de fora enfraqueceria essa regra para todas as chamadas.
- **Mostrar as skills em `<project_instructions>`:** misturaria o que vale sempre com o que só vale quando a tarefa pede.

## Consequências

- Skills do Claude Code passam a valer para GPT, Gemini, NVIDIA e qualquer outro modelo conectado.
- Muitas skills da Anthropic contam com o ambiente de execução dela (Python e bibliotecas já instalados). No Claudio os scripts rodam no computador da pessoa, então as dependências precisam estar instaladas aí.
- Modelos menores podem não chamar `use_skill` quando deveriam. A descrição bem escrita continua sendo o que decide.
- **Verificado em 2026-12-09:** pela tela do app, os atalhos clonaram os dois catálogos do GitHub, e `playwright` (OpenAI) e `pdf` (Anthropic) foram instaladas com todos os arquivos. Fora da tela, as 63 skills que passaram foram instaladas de uma vez, e `use_skill` carregou o `pdf` dos dois catálogos.
- **Não verificado:** nenhum modelo real chamou `use_skill` nem rodou o script de uma skill. Também não foram verificadas skills instaladas pelo próprio Codex numa máquina real.
