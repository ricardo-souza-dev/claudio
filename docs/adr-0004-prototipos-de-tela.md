# ADR 0004: Protótipos de tela

Status: proposto (2026-12-08). Só o card da conversa nova está implementado (veja "Começar pelo card da conversa nova"). O resto depende do item 1 de "O que falta" (um modelo real editando arquivos), porque todo protótipo é escrito com `write_file` e `edit_file`.

## Contexto

O Claude Design, da Anthropic, junta um chat e uma área de prévia: a pessoa descreve o que quer, o Claude monta uma primeira versão e ela refina pelo chat. Um design system com cores, tipografia, componentes e padrões de layout é extraído de código, arquivos e referências e aplicado a todo design novo ([Set up your design system in Claude Design](https://support.claude.com/en/articles/14604397-set-up-your-design-system-in-claude-design)). O protótipo pronto segue para o Claude Code implementar.

O Google Labs publicou em abril de 2026 um formato aberto para descrever o design system aos agentes, o `DESIGN.md`: tokens em YAML (cores, tipografia, espaçamento, cantos, movimento, componentes) e texto explicando quando usar cada um ([especificação](https://github.com/google-labs-code/design.md/blob/main/docs/spec.md)). O formato ainda está na versão `alpha`, e a própria especificação diz que a seção de componentes continua mudando.

No Claudio, o agente já está dentro do projeto. Prototipar e implementar podem acontecer na mesma conversa, com o mesmo histórico, e cada etapa pode usar um modelo diferente.

## Foco

**Prototipar telas do sistema de cada projeto:** site, aplicativo, painel administrativo e qualquer outra interface que o projeto tenha. O design system existe para que os protótipos saiam consistentes entre si e com o que já está no código. Ele não é um fim em si.

Fica fora: apresentações, peças de marketing, exportação para PPTX, PDF ou Canva, importação do Figma, publicação para uma equipe e o design system como produto separado.

## Decisão proposta

### O protótipo é um arquivo do projeto

- Cada tela é um HTML único e autossuficiente em `prototypes/<nome>.html`, com CSS e JavaScript no próprio arquivo. Nada vem da internet (veja "Prévia isolada"): imagens são SVG ou `data:` no próprio arquivo, ou blocos de cor, e fontes que não estão instaladas no sistema caem para a fonte padrão.
- É HTML mesmo quando o sistema real usa React Native, Flutter ou outra tecnologia, porque é o que dá para mostrar rápido e com segurança. Telas de aplicativo usam a largura de um celular.
- Por ser arquivo do projeto, o protótipo entra no Git, nos pontos de restauração e no desfazer por tarefa, e o agente o lê quando for implementar a tela. Quem não quer protótipos no repositório põe a pasta no `.gitignore`.
- O agente escreve com `write_file` e altera com `edit_file`, como qualquer arquivo. Não há ferramenta nova.
- O prompt de sistema ganha um parágrafo fixo, em inglês, em `src/main/agent/context.ts`: protótipos ficam em `prototypes/`, são um HTML autossuficiente sem recursos externos, seguem o `DESIGN.md` quando ele existir e têm acabamento premium (veja "Padrão premium"). O texto não muda entre pedidos, então o cache de prompt continua valendo.

### Padrão premium

Todo protótipo sai com acabamento premium, mesmo quando o pedido não fala nisso. A palavra sozinha não muda o que um modelo escreve, então o padrão é uma lista de critérios que dá para conferir na tela:

- **Tipografia:** uma família, no máximo duas, com escala clara de títulos, texto e rótulos. Títulos grandes com espaçamento entre letras levemente negativo. Números tabulares em tabelas, preços e indicadores.
- **Espaço:** uma escala de 4 ou 8 px usada em tudo, respiro generoso entre seções e alinhamento a uma grade.
- **Cor:** neutros com um leve tom, nunca o cinza puro do navegador. Uma cor de ação e no máximo uma de destaque. Cores de estado (sucesso, alerta, erro) só para estado. Contraste WCAG AA.
- **Profundidade:** bordas de 1 px, sombras suaves em camadas e cantos consistentes. Sem sombra pesada e sem efeito decorativo.
- **Conteúdo real:** nomes, valores, datas e textos plausíveis, no idioma da pessoa. Nunca "Lorem ipsum", "Item 1" ou um botão "Enviar" genérico.
- **Estados:** hover, foco visível pelo teclado, desabilitado e, quando fizer sentido, as telas vazia, de carregamento e de erro.
- **Ícones:** um único conjunto, em SVG no próprio arquivo, com o mesmo traço e tamanho.
- **Responsivo de verdade:** funciona em 390, 768 e 1440 px e se reorganiza em cada largura (a tabela vira lista, o menu lateral vira barra inferior), em vez de só encolher.
- **Movimento:** transições curtas, de 100 a 250 ms, só em mudança de estado, respeitando `prefers-reduced-motion`.
- **Sem o visual genérico de IA:** gradiente roxo, emoji no lugar de ícone, card dentro de card, tudo centralizado e sombra em todo elemento.

**O `DESIGN.md` vem primeiro.** Quando ele existe, os tokens dele valem mais que essas escolhas: o padrão premium trata da execução e não troca a marca do projeto. Sem `DESIGN.md`, o modelo parte de uma base neutra com esses critérios e lista no fim da resposta a fonte, as cores e os cantos que escolheu, para que possam virar o `DESIGN.md`.

**"Implementar no projeto" mantém o padrão.** O pedido pronto pede a mesma tela no código real, com os mesmos estados e a mesma resposta às larguras.

O texto que vai no prompt de sistema, com cerca de 250 tokens:

> Screen prototypes: write one self-contained HTML file in `prototypes/<name>.html`, inside the repository the screen belongs to when the project holds several, with inline CSS, JS and SVG. The preview has no network: CDN scripts and styles (Tailwind's play script, component kits, icon fonts), web fonts and remote images never load, and a page that relies on them shows as unstyled HTML. Write the CSS itself in the file, use fonts installed on the system or embedded as data:, and draw icons as inline SVG. Prototypes look like the project's real screens. Follow `DESIGN.md` (the repository's, else the project's) when it exists; its tokens win over anything below. Without it, before the first prototype read the project's own interface code (theme, CSS variables, Tailwind config, the app layout and one or two real screens) and carry its fonts, colors, radii, spacing and app shell, such as the sidebar and header, into plain CSS. Only a project with no interface starts from a neutral base. The default finish is premium, even if the user doesn't ask: one type family with a clear scale and tabular numbers; a 4 or 8 px spacing scale with generous whitespace; tinted neutrals, one action color, at most one accent, WCAG AA contrast; 1 px borders, soft layered shadows, consistent radii; realistic content in the user's language, never placeholder text; hover, visible focus, disabled, empty, loading and error states; one icon set; layouts that reorganize at 390, 768 and 1440 px; short state transitions that honor `prefers-reduced-motion`. Avoid generic AI styling: purple gradients, emoji as icons, nested cards, shadows on everything. Without `DESIGN.md`, end your reply listing the font, colors and radii you used and the files they came from. Change existing prototypes with `edit_file` instead of rewriting them.

**Atualização de 2026-12-09.** Modelos reais escreveram protótipos com o script do Tailwind por CDN e fontes do Google, que a prévia bloqueia, e a tela aparecia como HTML sem estilo. Também partiam de uma base neutra em vez das telas do projeto. Três mudanças:

- O texto acima diz que a prévia não tem rede e pede, sem `DESIGN.md`, que o modelo leia a interface do projeto antes do primeiro protótipo e reproduza fontes, cores, cantos, espaçamento e a estrutura (menu lateral, cabeçalho).
- `write_file` e `edit_file` num arquivo de `prototypes/` acrescentam ao resultado um aviso ao modelo quando o HTML carrega algo da rede (`externalHosts`, `externalResourcesNote`), para ele corrigir na mesma execução.
- A barra da janela mostra "Sem internet: N sites não carregaram", com os endereços na dica. Como a CSP recusa antes de qualquer requisição, os endereços vêm das mensagens de CSP do console da página.

O texto vai em toda conversa, mesmo nas que não mexem em interface. Como os bytes não mudam, ele fica no cache de prompt. Mandar só quando a pessoa pede um protótipo dependeria de reconhecer o pedido pelo texto, e isso falharia quando o pedido aparece no meio da conversa.

### Prévia isolada

Hoje, HTML escrito por modelo nunca é renderizado. Um protótipo precisa ser, então a exceção é uma janela separada com estas garantias:

- Janela própria, como a de `file-open.ts`: `sandbox`, `contextIsolation`, sem preload e com sessão (`partition`) própria, sem cookies nem armazenamento do app.
- O arquivo é servido por um protocolo próprio que só entrega arquivos de `prototypes/` do projeto da conversa, passando por `resolveInside`.
- Toda requisição de rede da sessão é cancelada, inclusive WebSocket. WebRTC, permissões (câmera, microfone, notificações, área de transferência) e downloads são negados.
- Navegação e `window.open` são bloqueados. Links externos não abrem nem no navegador, porque o endereço pode levar dados da conversa.
- JavaScript roda, porque um protótipo de tela precisa de abas, menus e modais. Sem rede, sem acesso ao app e sem acesso a outros arquivos, o script não tem para onde mandar dados.

A janela tem botões de largura (celular 390 px, tablet 768 px, desktop 1440 px), recarrega sozinha quando o arquivo muda e mostra o nome do arquivo, nunca o título definido pelo HTML.

**Atualização de 2026-12-10.** Qualquer HTML do projeto, fora de `prototypes/`, abre na mesma janela pela aba Arquivos (`openPage` em `prototype-window.ts`), com as mesmas garantias. O protocolo serve só a pasta do arquivo e as subpastas dela, então o que a página carrega de uma pasta acima não aparece. A barra não tem "Implementar no projeto", e a recarga observa só essa pasta, sem subpastas, porque ela pode ser a raiz do projeto, com `node_modules`.

### Na tela

- Quando `write_file` ou `edit_file` altera um arquivo em `prototypes/`, a chamada na conversa ganha o botão "Abrir protótipo".
- O painel do projeto ganha a aba "Protótipos", com a lista de telas e os botões para abrir e mostrar na pasta. A aba precisa caber na linha de 360 px, ao lado de Git, Arquivos e Atividade.
- Na janela do protótipo, "Implementar no projeto" põe na caixa de mensagem um pedido pronto para construir a tela no código real a partir do protótipo e do `DESIGN.md`. A pessoa revisa o pedido antes de enviar.
- Os ajustes são feitos pelo chat. O custo de cada protótipo aparece em Gastos, por tarefa, como o de qualquer pedido.
- "PDF" e "JPG" na barra baixam a tela inteira, não só o que cabe na janela, na largura escolhida (`exportPage` em `prototype-window.ts`). O tamanho vem do depurador (`Page.getLayoutMetrics`), sem rodar nada dentro do protótipo. O PDF é uma página só, da altura da tela, e o JPG desfaz o zoom que encaixa telas largas na janela. Telas acima de 16 mil px de altura são cortadas. A pessoa escolhe onde salvar, e a barra diz o nome do arquivo salvo ou o erro. Os downloads da página continuam negados: quem grava é o processo principal.

### Começar pelo card da conversa nova

Implementado em 2026-12-08 (`designSystemStarter` em `src/renderer/src/starters.ts`).

- A tela da conversa vazia ganha, abaixo das quatro sugestões, um card de linha inteira: "Crie o design system do projeto", com os arquivos que saem (`DESIGN.md` e `design-system.html`). Como as outras sugestões, o clique só preenche a caixa de mensagem, e a pessoa revisa antes de enviar.
- O texto leva as regras inteiras: de onde partir (código de interface, depois anexos, depois perguntas com opções), o formato do `DESIGN.md`, a folha `prototypes/design-system.html` e o padrão premium. Quando o parágrafo da fase 1 entrar no prompt de sistema, o texto encolhe.
- Aparece quando a raiz não tem `DESIGN.md` e o projeto está vazio (só README, licença, instruções e configurações) ou mostra uma interface: na raiz ou um nível abaixo, para monorepos (`index.html`, CSS, configuração de Tailwind, Vite, Next e afins, `components.json`, `pubspec.yaml`, `metro.config.js`, `public/`, `components/` e outros). Dependências, builds e scripts não são abertos, e no máximo 40 pastas são lidas, uma vez por projeto.
- Alterações não commitadas não escondem o card, porque quase todo projeto tem alguma.
- Janelas baixas (menos de 700 px) mostram só as duas primeiras sugestões, e o card fica de fora.

### Design system

- `DESIGN.md` na raiz do projeto, no formato do Google Labs, para que Claude Code, Cursor e outras ferramentas possam ler o mesmo arquivo.
- Na aba Protótipos, "Criar design system" envia à conversa um pedido para o modelo ler CSS, tema, configuração do Tailwind e componentes e escrever o `DESIGN.md`. Prints, o PDF da marca e o logo podem ir anexados.
- Os modelos leem o arquivo com `read_file` antes de prototipar. O conteúdo não vai no prompt de sistema, para não custar tokens em conversas que não mexem em interface.
- A prévia dos tokens (amostras de cor com contraste WCAG, níveis de tipografia, escalas de espaçamento e cantos) é desenhada pelo React a partir de valores validados, nunca como HTML.

### Fases

1. **Protótipo:** parágrafo no prompt de sistema com o padrão premium, janela isolada com larguras e recarga, botão na conversa, aba Protótipos e "Implementar no projeto".
2. **Design system:** "Criar design system", prévia dos tokens e avisos de erro do arquivo (chave duplicada, referência quebrada). Pede uma dependência nova para ler YAML (`yaml`).
3. **Depois, se o uso pedir:** várias telas ligadas num fluxo, comentários num elemento da tela, captura em PNG (`capturePage`) e versões lado a lado.

### Como decidir se fica

Antes de tudo, um teste de segurança: um protótipo que tenta `fetch`, imagem remota, WebSocket, `window.open` e navegação, e nenhuma requisição sai da janela.

Depois, com Anthropic, OpenAI e Gemini, pedir três telas (página inicial de um site, tabela de um painel administrativo e uma tela de aplicativo), com e sem `DESIGN.md`, e conferir:

- se o HTML abre sem erro e sem recursos externos;
- se segue os tokens do `DESIGN.md`;
- quantos critérios do padrão premium cada tela cumpre sem a pessoa pedir, comparando com o mesmo pedido sem o parágrafo no prompt de sistema;
- quanto custa cada tela e cada ajuste, e quantas rodadas são necessárias até ficar aceitável;
- se "Implementar no projeto" chega a uma tela parecida com o protótipo.

## Alternativas descartadas

- **Protótipo no stack real, com servidor de desenvolvimento:** é o que o agente já faz ao implementar. Exige instalar dependências e rodar o projeto, e a prévia dependeria de cada tecnologia.
- **Protótipos guardados nos dados do app:** não sujariam o repositório, mas ficariam fora do Git, do desfazer e das outras ferramentas, e precisariam de armazenamento e IPC novos.
- **iframe na janela principal:** põe HTML de modelo dentro da página que tem `window.uni` e as conversas.
- **`WebContentsView` dentro da janela principal:** roda em processo separado e aceita as mesmas garantias, e deixaria chat e prévia lado a lado, como no Claude Design. Mas é uma camada nativa sobre a interface: menus e diálogos do React não aparecem por cima dela, e a posição precisa acompanhar o layout. Pode substituir a janela separada depois.
- **Sem JavaScript:** mais conservador, mas um protótipo de painel sem abas, menus e modais mostra pouco.
- **Design system no prompt de sistema, como o `CLAUDE.md`:** o modelo sempre veria o arquivo, mas todo pedido pagaria por ele, e mudanças só valeriam em conversas novas, porque o prompt de sistema é escrito uma vez por conversa.

## Consequências

- A regra "HTML escrito por um modelo nunca é renderizado" passa a valer para a janela principal, com a janela de protótipo como única exceção e as garantias acima. O `CLAUDE.md` muda quando a fase 1 entrar.
- Protótipos são respostas longas, e o padrão premium as deixa mais longas: estados, três larguras e conteúdo realista somam tokens de saída. O custo por tela depende de o modelo ajustar com `edit_file` em vez de reescrever o arquivo inteiro.
- Os cerca de 250 tokens do padrão premium entram em toda conversa, inclusive nas que não têm protótipo. No cache, custam a fração do preço de entrada que cada provedor cobra pela leitura do cache.
- O `DESIGN.md` está em `alpha` e pode mudar. A leitura do arquivo deve aceitar o que não conhece, como a própria especificação pede.
