# Extensão própria do Claudio para o Chrome

Plano do item 4 de "O que falta" no `CLAUDE.md`. Ainda não há código: é uma proposta.

## Por que

O atalho "Chrome (seus logins)" usa a extensão do Playwright, que pede aprovação a cada conexão do servidor MCP, inclusive a cada reinício do app. Com uma extensão própria, a permissão passa a ser do Claudio.

## Como funcionaria

- **Extensão (Manifest V3)** com `chrome.debugger` para controlar abas, e `tabs` e `tabGroups` para limitar o acesso às abas que a pessoa liberou.
- **Conexão com o app:** WebSocket em `127.0.0.1` com token de pareamento gerado pelo Claudio, ou Native Messaging. Native Messaging é mais seguro, porque só a extensão com o ID certo fala com o app, mas exige registrar o host em cada sistema.
- **Ferramentas para o modelo:** navegar, clicar, ler a página e capturar a tela, como ferramentas internas, sem `npx` nem servidor MCP externo.
- **Permissão dentro do Claudio:** a pessoa escolhe as abas no app, a aprovação fica salva por projeto, e há um botão de desconectar sempre visível.

## Passos

1. ADR curto escolhendo entre WebSocket local e Native Messaging.
2. Protótipo como extensão não empacotada, com navegar, ler a página e clicar.
3. Publicar como "não listada" na Chrome Web Store, para um grupo pequeno.
4. Publicação aberta, com política de privacidade e justificativa de cada permissão.

## O que a loja exige

- Cadastro de desenvolvedor, com taxa única (era US$ 5; confirmar o valor atual).
- Política de privacidade e justificativa de cada permissão.
- A permissão `debugger` é a mais difícil de aprovar: a revisão costuma ser mais demorada, e o Chrome mostra uma faixa amarela dizendo que a aba está sendo depurada. Isso não dá para evitar.
- Propósito único: a extensão tem que ser claramente a ponte entre o Claudio e o navegador.

## Riscos

- Entregar o navegador logado a um modelo é sensível. Limites necessários: só as abas liberadas, sem acesso a cookies de outras abas e desconexão sempre à mão.
- O Claudio passa a manter a extensão em dia com as versões do Chrome.

## Enquanto isso

Copie o `PLAYWRIGHT_MCP_EXTENSION_TOKEN` da página **Manage clients** da extensão do Playwright e coloque no `env` do servidor `chrome-logado` (Configurações, Ferramentas MCP). Isso dispensa a aprovação a cada conexão. O token dá controle do seu Chrome logado a quem o tiver, então guarde-o como uma senha. Há relato de que, com o token, a primeira navegação às vezes falha porque a sessão se prende à própria página de consentimento (issue 43230 do Playwright, não confirmada por nós).
