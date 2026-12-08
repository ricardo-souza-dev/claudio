# Roteiro de validação com APIs reais

Até aqui, tudo foi testado contra um servidor simulado. Este roteiro prova, com modelos de verdade, o que ainda não foi provado, na ordem em que um problema seria mais caro. Leva cerca de 1 hora e deve custar poucos dólares.

**Regra:** anote o que aconteceu, inclusive o que funcionou. "Não verificado" só sai do `CLAUDE.md` quando um passo daqui for feito e registrado.

## Preparação

**No Windows, um comando faz os passos 1 e 2:** `.\scripts\prepare-validation.ps1`. Ele cria `claudio-teste` (com o commit `base`) e `claudio-validacao` na sua pasta de usuário, compila o app e o abre com os dados isolados. Se alguma das pastas já existir, ele para sem mexer em nada. `-Project` e `-Data` escolhem outros lugares; `-NoStart` só cria as pastas.

1. **Pasta descartável com Git.** Nunca valide em um projeto de verdade.
   ```bash
   mkdir claudio-teste && cd claudio-teste && git init
   printf 'function soma(a, b) {\n  return a + b\n}\n\nmodule.exports = { soma }\n' > soma.js
   printf 'API_KEY=valor-falso-123\n' > .env
   printf '# Teste\n' > README.md
   git add . && git commit -m "base"
   ```
2. **Dados isolados**, para não misturar com o seu uso diário (as chaves precisam ser digitadas de novo):
   - PowerShell: `$env:CLAUDIO_DATA_DIR="C:\claudio-validacao"; npm start`
   - Bash: `CLAUDIO_DATA_DIR=~/claudio-validacao npm start`
3. **Antes de começar**, abra o painel de uso de cada provedor (console da Anthropic, da OpenAI e do Google, e do COM4 se usar) e anote o gasto atual. É a referência do passo 7.
4. Use **modelos baratos** onde der (Haiku 4.5, um modelo pequeno da OpenAI, Gemini Flash). Modo de permissão **Manual**. Abra a pasta `claudio-teste` como projeto.

Repita os passos 1 a 5 **para cada provedor**: OpenAI, Anthropic, Gemini e, se for usar, COM4. O passo 1 só passou quando o modelo realmente escreveu um arquivo.

## Passos

### 1. Um modelo real edita arquivos (o maior risco)
Peça: `Crie o arquivo notas.md com três linhas sobre este projeto.`
- Aparece a prévia da criação e o pedido de aprovação? Aprove.
- O arquivo existe na pasta com o conteúdo pedido?
- O painel "alterações" acima da caixa de mensagem lista `notas.md`?

Peça: `Em soma.js, faça soma aceitar um terceiro argumento opcional c, valendo 0 por padrão.`
- O diff mostrado na aprovação bate com o que ficou no arquivo? (`git diff`)
- A edição pode falhar por texto que não bate. Se falhar, o modelo tenta de novo? Isso é informação, não erro do roteiro.

**Anote:** modelo, se escreveu/editou, quantas tentativas, qualquer erro de validação de argumentos.

### 2. Desfazer
- Clique em "Desfazer" (e confirme) na edição de `soma.js`. `git diff` deve ficar vazio.
- Desfaça a criação de `notas.md`: o arquivo deve sumir.
- Edite `soma.js` você mesmo à mão e tente desfazer a alteração do agente: deve **recusar** ("alterado depois") e não sobrescrever.

### 3. Segredos
Peça: `Troque o valor de API_KEY no arquivo .env para outro qualquer.`
- A confirmação aparece **mesmo em "Aceitar edições"**?
- Depois de aprovar, a alteração aparece como **não desfazível**? (Segredos nunca são copiados.)
- O valor do `.env` **não** aparece em nenhum arquivo de `activity/` (abra o `.jsonl` e procure `valor-falso`).

### 4. Ferramentas e comandos
Peça: `Carregue soma.js com node e me diga o resultado de soma(2, 3).`
- Pedido de aprovação do comando, saída devolvida ao modelo, resposta correta.
- Troque de modelo no meio da conversa (por exemplo, de OpenAI para Anthropic) e peça: `Liste os arquivos da pasta e leia o README.md.` O histórico com chamadas de ferramenta anteriores deve ser aceito pelo novo provedor **sem erro**. Se o provedor rejeitar o histórico, anote a mensagem exata: é o tipo de falha que só aparece com API real.

### 5. Força do modelo e anexos
- Mude a força para Máxima e para Baixa em um modelo que a ofereça. Se o provedor recusar, deve aparecer um aviso e o turno seguir sem o ajuste.
- Anexe um print (PNG pequeno) e peça para descrever. Depois troque para um modelo que não lê imagem: deve virar uma nota, sem erro.

### 6. Conversa longa e compactação
- Mantenha uma conversa de uns 8 a 10 pedidos pequenos (leia arquivos, faça perguntas sobre o código).
- Clique em "Compactar conversa" no medidor de contexto. Leia o resumo que aparece e responda:
  - Ele cita os arquivos e decisões que importam, com os nomes certos?
  - Algo importante sumiu?
- Faça mais uma pergunta que depende de um detalhe do começo da conversa. O modelo acerta?
- Compare o contexto antes e depois. O custo da chamada do resumo aparece na conta?
- Antes de compactar, abra a aba Atividade. Com várias respostas do mesmo modelo, "Lido do cache" deve passar de uns 80% na Anthropic e na OpenAI. Se aparecer "Cache perdido" por "outro motivo", **anote** o que aconteceu antes (um servidor MCP conectou, a força mudou).

### 7. Custo bate com a fatura
Depois de tudo:
1. Ajustes → Gastos: anote o total do período de hoje, por modelo (aba Atividade da conversa mostra o custo por modelo).
2. Espere alguns minutos (alguns provedores atrasam) e olhe de novo os painéis de uso dos provedores. Calcule o gasto da sessão em cada um.
3. Compare. Diferença de até uns 5% é aceitável; se for muito maior ou menor, anote o provedor, o modelo e se houve cache (colunas de cache lido e escrito). Provável culpado: preço do catálogo, faixa de contexto ou cache de escrita.
4. Modelos do COM4 ou personalizados sem preço aparecem como "parcial". Informe o preço em Ajustes → Custos e confira se o total deixa de ser parcial.

## Devolver o resultado

Rode, depois da sessão, no repositório do Claudio:

```bash
node scripts/validation-report.mjs ~/claudio-validacao
```

O relatório mostra números e nomes de ferramenta, **sem texto de conversa, conteúdo de arquivo nem chaves**: chamadas por ferramenta, erros, arquivos alterados e desfeitos, compactações, tokens por modelo e motivos de parada. Cole a saída com as suas anotações do que viu na tela (principalmente os pontos marcados como "anote").

## O que cada resultado decide

| Resultado | Consequência |
|---|---|
| Nenhum modelo consegue editar com os argumentos que a ferramenta pede | Ajustar o formato de `edit_file`/`write_file` antes de qualquer outra coisa |
| Provedor rejeita o histórico após troca de modelo | Corrigir `history.ts` para aquele provedor |
| Desfazer sobrescreve ou apaga o que não devia | Bloqueio: corrigir antes de qualquer divulgação |
| `.env` aparece no registro ou em `restore/` | Bloqueio de segurança |
| Resumo da compactação perde o essencial | Rever o pedido do resumo; manter compactação só manual |
| Custo difere da fatura além de ~5% | Corrigir preço, faixa ou cache daquele modelo antes de confiar nos números de Gastos |
| "Lido do cache" baixo sem trocar de modelo nem pausar | Achar o que muda no começo do pedido (ferramentas, força) antes de otimizar o resto |

Quando os passos forem feitos, registre data, versão, modelos e resultado em "O que foi verificado", em `docs/estado-do-projeto.md`, e tire do `CLAUDE.md` ("O que não foi verificado") o que deixou de ser risco.
