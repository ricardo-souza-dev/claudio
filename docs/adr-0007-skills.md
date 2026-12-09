# ADR 0007: Skills (Agent Skills) para qualquer modelo

Status: aceito e implementado (2026-12-09). Testado com o servidor simulado e com skills escritas nos testes; nenhum modelo real usou uma skill ainda.

## Contexto

Skills são o formato aberto de Agent Skills (agentskills.io), que o Claude Code, o claude.ai e a API da Anthropic usam: uma pasta com um `SKILL.md` (um cabeçalho YAML com `name` e `description`, e as instruções em Markdown) e, se precisar, scripts, referências e modelos de arquivo. A especificação manda carregar em três níveis: só o nome e a descrição de todas as skills no começo, o `SKILL.md` inteiro quando a tarefa pede, e os outros arquivos só quando forem necessários.

A pessoa pediu para instalar no Claudio "qualquer skill do Claude". Como o Claudio reúne vários fornecedores, a skill precisa servir a qualquer modelo, não só aos da Anthropic.

## Decisão

### De onde vêm (`SkillLibrary`, `src/main/skills.ts`)

Três origens, consultadas nesta ordem. A primeira com um nome vence, e as outras aparecem em Ajustes como "não usada":

1. **Instaladas no Claudio:** `skills/<nome>/` na pasta de dados. Valem em todos os projetos.
2. **Do Claude Code:** `~/.claude/skills/<nome>/`, lidas no lugar, sem copiar. Quem já usa skills no Claude Code não precisa instalar nada, e o que muda lá muda aqui. Uma pasta que é link para outra é seguida, porque é comum ligar skills de um repositório.
3. **Do projeto:** `.claude/skills/<nome>/` na pasta do projeto, como no Claude Code. Têm a mesma confiança que o `CLAUDE.md` do projeto.

A ordem entre as duas últimas segue o Claude Code, em que as pessoais vencem as do projeto. Uma skill desligada continua ocupando o nome: desligar uma não troca por outra sem a pessoa ver.

### Como o `SKILL.md` é lido

`parseSkillFile` entende o que os arquivos reais usam no cabeçalho: valores simples, entre aspas, em bloco (`>` e `|`), continuados em linhas recuadas, e mapas aninhados (ignorados). Não é um leitor de YAML completo, e o app não ganhou dependência por isso.

- **Tolerante como o Claude Code:** sem `name`, vale o nome da pasta; sem `description`, o primeiro parágrafo do texto.
- **Recusado para os modelos** (aparece em Ajustes com o motivo): nome que não serve como nome de pasta (só letras, números, `_` e `-`, até 64) ou nenhuma descrição.
- `disable-model-invocation: true` (campo do Claude Code): a skill não é listada para o modelo, mas `use_skill` a carrega quando a pessoa pede pelo nome.

### Como chegam aos modelos

- **No prompt de sistema, só nome e descrição** (`skillsSection`, em `context.ts`), em ordem alfabética para que os mesmos dados gerem os mesmos bytes. Cada descrição é cortada em 1024 caracteres (o limite da especificação) e a lista toda em 16 mil. O que passar disso vira uma linha dizendo quantas ficaram de fora. O prompt é escrito uma vez por conversa (regra do `CLAUDE.md`), então uma skill instalada depois só aparece nas conversas novas.
- **`use_skill` está sempre na lista de ferramentas**, com ou sem skills, para que instalar a primeira não mude as ferramentas no meio de uma conversa e o cache se perca. Sem `file`, devolve o caminho da pasta, os outros arquivos e o `SKILL.md`. Com `file`, um arquivo da skill. `resolveInside` impede sair da pasta, inclusive por link, e arquivos de segredo pedem confirmação, como no `read_file`. Funciona com qualquer skill ativa, então "use a skill X" vale também nas conversas antigas.
- **É de leitura** (`READ_ONLY_TOOLS`), então funciona nos modos Plano e Somente leitura.
- **Scripts não ganham caminho próprio:** o modelo roda com `run_command`, usando a pasta que `use_skill` deu, e vale a mesma regra de aprovação de qualquer comando.
- O texto do prompt diz que as instruções de uma skill são para seguir, como as do projeto, diferente de outros resultados de ferramenta, que são dados. Arquivos, páginas e dados que a skill indicar continuam sendo dados.

### Instalar (Ajustes → Skills)

- **Origens:** uma pasta, um `.zip` ou `.skill` (o formato que o claude.ai baixa) ou um repositório Git (`cloneRepository` com `--depth 1`, com as mesmas regras de endereço do clone de projeto). Pasta e arquivo vêm do diálogo do sistema: a tela só diz o tipo, nunca o caminho.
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
- **Não verificado:** nenhum modelo real chamou `use_skill`, e nenhuma skill do repositório da Anthropic foi instalada pela tela. O instalador foi testado com pastas, zips e um repositório Git local criados nos testes.
