# ADR 0002: Compactação de conversa

Status: aceito e implementado (2026-12-07). A base (marcador, envio, resumo manual, tela) está implementada. Compactação automática e escolha automática do modelo do resumo ficam para depois.

## Contexto

Cada turno reenvia a conversa inteira como entrada. Em sessões longas isso custa caro e, no fim, estoura o limite de contexto do modelo, que hoje termina em erro (item 3 de "O que falta"). Resumir o começo da conversa resolve os dois problemas.

Mas o Claudio tem uma regra que a compactação comum quebra: **o histórico só cresce**. Nunca se edita, reordena ou remove mensagem antiga, porque o raciocínio assinado da Anthropic é invalidado se algo anterior mudar e o cache de prompt se perde. Apagar mensagens para dar lugar a um resumo é, portanto, proibido.

Sobre o custo: com cache de prompt, a parte reenviada já sai bem mais barata. Compactar quebra o cache uma vez, custa uma chamada para escrever o resumo e perde detalhe. A economia é real só em conversa longa de verdade. O ganho mais certo é não bater no limite.

## Decisão

### O marcador, não a remoção

- `Thread.compactions` é uma lista só de acréscimo. Cada item guarda `upTo` (quantas mensagens, contadas do início, estão resumidas), o texto do `summary`, o modelo e o uso da chamada que o escreveu, e uma estimativa do contexto depois.
- **`thread.messages` não muda.** Tudo continua salvo e visível para a pessoa. Só o que vai ao modelo muda.
- A compactação mais recente vale. Ela resume `[0, upTo)`, incluindo o resumo anterior, que entra como ponto de partida.

### O que o modelo recebe

`viewOf(thread)` devolve as mensagens de `upTo` em diante, com o resumo colocado no começo da primeira delas (que sempre é uma mensagem do usuário). Assim:

- não aparece uma segunda mensagem de usuário seguida, que alguns provedores tratam mal;
- o resultado é o mesmo a cada turno, então o cache de prompt volta a funcionar depois do primeiro turno;
- o `raw` e o raciocínio assinado das mensagens resumidas simplesmente não são enviados, então nada é invalidado;
- `thread.system` não muda, e o resumo funciona para qualquer modelo, porque é texto.

### Onde cortar

- Só no começo de uma mensagem do usuário, nunca no meio de uma execução. Assim uma chamada de ferramenta nunca fica separada da sua resposta, o que os provedores rejeitam.
- A última rodada do usuário fica inteira. Só se compacta o que vem antes dela.
- **Limitação:** uma conversa que é uma única execução enorme (uma mensagem, dezenas de passos) não pode ser compactada. A tela diz isso em vez de falhar. Compactar dentro de uma execução fica para uma decisão futura.

### O resumo

- Escrito por um modelo, sem ferramentas, a partir de uma transcrição em texto do trecho (o histórico é achatado, resultados de ferramenta cortados e anexos viram o nome do arquivo).
- A instrução está em inglês, em `src/main/agent/compaction.ts`, e pede o idioma da pessoa. Pede objetivos e restrições, decisões e motivos, arquivos criados e alterados, comandos e resultados, becos sem saída, estado atual e pendências, e que nomes e caminhos fiquem exatos.
- **A transcrição é dado, não instrução:** resultados de ferramentas e de MCP podem conter texto malicioso. O pedido avisa o modelo disso.
- Não grava nada se o resumo vier vazio ou não for menor que o trecho.
- Nesta base, quem escolhe o modelo é a pessoa (o mesmo da conversa). Escolher um modelo mais barato automaticamente fica para depois.

### Custo e medidor

- O uso da chamada do resumo entra na conta de custo da conversa.
- Depois de compactar, o medidor mostra a estimativa do novo contexto até a próxima resposta real, em vez do valor antigo.

### Tela

- O medidor de contexto ganha "Compactar conversa", que aparece com destaque quando passa de 80%.
- A conversa mostra "Conversa compactada aqui", com o resumo que o modelo escreveu.
- O botão fica desativado enquanto algo roda. Parar a execução também interrompe a compactação.

### Registro de atividade

Cada compactação grava um evento `compact` (mensagens resumidas, modelo e tokens), conforme o ADR 0001.

## Alternativas descartadas

- **Apagar ou reescrever mensagens antigas:** viola a regra do histórico e invalida o raciocínio assinado.
- **Compactar sozinho a um limite fixo (como 400 mil tokens):** o limite certo depende do modelo e do preço, e um resumo ruim errado em silêncio é o pior caso. Primeiro manual, com resumo visível.
- **Mandar o resumo como mensagem separada:** gera duas mensagens de usuário seguidas.
- **Resumo no `thread.system`:** o sistema é escrito uma vez por conversa e fica congelado.

## Consequências

- O primeiro turno depois de compactar paga o preço cheio de entrada (cache quebrado) mais a chamada do resumo.
- A qualidade do resumo é o risco principal e **não foi verificada com modelo real**. Os testes usam o servidor simulado e provam o formato, não a qualidade.
- Conversas antigas, sem `compactions`, continuam funcionando sem mudança.
- Próximos passos: compactar automaticamente por perfil, modelo barato para o resumo, compactar dentro de uma execução e desfazer uma compactação.
