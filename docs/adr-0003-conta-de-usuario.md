# ADR 0003: Conta de usuário (login com GitHub ou Google)

Status: proposto, decisão de **adiar** (2026-12-07). Revisar quando um dos gatilhos abaixo aparecer.

## Contexto

Surgiu a ideia de ter uma conta no site, com login por GitHub ou Google, e a pessoa entrar no perfil dela dentro do app.

O Claudio hoje é local primeiro: chaves criptografadas com `safeStorage`, conversas em JSON no disco, registro de atividade que nunca sai da máquina, e o usuário traz as próprias chaves de API. Não há servidor nosso.

O critério de priorização do produto é o que faz um dev confiar e adotar: instalação, desfazer, sessões longas e custo visível. Os maiores riscos abertos (um modelo real editar arquivos, validar Anthropic e Gemini com ferramentas, distribuição) não dependem de conta.

## Decisão

**Não criar conta de usuário agora.** O app continua funcionando por inteiro sem login, e nenhuma versão futura pode exigir login para usar o que já existe.

Motivos:

- **Confiança.** Exigir login numa ferramenta que lê código e guarda chaves enfraquece o argumento de que tudo fica na máquina.
- **Nenhum risco aberto depende de conta.** Ela não resolve edição por modelo real, desfazer, conversas longas nem instalação.
- **Custo e responsabilidade.** Servidor, banco, LGPD, recuperação de acesso e segurança de dados de terceiros pesam muito para um projeto sem licença definida e sem release publicada.

## Gatilhos para retomar

1. **Sincronização entre máquinas** (preferências, projetos recentes, perfis, talvez conversas). Chaves ficam de fora ou vão criptografadas de ponta a ponta.
2. **Cobrança unificada** (um crédito para todos os modelos, sem gerenciar chaves). Muda o modelo de negócio e toca na neutralidade entre fornecedores.
3. **Equipes** (compartilhar conversas, regras de projeto e limites de gasto).

## Se for implementada

- **GitHub primeiro.** É onde o público está, e o app já usa o GitHub para PRs. Google fica como secundário.
- **Login pelo navegador** (fluxo de dispositivo ou protocolo próprio). Nunca formulário de senha dentro do Electron.
- **Opcional e aditiva.** Sem login, tudo igual. A conta só liga os recursos extras.
- **As regras atuais continuam valendo:** chaves nunca chegam à interface nem ao servidor sem criptografia de ponta a ponta, e o registro de atividade nunca vai a modelos.

## Passo intermediário

Conectar ao GitHub só para PRs (login direto no GitHub, sem servidor nosso). Remove a dependência do `gh` instalado e reduz o atrito de instalação, sem criar conta própria. Fica como item candidato ao "Git mais completo".

## Consequências

- Nada muda no código agora.
- Não há dados de usuários sob nossa guarda, e portanto nenhuma obrigação de LGPD por isso.
- Quem quiser usar em outra máquina precisa reconfigurar chaves e preferências. Aceitável até um gatilho aparecer.
