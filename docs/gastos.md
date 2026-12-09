# Gastos

Como a aba Ajustes → Gastos soma o que foi gasto. Saiu do `CLAUDE.md` para que ele caiba no limite de 32 mil caracteres; as regras que mais importam (preços de hoje para respostas antigas, total "parcial" quando falta preço, recusas contadas) continuam lá.

## De onde vêm os números

- `ThreadStore.spendRecords` lê o `usage` de cada resposta e de cada resumo de compactação nas conversas salvas (IPC `spending.list`).
- `spendByPeriod` e `spendByProject` somam em hora local. A semana começa na segunda.
- Os preços de hoje valem para respostas antigas.
- Modelos sem preço marcam o total como "parcial" em vez de contar zero.
- Respostas excluídas (recusadas) também entram, porque foram cobradas.
- Apagar uma conversa tira o gasto dela do total.

## Por tarefa

Tarefa é cada mensagem do usuário. `spendByTask` soma as respostas até a mensagem seguinte. O resumo da compactação não pertence a nenhuma tarefa. A aba lista as tarefas mais caras, com o custo médio das que têm preço completo.

Mensagens do próprio app, como a falha da verificação do projeto (`isAppMessage`), não abrem tarefa.

## Plano

`prefs.planUsd` (dólares por mês, digitado pela pessoa) é comparado com o gasto do mês (`comparePlan`). A projeção até o fim do mês só aparece a partir do 3º dia, porque antes disso o ritmo não diz nada.

## Não verificado

Preços e faixas vêm do models.dev e não foram conferidos contra a fatura de nenhum provedor.
