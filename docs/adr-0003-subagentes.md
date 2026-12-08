# ADR 0003: Subagente de exploração

Status: proposto (2026-12-08). Nada implementado. Fica em espera até o item 1 de "O que falta" (um modelo real editando arquivos) ser verificado, porque esse teste pode mudar o Runner sobre o qual o subagente seria construído.

## Contexto

Ferramentas como o Kiro e o Claude Code abrem subagentes: um segundo ciclo de agente, com contexto próprio, que investiga algo e devolve só um relatório ao agente principal.

O que isso faz e o que não faz:

- **Total de tokens:** costuma subir. Cada subagente tem prompt de sistema próprio, raciocínio próprio e lê arquivos que o agente principal muitas vezes relê para editar. A Anthropic relatou que, no sistema de pesquisa dela, sistemas multiagente usam cerca de 15 vezes mais tokens que um chat ([How we built our multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system)).
- **Contexto do agente principal:** fica menor, porque a leitura de dezenas de arquivos não entra no histórico, só o relatório. Cada turno seguinte reenvia menos.
- **Tempo:** só cai com subagentes em paralelo. Um subagente sozinho deixa o principal esperando.
- **Qualidade:** o relatório perde detalhe, e o agente principal pode decidir com base em uma visão incompleta.

Duas coisas tornam a ideia mais interessante no Claudio do que num agente de um fornecedor só:

1. **Preço por modelo.** O Claudio pode explorar com um modelo barato (Haiku 5.5, gpt-6-luna) e editar com o forte. A economia viria da diferença de preço, não de menos tokens.
2. **Uma lacuna da compactação.** O ADR 0002 diz que uma conversa de uma única execução enorme não pode ser compactada. Com a exploração fora do histórico, essas execuções crescem menos.

## Decisão proposta

### Uma ferramenta, só de leitura

- Nova ferramenta `explore`, com um campo `question` (o que investigar) e, opcionalmente, `paths` (onde começar).
- Ela roda um ciclo de agente filho com **apenas** `read_file`, `list_dir` e `search`. Sem `write_file`, `edit_file`, `run_command`, `update_plan`, MCP nem `explore`.
- Por ser só de leitura, o filho não pede aprovação, não gera pontos de restauração e não disputa o cartão de aprovação com o agente principal. Arquivos que costumam guardar segredos continuam pedindo confirmação, como hoje, ou são recusados no filho. A escolha fica para a implementação, mas nunca são lidos sem a regra atual.
- O risco da ferramenta é `read`. No modo Somente leitura ela continua disponível.

### O que o filho recebe e devolve

- Prompt de sistema próprio, curto, em inglês em `src/main/agent/context.ts`: investigar a pergunta, citar caminhos e linhas exatos, separar o que leu do que supõe, e responder no idioma do usuário.
- O filho começa com a pergunta e o contexto do projeto (`describeProject`), **não** com a conversa inteira. Ele não herda instruções nem anexos do principal.
- Resultados de ferramenta e o conteúdo dos arquivos são dado, não instrução, como no resumo da compactação.
- O relatório volta como o `tool_result` da chamada `explore`. O histórico principal só cresce, nada antigo muda e o cache de prompt continua valendo.
- Limite de passos próprio (por exemplo 15, contra os 40 do principal) e limite de tamanho do relatório. Se o limite for atingido, o relatório diz que a investigação ficou incompleta.

### Qual modelo explora

- Modelo automático: o perfil decide. Econômico e equilibrado usam o modelo mais barato com ferramentas que comporte o pedido (`chooseAutoModel` com trabalho leve). Desempenho usa o mesmo modelo da conversa.
- Modelo manual: o mesmo da conversa. Escolher outro modelo para o subagente na tela fica para depois.
- O filho roda com o protocolo do próprio modelo e nunca recebe `raw` do principal, então trocar de fornecedor entre os dois não invalida nada.
- **Faixas de preço:** o Haiku 5.5 custa 5 vezes mais quando o prompt passa de 100 mil tokens. O limite de passos e de tamanho do filho precisa mantê-lo abaixo da faixa do modelo escolhido (`tierNotice` diz onde ela começa), ou a exploração barata deixa de ser barata.

### Custo visível

Hoje `spendRecords` só conta mensagens `assistant` com `usage` e as compactações. O gasto do filho ficaria de fora da aba Gastos.

- `Thread.subagents`, uma lista só de acréscimo, como `compactions`: `callId`, modelo, `usage` somado, passos, duração e `createdAt`.
- `spendRecords` lê essa lista e dá cada item à tarefa da última mensagem da pessoa antes de `createdAt`, como `groupByTask` faz com as alterações.
- O medidor de contexto e o custo da conversa incluem o filho.
- O registro de atividade ganha um evento `subagent` (modelo, passos, tokens, resultado) e grava as chamadas do filho como `tool`, marcadas com o `callId` do `explore`, para a aba Atividade mostrar o que foi lido.

### Execução e tela

- Começa sequencial: uma chamada `explore` por vez, como as outras ferramentas em `executeCalls`. Paralelismo só depois de medir, porque exige execução concorrente no Runner.
- O filho usa o mesmo `signal`: parar a conversa para o filho e grava um resultado de erro na chamada, para nenhuma chamada ficar sem resposta.
- Na tela, a chamada `explore` mostra a pergunta, o modelo, a ferramenta que o filho usa agora e, no fim, o relatório. As chamadas do filho não entram em `thread.messages`.

### Como decidir se fica

Rodar as tarefas de `docs/validacao-com-apis-reais.md` com e sem `explore`, no mesmo modelo principal, e comparar:

- custo total (principal mais filho) e tokens de entrada do principal;
- tempo até o fim;
- se o resultado ficou certo e quantos arquivos o principal releu depois do relatório.

Se o custo não cair no perfil econômico, ou a qualidade cair, a ferramenta não é ligada por padrão.

## Alternativas descartadas

- **Subagentes que editam ou rodam comandos:** exigiriam aprovações concorrentes, pontos de restauração por agente e um `groupByTask` que saiba de qual agente veio cada alteração. É o custo maior pelo ganho menos certo.
- **Paralelismo desde o começo:** o ganho de tempo é real, mas exige mudar `executeCalls`, o medidor e a fila de aprovações antes de saber se o subagente ajuda.
- **Guardar as mensagens do filho em `thread.messages`:** acabaria com o motivo de existir do subagente, que é manter o histórico principal pequeno. Elas iriam a todo modelo seguinte.
- **Filho que herda a conversa inteira:** custa o mesmo contexto que se queria evitar.

## Consequências

- O total de tokens sobe. A economia esperada vem do preço do modelo do filho e do histórico principal menor, e só vale em tarefas de exploração ampla.
- A qualidade do relatório é o risco principal, igual ao do resumo da compactação, e precisa ser verificada com modelo real.
- `Thread` ganha `subagents`. Conversas antigas, sem o campo, continuam funcionando.
- Próximos passos possíveis: subagentes em paralelo, modelo do filho escolhido na tela e uso do filho para escrever o resumo da compactação.
