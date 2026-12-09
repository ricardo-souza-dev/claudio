# Gastos

Como a aba Ajustes → Gastos soma o que foi gasto. Saiu do `CLAUDE.md` para que ele caiba no limite de 32 mil caracteres; as regras que mais importam (preços de hoje para respostas antigas, total "parcial" quando falta preço, recusas contadas) continuam lá.

## De onde vêm os números

- `ThreadStore.spendRecords` lê o `usage` de cada resposta e de cada resumo de compactação nas conversas salvas, arquivadas inclusive, e nas apagadas (IPC `spending.list`).
- `spendByPeriod` e `spendByProject` somam em hora local. A semana começa na segunda.
- Os preços de hoje valem para respostas antigas.
- Modelos sem preço marcam o total como "parcial" em vez de contar zero.
- Respostas excluídas (recusadas) também entram, porque foram cobradas.
- Arquivar uma conversa (`Thread.archivedAt`) só a tira da lista lateral. O arquivo, o registro de atividade e o gasto continuam. Enviar uma mensagem nela a desarquiva.

## Conversas apagadas

Apagar uma conversa não tira o gasto dela do total. Antes de apagar o arquivo, `ThreadStore.remove` acrescenta uma linha a `spending-deleted.jsonl`, na pasta de dados, com o id da conversa, o projeto e, de cada resposta paga, a data, o modelo, os números de `usage` e a tarefa. Das tarefas ficam só o id e a data. Título, mensagens, entradas e resultados de ferramentas, resumos e o registro de atividade são apagados.

- Em Tarefas mais caras, as tarefas dessas conversas aparecem como "Conversa apagada".
- Se não der para gravar essa linha, nada é apagado, e a pessoa pode tentar de novo.
- Conversa sem resposta paga não deixa linha.
- Uma linha corrompida perde só os números daquela conversa.
- Conversas apagadas antes desta regra não voltam ao total.

## Por tarefa

Tarefa é cada mensagem do usuário. `spendByTask` soma as respostas até a mensagem seguinte. O resumo da compactação não pertence a nenhuma tarefa. A aba lista as tarefas mais caras, com o custo médio das que têm preço completo.

Mensagens do próprio app, como a falha da verificação do projeto (`isAppMessage`), não abrem tarefa.

## Plano

`prefs.planUsd` (dólares por mês, digitado pela pessoa) é comparado com o gasto do mês (`comparePlan`). A projeção até o fim do mês só aparece a partir do 3º dia, porque antes disso o ritmo não diz nada.

## Não verificado

Preços e faixas vêm do models.dev e não foram conferidos contra a fatura de nenhum provedor.
