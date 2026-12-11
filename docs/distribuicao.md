# Site, instaladores e atualizações

## O que existe agora

- Site em `site/`, com apresentação, perguntas frequentes e downloads consultados no GitHub Releases. O gerador de marcas depende da função Vercel em `api/marcas.js`.
- Instalador NSIS para **Windows x64**, por usuário, sem exigir Node.js instalado.
- Atualizador com `electron-updater`. O app verifica 20 segundos depois de abrir e a cada seis horas. Também existe **Ajustes → Geral → Atualizações**.
- **Cartão da versão** (`VersionCard` em `Updates.tsx`), no rodapé da barra lateral, numa linha só: o ícone do Claudio, a versão instalada e uma pílula com o estado. A pílula fica verde em "Em dia", laranja (`--update`) com versão nova (aí o cartão também ganha borda e brilho laranja, e o nome dá lugar a `1.4.0 → 1.5.0`), azul verificando e vermelha com erro. "Em dia" só aparece depois de uma consulta de verdade (`UpdateStatus.checkedAt`); antes disso, a pílula é "Verificar". Fora do instalador do Windows, diz "Modo dev". A pílula é o próximo passo: verificar de novo (o ponto vira o ícone de recarregar sob o mouse), "Baixar", um anel com o progresso do download ou "Reiniciar". O lado esquerdo abre os Ajustes já na aba Geral, onde ficam as novidades da versão.
- Download e instalação dependem de cliques separados. Não instala ao fechar o app nem reinicia sozinho. A instalação é recusada enquanto qualquer agente estiver trabalhando, inclusive durante a gravação final da conversa.
- Rascunhos e releases marcadas como pré-lançamento não entram no canal atual. A prévia usa versões numéricas, como `0.1.0`, publicadas como releases normais e identificadas como versão de testes no texto.

**Preparado não significa publicado:** é necessário enviar o código ao GitHub, habilitar Pages e publicar uma release antes de oferecer download. O workflow de release já rodou no GitHub e publicou as versões 1.0.2, 1.0.5, 1.0.11 e 1.0.18; várias tags intermediárias falharam e a causa não foi investigada. O workflow de site e a atualização entre versões instaladas ainda não foram conferidos.

## Ver o site localmente

```powershell
npm run site:dev
```

Abra o endereço mostrado pelo Vite. Para gerar os arquivos finais:

```powershell
npm run site:build
```

A saída fica em `dist/site/`. Pode ser hospedada em qualquer serviço estático. Os caminhos são relativos, então também funciona no subdiretório de um GitHub Pages de projeto.

A ilustração da página é marcada como **ilustração do fluxo**, não como captura real do aplicativo. Substitua por capturas reais quando houver material adequado à divulgação.

O site consulta a API pública do GitHub, sem token. Se não existir release, não inventa link de download. Se houver indisponibilidade ou limite de consultas da API, mantém o link para a página de lançamentos. A consulta faz o navegador entrar em contato com o GitHub; não foram adicionados analytics nem cookies pelo site.

## Publicar o site na Vercel

O `vercel.json` na raiz configura o site sem instalar as dependências do Electron. A página `/marcas/` usa a função Vercel `api/marcas.js` para consultar a OpenAI com a chave fornecida pela pessoa e verificar domínios por RDAP. A chave não é armazenada pelo código do servidor; os nomes salvos ficam no navegador. A consulta ao INPI é manual nesta versão e não há garantia de disponibilidade da marca.

A interface abre com `npm run site:dev`, mas o Vite não executa a função `/api/marcas`: para testar geração e domínios é necessário executar o projeto com Vercel CLI (`vercel dev`) ou usar um deploy de prévia na Vercel. Hospedagem puramente estática, incluindo GitHub Pages, não executa essa função.

1. Envie as alterações, incluindo `vercel.json`, para o GitHub.
2. Na Vercel, escolha **Add New → Project** e importe `ricardo-souza-dev/claudio`.
3. Mantenha **Root Directory** na raiz do repositório, não em `site/`.
4. O preset deve ser **Other**. O arquivo de configuração define o build `node scripts/build-site.mjs`, a saída `dist/site` e a instalação sem dependências.
5. Não configure chaves de API de modelos, tokens GitHub ou outras variáveis: o site não precisa delas.
6. Clique em **Deploy**. A Vercel fornece um endereço `*.vercel.app` com HTTPS.
7. Confira a branch de produção `main`. Novos pushes nela passam a atualizar o site automaticamente.
8. Para domínio próprio, use **Settings → Domains** e configure o DNS conforme indicado pela Vercel.

Os instaladores e o feed de atualização continuam no GitHub Releases, independentemente do domínio do site. Não é preciso habilitar GitHub Pages para usar Vercel. Se o workflow **Site** do Pages já estiver habilitado e você não quiser a segunda hospedagem, desative-o em **GitHub → Actions → Site → Disable workflow**.

A publicação na conta Vercel ainda depende da conexão com o GitHub e do primeiro deploy; criar a configuração local não publica o site.

## Publicar o site no GitHub Pages (alternativa)

1. Envie o código para `main` no repositório `ricardo-souza-dev/claudio`.
2. No GitHub, abra **Settings → Pages → Build and deployment → Source → GitHub Actions**.
3. Execute o workflow **Site**, ou envie uma alteração nos arquivos do site.
4. O endereço esperado é `https://ricardo-souza-dev.github.io/claudio/`.
5. Domínio próprio é opcional: configure o domínio no Pages e os registros DNS seguindo a documentação do GitHub. HTTPS deve estar habilitado.

Nenhum domínio foi comprado ou configurado por esta implementação. Não coloque instaladores no Pages: eles ficam no Releases.

## Gerar o instalador localmente

```powershell
npm ci
npm run typecheck
npm test
npm run test:e2e
npm run dist:win
```

Arquivos em `dist/`:

| Arquivo | Uso |
| --- | --- |
| `Claudio-Setup-0.1.0-x64.exe` | Instalador entregue à pessoa |
| `Claudio-Setup-0.1.0-x64.exe.blockmap` | Dados usados para download diferencial |
| `latest.yml` | Versão, nome do instalador e hash SHA-512 |
| `win-unpacked/` | App empacotado, útil para smoke test; não é o instalador |

O empacotador baixa Electron e ferramentas NSIS se ainda não estiverem no cache. O primeiro build precisa de internet. `dist:win` **não publica** arquivos.

## Publicar pelo script Windows

O arquivo `build-project-win.ps1`, na raiz, automatiza a release usando o workflow **Instalador Windows**. A compilação acontece no GitHub Actions, não no computador local. O script não muda a versão nem publica nada só por existir no projeto.

### Preparação

- Windows PowerShell 5.1 ou PowerShell 7, Node.js 22+, Git e [GitHub CLI](https://cli.github.com/) no `PATH`.
- Autenticação no GitHub: execute `gh auth login` uma vez. O Git também precisa estar autorizado a enviar ao `origin` (HTTPS ou SSH).
- Permissão para enviar commits/tags e criar/publicar releases no repositório configurado em `electron-builder.yml`, com Actions habilitado.
- Branch `main`, sem alterações pendentes nem arquivos novos fora do Git. Faça commit de **todo o código que deve entrar na versão**, inclusive do script, antes de executar. Commits locais ainda não enviados podem ser enviados pelo script, desde que a `main` remota seja ancestral da local.

### Comandos

Na raiz do projeto, primeiro confira o plano sem alterar arquivos ou acessar o GitHub:

```powershell
.\build-project-win.ps1 -Version 1.0.1 -Publish -WhatIf
```

Recomendado: gere primeiro um rascunho para testar:

```powershell
.\build-project-win.ps1 -Version 1.0.1
```

O script pede confirmação para iniciar e então:

1. Confere versões, branch, árvore limpa, origem, autenticação e tags/releases existentes.
2. Atualiza `package.json` e `package-lock.json`, faz commit **só desses dois arquivos** e cria `v1.0.1`.
3. Envia `main` e a tag em um único push atômico, sem forçar nada.
4. Acompanha o workflow correspondente à tag e ao commit, até os testes e o build terminarem.
5. Confere o rascunho e baixa `.exe`, `.exe.blockmap` e `latest.yml`.
6. Confere versão, caminho, tamanho e SHA-512 do instalador descrito no feed e guarda os arquivos em `dist/releases/v1.0.1/`.

Teste o instalador e uma atualização real. Depois, retome para publicar:

```powershell
.\build-project-win.ps1 -Version 1.0.1 -Resume -Publish
```

Para fazer tudo em uma execução, use `-Publish` desde o início. **Há uma segunda confirmação imediatamente antes da publicação para todos.** Sem `-Publish`, ou recusando essa confirmação, a release continua em rascunho.

```powershell
.\build-project-win.ps1 -Version 1.0.1 -Publish
```

Por padrão, as notas são geradas pelo GitHub a partir dos commits/PRs. Para usar notas revisadas em um arquivo UTF-8:

```powershell
.\build-project-win.ps1 -Version 1.0.1 -Resume -Publish -NotesFile C:\Temp\claudio-1.0.1.md
```

O script publica como release normal e mais recente. Só então o site e os aplicativos instalados passam a oferecê-la. A instalação continua dependendo do consentimento de cada usuário. A assinatura usa os segredos do workflow; o script não adiciona nem exige um certificado novo.

### Falhas e retomada

- `-Resume` exige a versão solicitada nos dois arquivos e `HEAD` no commit da tag local, na branch `main`. Não aumenta a versão nem recria a tag; se a tag já está no remoto, não faz outro push.
- O prazo padrão para acompanhar Actions é de 60 minutos. Use `-TimeoutMinutes 120` para esperar mais. Fechar o terminal ou atingir esse prazo não cancela o workflow remoto.
- Em falha de infraestrutura, reexecute o workflow no GitHub e use `-Resume`. O workflow usa o código gravado na tag: reexecutá-lo não inclui correções feitas depois. Se o código de uma tag enviada estiver errado, corrija em outro commit e lance **uma versão maior**; não mova nem force a tag antiga. Confira os rascunhos já criados antes de tentar novamente; não apague nem publique um rascunho sem revisá-lo.
- Se uma falha acontecer antes de criar o commit e a tag, confira `git status` e os arquivos de versão antes de tentar de novo. O script não faz reset, stash ou rollback automático.
- A versão precisa ser maior que a local e que as tags/releases estáveis existentes. Releases já publicadas nunca são editadas pelo script, e seus arquivos não são substituídos.
- `-WhatIf` lê a configuração e as versões locais com Node, mas não executa Git, npm ou GitHub CLI. Para execução sem perguntas existe o parâmetro padrão `-Confirm:$false`; use-o apenas numa automação confiável, pois com `-Publish` ele também dispensa a confirmação pública final.

Os testes automatizados do script usam comandos simulados no Windows PowerShell real. Eles **não enviam código nem publicam releases**; uma publicação real continua dependendo das suas credenciais, permissões e da execução do Actions.

## Publicar uma versão

Antes da primeira distribuição pública:

- Escolha a licença. Repositório público sem licença não equivale a código livre.
- Avalie o nome e a apresentação da marca.
- Valide edição de arquivos com APIs reais e explicite os limites da prévia.
- Defina assinatura de código e teste instalação/atualização em ambiente Windows descartável.
- Proteja a conta GitHub, os tokens e as permissões de publicação: o repositório controla o canal de atualização.

Para cada versão:

1. Atualize a versão e o lockfile juntos, por exemplo: `npm version 0.1.1 --no-git-tag-version`.
2. Revise as mudanças, execute as validações e faça o commit. O workflow **Testes no Windows** (`testes.yml`) roda typecheck, testes e e2e no Windows a cada push de branch, sem publicar nada: confira que ele passou no commit antes de lançar, porque é no Windows que o instalador é feito e onde as falhas próprias do sistema aparecem.
3. Com o commit no `main`, publique de um destes jeitos:
   - **Pelo GitHub (sem terminal):** **Actions → Instalador Windows → Run workflow**, na branch `main`. O workflow lê a versão do `package.json`, roda as validações e o build e **só então cria a tag `v` + versão**. Se a tag já existe em outro commit, ele para sem mover nada. O campo **Publicar como** escolhe o destino: `rascunho` (padrão; você confere e publica à mão), `pre-lancamento` (publica fora do canal do atualizador) ou `versao-normal` (publica e o app instalado passa a oferecê-la). A publicação (`scripts/publish-release.ps1`) só roda depois de o rascunho ter os três arquivos conferidos, exige um único rascunho com a tag, nunca altera uma release já publicada e escreve as notas com as mudanças desde a versão anterior. O envio de uma tag `v*` continua criando só o rascunho.
   - **Pelo terminal:** crie a tag que corresponda exatamente à versão (`git tag v0.1.1`) e envie ao GitHub com `git push origin v0.1.1`. O workflow roda ao receber a tag.
4. Em qualquer caso, o que vem a seguir é igual. Uma tag criada pelo próprio workflow não dispara uma segunda execução.
5. O workflow **Instalador Windows** (uma execução, com a tag criada por ele ou recebida) valida tipos, testes e Electron e gera o instalador com `--publish never`. Depois, um passo separado cria ou reutiliza um único rascunho e envia somente os arquivos ausentes. Arquivos existentes precisam ter conteúdo idêntico; releases já publicadas ou rascunhos duplicados interrompem o processo sem substituir nada.
6. Revise a release no GitHub: confirme `.exe`, `.blockmap` e `latest.yml`, escreva as notas e teste os arquivos numa máquina de testes.
7. Publique a release como versão normal, sem marcar **pre-release**. Só então o site e o app instalado passam a oferecê-la.

O pipeline usa o token temporário do Actions com permissão de escrita em releases. Não coloque token no código, no site nem no aplicativo. A configuração pública de download não requer token, pois o repositório é público.

**Não verificado:** os destinos que publicam (`pre-lancamento` e `versao-normal`) nunca rodaram, e o script de publicação não tem teste de execução, só checagens de texto, porque os testes de PowerShell rodam apenas no Windows. O histórico das execuções está em `docs/estado-do-projeto.md`.

Não substitua arquivos de uma versão já publicada: publique uma nova versão. Uma versão ruim deve ser corrigida com número maior; não foi implementado downgrade automático.

## Assinatura de código

O build local atual é **sem assinatura**. O Windows pode mostrar alertas, e SmartScreen também considera a reputação do certificado/arquivo; assinatura não garante ausência de alertas.

O workflow já aceita os segredos `WINDOWS_CSC_LINK` e `WINDOWS_CSC_KEY_PASSWORD`, consumidos pelo electron-builder. Eles são aplicáveis a certificados que possam ser usados por esse mecanismo. Certificados em token/hardware e serviços de assinatura remota podem exigir outro passo de assinatura. Configure conforme o serviço escolhido, sem expor a chave privada.

Antes de distribuir builds assinados:

- Configure o certificado/serviço real e a identidade do editor.
- Confira o `publisherName` gerado em `resources/app-update.yml` do app empacotado e a assinatura do `.exe`.
- Considere tornar a assinatura obrigatória no pipeline com `forceCodeSigning: true` depois de provisionar as credenciais.
- Mantenha a identidade do editor compatível entre releases e planeje a renovação do certificado.

O updater verifica o hash do arquivo descrito no feed e usa HTTPS. **Isso não substitui assinatura:** na configuração sem certificado não há verificação de identidade Authenticode do editor. Não trate o build sem assinatura como distribuição final endurecida.

## O que acontece com os dados

Os dados ficam no diretório `app.getPath('userData')`, separado do programa. No Windows instalado, normalmente `%APPDATA%\Claudio`:

- conversas em JSON;
- anexos;
- preferências e chaves protegidas pelo armazenamento seguro do sistema.

A configuração mantém os dados ao desinstalar (`deleteAppDataOnUninstall: false`). Atualizar o programa não deve removê-los. A pasta de projeto também fica fora da instalação.

Não mude `appId`, `productName` ou a localização de `userData` sem planejar uma migração. Chaves criptografadas não são necessariamente portáveis para outra conta ou computador. Antes de alterar o formato dos dados, implemente uma migração compatível e um backup; esta mudança não introduziu um mecanismo genérico de migração nem de restauração.

## Validar uma atualização real

Ainda é necessário provar uma atualização **instalada → instalada**. Testes automatizados de política e interface não substituem isso:

1. Em VM ou conta Windows descartável, instale a versão A usando o instalador.
2. Crie uma conversa, salve uma preferência e conecte um provedor de testes.
3. Publique uma versão B, com número maior, num canal/repositório de testes separado. Não publique uma versão fictícia no canal das pessoas.
4. Verifique que A detecta B, só baixa após consentimento e não instala ao simplesmente fechar.
5. Durante um agente em execução, confirme a recusa de instalação.
6. Termine o trabalho, escolha **Reiniciar e atualizar** e confira a versão B, os dados e as chaves.
7. Teste interrupção de download, rede indisponível, arquivo inválido e, com assinatura configurada, editor incorreto.

Para testar um feed local, mantenha a substituição restrita a uma build de testes; não foi adicionado override de feed por variável de ambiente no app distribuído.

## O que foi validado nesta implementação

- Checagem TypeScript e testes unitários/integração.
- Electron real com servidor de modelos simulado.
- Site em Chromium do Electron, com resposta de release simulada, layout desktop/mobile e ausência de primeira release.
- Geração local do instalador Windows x64 e dos metadados.
- Abertura de `dist/win-unpacked/Claudio.exe`, leitura de versão e disponibilidade do atualizador empacotado, com dados isolados.

**Não validado:** execução dos workflows no GitHub, publicação efetiva no Pages/Releases, certificado real, instalação via assistente NSIS e atualização instalada entre duas versões. macOS/Linux continuam fora do primeiro lançamento.

As dependências de produção não apresentaram vulnerabilidades no `npm audit --omit=dev` nesta implementação. O audit completo apontou seis ocorrências moderadas na cadeia de desenvolvimento do empacotador; avalie os avisos e as correções compatíveis antes de liberar o pipeline, sem aplicar downgrade automático ou `npm audit fix --force` às cegas.
