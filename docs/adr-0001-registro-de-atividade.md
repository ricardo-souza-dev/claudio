# ADR 0001: Registro de atividade e pontos de restauração

Status: aceito (2026-12-07). O registro (parte 1) e o núcleo dos pontos de restauração (parte 2) estão implementados. A tela de desfazer (`ChangesPanel`) e a aba "Atividade" também (veja "A aba Atividade", no fim).

## Contexto

O que faz um dev confiar num agente é poder responder, depois do fato: o que ele leu, o que mudou, quem aprovou, quanto custou e como voltar atrás. Hoje a conversa guarda mensagens e resultados, mas não guarda **decisões**: se uma ação foi automática ou aprovada, se foi negada, qual modelo a pediu e o que ela alterou. Também não há como desfazer o que um modelo escreveu (item 2 de "O que falta").

Ideias de governança de IA (rastreabilidade, telemetria por agente, níveis de autonomia) apontam para a mesma base: um registro confiável de ações. Em escala de desenvolvedor, isso é um arquivo local, não um servidor.

## Decisão

### Parte 1: registro de atividade

- Um arquivo de acréscimo por conversa, `<dados>/activity/<threadId>.jsonl`, uma linha JSON por evento. Nunca é reescrito nem editado, como o histórico das mensagens.
- Fica **fora** do JSON da conversa (regravado a cada etapa) e **fora** do que vai aos modelos. Não altera `thread.system` nem o histórico, então não afeta cache de prompt nem raciocínio assinado.
- Eventos:
  - `run`: início e fim de uma execução (modelo, modo de permissão, resultado e duração).
  - `turn`: uma resposta do modelo (modelo que respondeu, tokens, motivo de parada).
  - `tool`: uma chamada de ferramenta, com `decision` (`auto`, `approved`, `approved-always`, `denied`, `blocked`, `invalid`), risco, entrada resumida, `isError` e duração.
- **Privacidade primeiro:**
  - Textos longos são cortados (`[N caracteres]`), então o conteúdo de `write_file` e de `edit_file` não é copiado.
  - Para risco `sensitive`, só o `path` é registrado. Nenhum valor mais.
  - Falha ao gravar o registro nunca derruba o agente.
- O registro acompanha a conversa: apagar a conversa apaga o registro.
- Nada de rede e nada de telemetria para fora da máquina.

### Parte 2: pontos de restauração (implementado)

- Antes de `write_file` e `edit_file`, guardar o conteúdo anterior em `restore/<sha256>` (nomeado pelo conteúdo, como os anexos) e um evento `change` no registro com caminho, hash antes e hash depois. Arquivo novo tem "antes" vazio.
- Reverter um passo restaura o "antes", **só se** o arquivo ainda tem o hash "depois". Se a pessoa mexeu depois, avisa em vez de sobrescrever.
- Comandos (`run_command`) não são revertidos: o registro só diz que rodaram. Isso fica explícito na interface.
- Sem Git, funciona igual. Com Git, não substitui o `git`.
- **Arquivos que costumam guardar segredos nunca são copiados** para `restore/`: a alteração é registrada com `restorable: false` e não pode ser desfeita. Preferimos isso a deixar uma cópia de um `.env` numa pasta que ninguém considera sensível.
- Cada alteração tem `id` próprio. O `callId` das ferramentas não serve de chave: ele se repete entre turnos em alguns provedores e no servidor simulado.
- Desfazer percorre o registro do fim para o começo, então uma cadeia de edições no mesmo arquivo volta ao estado inicial. Cada tentativa gera um evento `revert`, e uma alteração já desfeita não é desfeita de novo.
- Os blocos em `restore/` são compartilhados entre conversas (nomeados por conteúdo) e hoje não são apagados com a conversa.

### Fora de escopo agora

Painel de atividade na interface, política por projeto, mascaramento de segredos antes do envio e memória de projeto. Todos leem este registro, então vêm depois.

## Alternativas descartadas

- **Guardar tudo dentro de `thread.messages`:** o arquivo é regravado a cada etapa e as decisões não são parte do que os modelos devem ver.
- **SQLite:** dependência nativa a mais (já há `node-pty`) para um volume que um JSONL resolve.
- **Registrar o conteúdo completo dos arquivos escritos:** vazaria segredos para um arquivo que as pessoas não imaginam sensível. Para desfazer, o conteúdo anterior vai para o armazém de restauração, por hash.

## Consequências

- Uma pergunta de auditoria vira `grep` num arquivo de texto.
- O formato precisa ser estável: cada linha leva `v: 1`.
- O espaço cresce com o uso. Contamos com linhas pequenas; limpar registros antigos fica para quando houver painel.
- **Não verificado ainda:** nenhum modelo real editou arquivo. O formato do evento `tool` está testado só contra o servidor simulado.

## A aba Atividade

Implementada depois deste ADR. O texto veio do `CLAUDE.md` em 2026-12-10, para abrir espaço lá.

- A aba **Atividade** (painel do projeto) lê as últimas 2000 entradas por `activity.list`: resumo (execuções, ferramentas por decisão, arquivos alterados e desfeitos), custo por modelo com os preços de cada um (inclui a chamada do resumo da compactação) e linha do tempo com filtro para negadas, bloqueadas e erros. Recusas e bloqueios não entram na conta de "erros", porque já têm contagem própria. Conversas anteriores ao registro aparecem vazias.
- **Cache no resumo:** parte da entrada lida do cache, parte da saída no custo e respostas que perderam o cache (leram menos da metade do prompt anterior, acima de 1024 tokens), com a causa: troca de modelo, compactação, pausa de mais de 5 minutos ou outro motivo. Só contam modelos que já mostraram cache.
- Eventos novos desde então: `change`, `compact`, `revert`, `check` (verificação do projeto) e `skill` (uma skill enviada pelo menu `/`, só o nome e a pasta).
