# Desempenho e consumo de tokens

Situação em 2026-12-10. Lista do que foi avaliado para gastar menos tokens e responder mais rápido, com o que já foi feito, o que depende de medição e o que ficou de fora. O desenho de subagentes está à parte, em `docs/adr-0003-subagentes.md`.

## Por que o cache vem primeiro

A base já ajuda o cache: o prompt de sistema é congelado, o histórico só cresce, as ferramentas vão sempre na mesma ordem e a Anthropic usa cache automático. O que mais pesa é não perder esse cache. No Opus 5.5, com 150 mil tokens de contexto, um turno que reescreve o cache custa cerca de US$ 0,75 de entrada (US$ 5 por milhão), contra US$ 0,03 lendo do cache (US$ 0,20 por milhão). O turno com cache também começa a responder mais rápido.

## Feito

- **`CLAUDE.md` inteiro no prompt.** Ele tinha 37 mil caracteres, e o Claudio corta arquivos de instrução em 32 mil: "O que falta" e "Decisões em aberto" nunca chegavam aos modelos. O mapa do código foi para `docs/organizacao-do-codigo.md` e o histórico para `docs/estado-do-projeto.md`. Um teste confere o tamanho.
- **Aviso de arquivo de instrução cortado.** A conversa avisa quando um `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` ou `.cursorrules` passa do limite. Conteúdo igual em dois arquivos (um link, por exemplo) vai uma vez só.
- **Prompt de sistema da OpenAI como mensagem `developer`.** A partir do GPT-6.2, a OpenAI põe `instructions` depois da conversa e cobra esses tokens a preço cheio, mesmo com cache. A mudança vale só no endpoint oficial. Outros servidores do protocolo continuam com `instructions`.
- **Escrita de cache da OpenAI contada.** Do GPT-5.6 em diante, a escrita custa 1,25 vez a entrada e vem em `cache_write_tokens`. Antes, Gastos cobrava esses tokens pelo preço normal.
- **Estimativas com cache.** `estimateTurn` cobrava a entrada inteira a preço cheio, inclusive para o modelo atual, então continuar parecia tão caro quanto trocar, e o aviso de custo antes do envio podia disparar em conversas longas que custariam muito menos. Agora o modelo da última resposta lê o prompt anterior a preço de cache por até 5 minutos, e os outros escrevem tudo. O contexto usado nas estimativas também passou a contar a compactação.
- **Medição na aba Atividade.** Parte da entrada lida do cache, respostas que perderam o cache (por troca de modelo, compactação, pausa de mais de 5 minutos ou outro motivo), tokens e custo a mais, e a parte da saída no custo.
- **Aviso de faixa de preço.** O medidor de contexto avisa a partir de 80% do caminho até uma faixa mais cara e depois de passá-la. O Haiku 5.5 custa 5 vezes mais acima de 100 mil tokens, e os modelos da OpenAI custam o dobro na entrada acima de 272 mil.
- **Menos turnos.** O prompt de sistema pede que chamadas de ferramenta independentes saiam no mesmo turno. Vale só para conversas novas, e o efeito ainda não foi medido.
- **Aviso de conversa longa** (`shared/long-conversation.ts`, `LongConversationNotice.tsx`). Acima de 80 mil tokens de contexto, entre uma resposta e outra, aparece um aviso acima da caixa de mensagem. Ele diz quantas vezes a conversa já é maior que o primeiro pedido dela, quanto cada resposta paga para reler o histórico a preço de cache, e oferece "Nova conversa" e "Compactar". Dispensado, só volta depois de mais 40 mil tokens. O limite vem de conversas reais com o GPT-6.1 em 2026-12-09: com 76 mil tokens, a releitura já era 42% do custo de cada resposta, e com 120 mil chegava a 82%.
- **Releitura de histórico, raciocínio e tokens novos por resposta** podem ser medidos com o registro `activity/<id>.jsonl` (`usage.reasoning` desde 2026-12-09) e com a conversa salva.
- **Esperar os servidores MCP antes de enviar** (2026-12-10, versão 1.4.3). O envio espera até 15 s (`MCP_SETTLE_MS`) pelos servidores que ainda estão conectando (`McpManager.settled`). Antes, uma mensagem enviada logo depois de abrir o app ia sem as ferramentas deles, e a execução seguinte, já com elas, mudava o começo do prompt e escrevia o cache inteiro de novo. Um servidor mais lento que isso fica de fora daquela execução, como antes.
- **Ferramentas e força no registro** (2026-12-10, versão 1.4.3). O início de cada execução grava `tools` (hash de 12 caracteres dos nomes, descrições e esquemas, `toolsFingerprint`) e `effort` (a força pedida, `null` sem ajuste). A aba Atividade já sabia atribuir a perda de cache a essas causas, mas o Runner não gravava os campos, e essas perdas apareciam como "outro motivo". Registros anteriores continuam sem eles.

## Decidir com os números da aba Atividade

- **Cache de 1 hora na Anthropic.** O cache padrão dura 5 minutos, contados do início do pedido, então uma aprovação ou uma leitura demorada faz o turno seguinte reescrever tudo. O de 1 hora custa 2 vezes a entrada na escrita, em vez de 1,25. No exemplo acima, uma perda evitada paga uns 80 turnos de escrita mais cara, supondo 3 mil tokens novos por turno. Vale ligar se "Cache perdido" por pausa aparecer com frequência. A OpenAI (GPT-5.6 em diante) já guarda por no mínimo 30 minutos.
- **Força no perfil econômico.** Se a saída for a maior parte do custo, a força média no perfil econômico economiza mais que qualquer ajuste de cache. Isso muda a regra de que a força é independente do perfil.
- **Mudar a força no meio da conversa** perde o cache nas duas APIs. A OpenAI oferece o item `configuration_update` para mudar a força sem perder o cache. Avaliar um aviso no seletor de força ou esse item.
- **Regra do perfil econômico.** Descer de modelo quando o atual custa mais que o dobro não soma o custo de montar o cache no modelo novo. Só compensa se a conversa ainda tiver vários turnos pela frente.

## Depois

- **Limpar resultados antigos de ferramentas.** Um marcador como o da compactação faria `viewOf` trocar o conteúdo de resultados antigos por uma nota curta ("leia de novo se precisar"), sem chamar modelo e sem mudar `thread.messages`. Ao contrário do resumo, funciona dentro de uma execução longa, porque cada chamada continua com sua resposta. Precisa ser feito em lotes grandes, porque cada limpeza perde o cache uma vez. Risco: o raciocínio assinado depois do trecho limpo é descartado (`drop_block`), o que precisa de teste com API real. Merece um ADR próprio.
  - As capturas de `screenshot_preview` (ADR 0005) são o caso mais caro: cada imagem num resultado antigo é cobrada de novo em todos os pedidos seguintes.
- **Ferramentas MCP sob demanda.** Com muitos servidores MCP, todas as definições vão em todo pedido e mudam quando um servidor conecta, o que perde o cache. Um conjunto fixo de ferramentas para buscar, carregar e chamar as do MCP evita as duas coisas. Só vale se a aba Atividade mostrar perdas por "outro motivo" logo depois de um servidor conectar.

## O que ficou de fora

- **Rodar ferramentas locais em paralelo:** uma leitura de arquivo leva milissegundos, e o tempo está nos turnos do modelo. Só ajudaria com MCP e comandos.
- **`prompt_cache_key` da OpenAI:** do GPT-5.6 em diante a OpenAI direciona o cache sozinha, e toda a seleção atual é 5.6 ou mais nova. Só valeria para modelos mais antigos em provedores personalizados.
- **Compactar com frequência:** cada compactação perde o cache e paga uma chamada a mais.

## Fontes

- [Prompt caching, documentação da Anthropic](https://platform.claude.com/docs/en/build-with-claude/prompt-caching): preços por modelo, duração de 5 minutos e de 1 hora, e o que invalida o cache (inclusive a força).
- [Prompt caching, guia da OpenAI](https://developers.openai.com/api/docs/guides/prompt-caching): `instructions` sem cache a partir do GPT-6.2, preço da escrita a partir do GPT-5.6, `prompt_cache_key` e `configuration_update`.
- Preços e faixas de cada modelo: catálogo do models.dev, conferido em 2026-12-08.

Conteúdo das fontes reescrito com outras palavras, por restrições de licença.
