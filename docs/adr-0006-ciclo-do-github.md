# ADR 0006: O ciclo do GitHub no painel (CI, issues e revisão de PR)

Status: aceito e implementado (2026-12-09). Testado contra um substituto do GitHub CLI (`tests/fixtures/fake-gh.mjs`), nunca contra o GitHub real.

## Contexto

O painel já listava, criava e abria PRs, mas o resto do ciclo ficava no navegador: ver se a CI passou, ler o log da falha, escolher uma issue e revisar um PR com comentários nas linhas. Isso tirava o dev do Claudio justamente nas partes em que o agente mais ajudaria.

O GitHub CLI (`gh`) já é a ponte do painel: traz o login da própria pessoa, funciona com GitHub Enterprise e não exige guardar token no Claudio.

## Decisão

### O que o painel ganha (aba Git)

- **CI:** a execução mais recente de cada workflow na branch atual (`gh run list --branch`). Marca "commit anterior" quando o resultado não é do commit em que a branch está aqui. Atualiza a cada 15 s enquanto algo roda, e depois de commit ou push.
- **"Consertar com o agente":** só em execuções que falharam. Lê `gh run view --log-failed`, limpa (`cleanFailedLog`: um título por job e etapa, sem data e sem cor, sem a limpeza do runner depois da falha, com o fim preservado, até 12 mil caracteres) e **põe o texto na caixa de mensagem** (`ciFixRequest`). A pessoa lê e envia. O log vai num bloco de código com cerca mais longa que qualquer sequência de crases dele (`fenceFor`).
- **Marcador de CI nos PRs:** `statusCheckRollup` do `gh pr list` vira um estado só (`rollupState`): falha ganha de "rodando", que ganha de sucesso.
- **Issues:** as abertas (`gh issue list`). "Trabalhar nesta issue" pede um segundo clique que mostra o nome da branch e de onde ela sai. Então cria `issue-<número>-<título>` a partir da branch atual (ou troca para ela, se já existe), abre uma conversa nova no mesmo projeto e deixa na caixa o texto da issue citado com `>` e os 5 comentários mais recentes (`issueRequest`). Uma conversa vazia é reaproveitada, como em "Nova conversa".
- **Revisão de PR:** clicar no PR abre um diálogo com o diff de cada arquivo, os números de linha de antes e de depois, e os comentários já publicados em cada linha. A pessoa comenta numa linha (botão que aparece ao passar o mouse). Os comentários dela e os do agente são **rascunhos** até ela clicar em "Publicar revisão" (Comentar, Aprovar ou Pedir alterações, com resumo opcional), que envia tudo numa revisão só (`POST /pulls/<n>/reviews` via `gh api --input -`).

### O agente lê e rascunha, nunca publica

| Ferramenta | Risco | O que faz |
|---|---|---|
| `read_ci` | read | CI da branch atual, ou o log das etapas que falharam de uma execução |
| `read_pull_request` | read | Descrição, arquivos, comentários e o diff com números de linha (inteiro se pequeno; senão, um arquivo por vez) |
| `comment_on_pull_request` | read | Guarda um rascunho numa linha do diff. Recusa linhas fora do diff e diz quais servem |

- As três entram em `READ_ONLY_TOOLS`: revisar é útil justamente nos modos Plano e Somente leitura, e nada sai do computador.
- O painel continua sendo da pessoa. Os modelos não publicam, não criam branch, não comentam no GitHub nem mudam issues. O que vai para o GitHub sai de um clique dela.
- O que vem do GitHub (descrição do PR, comentários, issues) é texto de terceiros. Nas ferramentas, a descrição é apresentada como dado do PR, não como instrução. Nos botões, o texto fica na caixa de mensagem, onde a pessoa lê antes de enviar.

### Rascunhos (`src/main/review-drafts.ts`)

- Um arquivo `review-drafts.json` nos dados do app, com gravação atômica, por repositório (caminho da raiz) e número do PR. Sobrevivem a fechar o app. Arquivo corrompido começa vazio.
- Evento `review-drafts`: a lista de PRs mostra "N pendentes", e o diálogo aberto recebe os rascunhos do agente enquanto ele escreve.
- Antes de publicar, o PR é lido de novo. Se um rascunho caiu numa linha que não existe mais (o PR mudou), nada é enviado e a mensagem diz quais remover. Depois de publicar, só os rascunhos enviados são apagados.

### Diff com números de linha (`parsePrDiff`, `src/shared/github.ts`)

Lê o diff unificado de `gh pr diff`: arquivos novos, removidos, renomeados, binários, caminhos entre aspas do Git e "No newline at end of file". Cada linha guarda o número antes (`old`) e depois (`new`), que é o que a API de revisão pede (`line` e `side`). Limites: 3000 linhas por arquivo e 20 mil no total; o resto é marcado como cortado.

## Alternativas consideradas

- **API REST com token próprio:** daria mais controle, mas o Claudio passaria a guardar um token com permissão de escrita no GitHub. O `gh` já tem o login da pessoa.
- **O agente publicando com aprovação:** um "Permitir" por comentário cansa, e um "sempre permitir" deixaria o modelo falar em nome da pessoa no GitHub. Rascunho mais publicação pelo clique mantém a regra de que o painel é da pessoa.
- **"Consertar com o agente" enviando direto:** o log pode ser grande e a pessoa pode querer acrescentar contexto. Deixar na caixa custa um Enter.
- **Branch da issue a partir da branch padrão:** exigiria buscar e atualizar o `main` antes, com os riscos do pull. A confirmação mostra de onde a branch sai, e a pessoa troca antes se quiser.

## Consequências

- O ciclo inteiro (issue, branch, conversa, commit, PR, CI, conserto, revisão) cabe no Claudio, sempre com o `gh` instalado e logado.
- A lista de ferramentas cresceu de 14 para 17 em todo projeto, inclusive sem GitHub: elas respondem com erro claro. Ficam sempre presentes para não mudar a lista no meio da conversa, o que perderia o cache.
- Criar a branch da issue leva junto as alterações não commitadas (é o que `git switch -c` faz). Com o agente trabalhando em qualquer conversa do projeto, "Trabalhar nesta issue" é recusado, porque trocaria a branch debaixo dele.

## Não verificado

- **Rodou contra o GitHub real (gh 2.89, 2026-12-09):** `gh run list` e `gh run view` com `--json`, `--log-failed` em seis execuções que falharam, `gh pr diff` de três PRs (mesmas contagens de linhas) e `gh api .../pulls/N/comments`. O `--log-failed` real marca todas as linhas como `UNKNOWN STEP` e traz o job inteiro, com a limpeza do runner no fim: `cleanFailedLog` usa então só o nome do job como título e omite o que vem depois de `Post job cleanup.` quando já houve erro. Em todas as seis, o que sobrou mostrava a causa.
- **Só no substituto:** `statusCheckRollup` de `gh pr list`, `gh issue list`, `gh issue view` e `gh pr view` (usam GraphQL, bloqueado no ambiente onde foi testado) e `.../reviews` (publicar escreveria no GitHub).
- Paginação: só os primeiros 100 comentários de revisão de um PR são lidos.
- PRs muito grandes: o GitHub recusa o diff acima de certos limites, e o erro aparece como veio do `gh`.
- Nenhum modelo real revisou um PR nem corrigiu uma falha de CI.
