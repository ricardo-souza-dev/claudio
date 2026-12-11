import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { startMockLlm, type MockLlm } from '../fixtures/mock-llm'

const SHOTS = process.env.E2E_SHOTS
let llm: MockLlm
let dataDir: string
let workspace: string
const running: { app: ElectronApplication; page: Page; problems: string[] }[] = []

async function launch(extraEnv: Record<string, string> = {}): Promise<{ app: ElectronApplication; page: Page; problems: string[] }> {
  const app = await electron.launch({
    args: [path.resolve('out/main/index.js')],
    // Tests must load the production build, even when launched from the running dev app.
    // The person's own folder too, so skills in ~/.claude/skills of whoever runs the tests stay out.
    env: { ...process.env, ELECTRON_RENDERER_URL: '', CLAUDIO_DATA_DIR: dataDir, CLAUDIO_HOME_DIR: path.join(dataDir, 'home'), CLAUDIO_MODEL_FACTS_URL: `${llm.url}/facts.json`, ...extraEnv } as Record<string, string>
  })
  const page = await app.firstWindow()
  const problems: string[] = []
  page.on('pageerror', (error) => problems.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text())
  })
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1240, height: 820 }).catch(() => undefined)
  running.push({ app, page, problems })
  return { app, page, problems }
}

async function seedProviders(): Promise<void> {
  await mkdir(dataDir, { recursive: true })
  await writeFile(
    path.join(dataDir, 'settings.json'),
    JSON.stringify({
      keys: {},
      baseUrls: {},
      mcp: null,
      custom: [
        { id: 'custom-a', name: 'Anthropic', protocol: 'anthropic', baseUrl: `${llm.url}/anthropic` },
        { id: 'custom-o', name: 'OpenAI', protocol: 'openai-responses', baseUrl: `${llm.url}/openai/v1` },
        { id: 'custom-g', name: 'Google', protocol: 'gemini', baseUrl: `${llm.url}/gemini` },
        { id: 'custom-c', name: 'Compatível', protocol: 'openai-chat', baseUrl: `${llm.url}/compat/v1` }
      ],
      prefs: { memory: 'Prefiro respostas curtas.', lastModel: null, permissionMode: 'ask' }
    })
  )
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
}

async function send(page: Page, text: string): Promise<void> {
  const box = page.getByLabel('Mensagem', { exact: true })
  await box.fill(text)
  await box.press('Enter')
}

async function pickModel(page: Page, query: string): Promise<void> {
  await page.keyboard.press('Control+k')
  const search = page.getByRole('dialog').getByRole('textbox')
  await search.fill(query)
  // The list arrives from the providers shortly after the app opens.
  await expect(page.locator('.picker-row').first()).toBeVisible({ timeout: 15_000 })
  await search.press('Enter')
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

/** Answers the system's folder dialog with this folder from now on. */
async function answerFolderDialog(app: ElectronApplication, folder: string): Promise<void> {
  await app.evaluate(({ dialog }, chosen) => {
    ;(dialog as any).showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] })
  }, folder)
}

async function openProject(app: ElectronApplication, page: Page): Promise<void> {
  await answerFolderDialog(app, workspace)
  await page.getByRole('button', { name: 'Escolher a pasta do projeto' }).click()
  await expect(page.getByRole('heading', { name: 'Claudio, o queridinho dos devs.' })).toBeVisible()
}

const idle = (page: Page) => expect(page.getByRole('button', { name: 'Enviar', exact: true })).toBeVisible({ timeout: 20_000 })

test('COM4 is a built-in provider and connects with the OpenAI-compatible protocol', async () => {
  const { app, page, problems } = await launch()
  await openProject(app, page)
  await page.getByRole('button', { name: 'Conectar o primeiro provedor' }).click()
  const row = page.locator('.provider').filter({ has: page.getByRole('button', { name: /^COM4/ }) })
  await expect(row.getByRole('button', { name: /^COM4.*Sem chave/ })).toBeVisible()
  await row.getByRole('button', { name: /^COM4/ }).click()
  const address = row.getByRole('textbox', { name: 'Endereço' })
  await expect(address).toHaveValue('https://llm.com4.com.br/v1')
  await address.fill(`${llm.url}/compat/v1`)
  await row.getByLabel('Chave de API').fill('fake-com4-key')
  await row.getByRole('button', { name: 'Salvar e conectar' }).click()
  await expect(row.getByText(/Conectado: \d+ modelos/)).toBeVisible()
  await row.getByRole('button', { name: 'Começar a conversar' }).click()
  await pickModel(page, 'chat-mock')
  await send(page, 'olá')
  await expect(page.getByText('[openai-chat]')).toBeVisible({ timeout: 15_000 })
  expect(llm.last('openai-chat')!.headers.authorization).toBe('Bearer fake-com4-key')
  expect(problems).toEqual([])
  await app.close()
})

test('provider pickers curate OpenAI, Anthropic and NVIDIA without restricting custom providers, and explain each model', async () => {
  await seedProviders()
  const allowed = ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-5.6']
  const nvidia = [
    'moonshotai/kimi-k3.1-pro', 'nvidia/nemotron-3-ultra-550b-a55b', 'mistralai/mistral-large-4-1t-a52b',
    'nvidia/nemotron-3.5-super-vl-120b-a12b', 'thinkingmachines/inkling-2-small', 'z-ai/glm-5.3-flash', 'poolside/laguna-xs-2.1'
  ]
  const anthropic = ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5', 'claude-fable-5-1', 'claude-haiku-4-5-20261001', 'claude-sonnet-4-6']
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    if (req.url?.startsWith('/anthropic/')) {
      res.end(JSON.stringify({
        data: [...anthropic, 'claude-opus-5', 'claude-sonnet-5-5-preview'].map((id) => ({ id, type: 'model', display_name: id, created_at: '2026-10-01T00:00:00Z' })),
        has_more: false
      }))
    } else if (req.url?.startsWith('/nvidia/')) {
      const others = ['google/gemma-3-4b-it', 'bigcode/starcoder2-15b', 'nvidia/cosmos-reason2-8b', 'nvidia/nemotron-3.5-bolt-e4b', 'nvidia/embed-qa-4']
      res.end(JSON.stringify({ object: 'list', data: [...others, ...nvidia].map((id) => ({ id, object: 'model' })) }))
    } else {
      res.end(JSON.stringify({ data: [...allowed, 'gpt-6-sol', 'gpt-other', 'gpt-6-luna-preview'].map((id) => ({ id })) }))
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    await seedProviders()
    const settingsPath = path.join(dataDir, 'settings.json')
    const settings = JSON.parse(await readFile(settingsPath, 'utf8'))
    // Distinguish custom provider headings from the built-in integrations.
    settings.custom.find((provider: { id: string }) => provider.id === 'custom-o').name = 'OpenAI personalizado'
    settings.custom.find((provider: { id: string }) => provider.id === 'custom-a').name = 'Anthropic personalizado'
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    settings.baseUrls.openai = `${url}/v1`
    settings.baseUrls.anthropic = `${url}/anthropic`
    settings.baseUrls.nvidia = `${url}/nvidia/v1`
    await writeFile(settingsPath, JSON.stringify(settings))
    const { app, page } = await launch()
    // Save only fake credentials; the three providers point at the local test server.
    await page.evaluate(async () => {
      await window.uni.providers.setKey('openai', 'fake')
      await window.uni.providers.setKey('anthropic', 'fake')
      await window.uni.providers.setKey('nvidia', 'fake')
    })
    await page.keyboard.press('Control+k')
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Atualizar lista de modelos' }).click()
    await expect(dialog.getByText('GPT-6.1 Terra', { exact: true })).toBeVisible()
    const byId = (id: string) => dialog.locator(`.picker-row[title="${id}"]`)
    await dialog.getByRole('textbox').fill('OpenAI')
    await expect(page.locator('.picker-row')).toHaveCount(5)
    for (const id of [...allowed, 'gpt-mock']) await expect(byId(id)).toHaveCount(1)
    for (const id of ['gpt-6-sol', 'gpt-other', 'gpt-6-luna-preview']) await expect(byId(id)).toHaveCount(0)
    await dialog.getByRole('textbox').fill('Anthropic')
    await expect(page.locator('.picker-row')).toHaveCount(7)
    for (const id of [...anthropic, 'claude-mock']) await expect(byId(id)).toHaveCount(1)
    for (const id of ['claude-opus-5', 'claude-sonnet-5-5-preview']) await expect(byId(id)).toHaveCount(0)

    // NVIDIA: only the curated development models, with readable names, sorted by them.
    await dialog.getByRole('textbox').fill('NVIDIA')
    const rows = page.locator('.picker-row')
    await expect(rows).toHaveCount(7)
    await expect(rows.locator('.picker-label')).toHaveText([
      'GLM-5.3 Flash', 'Inkling 2 Small', 'Kimi K3.1 Pro', 'Laguna XS 2.1', 'Mistral Large 4', 'Nemotron 3 Ultra', 'Nemotron 3.5 Super VL'
    ])
    for (const id of nvidia) await expect(byId(id)).toHaveCount(1)
    for (const id of ['google/gemma-3-4b-it', 'bigcode/starcoder2-15b', 'nvidia/cosmos-reason2-8b', 'nvidia/nemotron-3.5-bolt-e4b', 'nvidia/embed-qa-4']) {
      await expect(byId(id)).toHaveCount(0)
    }

    // Each row: name, maker and size, the kind of work it suits and what it is best at.
    const laguna = byId('poolside/laguna-xs-2.1')
    await expect(laguna.locator('.picker-meta')).toHaveText('Poolside · 33 bi de parâmetros, 3 bi ativos')
    await expect(laguna.locator('.picker-tier')).toHaveText('Tarefas rotineiras')
    await expect(laguna.locator('.picker-best')).toHaveText('Edições e consertos rápidos de código, com respostas ágeis.')
    const kimi = byId('moonshotai/kimi-k3.1-pro')
    await expect(kimi.locator('.picker-meta')).toHaveText('Moonshot AI · 2,8 tri de parâmetros, 104 bi ativos')
    await expect(kimi.locator('.picker-tier')).toHaveText('Trabalhos complexos')
    await expect(byId('z-ai/glm-5.3-flash').locator('.picker-tier')).toHaveText('Uso geral')
    await shot(page, 'seletor-nvidia')

    // The search also finds a model by its maker.
    await dialog.getByRole('textbox').fill('poolside')
    await expect(rows.locator('.picker-label')).toHaveText(['Laguna XS 2.1'])

    // Closed models say their maker keeps the size to itself.
    await dialog.getByRole('textbox').fill('GPT-6 Luna')
    await expect(rows).toHaveCount(1)
    await expect(rows.locator('.picker-meta')).toHaveText('OpenAI · parâmetros não divulgados')
    await expect(rows.locator('.picker-tier')).toHaveText('Tarefas rotineiras')

    // A model Claudio knows nothing about shows only its name, with no estimates.
    await dialog.getByRole('textbox').fill('chat-mock')
    await expect(rows.first().locator('.picker-label')).toHaveText('chat-mock')
    await expect(rows.first().locator('.picker-tier')).toHaveCount(0)
    await expect(rows.first().locator('.picker-best')).toHaveCount(0)
    await expect(dialog).not.toContainText('US$')
    await dialog.getByRole('textbox').fill('')
    await shot(page, 'seletor-completo')
    await app.close()
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('the thread line meets the composer without a jog', async () => {
  await seedProviders()
  const { app, page } = await launch()
  await openProject(app, page)
  await pickModel(page, 'chat-mock')
  await send(page, 'olá')
  await idle(page)
  for (const width of [1600, 1240, 760]) {
    await page.setViewportSize({ width, height: 820 })
    await expect(async () => {
      const [transcript, composer] = await page.evaluate(() => {
        const lineX = (selector: string): number => {
          const element = document.querySelector(selector)!
          const style = getComputedStyle(element, '::before')
          return element.getBoundingClientRect().left + parseFloat(style.left) + parseFloat(style.marginLeft)
        }
        return [lineX('.transcript-inner'), lineX('.composer')]
      })
      expect(Math.abs(transcript - composer)).toBeLessThan(0.5)
    }).toPass({ timeout: 5000 })
  }
  await app.close()
})

test('composer status controls share height and vertical alignment', async () => {
  await seedProviders()
  const { app, page } = await launch()
  await openProject(app, page)
  for (const model of ['chat-mock', 'gpt-mock']) {
    await pickModel(page, model)
    for (const width of [1240, 760, 640]) {
      await page.setViewportSize({ width, height: 820 })
      await page.evaluate(() => document.fonts.ready)
      await expect(async () => {
        // Read one layout snapshot: the project panel can resize the composer after opening.
        const { metrics, boxRight } = await page.locator('.composer').evaluate((composer) => {
          const nodes = composer.querySelectorAll('.composer-status .model-chip, .composer-status .effort-trigger, .composer-status .permission-trigger, .composer-status .meter-button')
          const box = composer.querySelector('.composer-box')!.getBoundingClientRect()
          const metrics = [...nodes].map((node) => {
            const rect = node.getBoundingClientRect()
            const style = getComputedStyle(node)
            return { height: rect.height, center: rect.top + rect.height / 2, fontSize: style.fontSize, fontFamily: style.fontFamily, fontWeight: style.fontWeight, left: rect.left, right: rect.right }
          })
          return { metrics, boxRight: box.right }
        })
        // A fixed model: no profile picker, which only steers Automático.
        expect(metrics.length).toBe(model === 'chat-mock' ? 3 : 4)
        for (const metric of metrics) {
          expect(metric.height).toBe(28)
          // Controls may wrap on narrow windows, preserving the 28px row and 2px gap.
          const rowOffset = Math.abs(metric.center - metrics[0].center)
          expect(Math.abs(rowOffset - Math.round(rowOffset / 30) * 30)).toBeLessThanOrEqual(1)
          expect(metric.fontSize).toBe(metrics[0].fontSize)
          expect(metric.fontFamily).toBe(metrics[0].fontFamily)
          expect(metric.fontWeight).toBe(metrics[0].fontWeight)
          expect(metric.left).toBeGreaterThanOrEqual(0)
          expect(metric.right).toBeLessThanOrEqual(width)
        }
        expect(metrics.at(-1)!.right).toBeCloseTo(boxRight - 6, 0)
      }).toPass({ timeout: 5000 })
    }
  }
  await app.close()
})

test('collapsed project headings stay compact', async () => {
  const { app, page } = await launch()
  await openProject(app, page)
  const secondWorkspace = path.join(dataDir, 'second-project')
  await mkdir(secondWorkspace)
  // Seed two named conversations: an untouched new one is intentionally absent from the sidebar.
  await page.evaluate(async (folder) => {
    const first = (await window.uni.threads.list())[0]
    await window.uni.threads.rename(first.id, 'Primeiro projeto')
    const second = await window.uni.threads.create(folder, null)
    await window.uni.threads.rename(second.id, 'Segundo projeto')
  }, secondWorkspace)
  const groups = page.locator('.sidebar-project')
  await expect(groups).toHaveCount(2)
  for (const toggle of await groups.locator('.thread-group-toggle').all()) {
    if (await toggle.getAttribute('aria-expanded') === 'true') await toggle.click()
  }
  const gap = () => groups.evaluateAll((nodes) => {
    const first = nodes[0].querySelector('.thread-group')!.getBoundingClientRect()
    const second = nodes[1].querySelector('.thread-group')!.getBoundingClientRect()
    return second.top - first.bottom
  })
  await expect.poll(gap).toBe(2)
  await groups.first().locator('.thread-group-toggle').click()
  await expect(groups.first().locator('.thread-group-toggle')).toHaveAttribute('aria-expanded', 'true')
  await expect(groups.nth(1)).toHaveCSS('margin-top', '10px')
  await app.close()
})

test.beforeAll(async () => {
  llm = await startMockLlm()
})
test.afterAll(() => llm.close())
test.beforeEach(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'uni-e2e-data-'))
  workspace = await mkdtemp(path.join(tmpdir(), 'uni-e2e-work-'))
  execFileSync('git', ['init', '-q'], { cwd: workspace })
  llm.requests.length = 0
})
test.afterEach(async ({}, testInfo) => {
  // A failed test never reaches its own app.close(), and a window left open outlives the run.
  for (const instance of running.splice(0)) {
    if (testInfo.status !== testInfo.expectedStatus && instance.app.windows().length > 0) {
      const state = await instance.page
        .evaluate(() => ({
          text: document.body.innerText.slice(0, 600),
          focus: document.activeElement?.tagName,
          hasFocus: document.hasFocus(),
          dialogs: document.querySelectorAll('[role=dialog]').length,
          root: document.getElementById('root')?.childElementCount
        }))
        .catch((error: Error) => ({ unavailable: error.message }))
      await testInfo.attach('estado-da-pagina', { body: JSON.stringify({ state, problems: instance.problems }, null, 2), contentType: 'application/json' })
      console.log('ESTADO DA FALHA', JSON.stringify({ state, problems: instance.problems }))
      await instance.page.screenshot({ path: testInfo.outputPath('falha.png') }).catch(() => undefined)
    }
    await instance.app.close().catch(() => undefined)
  }
  await rm(workspace, { recursive: true, force: true }).catch(() => undefined)
  await rm(dataDir, { recursive: true, force: true }).catch(() => undefined)
})

test('welcome: the thread starts at the mark, with the project context and ways to begin', async () => {
  await seedProviders()
  // An instruction file, not committed yet: one change for Git, and a name for the context line.
  await writeFile(path.join(workspace, 'CLAUDE.md'), 'Responda em português.\n')
  const branch = execFileSync('git', ['symbolic-ref', '--short', 'HEAD'], { cwd: workspace, encoding: 'utf8' }).trim()
  const { app, page, problems } = await launch()
  await openProject(app, page)
  const mark = page.locator('.welcome-mark')
  const heading = page.getByRole('heading', { name: 'Claudio, o queridinho dos devs.' })
  const context = page.locator('.welcome-context')
  // By class, so the ones a short window hides still count.
  const starters = page.locator('.welcome-starter:not(.welcome-feature)')
  // A project with only instructions in it is about to be built: it is offered a design system too.
  const design = page.locator('.welcome-feature')
  await expect(page.getByRole('group', { name: 'Sugestões para começar' }).getByRole('button')).toHaveCount(5)
  await expect(design).toContainText('Crie o design system do projeto')
  const box = page.getByLabel('Mensagem', { exact: true })

  await expect(context).toContainText(path.basename(workspace))
  await expect(context).toContainText(branch)
  await expect(context).toContainText('CLAUDE.md')
  await expect(context).toContainText(/\d+ ferramentas?/)

  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value }, theme)
    for (const size of [{ width: 1240, height: 820 }, { width: 760, height: 600 }]) {
      await page.setViewportSize(size)
      await expect(mark).toBeVisible()
      const markBounds = await mark.boundingBox()
      const nodeBounds = await page.locator('.composer-node').boundingBox()
      const titleBounds = await heading.boundingBox()
      const composerBounds = await box.boundingBox()
      expect(markBounds).not.toBeNull()
      expect(nodeBounds).not.toBeNull()
      expect(titleBounds).not.toBeNull()
      expect(composerBounds).not.toBeNull()
      // The mark sits on the same line as the composer's node, below the top bar and above the title.
      expect(Math.abs(markBounds!.x + markBounds!.width / 2 - (nodeBounds!.x + nodeBounds!.width / 2))).toBeLessThan(1.5)
      expect(markBounds!.y).toBeGreaterThanOrEqual(40)
      expect(markBounds!.y + markBounds!.height).toBeLessThanOrEqual(titleBounds!.y)
      // Short windows keep two ways to begin, and everything stays above the message box.
      const visible = size.height < 700 ? 2 : 4
      for (let index = 0; index < 4; index++) {
        if (index < visible) await expect(starters.nth(index)).toBeVisible()
        else await expect(starters.nth(index)).toBeHidden()
      }
      const lastBounds = await starters.nth(visible - 1).boundingBox()
      expect(lastBounds).not.toBeNull()
      expect(lastBounds!.y + lastBounds!.height).toBeLessThan(composerBounds!.y)
      // The design system card takes its own row below them, and a short window leaves it out.
      if (size.height < 700) {
        await expect(design).toBeHidden()
      } else {
        await expect(design).toBeVisible()
        const designBounds = await design.boundingBox()
        const groupBounds = await page.getByRole('group', { name: 'Sugestões para começar' }).boundingBox()
        expect(designBounds!.y).toBeGreaterThan(lastBounds!.y + lastBounds!.height)
        expect(Math.abs(designBounds!.width - groupBounds!.width)).toBeLessThan(1.5)
        expect(designBounds!.y + designBounds!.height).toBeLessThan(composerBounds!.y)
      }
      await shot(page, `welcome-${theme}-${size.width}`)
    }
  }

  // The uncommitted file shapes the suggestions.
  await expect(starters).toHaveText([
    'Explique como o projeto está organizado',
    'Revise a alteração não commitada',
    'Encontre a causa de um erro',
    'Escreva testes para o que mudou'
  ])

  // A suggestion fills the message box and waits: nothing is sent.
  await page.setViewportSize({ width: 1240, height: 820 })
  await pickModel(page, 'Claude Simulado')
  await starters.first().click()
  await expect(box).toHaveValue('Explique como este projeto está organizado: as pastas principais, onde fica cada parte e como elas se conectam.')
  await expect(box).toBeFocused()
  await expect(heading).toBeVisible()
  // What is already written stays, with the suggestion after it.
  await box.fill('Antes de tudo:')
  await starters.nth(2).click()
  await expect(box).toHaveValue('Antes de tudo:\n\nEncontre a causa deste erro no código antes de propor uma correção. O erro: ')

  // The design system card fills the box with the whole request, rules included, and waits.
  await box.fill('')
  await design.click()
  await expect(box).toHaveValue(/^Crie o design system deste projeto\.\n\n1\. /)
  await expect(box).toHaveValue(/prototypes\/design-system\.html/)
  await expect(box).toHaveValue(/O acabamento é premium/)
  await expect(box).toBeFocused()
  await expect(heading).toBeVisible()
  // Once the project has a DESIGN.md, the card is gone the next time the window gets focus.
  await writeFile(path.join(workspace, 'DESIGN.md'), '---\nname: Teste\n---\n')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(design).toHaveCount(0)
  await expect(starters).toHaveCount(4)

  await send(page, 'Olá')
  await expect(mark).toHaveCount(0)
  await expect(starters).toHaveCount(0)
  await idle(page)
  expect(problems).toEqual([])
  await app.close()
})

test('first run: locked-down renderer, empty state, connecting a provider through the UI', async () => {
  const { app, page, problems } = await launch()

  // Nothing happens outside a project: there is no message box yet, and the main process refuses too.
  const projectHeading = page.getByRole('heading', { name: 'Em qual projeto vamos trabalhar?' })
  await expect(projectHeading).toBeVisible()
  const mark = page.locator('.welcome-mark')
  await expect(mark).toBeVisible()
  const markBounds = await mark.boundingBox()
  const headingBounds = await projectHeading.boundingBox()
  expect(markBounds).not.toBeNull()
  expect(headingBounds).not.toBeNull()
  expect(markBounds!.y + markBounds!.height).toBeLessThanOrEqual(headingBounds!.y)
  await expect(page.getByLabel('Mensagem', { exact: true })).toHaveCount(0)
  await shot(page, '00-escolher-projeto')
  const refused = await page.evaluate(async () => {
    const uni = (window as any).uni
    const [summary] = await uni.threads.list()
    return uni.chat
      .send({ threadId: summary.id, text: 'oi', mode: 'agent', model: { provider: 'x', id: 'y' }, permissionMode: 'ask' })
      .then(() => 'aceitou')
      .catch((error: Error) => error.message)
  })
  expect(refused).toContain('precisa de um projeto')

  // A folder that no longer exists is refused, with the reason in place.
  await answerFolderDialog(app, path.join(workspace, 'nao-existe'))
  await page.getByRole('button', { name: 'Escolher a pasta do projeto' }).click()
  await expect(page.getByRole('alert')).toContainText('A pasta não existe')
  await expect(page.getByLabel('Mensagem', { exact: true })).toHaveCount(0)

  // A subfolder opens the whole repository, because the context is the project.
  const subfolder = path.join(workspace, 'src', 'interno')
  await mkdir(subfolder, { recursive: true })
  await answerFolderDialog(app, subfolder)
  await page.getByRole('button', { name: 'Escolher a pasta do projeto' }).click()
  await expect(page.getByRole('heading', { name: 'Claudio, o queridinho dos devs.' })).toBeVisible()
  await expect(page.locator('.context-chip.action')).toContainText(path.basename(workspace))

  await expect(page.getByRole('button', { name: 'Conectar o primeiro provedor' })).toBeVisible()
  // Without a model, a suggestion could not become a message.
  await expect(page.getByRole('group', { name: 'Sugestões para começar' })).toHaveCount(0)
  await shot(page, '01-primeira-abertura')

  // The icon the window asks for loads, in the format this system uses.
  const iconFile = path.resolve('resources', process.platform === 'win32' ? 'icon.ico' : 'icon.png')
  const icon = await app.evaluate(({ nativeImage }, file) => nativeImage.createFromPath(file).isEmpty(), iconFile)
  expect(icon).toBe(false)

  // The page has the narrow bridge and nothing else.
  const surface = await page.evaluate(() => ({
    require: typeof (window as any).require,
    process: typeof (window as any).process,
    uni: typeof (window as any).uni,
    csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? ''
  }))
  expect(surface).toMatchObject({ require: 'undefined', process: 'undefined', uni: 'object' })
  expect(surface.csp).toContain("img-src 'self' data:")

  const webPrefs = await app.evaluate(({ BrowserWindow }) => {
    const prefs = (BrowserWindow.getAllWindows()[0].webContents as any).getLastWebPreferences()
    return { sandbox: prefs?.sandbox, contextIsolation: prefs?.contextIsolation, nodeIntegration: prefs?.nodeIntegration }
  })
  expect(webPrefs).toEqual({ sandbox: true, contextIsolation: true, nodeIntegration: false })

  await page.getByRole('button', { name: 'Conectar o primeiro provedor' }).click()
  await expect(page.getByRole('heading', { name: 'Provedores' })).toBeVisible()
  await shot(page, '02-provedores')

  // NVIDIA is a ready provider: its card leads to the page where its key is created.
  const nvidia = page.getByRole('button', { name: /^NVIDIA/ })
  await nvidia.click()
  await expect(page.locator('.provider.open').getByRole('link', { name: 'Obter uma chave' })).toHaveAttribute('href', 'https://build.nvidia.com/settings/api-keys')
  await nvidia.click()
  await expect(page.locator('.provider.open')).toHaveCount(0)

  // There is always a visible way back, and Esc works too.
  await page.getByRole('button', { name: 'Voltar à conversa' }).click()
  await expect(page.getByRole('heading', { name: 'Claudio, o queridinho dos devs.' })).toBeVisible()
  await page.getByRole('button', { name: 'Conectar o primeiro provedor' }).click()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('heading', { name: 'Provedores' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Conectar o primeiro provedor' }).click()

  // A bad address is reported in place.
  await page.getByRole('textbox', { name: 'Nome', exact: true }).fill('Teste')
  await page.getByPlaceholder('https://exemplo.com/v1').fill('ftp://errado')
  await page.getByRole('button', { name: 'Adicionar' }).click()
  await expect(page.getByText('O endereço precisa começar com http:// ou https://')).toBeVisible()

  // Add a custom provider with a key, and confirm the key is not on disk in the clear.
  await page.getByPlaceholder('https://exemplo.com/v1').fill(`${llm.url}/compat/v1`)
  await page.locator('.custom-form input[type=password]').fill('sk-segredo-e2e')
  await page.getByRole('button', { name: 'Adicionar' }).click()
  await expect(page.getByRole('button', { name: /^Teste/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Teste.*modelos/ })).toBeVisible({ timeout: 15_000 })

  const disk = await readFile(path.join(dataDir, 'settings.json'), 'utf8')
  expect(disk).not.toContain('sk-segredo-e2e')
  expect(JSON.stringify(await page.evaluate(() => (window as any).uni.providers.list()))).not.toContain('sk-segredo-e2e')

  await page.getByRole('button', { name: /^Teste/ }).click()
  await page.getByRole('button', { name: 'Testar conexão' }).click()
  await expect(page.getByText(/Conectado: \d+ modelos/)).toBeVisible()
  await page.getByRole('button', { name: 'Começar a conversar' }).click()
  await expect(page.getByRole('heading', { name: 'Provedores' })).toHaveCount(0)

  // The saved key really reaches the provider.
  await pickModel(page, 'chat-mock')
  await send(page, 'olá')
  await expect(page.getByText('[openai-chat]')).toBeVisible({ timeout: 15_000 })
  expect(llm.last('openai-chat')!.headers.authorization).toBe('Bearer sk-segredo-e2e')

  expect(problems).toEqual([])
  await app.close()
})

test('one thread through four providers, with markdown rendered safely', async () => {
  await seedProviders()
  await writeFile(path.join(workspace, 'README.md'), 'Sobre o projeto de teste.')
  const { app, page, problems } = await launch()
  await openProject(app, page)

  await pickModel(page, 'Claude Simulado')
  await send(page, 'Primeira pergunta: como organizo este projeto?')
  await expect(page.getByText('[anthropic]')).toBeVisible({ timeout: 15_000 })
  await idle(page)
  // Answers carry no usage line: tokens and cost live in the context meter.
  await expect(page.locator('.transcript').getByText('10 entrada', { exact: false })).toHaveCount(0)
  await expect(page.locator('.turn-header .usage')).toHaveCount(0)
  await expect(page.getByText('Estimativa desta mensagem:', { exact: false })).toHaveCount(0)

  await pickModel(page, 'gpt-mock')
  await send(page, 'Segunda pergunta, agora com outro modelo.')
  await expect(page.getByText('[openai-responses]')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText('assumiu aqui')).toHaveCount(1)
  await idle(page)

  await pickModel(page, 'Gemini Simulado')
  await send(page, 'Terceira pergunta.')
  await expect(page.getByText('[gemini]')).toBeVisible({ timeout: 15_000 })
  await idle(page)

  await pickModel(page, 'chat-mock')
  await send(page, 'Mostre markdown.')
  await expect(page.locator('.markdown strong', { hasText: 'negrito' })).toBeVisible({ timeout: 15_000 })
  await idle(page)
  await expect(page.getByText('assumiu aqui')).toHaveCount(3)

  // Every provider started from the same project context.
  expect(llm.last('anthropic')!.body.system).toContain('Sobre o projeto de teste.')
  expect(llm.last('openai-responses')!.body.instructions).toBe(llm.last('anthropic')!.body.system)
  expect(llm.last('gemini')!.body.systemInstruction.parts[0].text).toBe(llm.last('anthropic')!.body.system)
  expect(llm.last('openai-chat')!.body.messages[0].content).toBe(llm.last('anthropic')!.body.system)

  // Each provider got the others' words.
  expect(JSON.stringify(llm.last('openai-chat')!.body.messages)).toContain('[gemini]')
  expect(JSON.stringify(llm.last('openai-chat')!.body.messages)).toContain('[anthropic]')

  // Markup from a model never becomes live HTML, and no remote image loads.
  expect(await page.evaluate(() => (window as any).__injetado)).toBeUndefined()
  await expect(page.locator('.markdown img')).toHaveCount(0)
  await expect(page.locator('.blocked-image')).toContainText('rastreador')
  await expect(page.locator('.markdown table')).toBeVisible()
  // The copy button uses the Electron clipboard even when web permissions are denied.
  const copiedCode = page.locator('.code-block').getByRole('button', { name: 'Copiar código' })
  await copiedCode.click()
  await expect(page.locator('.code-block').getByRole('button', { name: 'Copiado' })).toBeVisible()
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('const a = 1')
  await shot(page, '03-fio-quatro-modelos')

  // Links go to the system browser, not into the app.
  const opened = await app.evaluate(({ shell }) => {
    const calls: string[] = []
    ;(shell as any).openExternal = async (url: string) => {
      calls.push(url)
    }
    ;(globalThis as any).__opened = calls
    return true
  })
  expect(opened).toBe(true)
  const before = page.url()
  await page.locator('.markdown a', { hasText: 'um link' }).click()
  expect(page.url()).toBe(before)
  await expect.poll(() => app.evaluate(() => (globalThis as any).__opened)).toEqual(['https://example.com'])

  expect(problems).toEqual([])
  await app.close()

  // Everything is still there after a restart.
  const again = await launch()
  await expect(again.page.getByText('[gemini]')).toBeVisible({ timeout: 15_000 })
  await expect(again.page.getByText('assumiu aqui')).toHaveCount(3)
  await again.app.close()
})

test('a project file written as code opens like a link, and alone in its paragraph becomes a card', async () => {
  await seedProviders()
  await mkdir(path.join(workspace, 'docs'), { recursive: true })
  await writeFile(path.join(workspace, 'docs', 'relatorio.pdf'), '%PDF-1.4')
  const { app, page, problems } = await launch()
  await openProject(app, page)
  await pickModel(page, 'chat-mock')
  await send(page, 'Mostre caminhos-em-codigo.')
  await idle(page)

  const answer = page.locator('.markdown').last()
  await expect(answer.locator('.file-inline', { hasText: 'docs/relatorio.pdf' })).toHaveCount(1, { timeout: 15_000 })
  await expect(answer.locator('.file-link .file-link-name')).toHaveText('relatorio.pdf')
  // A path that isn't a file in the project stays plain code.
  await expect(answer.locator('code', { hasText: 'nao-existe.pdf' })).toHaveCount(1)
  await expect(answer.locator('.file-inline', { hasText: 'nao-existe.pdf' })).toHaveCount(0)

  expect(problems).toEqual([])
  await app.close()
})

test('agent: asks before acting, edits files, runs commands, and can be interrupted', async () => {
  await seedProviders()
  await writeFile(path.join(workspace, 'AGENTS.md'), 'Sempre escreva testes.')
  const { app, page, problems } = await launch()
  await openProject(app, page)
  await expect(page.locator('.context-chip.action')).toContainText(path.basename(workspace))
  await pickModel(page, 'Claude Simulado')

  // Denied: nothing is written.
  await send(page, 'ferramenta: write_file {"path":"negado.txt","content":"não"}')
  await expect(page.getByText('Alterar este arquivo?')).toBeVisible({ timeout: 15_000 })
  // The card never takes focus: an Enter meant for the message box can't approve anything.
  await expect(page.getByLabel('Mensagem', { exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Alterar este arquivo?')).toBeVisible()
  await page.getByRole('button', { name: 'Negar' }).click()
  await idle(page)
  await expect(readFile(path.join(workspace, 'negado.txt'))).rejects.toThrow()
  await expect(page.locator('.tool-denied .tool-status')).toHaveText('não permitido')

  // Allowed: the file exists.
  await send(page, 'ferramenta: write_file {"path":"novo.txt","content":"olá mundo\\nsegunda linha"}')
  await expect(page.getByText('Alterar este arquivo?')).toBeVisible({ timeout: 15_000 })
  await shot(page, '04-aprovacao')
  await page.getByRole('button', { name: 'Permitir', exact: true }).click()
  await expect(page.locator('.markdown', { hasText: 'ferramenta concluída' }).last()).toBeVisible({ timeout: 15_000 })
  await idle(page)
  expect(await readFile(path.join(workspace, 'novo.txt'), 'utf8')).toBe('olá mundo\nsegunda linha')

  // Another model continues the same work: it edits what the first one wrote.
  await pickModel(page, 'chat-mock')
  await send(page, 'ferramenta: edit_file {"path":"novo.txt","old_string":"mundo","new_string":"fio"}')
  await expect(page.locator('.diff')).toBeVisible({ timeout: 15_000 })
  await shot(page, '05-diff')
  await page.getByRole('button', { name: 'Sempre nesta conversa' }).click()
  await idle(page)
  expect(await readFile(path.join(workspace, 'novo.txt'), 'utf8')).toContain('olá fio')

  // Allowed for the conversation: no second question.
  await send(page, 'ferramenta: edit_file {"path":"novo.txt","old_string":"fio","new_string":"fio único"}')
  await expect(async () => {
    expect(await readFile(path.join(workspace, 'novo.txt'), 'utf8')).toContain('fio único')
  }).toPass({ timeout: 15_000 })
  await idle(page)

  // A command runs and its output can be inspected.
  await send(page, 'ferramenta: run_command {"command":"echo saida-do-comando"}')
  await expect(page.getByText('Executar este comando?')).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Permitir', exact: true }).click()
  await idle(page)
  const commandGroup = page.locator('.tool-group').last()
  await expect(commandGroup.locator('.tool-group-toggle')).toHaveAttribute('aria-expanded', 'false')
  await expect(commandGroup.locator('.tool-group-count')).toHaveCount(0)
  await expect(commandGroup.locator('.tool-group-toggle')).toContainText('Concluído')
  await commandGroup.locator('.tool-group-toggle').click()
  await page.locator('.tool-row', { hasText: 'run_command' }).last().click()
  await expect(page.locator('.tool-output').last()).toContainText('saida-do-comando')
  await shot(page, '06-ferramentas')

  // Project instructions reached the model, whichever one it is.
  expect(llm.last('openai-chat')!.body.messages[0].content).toContain('Sempre escreva testes.')
  await expect(page.locator('.context-chip', { hasText: 'AGENTS.md' })).toBeVisible()

  // Legacy read-only preferences still refuse without asking, though no longer offered in the composer.
  await page.evaluate(() => window.uni.prefs.set({ permissionMode: 'read-only' }))
  await page.reload()
  await expect(page.getByRole('button', { name: 'Modo: Somente leitura', exact: true })).toBeVisible()
  await send(page, 'ferramenta: write_file {"path":"bloqueado.txt","content":"x"}')
  await idle(page)
  await expect(page.getByText('Alterar este arquivo?')).toHaveCount(0)
  await expect(readFile(path.join(workspace, 'bloqueado.txt'))).rejects.toThrow()

  // Interrupting keeps what was already written.
  await send(page, 'lento')
  await expect(page.locator('.turn.live .markdown')).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Interromper' }).click()
  await expect(page.getByText('Interrompido por você.')).toBeVisible({ timeout: 10_000 })
  await idle(page)
  await send(page, 'continuando depois da interrupção')
  await expect(page.getByText('continuando depois da interrupção')).toBeVisible()
  await idle(page)

  // The folder can't change once the conversation has begun.
  await expect(page.locator('.context-chip.action')).toBeDisabled()

  expect(problems).toEqual([])
  await app.close()
})

test('restore points: the agent\'s file changes can be undone, one file or all, never over your own edits', async () => {
  await seedProviders()
  await writeFile(path.join(workspace, 'velho.txt'), 'conteúdo original')
  await writeFile(path.join(workspace, '.env'), 'CHAVE=1')
  const { app, page, problems } = await launch()
  await openProject(app, page)
  await pickModel(page, 'Claude Simulado')

  const panel = page.getByRole('region', { name: 'Alterações do agente' })
  await expect(panel).toHaveCount(0)

  for (const call of [
    'write_file {"path":"velho.txt","content":"reescrito pelo agente"}',
    'write_file {"path":"novo.txt","content":"criado pelo agente"}',
    'write_file {"path":".env","content":"CHAVE=2"}'
  ]) {
    await send(page, `ferramenta: ${call}`)
    await page.getByRole('button', { name: 'Permitir', exact: true }).click({ timeout: 15_000 })
    await idle(page)
  }

  await expect(panel).toContainText('3 arquivos alterados pelo agente')
  await panel.getByRole('button', { name: /arquivos alterados/ }).click()
  await expect(panel.getByText('sem como desfazer')).toBeVisible()
  await shot(page, '06-restauracao')

  // One file: it takes a second click, and then the original comes back.
  await panel.getByRole('button', { name: 'Desfazer alterações em velho.txt' }).click()
  expect(await readFile(path.join(workspace, 'velho.txt'), 'utf8')).toBe('reescrito pelo agente')
  await panel.getByRole('button', { name: 'Confirmar: Desfazer alterações em velho.txt' }).click()
  await expect(panel).toContainText('1 alteração desfeita')
  expect(await readFile(path.join(workspace, 'velho.txt'), 'utf8')).toBe('conteúdo original')

  // Your own edit after the agent is never overwritten.
  await writeFile(path.join(workspace, 'novo.txt'), 'criado pelo agente, e eu mexi depois')
  await panel.getByRole('button', { name: 'Desfazer todas as alterações do agente' }).click()
  await panel.getByRole('button', { name: 'Confirmar: Desfazer todas as alterações do agente' }).click()
  await expect(panel.getByRole('status')).toContainText('novo.txt (mudou depois do agente)')
  await expect(panel.getByRole('status')).toContainText('.env (não dá para desfazer)')
  expect(await readFile(path.join(workspace, 'novo.txt'), 'utf8')).toBe('criado pelo agente, e eu mexi depois')
  expect(await readFile(path.join(workspace, '.env'), 'utf8')).toBe('CHAVE=2')
  expect(problems.filter((message) => !message.includes('Autofill'))).toEqual([])
})

test('project check runs after the agent edits, and its failure goes back to the model to fix', async () => {
  await seedProviders()
  // Fails until a.txt says "ok". The output tells the simulated model how to fix it.
  await writeFile(path.join(workspace, 'check.js'), [
    "const fs = require('fs')",
    "const text = fs.existsSync('a.txt') ? fs.readFileSync('a.txt', 'utf8') : ''",
    "if (text !== 'ok') { console.log('a.txt: valor inesperado'); console.log('ferramenta: write_file {\"path\":\"a.txt\",\"content\":\"ok\"}'); process.exit(1) }",
    "console.log('tudo certo')"
  ].join('\n'))
  const { app, page, problems } = await launch()
  await openProject(app, page)
  await pickModel(page, 'chat-mock')

  // Set in the project panel, with suggestions from the project's own files.
  const panel = page.getByRole('complementary', { name: /^Projeto/ })
  await panel.getByRole('button', { name: 'Configurar verificação do projeto' }).click()
  const settings = panel.getByRole('group', { name: 'Verificação do projeto' })
  await settings.getByRole('textbox').fill('node check.js')
  await settings.getByRole('button', { name: 'Salvar' }).click()
  await expect(panel.getByRole('button', { name: 'Verificação do projeto: node check.js' })).toBeVisible()

  await send(page, 'ferramenta: write_file {"path":"a.txt","content":"quebrado"}')
  await page.getByRole('button', { name: 'Permitir', exact: true }).click({ timeout: 15_000 })
  // The fix the model makes after reading the failure asks too, as any edit in this mode.
  await page.getByRole('button', { name: 'Permitir', exact: true }).click({ timeout: 30_000 })
  await idle(page)

  expect(await readFile(path.join(workspace, 'a.txt'), 'utf8')).toBe('ok')
  // The failure shows as part of the agent's work, with its output on demand.
  const failure = page.locator('.check-failure')
  await expect(failure).toHaveCount(1)
  await expect(failure).toContainText('Verificação do projeto falhou: node check.js')
  await expect(failure).toContainText('enviada ao modelo · 1 de 2')
  await failure.getByRole('button').click()
  await expect(failure.locator('.tool-output')).toContainText('a.txt: valor inesperado')
  // It is not one of your messages: no user bubble carries it.
  await expect(page.locator('.turn.user')).toHaveCount(1)
  await expect(page.getByRole('status').filter({ hasText: 'A verificação do projeto passou: node check.js' })).toBeVisible()
  expect(problems).toEqual([])
  await app.close()
})

test('undo the last task: only what its message changed goes back, older tasks stay', async () => {
  await seedProviders()
  await writeFile(path.join(workspace, 'base.txt'), 'original')
  const { app, page, problems } = await launch()
  await openProject(app, page)
  await pickModel(page, 'Claude Simulado')
  const panel = page.getByRole('region', { name: 'Alterações do agente' })

  // Two tasks, each its own message.
  for (const call of ['write_file {"path":"base.txt","content":"tarefa um"}', 'write_file {"path":"segunda.txt","content":"tarefa dois"}']) {
    await send(page, `ferramenta: ${call}`)
    await page.getByRole('button', { name: 'Permitir', exact: true }).click({ timeout: 15_000 })
    await idle(page)
  }
  await expect(panel).toContainText('2 arquivos alterados pelo agente')

  // Grouped by the message that caused them, newest first.
  await panel.getByRole('button', { name: /arquivos alterados/ }).click()
  const tasks = panel.locator('.changes-task')
  await expect(tasks).toHaveCount(2)
  await expect(tasks.first()).toContainText('segunda.txt')
  await expect(tasks.last()).toContainText('base.txt')

  // One click arms it, the second undoes only the latest task.
  const undoLatest = panel.getByRole('button', { name: /^Desfazer a última tarefa/ })
  await undoLatest.click()
  await panel.getByRole('button', { name: /^Confirmar: Desfazer a última tarefa/ }).click()
  await expect(panel.getByRole('status')).toContainText('1 alteração desfeita')
  await expect(readFile(path.join(workspace, 'segunda.txt'), 'utf8')).rejects.toThrow()
  expect(await readFile(path.join(workspace, 'base.txt'), 'utf8')).toBe('tarefa um')

  // With one task left, "the last task" and "everything" are the same: one button remains.
  await expect(panel).toContainText('1 arquivo alterado pelo agente')
  await expect(undoLatest).toHaveCount(0)
  await expect(panel.getByRole('button', { name: 'Desfazer todas as alterações do agente' })).toBeVisible()
  expect(problems.filter((message) => !message.includes('Autofill'))).toEqual([])
  await app.close()
})

test('compaction: older rounds become a summary for the model, and stay visible for you', async () => {
  await seedProviders()
  const { app, page, problems } = await launch()
  await openProject(app, page)
  await pickModel(page, 'Claude Simulado')
  const filler = ' com bastante texto para que o resumo seja bem menor do que o trecho original inteiro'

  const meter = page.getByRole('button', { name: /Uso da conversa/ })
  await meter.click()
  await expect(page.getByRole('button', { name: 'Compactar conversa' })).toBeDisabled()
  await expect(page.getByRole('dialog', { name: 'Uso da conversa' })).toContainText('só uma rodada')
  await page.keyboard.press('Escape')

  for (const name of ['PRIMEIRA', 'SEGUNDA', 'TERCEIRA']) {
    await send(page, `${name}-PERGUNTA${filler}`)
    await idle(page)
  }

  await meter.click()
  await page.getByRole('button', { name: 'Compactar conversa' }).click()
  const divider = page.locator('.compaction-divider')
  await expect(divider).toBeVisible({ timeout: 15_000 })
  await idle(page)
  await divider.locator('summary').click()
  await expect(divider).toContainText('RESUMO-SIMULADO')
  await shot(page, '07-compactacao')

  // Everything is still on screen.
  for (const name of ['PRIMEIRA', 'SEGUNDA', 'TERCEIRA']) await expect(page.getByText(`${name}-PERGUNTA`).first()).toBeVisible()

  // The model gets the summary and the last round, not the compacted ones.
  await send(page, `QUARTA-PERGUNTA${filler}`)
  await idle(page)
  const body = JSON.stringify(llm.last('anthropic')!.body)
  expect(body).toContain('RESUMO-SIMULADO')
  expect(body).toContain('TERCEIRA-PERGUNTA')
  expect(body).not.toContain('PRIMEIRA-PERGUNTA')
  expect(body).not.toContain('SEGUNDA-PERGUNTA')
  expect(problems.filter((message) => !message.includes('Autofill'))).toEqual([])
})

test('activity tab: what the agent did, decided and cost, from the conversation\'s own log', async () => {
  await seedProviders()
  const { app, page, problems } = await launch()
  await openProject(app, page)
  await pickModel(page, 'Claude Simulado')

  await page.getByRole('tab', { name: 'Atividade' }).click()
  await expect(page.getByText('Nada registrado nesta conversa ainda.')).toBeVisible()

  await send(page, 'ferramenta: write_file {"path":"a.txt","content":"um"}')
  await page.getByRole('button', { name: 'Permitir', exact: true }).click({ timeout: 15_000 })
  await idle(page)
  await send(page, 'ferramenta: write_file {"path":"b.txt","content":"dois"}')
  await page.getByRole('button', { name: 'Negar' }).click({ timeout: 15_000 })
  await idle(page)

  const activity = page.getByLabel('Atividade da conversa')
  await expect(activity.getByText('Execuções', { exact: true }).locator('xpath=following-sibling::dd[1]')).toHaveText('2')
  await expect(activity.getByText('Aprovadas por você').locator('xpath=following-sibling::dd[1]')).toHaveText('1')
  await expect(activity.getByText('Negadas ou bloqueadas').locator('xpath=following-sibling::dd[1]')).toHaveText('1')
  await expect(activity.getByText('Arquivos alterados').locator('xpath=following-sibling::dd[1]')).toHaveText('1')
  await expect(activity.getByRole('list', { name: 'Por modelo' })).toContainText('Claude Simulado')
  await expect(activity.locator('.activity-timeline li', { hasText: 'write_file · aprovado' })).toContainText('a.txt')
  await expect(activity.locator('.activity-timeline li', { hasText: 'write_file · negado' })).toContainText('b.txt')
  await shot(page, '08-atividade')

  // The filter keeps what needs a look: here, the refusal.
  await activity.getByLabel('Só negadas, bloqueadas e erros').check()
  await expect(activity.locator('.activity-timeline li', { hasText: 'write_file · negado' })).toBeVisible()
  await expect(activity.locator('.activity-timeline li', { hasText: 'write_file · aprovado' })).toHaveCount(0)
  expect(problems.filter((message) => !message.includes('Autofill'))).toEqual([])
})

test('design tab: prototypes open in an isolated preview that reaches no server and reloads on change', async () => {
  // Anything the prototype manages to send arrives here.
  const hits: string[] = []
  const outside = createServer((req, res) => {
    hits.push(req.url ?? '')
    res.end('ok')
  })
  await new Promise<void>((resolve) => outside.listen(0, '127.0.0.1', resolve))
  const leak = `http://127.0.0.1:${(outside.address() as AddressInfo).port}`
  try {
    await seedProviders()
    const { app, page, problems } = await launch()
    await openProject(app, page)
    await pickModel(page, 'Claude Simulado')

    const panel = page.getByRole('complementary', { name: /^Projeto/ })
    await panel.getByRole('tab', { name: 'Design' }).click()
    await expect(panel.getByText(/Nenhuma tela em/)).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Criar design system' })).toBeVisible()

    const html = [
      '<!doctype html><html><head><title>Título do HTML</title></head><body><h1 id="t">Tela de login</h1>',
      `<img src="${leak}/imagem.png"><script>`,
      `fetch('${leak}/fetch').catch(() => {});`,
      `try { new WebSocket('${leak.replace('http', 'ws')}/ws') } catch {}`,
      `window.open('${leak}/janela');`,
      '</script></body></html>'
    ].join('')
    await send(page, `ferramenta: write_file ${JSON.stringify({ path: 'prototypes/login.html', content: html })}`)
    await page.getByRole('button', { name: 'Permitir', exact: true }).click({ timeout: 15_000 })
    await idle(page)

    // The conversation offers the screen it just wrote, and so does the tab.
    await expect(page.getByRole('button', { name: /Abrir protótipo\s*login/ })).toBeVisible()
    await expect(panel.locator('.design-row', { hasText: 'login' })).toBeVisible()
    await shot(page, '41-aba-design')

    await panel.locator('.design-open', { hasText: 'login' }).click()
    // The window holds two pages: the app's toolbar and, in its own view, the prototype.
    const pageOf = async (prefix: string): Promise<Page> => {
      await expect.poll(() => app.windows().some((entry) => entry.url().startsWith(prefix)), { timeout: 10_000 }).toBe(true)
      return app.windows().find((entry) => entry.url().startsWith(prefix))!
    }
    const preview = await pageOf('claudio-prototype:')
    const bar = await pageOf('data:text/html')
    await expect(preview.locator('#t')).toHaveText('Tela de login')
    await expect(bar.getByRole('button', { name: 'Desktop, 1440 px' })).toHaveAttribute('aria-pressed', 'true')
    expect(preview.url()).toMatch(/^claudio-prototype:\/\/[0-9a-f-]+\/login\.html$/)
    // The window shows the file's name and width, never the title the HTML sets.
    const titles = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => window.getTitle()))
    expect(titles.some((title) => /^login\.html · 1440 px/.test(title))).toBe(true)
    expect(titles).not.toContain('Título do HTML')
    // What the page tried to load from the network is named in the toolbar, as text.
    const blocked = bar.getByRole('status').filter({ hasText: 'Sem internet' })
    await expect(blocked).toHaveText('Sem internet: 1 site não carregou')
    await expect(blocked).toHaveAttribute('title', new RegExp(`não carregou: 127\\.0\\.0\\.1:${new URL(leak).port}\\.`))
    // The model heard it when it wrote the file.
    expect(JSON.stringify(llm.last('anthropic')!.body.messages)).toContain('The prototype preview has no network')

    // The image, fetch, WebSocket and window.open in the file reached nothing, and neither does this.
    const fetched = await preview.evaluate((url) => fetch(url).then(() => 'saiu', () => 'bloqueado'), `${leak}/evaluate`)
    expect(fetched).toBe('bloqueado')
    expect(app.windows()).toHaveLength(3)

    // The toolbar changes the width the prototype is drawn at.
    await bar.getByRole('button', { name: 'Celular, 390 px' }).click()
    await expect(bar.getByRole('button', { name: 'Celular, 390 px' })).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => preview.evaluate(() => window.innerWidth)).toBe(390)
    await expect.poll(async () => (await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => window.getTitle()))).includes('login.html · 390 px')).toBe(true)
    if (SHOTS) {
      // The window as drawn on screen: toolbar and prototype together.
      const png = await app.evaluate(async ({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows().find((entry) => entry.getTitle().startsWith('login.html'))!
        return (await window.capturePage()).toPNG().toString('base64')
      })
      await writeFile(path.join(SHOTS, '43-janela-prototipo.png'), Buffer.from(png, 'base64'))
    }

    // Changing the file reloads the preview.
    await writeFile(path.join(workspace, 'prototypes', 'login.html'), '<h1 id="t">Tela nova</h1>')
    await expect(preview.locator('#t')).toHaveText('Tela nova', { timeout: 10_000 })
    await shot(preview, '42-previa-prototipo')

    // The whole screen downloads as PDF and as JPG, at the width chosen in the toolbar.
    const downloads = await mkdtemp(path.join(tmpdir(), 'claudio-baixar-'))
    const saveAs = (file: string | null) =>
      app.evaluate(({ dialog }, chosen) => {
        ;(dialog as any).showSaveDialog = async () => (chosen ? { canceled: false, filePath: chosen } : { canceled: true, filePath: '' })
      }, file)
    await saveAs(path.join(downloads, 'login.pdf'))
    await bar.getByRole('button', { name: 'Baixar como PDF' }).click()
    await expect(bar.getByRole('status').filter({ hasText: 'salvo' })).toHaveText('PDF salvo: login.pdf', { timeout: 15_000 })
    const pdf = await readFile(path.join(downloads, 'login.pdf'))
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
    // One page, 390 CSS pixels wide (292.5 points).
    const pages = [...pdf.toString('latin1').matchAll(/\/MediaBox \[0 0 ([\d.]+) /g)]
    expect(pages).toHaveLength(1)
    // Chromium rounds the paper size a little.
    expect(Math.abs(Number(pages[0][1]) - 292.5)).toBeLessThan(2)
    await saveAs(path.join(downloads, 'login.jpg'))
    await bar.getByRole('button', { name: 'Baixar como JPG' }).click()
    await expect(bar.getByRole('status').filter({ hasText: 'salvo' })).toHaveText('JPG salvo: login.jpg', { timeout: 15_000 })
    const jpg = await readFile(path.join(downloads, 'login.jpg'))
    expect([...jpg.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff])
    const drawn = await app.evaluate(({ nativeImage }, file) => nativeImage.createFromPath(file).getSize(), path.join(downloads, 'login.jpg'))
    expect(drawn.width).toBe(390)
    // Cancelling the dialog writes nothing.
    await saveAs(null)
    await bar.getByRole('button', { name: 'Baixar como JPG' }).click()
    await expect.poll(() => readdir(downloads)).toEqual(['login.jpg', 'login.pdf'])
    await rm(downloads, { recursive: true, force: true })

    // A file outside prototypes/ is not served, even through a crafted path.
    await writeFile(path.join(workspace, 'segredo.html'), '<p id="s">segredo</p>')
    const outsideFile = await preview.evaluate(() => new Promise<string>((resolve) => {
      const frame = document.createElement('iframe')
      frame.src = '/..%2Fsegredo.html'
      frame.onload = () => resolve(frame.contentDocument?.body?.innerText ?? '')
      document.body.append(frame)
    }))
    expect(outsideFile).not.toContain('segredo')

    // Navigating away is cancelled. Checked from the main process: Playwright keeps waiting for a navigation that never ends.
    await preview.evaluate((url) => setTimeout(() => { location.href = url }, 0), `${leak}/navegar`)
    await new Promise((resolve) => setTimeout(resolve, 500))
    const urls = await app.evaluate(({ webContents }) => webContents.getAllWebContents().map((contents) => contents.getURL()))
    expect(urls.filter((url) => url.startsWith('claudio-prototype:'))).toHaveLength(1)
    expect(urls.some((url) => url.includes('/navegar'))).toBe(false)
    expect(hits).toEqual([])

    // "Implementar no projeto" leaves the request in the box, unsent.
    await panel.getByRole('button', { name: 'Implementar login no projeto' }).click()
    const box = page.getByLabel('Mensagem', { exact: true })
    await expect(box).toHaveValue(/Implemente no código real do projeto a tela do protótipo prototypes\/login\.html/)
    // The same from the preview's toolbar, which brings the conversation forward.
    await box.fill('')
    await bar.getByRole('button', { name: /Implementar/ }).click()
    await expect(box).toHaveValue(/a tela do protótipo prototypes\/login\.html/)
    expect(problems.filter((message) => !message.includes('Autofill'))).toEqual([])
  } finally {
    await new Promise((resolve) => outside.close(resolve))
  }
})

test('app preview: a project server runs in the panel, the page shows inside the app, and the agent sees it', async () => {
  // The project's own server: it says where it listens, logs an error and asks for an API that does not exist.
  await writeFile(path.join(workspace, 'package.json'), JSON.stringify({ name: 'loja', scripts: { dev: 'node server.js' } }))
  await writeFile(path.join(workspace, 'server.js'), [
    "const http = require('http')",
    "const page = '<!doctype html><title>Loja Simulada</title><h1 id=\"t\">Loja</h1><script>console.error(\"Falha ao montar o carrinho\"); fetch(\"/api/produtos\")</script>'",
    "const server = http.createServer((req, res) => {",
    "  if (req.url === '/api/produtos') { res.writeHead(404); return res.end('não') }",
    "  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(page)",
    "})",
    "server.listen(0, '127.0.0.1', () => console.log('  ➜  Local:   http://127.0.0.1:' + server.address().port + '/'))"
  ].join('\n'))
  await writeFile(path.join(workspace, 'outro.js'), "console.log('outro no ar'); setInterval(() => {}, 1000)")
  await seedProviders()
  const { app, page, problems } = await launch()
  await openProject(app, page)
  await pickModel(page, 'Claude Simulado')

  await page.getByRole('button', { name: 'Abrir a prévia do app' }).click()
  const panel = page.getByRole('complementary', { name: 'Prévia do app' })
  await expect(panel.getByText('Inicie o servidor do projeto acima')).toBeVisible()
  // The project's own scripts are offered; one click starts it.
  await panel.getByRole('button', { name: 'npm run dev' }).click()
  const processes = panel.getByRole('list', { name: 'Processos do projeto' })
  const address = processes.getByRole('button', { name: /^127\.0\.0\.1:\d+$/ })
  await expect(address).toBeVisible({ timeout: 20_000 })
  const url = `http://${await address.textContent()}/`

  // The page it serves opens by itself, in a view of its own inside the window, over the viewport.
  await expect.poll(() => app.windows().some((entry) => entry.url() === url), { timeout: 15_000 }).toBe(true)
  const site = app.windows().find((entry) => entry.url() === url)!
  await expect(site.locator('#t')).toHaveText('Loja')
  // Its output shows while it starts and gives the room back once its page opens; one click brings it back.
  await expect(panel.getByLabel('Saída do processo')).toBeHidden()
  await processes.getByRole('button', { name: 'Ver a saída de npm run dev' }).click()
  await expect(panel.getByLabel('Saída do processo')).toContainText('Local:')
  await processes.getByRole('button', { name: 'Ocultar a saída de npm run dev' }).click()
  await expect(panel.getByLabel('Saída do processo')).toBeHidden()
  await expect(panel.getByLabel('Endereço da página')).toHaveValue(url)
  await expect(panel.getByText('Loja Simulada')).toBeVisible()
  const viewport = await panel.locator('.preview-viewport').boundingBox()
  await expect.poll(() => site.evaluate(() => window.innerWidth)).toBeGreaterThan(viewport!.width - 4)
  expect(await site.evaluate(() => window.innerWidth)).toBeLessThan(viewport!.width + 4)

  // What the page reported: the console error and the failed request.
  const consoleToggle = panel.getByRole('button', { name: /^Console/ })
  await expect(consoleToggle.getByLabel('2 erros')).toBeVisible()
  await consoleToggle.click()
  const logs = panel.getByRole('list', { name: 'Registros da página' })
  await expect(logs).toContainText('Falha ao montar o carrinho')
  await expect(logs).toContainText(`GET ${url}api/produtos → 404`)

  // A phone's width, as the page sees it.
  await panel.getByRole('button', { name: 'Celular, 390 px' }).click()
  await expect.poll(() => site.evaluate(() => window.innerWidth)).toBe(390)
  if (SHOTS) {
    // The window as drawn: the app with the page laid over the panel.
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    await writeFile(path.join(SHOTS, '50-previa-do-app.png'), Buffer.from(png, 'base64'))
  }
  // A dialog opened over the panel hides the page, which would cover it, and brings it back when it closes.
  const shown = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.map((view) => view.getVisible()))
  await expect.poll(shown).toEqual([true])
  await page.keyboard.press('Control+k')
  await expect.poll(shown).toEqual([false])
  await page.keyboard.press('Escape')
  await expect.poll(shown).toEqual([true])

  // The agent looks at it: a capture reaches the model as an image, and the console as text.
  await send(page, 'ferramenta: screenshot_preview {}')
  await idle(page)
  await expect(page.getByText('[anthropic] ferramenta concluída. Vi 1 imagem.')).toBeVisible()
  const result = llm.last('anthropic')!.body.messages.at(-1).content.find((block: any) => block.type === 'tool_result')
  expect(result.content[0].text).toMatch(/^Captura da prévia de http:\/\/127\.0\.0\.1:\d+\/ \(\d+×\d+ px, página com 390 px de largura( desenhada a \d+%)?\)\.$/)
  expect(result.content[1]).toMatchObject({ type: 'image', source: { type: 'base64', media_type: 'image/png' } })
  // The person sees the same capture in the call's details.
  await page.locator('.tool-group-toggle', { hasText: 'Captura da prévia' }).click()
  await page.locator('.tool-row', { hasText: 'screenshot_preview' }).click()
  await expect(page.locator('.tool-detail img.sent-image')).toBeVisible()

  await send(page, 'ferramenta: read_preview_logs {}')
  await idle(page)
  expect(llm.last('anthropic')!.body.messages.at(-1).content.find((block: any) => block.type === 'tool_result').content).toContain('[erro] console: Falha ao montar o carrinho')

  // Starting a process asks first, and it shows up in the panel, where the person can stop it.
  await send(page, 'ferramenta: start_process {"command":"node outro.js","wait_seconds":2}')
  await expect(page.getByText('Iniciar este processo?')).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Permitir', exact: true }).click()
  await idle(page)
  await expect(processes.getByText('node outro.js')).toBeVisible()
  await processes.getByRole('button', { name: 'Parar node outro.js' }).click()
  await expect(processes.getByRole('button', { name: 'Tirar node outro.js da lista' })).toBeVisible()

  // With the panel closed, the agent still captures the page, and opening it brings the panel back.
  await panel.getByRole('button', { name: 'Ocultar a prévia' }).click()
  await expect(panel).toBeHidden()
  await send(page, 'ferramenta: screenshot_preview {}')
  await idle(page)
  await expect(page.getByText('[anthropic] ferramenta concluída. Vi 1 imagem.')).toHaveCount(2)
  await send(page, 'ferramenta: open_preview {}')
  await idle(page)
  await expect(panel).toBeVisible()
  // The page was reloaded: like a browser's console, the drawer only counts what this load reported.
  await expect(consoleToggle.getByLabel('2 erros')).toBeVisible()
  await expect(logs.getByText('Falha ao montar o carrinho')).toHaveCount(1)
  expect(llm.last('anthropic')!.body.messages.at(-1).content.find((block: any) => block.type === 'tool_result').content).toMatch(/^Prévia aberta: Loja Simulada — http:\/\/127\.0\.0\.1:\d+\/\n2 erros \(1 de console, 1 de rede\)/)
  await shot(page, '51-previa-agente')
  expect(problems.filter((message) => !message.includes('Autofill'))).toEqual([])

  // Quitting with the server still running ends it first: on Windows a tree left behind would keep
  // the folder busy and the app's own output open, so closing would never finish.
  await app.close()
  await expect(fetch(url, { signal: AbortSignal.timeout(5_000) })).rejects.toThrow()
})

test('permission modes: menu, persistence, bypass warning and approved planning', async () => {
  await seedProviders()
  const { app, page, problems } = await launch()
  await openProject(app, page)
  await pickModel(page, 'chat-mock')
  const mode = () => page.getByRole('button', { name: /^Modo:/ })
  await expect(mode()).toHaveText('Manual')
  // Same chevron as the other pickers beside it.
  await expect(mode().locator('svg')).toHaveCount(1)
  await expect(mode()).toHaveCSS('font-size', '12px')
  await mode().click()
  await expect(page.getByRole('menu', { name: 'Modo', exact: true })).toBeVisible()
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value }, theme)
    await page.setViewportSize({ width: 760, height: 600 })
    const bounds = await page.getByRole('menu', { name: 'Modo', exact: true }).boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds!.x).toBeGreaterThanOrEqual(0)
    expect(bounds!.y).toBeGreaterThanOrEqual(0)
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(760)
    await expect(mode()).toHaveCSS('color', await page.locator('.permission-menu').evaluate((element) => getComputedStyle(element).color))
    const shortcuts = page.locator('.permission-menu > button:not(.permission-bypass) .permission-shortcut')
    const edges = await shortcuts.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().right))
    expect(Math.max(...edges) - Math.min(...edges)).toBeLessThanOrEqual(1)
    await expect(page.locator('.permission-bypass .permission-shortcut')).toHaveText('Ativar')
    await shot(page, `permission-menu-${theme}`)
  }
  await page.setViewportSize({ width: 1240, height: 820 })
  await page.getByRole('menuitemradio', { name: /^Automático/ }).click()
  await expect(mode()).toHaveText('Automático')
  await send(page, 'ferramenta: write_file {"path":"automatico.txt","content":"ok"}')
  await idle(page)
  expect(await readFile(path.join(workspace, 'automatico.txt'), 'utf8')).toBe('ok')
  await page.reload()
  await expect(mode()).toHaveText('Automático')

  await mode().click()
  await page.getByRole('menuitemradio', { name: /^Ignorar permissões/ }).click()
  await expect(page.getByRole('alertdialog')).toContainText('sem sandbox')
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click()
  await expect(mode()).toHaveText('Automático')
  await mode().click()
  await page.getByRole('menuitemradio', { name: /^Ignorar permissões/ }).click()
  await page.getByRole('button', { name: 'Ativar mesmo assim', exact: true }).click()
  await expect(mode()).toHaveText('Ignorar permissões')
  await send(page, 'ferramenta: run_command {"command":"echo bypass-ok"}')
  await idle(page)
  await expect(page.getByText('Executar este comando?')).toHaveCount(0)
  await writeFile(path.join(workspace, '.env'), 'SECRET=not-for-the-model')
  await send(page, 'ferramenta: read_file {"path":".env"}')
  await expect(page.locator('.approval')).toBeVisible({ timeout: 15_000 })
  await page.locator('.approval').getByRole('button', { name: 'Negar', exact: true }).click()
  await idle(page)
  expect(JSON.stringify(llm.requests)).not.toContain('SECRET=not-for-the-model')

  await mode().click()
  await page.getByRole('menuitemradio', { name: /^Plano/ }).click()
  await send(page, 'plano-aprovavel')
  const approval = page.getByRole('group', { name: 'Aprovar este plano?' })
  await expect(approval).toBeVisible({ timeout: 15_000 })
  await expect(mode()).toBeDisabled()
  await expect(approval.getByRole('button', { name: 'Sempre nesta conversa' })).toHaveCount(0)
  await expect(readFile(path.join(workspace, 'plano.txt'))).rejects.toThrow()
  await approval.getByRole('button', { name: 'Aprovar e executar' }).click()
  await idle(page)
  expect(await readFile(path.join(workspace, 'plano.txt'), 'utf8')).toBe('aprovado')
  await expect(page.getByText('Modo Plano · investigar e aguardar aprovação antes de executar', { exact: true })).toBeVisible()
  await rm(path.join(workspace, 'plano.txt'))

  await send(page, 'plano-aprovavel')
  await expect(approval).toBeVisible({ timeout: 15_000 })
  await approval.getByRole('button', { name: 'Negar', exact: true }).click()
  await idle(page)
  await expect(page.getByText('Plano não aprovado. Não execute alterações.', { exact: true })).toBeVisible()
  await expect(readFile(path.join(workspace, 'plano.txt'))).rejects.toThrow()

  await mode().click()
  await page.getByRole('menuitemradio', { name: /^Manual/ }).focus()
  await page.keyboard.press('3')
  await expect(mode()).toHaveText('Aceitar edições')
  await mode().click()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu', { name: 'Modo', exact: true })).toHaveCount(0)
  expect(problems).toEqual([])
  await app.close()
})

test('tool groups: compact execution, manual expansion, errors and interruption', async () => {
  await seedProviders()
  const { app, page, problems } = await launch()
  await openProject(app, page)
  await pickModel(page, 'chat-mock')
  const command = 'node -e "setTimeout(() => console.log(123), 4000)"'
  const request = `ferramenta: run_command ${JSON.stringify({ command })}`

  await send(page, request)
  const group = page.locator('.tool-group').last()
  const toggle = group.locator('.tool-group-toggle')
  await expect(group.locator('.approval')).toBeVisible({ timeout: 15_000 })
  // The card and the run status say it is waiting; the group header doesn't repeat it.
  await expect(toggle).not.toContainText('Aguardando você')
  await expect(page.locator('.run-status')).toContainText('Aguardando você')
  await expect(page.getByLabel('Mensagem', { exact: true })).toBeFocused()
  await toggle.click()
  await expect(page.getByRole('button', { name: 'Permitir', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Permitir', exact: true }).click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(toggle).toContainText('Executando')
  await expect(group.locator('.tool-group-summary')).toContainText('Comando: node -e')
  await expect(group.locator('.tool-row')).toBeHidden()
  await idle(page)
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(toggle).toContainText('Concluído')

  await send(page, request)
  await page.getByRole('button', { name: 'Permitir', exact: true }).click()
  await expect(toggle).toContainText('Executando')
  await toggle.click()
  await group.locator('.tool-row').click()
  await idle(page)
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(group.locator('.tool-output')).toHaveText(/123/)
  // Collapsing the group doesn't discard manually opened details.
  await toggle.click()
  await toggle.click()
  await expect(group.locator('.tool-output')).toBeVisible()

  // A failure stays closed; the header says so, and opening it shows the error without a second click.
  await send(page, 'ferramenta: read_file {"path":"missing-file.txt"}')
  await idle(page)
  await expect(toggle).toContainText('Com falha ou recusa')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(group.locator('.tool-output.failed')).toBeHidden()
  await toggle.click()
  await expect(group.locator('.tool-output.failed')).toBeVisible()

  await send(page, request)
  await page.getByRole('button', { name: 'Permitir', exact: true }).click()
  await expect(toggle).toContainText('Executando')
  await page.getByRole('button', { name: 'Interromper', exact: true }).click()
  await idle(page)
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.click()
  await expect(group.locator('.tool-output')).toBeVisible()
  await shot(page, 'ferramentas-compactas')
  expect(problems).toEqual([])
  await app.close()
})

test('a running command shows its output live, without opening the group', async () => {
  await seedProviders()
  const { app, page, problems } = await launch()
  await openProject(app, page)
  await pickModel(page, 'chat-mock')
  const command = 'node -e "console.log(\'primeira-linha\'); setTimeout(() => console.log(\'linha-final\'), 4000)"'
  await send(page, `ferramenta: run_command ${JSON.stringify({ command })}`)
  await page.getByRole('button', { name: 'Permitir', exact: true }).click()
  const group = page.locator('.tool-group').last()
  const live = group.getByLabel('Saída do comando em execução')
  // The first line shows while the command still runs, and the group stays compact.
  await expect(live).toContainText('primeira-linha', { timeout: 10_000 })
  await expect(group.locator('.tool-group-toggle')).toContainText('Executando')
  await expect(group.locator('.tool-group-toggle')).toHaveAttribute('aria-expanded', 'false')
  await expect(live).not.toContainText('linha-final')
  await idle(page)
  // Once it ends, the live box gives way to the stored result.
  await expect(live).toHaveCount(0)
  await expect(group.locator('.tool-group-toggle')).toContainText('Concluído')
  expect(problems).toEqual([])
  await app.close()
})

test('tool groups: the calls of a turn fold together across steps, prose and repeated ids keep their order', async () => {
  await seedProviders()
  const id = '22222222-2222-4222-8222-222222222222'
  const model = { provider: 'custom-c', id: 'chat-mock' }
  const call = (id: string, path: string) => ({ type: 'tool_call', id, name: 'read_file', input: { path } })
  const result = (callId: string, content: string) => ({ type: 'tool_result', callId, content })
  await mkdir(path.join(dataDir, 'threads'), { recursive: true })
  await writeFile(path.join(dataDir, 'threads', `${id}.json`), JSON.stringify({
    id, title: 'Ferramentas agrupadas', createdAt: 1, updatedAt: 1, workspace, model, system: 'test', contextFiles: [], allowedTools: [],
    messages: [
      { id: 'u1', role: 'user', createdAt: 1, parts: [{ type: 'text', text: 'Ler arquivos' }] },
      { id: 'a1', role: 'assistant', createdAt: 2, model, parts: [call('same', 'a.txt'), call('other', 'b.txt'), { type: 'text', text: 'Entre as chamadas.' }, call('third', 'c.txt')] },
      { id: 't1', role: 'tool', createdAt: 3, parts: [result('same', 'primeiro resultado'), result('other', 'segundo resultado'), result('third', 'terceiro resultado')] },
      { id: 'a2', role: 'assistant', createdAt: 4, model, parts: [{ type: 'reasoning', text: 'Falta o último arquivo.' }, call('same', 'd.txt')] },
      { id: 't2', role: 'tool', createdAt: 5, parts: [result('same', 'resultado seguinte')] },
      { id: 'a3', role: 'assistant', createdAt: 6, model, stop: 'end', parts: [{ type: 'reasoning', text: 'Pronto para responder.' }, { type: 'text', text: 'Li os quatro.' }] }
    ]
  }))
  const { app, page, problems } = await launch()
  // The steps of one turn read as one reply, and the work between two texts folds into one row.
  await expect(page.locator('.turn.assistant')).toHaveCount(1)
  const groups = page.locator('.tool-group')
  await expect(groups).toHaveCount(2)
  await expect(groups.nth(0).locator('.tool-group-count')).toHaveText('2 chamadas')
  await expect(groups.nth(0).locator('.tool-group-summary')).toHaveText('Leitura de a.txt · Leitura de b.txt')
  // Calls from the next step join the group, with the thought between them and the one before the answer.
  await expect(groups.nth(1).locator('.tool-group-count')).toHaveText('2 chamadas')
  await expect(groups.nth(1).locator('.tool-group-summary')).toHaveText('Leitura de c.txt · Leitura de d.txt')
  await expect(page.getByText('Falta o último arquivo.')).toBeHidden()
  await expect(page.getByText('Pronto para responder.')).toBeHidden()
  // "Concluído" is left to the check mark (and screen readers).
  await expect(groups.nth(1).locator('.tool-group-status')).toHaveCount(0)
  await expect(groups.nth(1).locator('.visually-hidden')).toHaveText('Concluído')
  await expect(page.locator('.tool-group-toggle[aria-expanded="true"]')).toHaveCount(0)
  await expect(page.locator('.markdown', { hasText: 'Entre as chamadas.' })).toBeVisible()
  await expect(page.locator('.markdown', { hasText: 'Li os quatro.' })).toBeVisible()
  await groups.nth(0).locator('.tool-group-toggle').click()
  await groups.nth(0).locator('.tool-row').first().click()
  await expect(groups.nth(0).locator('.tool-output')).toHaveText('primeiro resultado')
  // Opened, the group lists everything in order; a repeated id still finds its own result.
  await groups.nth(1).locator('.tool-group-toggle').click()
  await expect(groups.nth(1).getByText('Falta o último arquivo.')).toBeVisible()
  await expect(groups.nth(1).getByText('Pronto para responder.')).toBeVisible()
  await groups.nth(1).locator('.tool-row').nth(1).click()
  await expect(groups.nth(1).locator('.tool-output')).toHaveText('resultado seguinte')
  expect(problems).toEqual([])
  await app.close()
})

test('MCP: a real server becomes available to any model, with approval', async () => {
  await seedProviders()
  const { app, page, problems } = await launch()
  await openProject(app, page)

  await page.getByRole('button', { name: 'Ajustes' }).click()
  await page.getByRole('button', { name: 'Plugins' }).click()
  await expect(page.getByText('Nenhum conector')).toBeVisible()
  await page.getByRole('button', { name: 'Adicionar', exact: true }).click()
  await page.getByRole('menuitem', { name: /Servidor MCP/ }).click()

  // One click fills in a browser server, and says what it means for the user's accounts.
  await page.getByRole('button', { name: 'Chrome (seus logins)' }).click()
  await expect(page.getByLabel('Configuração MCP em JSON')).toHaveValue(/@playwright\/mcp@latest/)
  await expect(page.locator('.preset-note')).toContainText('o modelo agirá nas suas contas')

  // Malformed input is explained, not swallowed.
  await page.getByLabel('Configuração MCP em JSON').fill('{ quebrado')
  await page.getByRole('button', { name: 'Conectar' }).click()
  await expect(page.getByText(/JSON inválido/)).toBeVisible()

  const fixture = path.resolve('tests/fixtures/mcp-server.mjs')
  await page.getByLabel('Configuração MCP em JSON').fill(
    JSON.stringify({ mcpServers: { teste: { command: process.execPath, args: [fixture], env: { TOKEN_TESTE: 'segredo-mcp' } } } })
  )
  await page.getByRole('button', { name: 'Conectar' }).click()
  await expect(page.getByText('2 ferramentas')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('Segredos guardados: TOKEN_TESTE')).toBeVisible()
  expect(await readFile(path.join(dataDir, 'settings.json'), 'utf8')).not.toContain('segredo-mcp')
  await expect(page.locator('body')).not.toContainText('segredo-mcp')
  await shot(page, '11-mcp')
  await page.keyboard.press('Escape')

  // A model with no MCP support of its own uses it through the shared toolbox.
  await pickModel(page, 'Gemini Simulado')
  await send(page, 'ferramenta: mcp__teste__somar {"a":2,"b":3}')
  await expect(page.getByText('Usar esta ferramenta externa?')).toBeVisible({ timeout: 15_000 })
  // The card names the server and lists each argument; the exact JSON stays one click away.
  const card = page.locator('.approval')
  await expect(card.locator('.approval-head')).toContainText('Permissão · teste')
  await expect(card.locator('.approval-tool')).toHaveText('somar')
  await expect(card.locator('.approval-arg')).toHaveText(['a2', 'b3'])
  await expect(card.locator('.approval-details .approval-code')).toBeHidden()
  await page.getByRole('button', { name: 'Permitir', exact: true }).click()
  await idle(page)
  await page.locator('.tool-group-toggle').click()
  await page.locator('.tool-row', { hasText: 'teste · somar' }).click()
  await expect(page.locator('.tool-output')).toHaveText('5')

  // And the connection comes back with the app.
  expect(problems).toEqual([])
  await app.close()
  const again = await launch()
  await again.page.getByRole('button', { name: 'Ajustes' }).click()
  await again.page.getByRole('button', { name: 'Plugins' }).click()
  await expect(again.page.getByText('2 ferramentas')).toBeVisible({ timeout: 20_000 })
  await again.page.getByRole('button', { name: 'Remover teste' }).click()
  await expect(again.page.getByText('2 ferramentas')).toHaveCount(0)
  await again.app.close()
})

test('skills: read from the person\'s folders, listed in Plugins, run with /name and loaded by the model', async () => {
  await seedProviders()
  const folder = path.join(dataDir, 'home', '.claude', 'skills', 'revisar-pr')
  await mkdir(folder, { recursive: true })
  await writeFile(path.join(folder, 'SKILL.md'), '---\nname: revisar-pr\ndescription: Revisa um PR com o checklist da equipe\nargument-hint: "[número]"\n---\n\nRevise o PR $ARGUMENTS com o checklist.\n')
  const { app, page, problems } = await launch()
  await openProject(app, page)

  // Plugins lists it, with the folder it came from.
  await page.getByRole('button', { name: 'Ajustes' }).click()
  await page.getByRole('button', { name: 'Plugins' }).click()
  const row = page.locator('.skill-row', { hasText: 'revisar-pr' })
  await expect(row).toContainText('Revisa um PR com o checklist da equipe')
  await expect(row).toContainText('~/.claude/skills')
  await expect(row.getByRole('checkbox', { name: 'Usar revisar-pr' })).toBeChecked()
  await shot(page, '11b-plugins')
  await page.getByRole('button', { name: /Voltar à conversa/ }).click()

  // The / menu offers it and puts in the name; the message carries the instructions, with the arguments.
  await pickModel(page, 'Claude Simulado')
  const box = page.getByLabel('Mensagem', { exact: true })
  await box.fill('/rev')
  const menu = page.getByRole('listbox', { name: 'Skills' })
  await expect(menu.getByRole('option')).toHaveCount(1)
  await expect(menu).toContainText('[número]')
  await shot(page, '11c-slash-menu')
  await box.press('Enter')
  await expect(box).toHaveValue('/revisar-pr ')
  await expect(menu).toHaveCount(0)
  await box.press('End')
  await box.pressSequentially('482')
  await expect(page.locator('.composer-skill')).toContainText('revisar-pr')
  await box.press('Enter')
  await idle(page)
  const turn = page.locator('.turn.user').last()
  await expect(turn.locator('.skill-command')).toHaveText('/revisar-pr')
  await turn.getByRole('button', { name: /Instruções da skill enviadas junto/ }).click()
  await expect(turn.locator('.sent-skill-body')).toContainText('Revise o PR 482 com o checklist.')
  await shot(page, '11d-skill-sent')
  expect(JSON.stringify(llm.last('anthropic')!.body)).toContain('Revise o PR 482 com o checklist.')
  expect(JSON.stringify(llm.last('anthropic')!.body.system)).toContain('- revisar-pr: Revisa um PR com o checklist da equipe')

  // The model loads it on its own, without asking: it only reads.
  await send(page, 'ferramenta: use_skill {"name":"revisar-pr"}')
  await idle(page)
  await expect(page.locator('.tool-group-summary').last()).toContainText('Skill revisar-pr')
  await expect(page.locator('.approval')).toHaveCount(0)

  // Turned off, it leaves the / menu.
  await page.getByRole('button', { name: 'Ajustes' }).click()
  await page.getByRole('button', { name: 'Plugins' }).click()
  await row.getByRole('checkbox', { name: 'Usar revisar-pr' }).uncheck()
  await expect(row).toHaveClass(/muted/)
  await page.getByRole('button', { name: /Voltar à conversa/ }).click()
  await box.fill('/rev')
  await expect(page.locator('.composer-skill')).toHaveCount(0)
  await expect(page.getByRole('listbox', { name: 'Skills' })).toHaveCount(0)
  expect(problems).toEqual([])
  await app.close()
})

test('failures: a provider error offers another way forward; refusals stay out of context', async () => {
  await seedProviders()
  const { app, page } = await launch()
  await openProject(app, page)
  await pickModel(page, 'chat-mock')

  await send(page, 'falhe')
  await expect(page.getByRole('alert')).toContainText('instável', { timeout: 15_000 })
  await shot(page, '12-erro')

  // Another model picks up from the same message, without retyping it.
  await page.getByRole('button', { name: 'Trocar de modelo' }).click()
  const search = page.getByRole('dialog').getByRole('textbox')
  await search.fill('Claude Simulado')
  await search.press('Enter')
  llm.requests.length = 0
  // "falhe" is still the last message, so the simulated provider fails again, on its own protocol.
  await page.getByRole('button', { name: 'Tentar de novo' }).click()
  await expect(page.getByRole('alert')).toBeVisible({ timeout: 20_000 })
  await idle(page)
  expect(llm.last('anthropic')).toBeTruthy()
  await expect(page.locator('.user-text')).toHaveCount(1)

  await pickModel(page, 'gpt-mock')
  await send(page, 'recuse isto')
  await expect(page.getByText('Esta resposta fica fora do contexto')).toBeVisible({ timeout: 15_000 })
  await idle(page)
  await send(page, 'tudo bem, siga')
  await idle(page)
  expect(JSON.stringify(llm.last('openai-responses')!.body.input)).not.toContain('Não posso ajudar')
  await app.close()
})

test('project panel: changes, diff, commit, branches, pull requests and files', async () => {
  await seedProviders()
  const repo = (...args: string[]) => execFileSync('git', ['-C', workspace, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  repo('checkout', '-q', '-b', 'principal')
  repo('config', 'user.name', 'Teste')
  repo('config', 'user.email', 'teste@example.com')
  repo('config', 'commit.gpgsign', 'false')
  await writeFile(path.join(workspace, 'README.md'), 'um\n')
  await mkdir(path.join(workspace, 'src'))
  await writeFile(path.join(workspace, 'src', 'a.ts'), 'export const a = 1\n')
  repo('add', '.')
  repo('commit', '-q', '-m', 'Primeiro commit')
  const remote = await mkdtemp(path.join(tmpdir(), 'uni-e2e-remoto-'))
  execFileSync('git', ['init', '-q', '--bare', remote])
  repo('remote', 'add', 'origin', remote)

  const { app, page, problems } = await launch({ CLAUDIO_GH_COMMAND: JSON.stringify([process.execPath, path.resolve('tests/fixtures/fake-gh.mjs')]) })
  await openProject(app, page)
  const panel = page.getByRole('complementary', { name: /^Projeto/ })
  await expect(panel.getByLabel('Branch', { exact: true })).toHaveValue('principal')
  await expect(panel.getByText('Tudo em dia', { exact: true })).toBeVisible()
  await expect(panel.getByText('Nenhuma alteração pendente nesta pasta.')).toBeVisible()
  // History, PRs, CI and issues wait folded in one row under the changes; each opens below it.
  const commitsItem = panel.getByRole('button', { name: 'Commits recentes' })
  await expect(commitsItem).toHaveAttribute('aria-expanded', 'false')
  await expect(panel.locator('.commit-list')).toHaveCount(0)
  await commitsItem.click()
  await expect(commitsItem).toHaveAttribute('aria-expanded', 'true')
  await expect(panel.getByText('Primeiro commit', { exact: true })).toBeVisible()
  await expect(panel.locator('.section-count')).toHaveCount(0)
  await expect(panel.getByRole('button', { name: 'Gerar mensagem do commit com IA' })).toBeDisabled()
  await expect(panel.locator('.commit-button')).toHaveAccessibleName('Fazer Push')
  await expect(panel.locator('.commit-button')).toBeEnabled()
  await expect(panel.locator('.commit-hash').first()).toHaveText(repo('rev-parse', '--short=7', 'HEAD'))
  // Secondary actions live in an accessible menu, not an extra toolbar row.
  const gitMenuButton = panel.getByRole('button', { name: 'Mais ações do Git' })
  await expect(panel.locator('.git-sync')).toHaveCount(0)
  await gitMenuButton.focus()
  await gitMenuButton.press('ArrowDown')
  const gitMenu = panel.getByRole('menu', { name: 'Ações do Git' })
  await expect(gitMenu).toBeVisible()
  await expect(gitMenu.getByRole('menuitem', { name: 'Pull', exact: true })).toBeDisabled()
  await expect(gitMenu.getByRole('menuitem', { name: 'Push', exact: true })).toBeFocused()
  await page.keyboard.press('End')
  await expect(gitMenu.getByRole('menuitem', { name: 'Nova branch' })).toBeFocused()
  await page.keyboard.press('Home')
  await expect(gitMenu.getByRole('menuitem', { name: 'Push', exact: true })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(gitMenu.getByRole('menuitem', { name: 'Fetch', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(gitMenu).toHaveCount(0)
  await expect(gitMenuButton).toBeFocused()
  await gitMenuButton.click()
  await panel.getByLabel('Texto do commit').click({ position: { x: 8, y: 8 } })
  await expect(gitMenu).toHaveCount(0)
  await gitMenuButton.click()
  await gitMenu.getByRole('menuitem', { name: 'Fetch', exact: true }).click()
  await expect(gitMenu).toHaveCount(0)
  await expect(gitMenuButton).toBeEnabled()

  // The refined surfaces stay readable and contained in either system theme.
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await expect(panel.locator('.git-clean')).toBeVisible()
    await expect(panel.locator('.commit-box')).toBeVisible()
    // Keep the empty commit form compact without hiding its controls.
    const commitBox = await panel.locator('.commit-box').boundingBox()
    expect(commitBox!.height).toBeLessThanOrEqual(34)
    const commitButton = await panel.locator('.commit-button').boundingBox()
    expect(commitButton!.height).toBeLessThanOrEqual(30)
    await expect(panel.getByRole('button', { name: 'Gerar mensagem do commit com IA' })).toBeVisible()
    expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    await shot(page, `painel-premium-${colorScheme}`)
  }
  // With a remote but no upstream yet, the branch can be published in one click.
  await expect(panel.getByRole('button', { name: 'Publicar principal no remoto' })).toBeVisible()
  await panel.locator('.commit-button').click()
  await expect(panel.getByRole('button', { name: 'Fazer Commit' })).toBeDisabled()
  expect(repo('rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/principal')

  // Pull requests come from the GitHub CLI. Closed, the item already says how many are open.
  const prsItem = panel.getByRole('button', { name: /^PRs\b/ })
  await expect(prsItem).toHaveAccessibleName('PRs: 2 abertos')
  await prsItem.click()
  // One item open at a time: the history folds away.
  await expect(commitsItem).toHaveAttribute('aria-expanded', 'false')
  await expect(panel.locator('.commit-list')).toHaveCount(0)
  await expect(panel.getByText('Corrige o login')).toBeVisible()
  await expect(panel.getByText('aprovado')).toBeVisible()
  await expect(panel.locator('.pr-tag', { hasText: 'rascunho' })).toBeVisible()

  // Changes appear, with their diff.
  await writeFile(path.join(workspace, 'README.md'), 'um\ndois\n')
  await writeFile(path.join(workspace, 'novo.txt'), 'novo\n')
  await panel.getByRole('button', { name: 'Atualizar painel' }).click()
  await expect(panel.locator('.git-file')).toHaveCount(2)
  await expect(panel.getByRole('tab', { name: /Git/ })).toContainText('2')
  // The tabs fit in their row, clear of the header and its window controls.
  const headBounds = (await panel.locator('.panel-head').boundingBox())!
  const listBounds = (await panel.getByRole('tablist').boundingBox())!
  const lastTab = (await panel.getByRole('tab', { name: 'Design' }).boundingBox())!
  expect(lastTab.y).toBeGreaterThanOrEqual(headBounds.y + headBounds.height)
  expect(lastTab.x + lastTab.width).toBeLessThanOrEqual(listBounds.x + listBounds.width)
  await shot(page, '24-painel-git')
  await panel.locator('.git-file-open', { hasText: 'README.md' }).click()
  await expect(page.locator('.viewer-line.add')).toHaveText('+dois')
  await shot(page, '25-diff')
  await page.keyboard.press('Escape')
  await expect(page.locator('.viewer')).toHaveCount(0)

  // Discarding takes a second click.
  await panel.locator('.git-file', { hasText: 'novo.txt' }).hover()
  await panel.getByRole('button', { name: 'Descartar alterações em novo.txt' }).click()
  await panel.getByRole('button', { name: 'Confirmar: descartar alterações em novo.txt' }).click()
  await expect(panel.locator('.git-file')).toHaveCount(1)
  await expect(readFile(path.join(workspace, 'novo.txt'))).rejects.toThrow()

  // Prepare and commit.
  await expect(panel.getByRole('button', { name: 'Fazer Commit' })).toBeDisabled()
  await panel.getByRole('button', { name: 'Preparar todas' }).click()
  await expect(panel.getByRole('heading', { name: 'Preparadas (1)' })).toBeVisible()
  await expect(panel.getByRole('heading', { name: 'Preparadas (1)' }).locator('.section-count')).toHaveText('1')
  await expect(panel.getByText('Tudo preparado', { exact: true })).toBeVisible()
  await expect(panel.getByRole('heading', { name: 'Preparadas (1)' })).toBeVisible()

  // A model reads what is staged and writes the message.
  await pickModel(page, 'chat-mock')
  await writeFile(path.join(workspace, '.env'), 'SENHA=segredo-do-env\n')
  await panel.getByRole('button', { name: 'Atualizar painel' }).click()
  await expect(panel.locator('.git-file', { hasText: '.env' })).toBeVisible()
  await panel.getByRole('button', { name: 'Gerar mensagem do commit com IA' }).click()
  await expect(panel.getByLabel('Texto do commit')).toHaveValue(/^feat\(painel\): adiciona a segunda linha/)
  await shot(page, '32-mensagem-gerada')
  const asked = JSON.stringify(llm.last('openai-chat')!.body.messages)
  expect(asked).toContain('+dois')
  expect(asked).toContain('Primeiro commit')
  expect(asked).not.toContain('segredo-do-env')
  await rm(path.join(workspace, '.env'))

  await commitsItem.click()
  await panel.getByRole('button', { name: 'Fazer Commit' }).click()
  await expect(panel.locator('.commit-subject').first()).toHaveText('feat(painel): adiciona a segunda linha')
  await expect(panel.getByRole('heading', { name: 'Preparadas (0)' })).toHaveCount(0)
  await expect(panel.getByLabel('Texto do commit')).toHaveValue('')
  expect(repo('log', '-1', '--format=%s')).toBe('feat(painel): adiciona a segunda linha')
  expect(repo('log', '-1', '--format=%b')).toContain('Mostra o que mudou no README.')

  // The primary action becomes push, but never sends the commit automatically.
  const primaryAction = panel.locator('.commit-button')
  await expect(primaryAction).toHaveAccessibleName('Fazer Push')
  await expect(primaryAction).toBeEnabled()
  await expect(primaryAction.locator('kbd')).toHaveText('Ctrl ↵')
  const alignment = await primaryAction.evaluate((button) => {
    const outer = button.getBoundingClientRect()
    const label = button.querySelector('span')!.getBoundingClientRect()
    return Math.abs((label.left + label.right) / 2 - (outer.left + outer.right) / 2)
  })
  expect(alignment).toBeLessThan(2)
  expect(repo('rev-list', '--count', '@{upstream}..HEAD')).toBe('1')

  // Staging another change takes priority over a pending push.
  await writeFile(path.join(workspace, 'outro.txt'), 'outro\n')
  await panel.getByRole('button', { name: 'Atualizar painel' }).click()
  await panel.locator('.git-file', { hasText: 'outro.txt' }).hover()
  await expect(panel.getByRole('button', { name: 'Preparar outro.txt', exact: true })).toBeVisible()
  await expect(primaryAction).toHaveAccessibleName('Fazer Push')
  await panel.getByRole('button', { name: 'Preparar outro.txt', exact: true }).click()
  await expect(primaryAction).toHaveAccessibleName('Fazer Commit')
  await expect(primaryAction).toBeDisabled()
  await panel.locator('.git-file', { hasText: 'outro.txt' }).hover()
  await panel.getByRole('button', { name: 'Tirar outro.txt do commit', exact: true }).click()
  await expect(primaryAction).toHaveAccessibleName('Fazer Push')
  await rm(path.join(workspace, 'outro.txt'))

  await panel.getByLabel('Texto do commit').press('Control+Enter')
  await expect(primaryAction).toHaveAccessibleName('Fazer Commit')
  await expect(primaryAction).toBeDisabled()
  expect(repo('rev-parse', '@{upstream}')).toBe(repo('rev-parse', 'HEAD'))

  // New branch, then publish it.
  await panel.getByRole('button', { name: 'Mais ações do Git' }).click()
  await panel.getByRole('menuitem', { name: 'Nova branch' }).click()
  await panel.getByLabel('Nome da nova branch').fill('nome inválido')
  await panel.getByLabel('Nome da nova branch').press('Enter')
  await expect(panel.getByRole('alert')).toContainText('inválido')
  await panel.getByLabel('Nome da nova branch').fill('recurso/painel')
  await panel.getByLabel('Nome da nova branch').press('Enter')
  await expect(panel.getByLabel('Branch', { exact: true })).toHaveValue('recurso/painel')
  expect(repo('branch', '--show-current')).toBe('recurso/painel')
  await expect(panel.getByText('Só local')).toBeVisible()
  await expect(primaryAction).toHaveAccessibleName('Fazer Push')
  await primaryAction.click()
  await expect(panel.getByText('Só local')).toHaveCount(0)
  expect(repo('rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/recurso/painel')

  // Back to the first branch from the list.
  await panel.getByLabel('Branch', { exact: true }).selectOption('principal')
  await expect(panel.getByLabel('Branch', { exact: true })).toHaveValue('principal')
  expect(repo('branch', '--show-current')).toBe('principal')

  // Files the agent writes show up as soon as it finishes.
  await send(page, 'ferramenta: write_file {"path":"src/feito-pelo-agente.ts","content":"export {}"}')
  await page.getByRole('button', { name: 'Permitir', exact: true }).click({ timeout: 15_000 })
  await expect(panel.locator('.git-file', { hasText: 'feito-pelo-agente.ts' })).toBeVisible({ timeout: 15_000 })

  // File tree, with what changed marked, and a filter.
  await panel.getByRole('tab', { name: 'Arquivos' }).click()
  await expect(panel.locator('.tree-row', { hasText: 'README.md' })).toBeVisible()
  await panel.locator('.tree-row', { hasText: 'src' }).click()
  await expect(panel.locator('.tree-row', { hasText: 'feito-pelo-agente.ts' }).locator('.git-code')).toHaveText('U')
  await shot(page, '26-painel-arquivos')
  await panel.getByLabel('Filtrar arquivos').fill('a.ts')
  await expect(panel.locator('.tree-row')).toHaveCount(1)
  await panel.locator('.tree-row').click()
  await expect(page.getByLabel('Conteúdo de src/a.ts')).toHaveValue('export const a = 1\n')
  await page.keyboard.press('Escape')

  // The panel can get out of the way.
  await page.getByRole('button', { name: 'Fechar painel do projeto' }).click()
  await expect(panel).toHaveCount(0)
  await page.getByRole('button', { name: 'Abrir painel do projeto' }).click()
  await expect(panel).toBeVisible()

  expect(problems).toEqual([])
  await app.close()
  await rm(remote, { recursive: true, force: true }).catch(() => undefined)
})

test('files: images drawn, HTML in the isolated preview, and any other text edited and saved by the person', async () => {
  await seedProviders()
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
  await mkdir(path.join(workspace, 'src'))
  await writeFile(path.join(workspace, 'src', 'a.ts'), 'export const a = 1\n')
  await writeFile(path.join(workspace, 'logo.png'), Buffer.from(PNG, 'base64'))
  await mkdir(path.join(workspace, 'site'))
  await writeFile(path.join(workspace, 'site', 'index.html'), '<h1 id="t">Página do site</h1>')
  const { app, page, problems } = await launch()
  await openProject(app, page)
  const panel = page.getByRole('complementary', { name: /^Projeto/ })
  await panel.getByRole('tab', { name: 'Arquivos' }).click()
  const filter = panel.getByLabel('Filtrar arquivos')
  const viewer = page.locator('.viewer')

  // An image is drawn in the viewer, with its size.
  await filter.fill('logo.png')
  await panel.locator('.tree-row', { hasText: 'logo.png' }).click()
  await expect(viewer.locator('.viewer-image img')).toBeVisible()
  await expect(viewer.locator('.viewer-tag')).toHaveText('1 × 1')
  await expect(viewer.getByRole('button', { name: 'Salvar' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)

  // HTML renders in the isolated window, served from its own folder, without "Implementar".
  await filter.fill('index.html')
  await panel.locator('.tree-row', { hasText: 'index.html' }).click()
  await expect.poll(() => app.windows().some((entry) => entry.url().startsWith('claudio-prototype:')), { timeout: 10_000 }).toBe(true)
  const site = app.windows().find((entry) => entry.url().startsWith('claudio-prototype:'))!
  await expect(site.locator('#t')).toHaveText('Página do site')
  expect(site.url()).toMatch(/^claudio-prototype:\/\/[0-9a-f-]+\/index\.html$/)
  const bar = app.windows().find((entry) => entry.url().startsWith('data:text/html'))!
  await expect(bar.getByRole('button', { name: 'Recarregar' })).toBeVisible()
  await expect(bar.locator('#implement')).toHaveCount(0)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((window) => window.getTitle().startsWith('index.html')).forEach((window) => window.close()))
  // Its code is a button away, in the editor.
  await panel.getByRole('button', { name: 'Ver o código de site/index.html' }).click()
  await expect(page.getByLabel('Conteúdo de site/index.html')).toHaveValue('<h1 id="t">Página do site</h1>')
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)

  // Any other text opens in the editor; nothing is written until the person saves.
  await filter.fill('a.ts')
  await panel.locator('.tree-row', { hasText: 'a.ts' }).click()
  const editor = page.getByLabel('Conteúdo de src/a.ts')
  const save = viewer.getByRole('button', { name: 'Salvar', exact: true })
  await expect(editor).toHaveValue('export const a = 1\n')
  await expect(save).toBeDisabled()
  await editor.press('Control+End')
  await editor.pressSequentially('export const b = 2')
  await expect(viewer.locator('.viewer-tag.dirty')).toHaveText('não salvo')
  await shot(page, '27-editor-de-arquivo')
  // Closing with unsaved changes asks first.
  await page.keyboard.press('Escape')
  const leave = page.getByRole('alertdialog', { name: 'Alterações não salvas' })
  await expect(leave).toBeVisible()
  await leave.getByRole('button', { name: 'Continuar editando' }).click()
  await expect(leave).toHaveCount(0)
  expect(await readFile(path.join(workspace, 'src', 'a.ts'), 'utf8')).toBe('export const a = 1\n')
  await editor.press('Control+s')
  await expect(save).toBeDisabled()
  expect(await readFile(path.join(workspace, 'src', 'a.ts'), 'utf8')).toBe('export const a = 1\nexport const b = 2')

  // Changed on disk meanwhile, by the agent say: nothing is overwritten.
  await editor.pressSequentially('\n// minha linha')
  await writeFile(path.join(workspace, 'src', 'a.ts'), 'export const a = 3\n')
  await save.click()
  await expect(viewer.getByRole('alert')).toContainText('mudou no disco')
  expect(await readFile(path.join(workspace, 'src', 'a.ts'), 'utf8')).toBe('export const a = 3\n')
  await viewer.getByRole('button', { name: 'Descartar minhas alterações e recarregar' }).click()
  await expect(editor).toHaveValue('export const a = 3\n')
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)

  expect(problems).toEqual([])
  await app.close()
})

test('GitHub: a CI failure goes to the agent, a review is drafted by both and published by the person, and an issue starts a conversation', async () => {
  await seedProviders()
  const repo = (...args: string[]) => execFileSync('git', ['-C', workspace, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  repo('checkout', '-q', '-b', 'principal')
  repo('config', 'user.name', 'Teste')
  repo('config', 'user.email', 'teste@example.com')
  repo('config', 'commit.gpgsign', 'false')
  await writeFile(path.join(workspace, 'README.md'), 'um\n')
  repo('add', '.')
  repo('commit', '-q', '-m', 'Primeiro commit')
  const remote = await mkdtemp(path.join(tmpdir(), 'uni-e2e-remoto-'))
  execFileSync('git', ['init', '-q', '--bare', remote])
  repo('remote', 'add', 'origin', remote)
  const ghLog = path.join(dataDir, 'gh.log')

  const { app, page, problems } = await launch({ CLAUDIO_GH_COMMAND: JSON.stringify([process.execPath, path.resolve('tests/fixtures/fake-gh.mjs')]), FAKE_GH_LOG: ghLog })
  await openProject(app, page)
  await pickModel(page, 'Claude Simulado')
  const panel = page.getByRole('complementary', { name: /^Projeto/ })
  const box = page.getByLabel('Mensagem', { exact: true })

  // Closed, the CI says it failed, so the failure isn't missed with the row folded.
  const ciItem = panel.getByRole('button', { name: /^CI\b/ })
  await expect(ciItem).toHaveAccessibleName('CI: falhou')
  await expect(ciItem).toHaveClass(/\bbad\b/)
  await expect(ciItem.locator('.check-icon.failure')).toBeVisible()
  await expect(panel.getByRole('button', { name: /^Issues\b/ })).toHaveAccessibleName('Issues: 2 abertas')
  await shot(page, '59-linha-do-repositorio')
  await ciItem.click()

  // The newest run of each workflow on this branch; the failed one can go to the agent.
  const runs = panel.getByRole('list', { name: 'Execuções da CI' })
  await expect(runs.locator('.ci-run')).toHaveCount(2)
  await expect(runs.locator('.ci-run.failure')).toContainText('CI')
  await expect(runs.locator('.ci-run.failure')).toContainText('commit anterior')
  await expect(runs.locator('.ci-run.pending')).toContainText('Deploy')
  await runs.getByRole('button', { name: 'Consertar com o agente' }).click()
  // The log waits in the box: the person reads it before anything goes.
  await expect(box).toHaveValue(/^A CI falhou: CI na branch principal \(commit abc1234, https:\/\/github\.com\/a\/b\/actions\/runs\/901\)\./)
  await expect(box).toHaveValue(/== test › Run npm test\nRun npm test\nnpm test\nFAIL tests\/soma\.test\.ts\n  expected 4, received 5\nerror: Process completed with exit code 1\./)
  await shot(page, '60-ci-consertar')
  await box.fill('')

  // Each PR shows its checks; its row opens the review.
  await panel.getByRole('button', { name: /^PRs\b/ }).click()
  await expect(runs).toHaveCount(0)
  const prs = panel.locator('.pr-list').first()
  await expect(prs.locator('.pr', { hasText: '#42' }).locator('.check-icon.success')).toBeVisible()
  await expect(prs.locator('.pr', { hasText: '#43' }).locator('.check-icon.failure')).toBeVisible()
  await panel.getByRole('button', { name: 'Revisar o PR 42: Corrige o login' }).click()
  const review = page.getByRole('dialog', { name: 'Revisão do PR 42' })
  await expect(review.getByRole('region', { name: 'src/login.ts' })).toBeVisible()
  await expect(review.locator('.review-comment', { hasText: 'Por que trim aqui?' })).toContainText('@bia')
  // A comment of the person's own, on a line of the diff: a draft until the review is published.
  await review.locator('.review-line.add', { hasText: 'const clean = email.trim()' }).hover()
  await review.getByRole('button', { name: 'Comentar na linha 2 de src/login.ts' }).click()
  await review.getByLabel('Comentário na linha 2 de src/login.ts').fill('Use normalize também.')
  await review.getByRole('button', { name: 'Adicionar comentário' }).click()
  await expect(review.locator('.review-comment.draft')).toContainText('rascunho · você')
  await expect(review.getByText('1 comentário pendente')).toBeVisible()
  // The agent can review too: the request waits in the box.
  await review.getByRole('button', { name: 'Revisar com o agente' }).click()
  await expect(review).toHaveCount(0)
  await expect(box).toHaveValue(/^Revise o PR #42: Corrige o login\nLeia as mudanças com read_pull_request/)
  await expect(prs.locator('.pr', { hasText: '#42' })).toContainText('1 pendente')

  // What the agent writes stays a draft as well: it never publishes.
  await send(page, 'ferramenta: comment_on_pull_request {"number":42,"path":"README.md","line":1,"body":"Falta dizer como instalar."}')
  await idle(page)
  await expect(page.getByText('[anthropic] ferramenta concluída.')).toBeVisible()
  await expect(prs.locator('.pr', { hasText: '#42' })).toContainText('2 pendentes')
  expect((await readFile(ghLog, 'utf8')).includes('stdin')).toBe(false)

  await panel.getByRole('button', { name: 'Revisar o PR 42: Corrige o login' }).click()
  await expect(review.locator('.review-comment.draft', { hasText: 'Falta dizer como instalar.' })).toContainText('rascunho · agente')
  await review.getByRole('radio', { name: 'Pedir alterações' }).click()
  await review.getByLabel('Resumo da revisão').fill('Dois ajustes antes do merge.')
  await shot(page, '61-revisao-de-pr')
  await review.getByRole('button', { name: 'Publicar revisão' }).click()
  await expect(review.getByText('Revisão publicada.')).toBeVisible()
  await expect(review.getByText('nenhum comentário pendente')).toBeVisible()
  const sent = (await readFile(ghLog, 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).find((entry) => entry.stdin)?.stdin
  expect(sent).toEqual({
    commit_id: 'abc1234def5678abc1234def5678abc1234def56',
    event: 'REQUEST_CHANGES',
    body: 'Dois ajustes antes do merge.',
    comments: [
      { path: 'src/login.ts', line: 2, side: 'RIGHT', body: 'Use normalize também.' },
      { path: 'README.md', line: 1, side: 'RIGHT', body: 'Falta dizer como instalar.' }
    ]
  })
  await page.keyboard.press('Escape')
  await expect(review).toHaveCount(0)
  await expect(prs.locator('.pr', { hasText: '#42' })).not.toContainText('pendente')

  // An issue becomes a branch and a new conversation, with its text waiting to be sent.
  await panel.getByRole('button', { name: /^Issues\b/ }).click()
  const issues = panel.getByRole('list', { name: 'Issues abertas' })
  await expect(issues).toContainText('Login falha com acentuação')
  await issues.locator('.issue', { hasText: '#12' }).hover()
  await issues.getByRole('button', { name: 'Trabalhar na issue 12' }).click()
  await expect(issues.locator('.issue-confirm')).toContainText('Criar issue-12-login-falha-com-acentuacao a partir de principal')
  await issues.getByRole('button', { name: 'Começar' }).click()
  await expect(box).toHaveValue(/^Trabalhe na issue #12 do GitHub: Login falha com acentuação\nhttps:\/\/github\.com\/a\/b\/issues\/12\nJá estou na branch issue-12-login-falha-com-acentuacao, criada para ela\./)
  await expect(box).toHaveValue(/> O login recusa e-mails com acento\./)
  await expect(box).toHaveValue(/@bia:\n> Acontece no Safari também\./)
  expect(repo('rev-parse', '--abbrev-ref', 'HEAD')).toBe('issue-12-login-falha-com-acentuacao')
  await expect(panel.getByLabel('Branch', { exact: true })).toHaveValue('issue-12-login-falha-com-acentuacao')
  // It is a new conversation, still empty: the one with the review stays as it was.
  await expect(page.getByRole('heading', { name: 'Claudio, o queridinho dos devs.' })).toBeVisible()
  await expect(page.getByText('[anthropic] ferramenta concluída.')).toHaveCount(0)
  await shot(page, '62-issue-nova-conversa')
  expect(problems).toEqual([])
})

test('a project with several repositories: each one with its own branch and commit', async () => {
  await seedProviders()
  const inRepo = (folder: string, ...args: string[]) => execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  const seed = async (folder: string, branch: string): Promise<void> => {
    await mkdir(folder, { recursive: true })
    inRepo(folder, 'init', '-q', '-b', branch)
    inRepo(folder, 'config', 'user.name', 'Teste')
    inRepo(folder, 'config', 'user.email', 'teste@example.com')
    inRepo(folder, 'config', 'commit.gpgsign', 'false')
    await writeFile(path.join(folder, 'base.txt'), `${branch}\n`)
    inRepo(folder, 'add', '.')
    inRepo(folder, 'commit', '-q', '-m', `Início de ${branch}`)
  }
  await rm(path.join(workspace, '.git'), { recursive: true, force: true })
  const api = path.join(workspace, 'api')
  const web = path.join(workspace, 'web')
  await seed(api, 'principal-api')
  await seed(web, 'principal-web')
  // Only web has a remote, as a clone would.
  const webRemote = await mkdtemp(path.join(tmpdir(), 'uni-e2e-remoto-web-'))
  execFileSync('git', ['init', '-q', '--bare', webRemote])
  inRepo(web, 'remote', 'add', 'origin', webRemote)
  inRepo(web, 'push', '-q', '-u', 'origin', 'principal-web')

  const { app, page, problems } = await launch()
  await openProject(app, page)
  const panel = page.getByRole('complementary', { name: /^Projeto/ })
  const apiBlock = panel.getByRole('region', { name: 'Repositório api' })
  const webBlock = panel.getByRole('region', { name: 'Repositório web' })
  await expect(apiBlock.locator('.repo-branch')).toHaveText('principal-api')
  await expect(webBlock.locator('.repo-branch')).toHaveText('principal-web')
  await expect(panel.getByText('Este projeto não usa Git.')).toHaveCount(0)

  // A change counts in the block of the repository it belongs to.
  await writeFile(path.join(web, 'base.txt'), 'alterado\n')
  await panel.getByRole('button', { name: 'Atualizar painel' }).click()
  await expect(webBlock.locator('.repo-head .panel-count')).toHaveText('1')
  await expect(apiBlock.locator('.repo-head .panel-count')).toHaveCount(0)
  await expect(panel.getByRole('tab', { name: /Git/ })).toContainText('1')

  // A repository with work opens by itself, its changes in view; the others stay closed.
  await expect(webBlock.locator('.repo-toggle')).toHaveAttribute('aria-expanded', 'true')
  await expect(webBlock.locator('.git-file', { hasText: 'base.txt' })).toBeVisible()
  await expect(apiBlock.locator('.repo-toggle')).toHaveAttribute('aria-expanded', 'false')
  // Open, its branch and menu share the header row instead of taking one of their own.
  const webHead = webBlock.locator('.repo-head')
  await expect(webHead.getByLabel('Branch', { exact: true })).toHaveValue('principal-web')
  await expect(webHead.getByRole('button', { name: 'Mais ações do Git' })).toBeVisible()
  await expect(webBlock.locator('.repo-head .repo-branch')).toHaveCount(0)
  expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)

  // Its commit stays in that repository.
  await webBlock.getByRole('button', { name: 'Commits recentes' }).click()
  await webBlock.getByRole('button', { name: 'Preparar todas' }).click()
  await webBlock.getByLabel('Texto do commit').fill('Muda o web')
  await webBlock.getByRole('button', { name: 'Fazer Commit' }).click()
  await expect(webBlock.locator('.commit-subject').first()).toHaveText('Muda o web')
  expect(inRepo(web, 'log', '-1', '--format=%s')).toBe('Muda o web')
  expect(inRepo(api, 'log', '-1', '--format=%s')).toBe('Início de principal-api')
  await shot(page, '28-varios-repositorios')

  // A repository's own prototypes/ shows in the Design tab, and the Git tab comes back as it was left.
  await mkdir(path.join(web, 'prototypes', 'fechamento'), { recursive: true })
  await writeFile(path.join(web, 'prototypes', 'fechamento', 'caixa.html'), '<p id="caixa">caixa</p>')
  await panel.getByRole('tab', { name: 'Design' }).click()
  const screen = panel.getByRole('region', { name: 'Protótipos de tela' }).locator('.design-row')
  await expect(screen).toHaveCount(1)
  await expect(screen.locator('.design-name')).toHaveText('caixa')
  await expect(screen.locator('.design-repo')).toHaveText('web/prototypes/fechamento')
  await panel.getByRole('tab', { name: /Git/ }).click()
  await expect(webBlock.locator('.repo-toggle')).toHaveAttribute('aria-expanded', 'true')
  await expect(apiBlock.locator('.repo-toggle')).toHaveAttribute('aria-expanded', 'false')
  await expect(webBlock.getByRole('button', { name: 'Commits recentes' })).toHaveAttribute('aria-expanded', 'true')

  // Clicked in the Git tab, the screen opens in the same simulator; the diff is a button away.
  const simulatorTitles = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => window.getTitle()))
  const closeSimulator = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((window) => window.getTitle().startsWith('caixa.html')).forEach((window) => window.close()))
  const changedScreen = webBlock.locator('.git-file', { hasText: 'caixa.html' })
  await changedScreen.locator('.git-file-open').click()
  await expect.poll(async () => (await simulatorTitles()).some((title) => title.startsWith('caixa.html · '))).toBe(true)
  const simulator = app.windows().find((candidate) => candidate.url().startsWith('claudio-prototype://'))
  if (simulator) await expect(simulator.locator('#caixa')).toHaveText('caixa')
  await closeSimulator()
  await expect.poll(async () => (await simulatorTitles()).some((title) => title.startsWith('caixa.html'))).toBe(false)
  await changedScreen.getByRole('button', { name: 'Ver alterações em prototypes/fechamento/caixa.html' }).click()
  const diffViewer = page.locator('.viewer')
  await expect(diffViewer).toContainText('caixa')
  await page.keyboard.press('Escape')
  await expect(diffViewer).toHaveCount(0)

  // In the Files tab too, with its code a button away.
  await panel.getByRole('tab', { name: 'Arquivos' }).click()
  await panel.getByLabel('Filtrar arquivos').fill('caixa')
  await panel.locator('.tree-row', { hasText: 'caixa.html' }).click()
  await expect.poll(async () => (await simulatorTitles()).some((title) => title.startsWith('caixa.html · '))).toBe(true)
  await closeSimulator()
  await expect(panel.getByRole('button', { name: 'Ver o código de web/prototypes/fechamento/caixa.html' })).toBeVisible()
  await panel.getByLabel('Filtrar arquivos').fill('')
  await panel.getByRole('tab', { name: /Git/ }).click()
  await rm(path.join(web, 'prototypes'), { recursive: true, force: true })

  // Next to the branch, one click syncs. Here it sends the new commit.
  await expect(apiBlock.locator('.sync-button')).toHaveCount(0)
  const syncWeb = webBlock.getByRole('button', { name: /^Sincronizar com origin\/principal-web/ })
  await expect(syncWeb).toHaveAccessibleName('Sincronizar com origin/principal-web: envia 1 commit')
  await shot(page, '34-sincronizar')
  await syncWeb.click()
  await expect(syncWeb).toHaveAccessibleName('Sincronizar com origin/principal-web')
  expect(inRepo(webRemote, 'log', '-1', '--format=%s', 'principal-web')).toBe('Muda o web')

  // And brings what someone else pushed.
  const colleague = await mkdtemp(path.join(tmpdir(), 'uni-e2e-colega-'))
  execFileSync('git', ['clone', '-q', '-b', 'principal-web', webRemote, colleague], { stdio: 'ignore' })
  inRepo(colleague, 'config', 'user.name', 'Colega')
  inRepo(colleague, 'config', 'user.email', 'colega@example.com')
  inRepo(colleague, 'config', 'commit.gpgsign', 'false')
  await writeFile(path.join(colleague, 'colega.txt'), 'oi\n')
  inRepo(colleague, 'add', '.')
  inRepo(colleague, 'commit', '-q', '-m', 'Do colega')
  inRepo(colleague, 'push', '-q')
  await syncWeb.click()
  await expect(webBlock.locator('.commit-subject').first()).toHaveText('Do colega')

  // One button pulls every repository that follows a remote; api has none, so it isn't counted.
  await writeFile(path.join(colleague, 'colega.txt'), 'de novo\n')
  inRepo(colleague, 'commit', '-q', '-am', 'Do colega de novo')
  inRepo(colleague, 'push', '-q')
  const pullAll = panel.getByRole('button', { name: 'Pull em todos os repositórios' })
  await expect(pullAll).toHaveAttribute('title', 'Pull em 1 repositório que acompanha uma branch remota')
  await pullAll.click()
  const pullNote = panel.getByRole('status', { name: 'Resultado do pull em todos' })
  await expect(pullNote).toHaveText('1 repositório atualizado.')
  expect(inRepo(web, 'log', '-1', '--format=%s')).toBe('Do colega de novo')
  await pullAll.click()
  await expect(pullNote).toHaveText('1 já estava em dia.')
  await pullNote.getByRole('button', { name: 'Fechar resultado do pull' }).click()
  await expect(pullNote).toHaveCount(0)
  await rm(colleague, { recursive: true, force: true }).catch(() => undefined)
  await rm(webRemote, { recursive: true, force: true }).catch(() => undefined)

  // Closed by the person, a repository with work stays closed.
  await webBlock.locator('.repo-toggle').click()
  await writeFile(path.join(web, 'base.txt'), 'de novo\n')
  await panel.getByRole('button', { name: 'Atualizar painel' }).click()
  await expect(webBlock.locator('.repo-head .panel-count')).toHaveText('1')
  await expect(webBlock.locator('.repo-toggle')).toHaveAttribute('aria-expanded', 'false')

  // Beside "pull em todos", one button opens every repository, and then closes them all.
  await panel.getByRole('button', { name: 'Abrir todos os repositórios' }).click()
  await expect(apiBlock.locator('.repo-toggle')).toHaveAttribute('aria-expanded', 'true')
  await expect(webBlock.locator('.repo-toggle')).toHaveAttribute('aria-expanded', 'true')
  await panel.getByRole('button', { name: 'Fechar todos os repositórios' }).click()
  await expect(apiBlock.locator('.repo-toggle')).toHaveAttribute('aria-expanded', 'false')
  await expect(webBlock.locator('.repo-toggle')).toHaveAttribute('aria-expanded', 'false')
  // With only one open, the click closes it: the list gets short first.
  await apiBlock.locator('.repo-toggle').click()
  await panel.getByRole('button', { name: 'Fechar todos os repositórios' }).click()
  await expect(apiBlock.locator('.repo-toggle')).toHaveAttribute('aria-expanded', 'false')
  await expect(panel.getByRole('button', { name: 'Abrir todos os repositórios' })).toBeVisible()

  // The file tree covers them all.
  await panel.getByRole('tab', { name: 'Arquivos' }).click()
  await panel.getByLabel('Filtrar arquivos').fill('base.txt')
  await expect(panel.locator('.tree-row')).toHaveCount(2)

  expect(problems).toEqual([])
  await app.close()
})

test('sync with local changes: a warning before Git refuses, set aside and put back, a choice on conflict', async () => {
  await seedProviders()
  const inRepo = (folder: string, ...args: string[]) => execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  const seed = async (folder: string, branch: string): Promise<void> => {
    await mkdir(folder, { recursive: true })
    inRepo(folder, 'init', '-q', '-b', branch)
    inRepo(folder, 'config', 'user.name', 'Teste')
    inRepo(folder, 'config', 'user.email', 'teste@example.com')
    inRepo(folder, 'config', 'commit.gpgsign', 'false')
    await writeFile(path.join(folder, 'lista.txt'), 'a\nb\nc\nd\ne\n')
    inRepo(folder, 'add', '.')
    inRepo(folder, 'commit', '-q', '-m', `Início de ${branch}`)
  }
  await rm(path.join(workspace, '.git'), { recursive: true, force: true })
  const web = path.join(workspace, 'web')
  await seed(path.join(workspace, 'api'), 'principal-api')
  await seed(web, 'principal-web')
  const webRemote = await mkdtemp(path.join(tmpdir(), 'uni-e2e-remoto-web-'))
  execFileSync('git', ['init', '-q', '--bare', webRemote])
  inRepo(web, 'remote', 'add', 'origin', webRemote)
  inRepo(web, 'push', '-q', '-u', 'origin', 'principal-web')
  // Someone else pushes a change to the very line being changed here.
  const colleague = await mkdtemp(path.join(tmpdir(), 'uni-e2e-colega-'))
  execFileSync('git', ['clone', '-q', '-b', 'principal-web', webRemote, colleague], { stdio: 'ignore' })
  inRepo(colleague, 'config', 'user.name', 'Colega')
  inRepo(colleague, 'config', 'user.email', 'colega@example.com')
  inRepo(colleague, 'config', 'commit.gpgsign', 'false')
  await writeFile(path.join(colleague, 'lista.txt'), 'a\nb\nc\nd\ne do colega\n')
  inRepo(colleague, 'commit', '-q', '-am', 'Do colega')
  inRepo(colleague, 'push', '-q')
  await writeFile(path.join(web, 'lista.txt'), 'a\nb\nc\nd\ne minha\n')

  const { app, page, problems } = await launch()
  await openProject(app, page)
  const panel = page.getByRole('complementary', { name: /^Projeto/ })
  const webBlock = panel.getByRole('region', { name: 'Repositório web' })
  await expect(webBlock.locator('.repo-head .panel-count')).toHaveText('1')

  // The sync fetches, sees the change in the way and stops, before Git refuses it.
  const syncWeb = webBlock.getByRole('button', { name: /^Sincronizar com origin\/principal-web/ })
  await syncWeb.click()
  const notice = webBlock.getByRole('region', { name: 'O commit novo muda 1 arquivo seu' })
  await expect(notice).toBeVisible()
  await expect(syncWeb).toHaveAccessibleName('Sincronizar com origin/principal-web: o commit novo muda 1 arquivo seu')
  await expect(notice.locator('.git-file', { hasText: 'lista.txt' })).toBeVisible()
  await expect(webBlock.getByRole('alert')).toHaveCount(0)
  expect(inRepo(web, 'log', '-1', '--format=%s')).toBe('Início de principal-web')
  await shot(page, '35-sincronizar-com-alteracoes')

  // Closed, it is one line under the repository.
  await notice.getByRole('button', { name: 'Fechar aviso' }).click()
  await expect(webBlock.locator('.sync-notice-line')).toContainText('O commit novo muda 1 arquivo seu')
  await webBlock.locator('.sync-notice-line').click()

  // Set aside, brought and put back: the same line changed on both sides, so it asks.
  await notice.getByRole('button', { name: 'Guardar, trazer e reaplicar' }).click()
  const conflict = webBlock.getByRole('region', { name: 'Conflito ao reaplicar suas alterações' })
  // About ten Git commands in a row: on Windows under load they can take more than 5 s.
  await expect(conflict).toBeVisible({ timeout: 15_000 })
  await expect(webBlock.locator('.repo-tag')).toHaveText('1 conflito')
  await expect(conflict.getByRole('button', { name: 'Concluir' })).toBeDisabled()
  expect(inRepo(web, 'log', '-1', '--format=%s')).toBe('Do colega')
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await expect(conflict).toBeVisible()
    expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    await shot(page, `36-conflito-ao-reaplicar-${colorScheme}`)
  }

  // The agent can be asked, in words the person reads before sending.
  await conflict.getByRole('button', { name: 'Resolver com o agente' }).click()
  const box = page.getByLabel('Mensagem', { exact: true })
  await expect(box).toHaveValue(/^Resolva o conflito de Git em `web\/lista\.txt`\./)
  await expect(box).toBeFocused()
  await box.fill('')

  // Or a side is picked right here, and finishing puts the change back as it was: unstaged.
  await conflict.getByRole('button', { name: 'Ficar com a sua versão de lista.txt' }).click()
  const back = webBlock.getByRole('region', { name: 'Suas alterações voltaram' })
  await expect(back).toBeVisible()
  await back.getByRole('button', { name: 'Concluir' }).click()
  await expect(back).toHaveCount(0)
  await expect(webBlock.locator('.repo-tag')).toHaveCount(0)
  expect((await readFile(path.join(web, 'lista.txt'), 'utf8')).replaceAll('\r\n', '\n')).toBe('a\nb\nc\nd\ne minha\n')
  expect(inRepo(web, 'stash', 'list')).toBe('')
  expect(inRepo(web, 'status', '--porcelain')).toBe('M lista.txt')
  await expect(webBlock.locator('.repo-head .panel-count')).toHaveText('1')

  expect(problems).toEqual([])
  await app.close()
  await rm(colleague, { recursive: true, force: true }).catch(() => undefined)
  await rm(webRemote, { recursive: true, force: true }).catch(() => undefined)
})

test('a project without Git works normally, and can start using it', async () => {
  await seedProviders()
  const plain = await mkdtemp(path.join(tmpdir(), 'uni-e2e-sem-git-'))
  await writeFile(path.join(plain, 'notas.txt'), 'sem controle de versão')
  const { app, page, problems } = await launch()
  await answerFolderDialog(app, plain)
  await page.getByRole('button', { name: 'Escolher a pasta do projeto' }).click()
  await expect(page.getByRole('heading', { name: 'Claudio, o queridinho dos devs.' })).toBeVisible()
  await expect(page.locator('.context-chip.action')).toContainText(path.basename(plain))

  const panel = page.getByRole('complementary', { name: /^Projeto/ })
  await expect(panel.getByText('Este projeto não usa Git.')).toBeVisible()
  await expect(panel.getByRole('tab', { name: /Git/ })).toHaveCount(0)
  await expect(panel.locator('.tree-row', { hasText: 'notas.txt' })).toBeVisible()
  await shot(page, '27-sem-git')

  // The agent works here just the same.
  await pickModel(page, 'chat-mock')
  await send(page, 'ferramenta: read_file {"path":"notas.txt"}')
  await expect(page.locator('.tool-group-toggle')).toBeVisible({ timeout: 15_000 })
  await page.locator('.tool-group-toggle').click()
  await expect(page.locator('.tool-row', { hasText: 'read_file' })).toBeVisible()
  await idle(page)
  expect(JSON.stringify(llm.last('openai-chat')!.body.messages)).toContain('sem controle de versão')

  await panel.getByRole('button', { name: 'Iniciar Git' }).click()
  await expect(panel.getByRole('tab', { name: /Git/ })).toBeVisible()
  await expect(panel.getByText('Este projeto não usa Git.')).toHaveCount(0)

  expect(problems).toEqual([])
  await app.close()
  await rm(plain, { recursive: true, force: true }).catch(() => undefined)
})

test('while working: context, tokens, strength of the model, task list and queue', async () => {
  await seedProviders()
  const { app, page, problems } = await launch()
  await openProject(app, page)
  await pickModel(page, 'Claude Simulado')

  // The profile only steers Automático, so a fixed model doesn't show it.
  await expect(page.getByRole('button', { name: 'Perfil', exact: true })).toHaveCount(0)

  // The strength of the model reaches the provider.
  await page.getByRole('button', { name: 'Força do modelo' }).click()
  const effortMenu = page.getByRole('menu', { name: 'Força do modelo' })
  await expect(effortMenu.getByRole('menuitemradio', { name: 'Padrão' })).toHaveAttribute('aria-checked', 'true')
  await effortMenu.getByRole('menuitemradio', { name: 'Extra' }).click()
  await expect(page.getByRole('button', { name: 'Força do modelo' })).toContainText('Extra')
  await page.getByRole('button', { name: 'Força do modelo' }).press('ArrowDown')
  await expect(effortMenu.getByRole('menuitemradio', { name: 'Extra' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(effortMenu).toHaveCount(0)
  await send(page, 'Primeira pergunta')
  await expect(page.locator('.turn.assistant .markdown').last()).toContainText('[anthropic]', { timeout: 15_000 })
  await idle(page)
  expect(llm.last('anthropic')!.body.output_config).toEqual({ effort: 'xhigh' })

  // A model that takes no strength setting offers no choice.
  await pickModel(page, 'chat-mock')
  await expect(page.getByLabel('Força do modelo')).toHaveCount(0)
  await pickModel(page, 'Claude Simulado')

  // Context, limits, tokens and cost are one click away, including limits the provider API doesn't report.
  await page.locator('.meter-button').click()
  const panel = page.locator('.meter-panel')
  await expect(panel).toContainText('Contexto em uso')
  await expect(panel).toContainText('de 200mil')
  await expect(panel).toContainText('32mil tokens')
  await expect(panel).toContainText('Extra')
  await expect(panel).toContainText('US$')
  await shot(page, '20-uso-da-conversa')
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)

  // The task list stays in sight, and isn't repeated as a tool in the transcript.
  await send(page, 'ferramenta: update_plan {"items":[{"content":"Ler o código","status":"completed"},{"content":"Corrigir o erro","status":"in_progress"},{"content":"Rodar os testes","status":"pending"}]}')
  await expect(page.locator('.plan-item')).toHaveCount(3, { timeout: 15_000 })
  await idle(page)
  await expect(page.locator('.tool-row', { hasText: 'update_plan' })).toHaveCount(0)
  await expect(page.locator('.plan .spin')).toHaveCount(0)
  await expect(page.locator('.plan-status')).toContainText('Nenhuma execução em andamento.')
  await shot(page, '21-tarefas')
  await expect(page.getByRole('button', { name: 'Continuar', exact: true })).toBeEnabled()
  const continueAlignment = await page.locator('.continue-button').evaluate((button) => {
    const icon = button.querySelector('svg')!.getBoundingClientRect()
    const label = button.querySelector('span')!.getBoundingClientRect()
    return Math.abs((icon.top + icon.height / 2) - (label.top + label.height / 2))
  })
  expect(continueAlignment).toBeLessThanOrEqual(1.5)
  const pausedTitle = await page.locator('.topbar-title').innerText()
  await page.keyboard.press('Control+n')
  await expect(page.getByRole('button', { name: 'Continuar', exact: true })).toHaveCount(0)
  await page.locator('.thread-open').filter({ hasText: pausedTitle }).click()
  await page.getByRole('button', { name: 'Continuar', exact: true }).click()
  await expect(page.locator('.user-text').last()).toHaveText('Continue de onde parou.')
  await idle(page)
  await expect(page.getByRole('button', { name: 'Continuar', exact: true })).toHaveCount(0)

  // Cancelling preserves unfinished tasks, but no longer makes them look active.
  await send(page, 'plano-interrompivel ferramenta: update_plan {"items":[{"content":"Revisar distribuição","status":"in_progress"},{"content":"Preparar macOS","status":"pending"}]}')
  await expect(page.locator('.plan .spin')).toHaveCount(1, { timeout: 15_000 })
  await expect(page.locator('.run-status')).toContainText('Escrevendo', { timeout: 15_000 })
  await page.getByRole('button', { name: 'Interromper', exact: true }).click()
  await idle(page)
  await expect(page.locator('.plan-status')).toContainText('Execução interrompida.')
  await expect(page.locator('.plan .spin')).toHaveCount(0)
  await expect(page.locator('.run-status')).toHaveCount(0)
  await expect(page.locator('.plan-item')).toHaveCount(2)
  const cancelledThread = await page.evaluate(async () => {
    const summaries = await window.uni.threads.list()
    return window.uni.threads.get(summaries[0].id)
  })
  expect(cancelledThread?.lastRun).toBe('aborted')
  expect(cancelledThread?.plan?.map((item) => item.status)).toEqual(['in_progress', 'pending'])
  await page.reload()
  await expect(page.locator('.plan-status')).toContainText('Execução interrompida.')
  await expect(page.locator('.plan .spin')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Continuar', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: 'Continuar', exact: true }).click()
  await expect(page.locator('.user-text').last()).toHaveText('Continue de onde parou.')
  await idle(page)
  const continueContent = llm.last('anthropic')!.body.messages.at(-1).content
  expect(continueContent[0]).toMatchObject({ type: 'text', text: 'Continue de onde parou.' })
  expect(JSON.stringify(continueContent)).not.toContain('Compact response')
  await expect(page.getByRole('button', { name: 'Continuar', exact: true })).toHaveCount(0)

  // Time and tokens count up while the model works.
  await pickModel(page, 'chat-mock')
  await send(page, 'lento')
  await expect(page.locator('.plan')).toHaveCount(0)
  await expect(page.locator('.run-status')).toContainText('Escrevendo', { timeout: 15_000 })
  await expect(page.locator('.run-status')).toContainText(/\d+s/)
  // Tokens stay out of the line and show on hover.
  await expect(page.locator('.run-status')).not.toContainText('tokens')
  await expect(page.locator('.run-status .run-figure')).toHaveAttribute('title', /tokens de saída/)

  // A message written meanwhile waits its turn.
  const box = page.getByLabel('Mensagem', { exact: true })
  await box.fill('primeira da fila')
  await box.press('Enter')
  await expect(box).toHaveValue('')
  await expect(page.locator('.queued-text')).toHaveText('primeira da fila')
  await shot(page, '22-em-execucao')

  // It goes out by itself when the run ends normally.
  await expect(page.locator('.user-text').last()).toHaveText('primeira da fila', { timeout: 30_000 })
  await expect(page.locator('.queued')).toHaveCount(0)
  await idle(page)

  // After an interruption it waits, because the person may have changed their mind.
  await send(page, 'lento')
  await expect(page.locator('.run-status')).toContainText('Escrevendo', { timeout: 15_000 })
  await box.fill('segunda da fila')
  await box.press('Enter')
  await page.getByRole('button', { name: 'Interromper' }).click()
  await expect(page.getByText('Interrompido por você.').last()).toBeVisible({ timeout: 10_000 })
  await idle(page)
  await expect(page.locator('.queued-text')).toHaveText('segunda da fila')

  await page.getByRole('button', { name: 'Remover da fila: segunda da fila' }).click()
  await expect(page.locator('.queued')).toHaveCount(0)

  // Cancelling a tool approval must not send the next queued message automatically.
  await send(page, 'ferramenta: run_command {"command":"echo nao-executar"}')
  await expect(page.getByText('Executar este comando?')).toBeVisible({ timeout: 15_000 })
  await box.fill('fila depois de ferramenta cancelada')
  await box.press('Enter')
  await page.getByRole('button', { name: 'Interromper', exact: true }).click()
  await idle(page)
  await expect(page.getByText('Executar este comando?')).toHaveCount(0)
  await expect(page.locator('.plan-status')).toContainText('Execução interrompida.')
  await expect(page.locator('.queued-text')).toHaveText('fila depois de ferramenta cancelada')
  await expect(page.locator('.user-text').last()).toContainText('ferramenta: run_command')
  await page.getByRole('button', { name: 'Remover da fila: fila depois de ferramenta cancelada' }).click()
  await expect(page.locator('.queued')).toHaveCount(0)

  // "Enviar agora" interrupts the work in progress and sends the message.
  await send(page, 'lento')
  await expect(page.locator('.run-status')).toContainText('Escrevendo', { timeout: 15_000 })
  await box.fill('terceira da fila')
  await box.press('Enter')
  await page.getByRole('button', { name: 'Enviar agora' }).click()
  await expect(page.locator('.user-text').last()).toHaveText('terceira da fila', { timeout: 15_000 })
  await idle(page)
  await expect(page.locator('.queued')).toHaveCount(0)

  expect(problems).toEqual([])
  await app.close()
})

test('automatic model: chooses by task and price, explains itself, and hands back control', async () => {
  await seedProviders()
  const { app, page, problems } = await launch()
  await openProject(app, page)

  await page.keyboard.press('Control+k')
  await expect(page.locator('.picker-row').first()).toBeVisible({ timeout: 15_000 })
  await shot(page, '23-escolher-automatico')
  await page.locator('.picker-auto').click()
  await expect(page.locator('.model-chip-auto')).toHaveText('Automático')

  await send(page, 'oi')
  await expect(page.locator('.notice')).toContainText('escolhi chat-mock', { timeout: 15_000 })
  await expect(page.locator('.author').last()).toHaveText('chat-mock')
  await idle(page)

  await send(page, 'refatore a arquitetura deste módulo')
  await expect(page.locator('.notice')).toContainText('escolhi Claude Simulado', { timeout: 15_000 })
  await expect(page.locator('.author').last()).toHaveText('Claude Simulado')
  await idle(page)

  // In economy mode, a simple follow-up may step down when the expensive model is far costlier.
  await send(page, 'ok')
  await expect(page.locator('.notice')).toContainText('modo econômico: escolhi chat-mock', { timeout: 15_000 })
  await idle(page)

  // Picking a model turns it off.
  await pickModel(page, 'gpt-mock')
  await expect(page.locator('.model-chip-auto')).toHaveCount(0)
  await send(page, 'oi de novo')
  await expect(page.locator('.author').last()).toHaveText('gpt-mock', { timeout: 15_000 })
  await idle(page)

  expect(problems).toEqual([])
  await app.close()
})

test('message box: paste a screenshot, attach files, and any model reads them', async () => {
  await seedProviders()
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
  const { app, page, problems } = await launch()
  await openProject(app, page)
  await pickModel(page, 'Claude Simulado')
  const box = page.getByLabel('Mensagem', { exact: true })

  // A file nobody can read is refused right there, without losing what was typed.
  await box.fill('texto que não pode se perder')
  await page.getByLabel('Escolher arquivos').setInputFiles({ name: 'app.exe', mimeType: 'application/octet-stream', buffer: Buffer.from([1, 0, 2, 0]) })
  await expect(page.getByRole('alert')).toContainText('binário')
  await expect(box).toHaveValue('texto que não pode se perder')
  await box.fill('')

  // From the file picker.
  await page.getByLabel('Escolher arquivos').setInputFiles({ name: 'nota.md', mimeType: 'text/markdown', buffer: Buffer.from('# Nota importante') })
  await expect(page.locator('.attachment')).toHaveCount(1)
  await expect(page.getByRole('alert')).toHaveCount(0)

  // Pasted from the clipboard.
  await box.evaluate((element, data) => {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
    const clipboard = new DataTransfer()
    clipboard.items.add(new File([bytes], 'image.png', { type: 'image/png' }))
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true }))
  }, PNG)
  await expect(page.locator('.attachment')).toHaveCount(2)
  await expect(page.locator('.attachment img')).toHaveCount(1)
  await expect(page.locator('.attachment-name').last()).toContainText(/^print-/)

  // Dropped on the box.
  await page.locator('.composer-box').evaluate((element) => {
    const dropped = new DataTransfer()
    dropped.items.add(new File(['descartável'], 'descartar.txt', { type: 'text/plain' }))
    element.dispatchEvent(new DragEvent('drop', { dataTransfer: dropped, bubbles: true, cancelable: true }))
  })
  await expect(page.locator('.attachment')).toHaveCount(3)
  await page.getByRole('button', { name: 'Remover anexo descartar.txt' }).click()
  await expect(page.locator('.attachment')).toHaveCount(2)
  await shot(page, '29-anexos')

  await send(page, 'O que tem aqui?')
  await expect(page.locator('.turn.assistant .markdown').last()).toContainText('[anthropic]', { timeout: 15_000 })
  await idle(page)
  await expect(page.locator('.attachment')).toHaveCount(0)
  await expect(page.locator('.sent-image')).toBeVisible()
  await expect(page.locator('.sent-file')).toContainText('nota.md')
  await shot(page, '30-anexos-enviados')

  const claude = JSON.stringify(llm.last('anthropic')!.body.messages)
  expect(claude).toContain(PNG)
  expect(claude).toContain('# Nota importante')
  expect(await readFile(path.join(dataDir, 'threads', (await readdir(path.join(dataDir, 'threads')))[0]), 'utf8')).not.toContain(PNG)

  // Another model sees the same files.
  await pickModel(page, 'gpt-mock')
  await send(page, 'E você, o que vê?')
  await expect(page.locator('.turn.assistant .markdown').last()).toContainText('[openai-responses]', { timeout: 15_000 })
  await idle(page)
  expect(JSON.stringify(llm.last('openai-responses')!.body.input)).toContain(PNG)

  // Only a file, with no text.
  await page.getByLabel('Escolher arquivos').setInputFiles({ name: 'sozinho.txt', mimeType: 'text/plain', buffer: Buffer.from('só o arquivo') })
  await box.press('Enter')
  await expect(page.locator('.sent-file', { hasText: 'sozinho.txt' })).toBeVisible({ timeout: 15_000 })
  await idle(page)

  expect(problems).toEqual([])
  await app.close()
})

test('choosing a model: recommendation for the moment, and what fits the conversation', async () => {
  await seedProviders()
  const { app, page, problems } = await launch()
  await openProject(app, page)

  // The recommendation follows what is being written.
  await page.getByLabel('Mensagem', { exact: true }).fill('refatore a arquitetura deste módulo')
  await page.keyboard.press('Control+k')
  const dialog = page.getByRole('dialog')
  await expect(dialog.locator('.picker-row').first()).toBeVisible({ timeout: 15_000 })
  const recommended = dialog.locator('.picker-recommended')
  await expect(recommended).toContainText('Claude Simulado')
  await expect(recommended).toContainText('tarefa complexa')
  await shot(page, '31-escolher-modelo')

  // Rows name the model without estimates: no strength, cost, time or context columns.
  const claude = dialog.locator('.picker-row:not(.picker-recommended)', { hasText: 'Claude Simulado' })
  await expect(claude).toContainText('claude-mock')
  await expect(dialog).not.toContainText('US$')
  await expect(dialog).not.toContainText('Contexto')
  await page.keyboard.press('Escape')

  await page.getByLabel('Mensagem', { exact: true }).fill('oi')
  await page.keyboard.press('Control+k')
  await expect(dialog.locator('.picker-recommended')).toContainText('chat-mock')
  await expect(dialog.locator('.picker-recommended')).toContainText('pedido simples')

  // Claude has a 200k window. Drafts are estimated at four characters per token.
  // Exclude the recommendation row so this locator always identifies one button.
  const claudeRow = dialog.locator('.picker-row:not(.picker-recommended)', { hasText: 'Claude Simulado' })
  const draft = page.getByLabel('Mensagem', { exact: true })
  await draft.fill('x'.repeat(155_000 * 4))
  await expect(claudeRow.locator('.picker-warn')).toContainText('perto do limite')
  await expect(claudeRow).toBeEnabled()

  // Exceed even the full window, not just the reserved margin for output.
  await draft.fill('x'.repeat(210_000 * 4))
  await expect(claudeRow).toContainText('faltam')
  await expect(claudeRow).toBeDisabled()
  await expect(claudeRow).toHaveClass(/unfit/)

  // Enter must not bypass a disabled button through the keyboard handler.
  const search = dialog.getByRole('textbox')
  await search.fill('Claude Simulado')
  await search.press('Enter')
  await expect(dialog).toBeVisible()
  await expect(claudeRow).toBeDisabled()

  // A shorter draft makes the same model selectable again.
  await draft.fill('oi')
  await expect(claudeRow).toBeEnabled()
  await expect(claudeRow.locator('.picker-warn')).toHaveCount(0)
  await search.fill('')
  await search.focus()
  await page.keyboard.press('Escape')

  // Open the picker before the asynchronous file read finishes.
  await page.evaluate(() => {
    const original = FileReader.prototype.readAsDataURL
    FileReader.prototype.readAsDataURL = function (blob: Blob) {
      setTimeout(() => original.call(this, blob), 1000)
    }
  })
  // A model that can't read images says so when there is one to send.
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
  await page.getByLabel('Escolher arquivos').setInputFiles({ name: 'print.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') })
  await page.keyboard.press('Control+k')
  await expect(dialog.locator('.picker-row', { hasText: 'chat-mock' }).first()).toContainText('não lê imagens')
  await page.keyboard.press('Escape')

  expect(problems).toEqual([])
  await app.close()
})

test('a conversation from before projects were required stays readable but cannot continue', async () => {
  await seedProviders()
  const id = '11111111-1111-4111-8111-111111111111'
  await mkdir(path.join(dataDir, 'threads'), { recursive: true })
  await writeFile(
    path.join(dataDir, 'threads', `${id}.json`),
    JSON.stringify({
      id,
      title: 'Conversa antiga',
      createdAt: 1,
      updatedAt: 1,
      workspace: null,
      model: null,
      system: 'antigo',
      contextFiles: [],
      allowedTools: [],
      messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Mensagem antiga' }], createdAt: 1 }]
    })
  )
  const { app, page, problems } = await launch()
  await expect(page.locator('.user-text')).toHaveText('Mensagem antiga')
  await expect(page.locator('.thread-group-name')).toHaveText('Sem projeto')
  await expect(page.getByLabel('Mensagem', { exact: true })).toHaveCount(0)
  await shot(page, '18-conversa-sem-projeto')

  await page.getByRole('button', { name: 'Abrir um projeto' }).click()
  await openProject(app, page)
  await expect(page.locator('.thread-item')).toHaveCount(2)
  expect(problems).toEqual([])
  await app.close()
})

test('the app reopens on the conversation that was on screen', async () => {
  await seedProviders()
  await mkdir(path.join(dataDir, 'threads'), { recursive: true })
  const seed = (id: string, title: string, at: number) =>
    writeFile(
      path.join(dataDir, 'threads', `${id}.json`),
      JSON.stringify({
        id, title, createdAt: at, updatedAt: at, workspace: null, model: null, system: null, contextFiles: [], allowedTools: [],
        messages: [{ id: `m-${id}`, role: 'user', parts: [{ type: 'text', text: `Texto de ${title}` }], createdAt: at }]
      })
    )
  const older = '22222222-2222-4222-8222-222222222222'
  await seed(older, 'Conversa mais antiga', 1)
  await seed('33333333-3333-4333-8333-333333333333', 'Conversa mais recente', 2)

  // Without a remembered conversation, the latest one opens.
  const first = await launch()
  await expect(first.page.locator('.user-text')).toHaveText('Texto de Conversa mais recente')
  await first.page.locator('.thread-open', { hasText: 'Conversa mais antiga' }).click()
  await expect(first.page.locator('.user-text')).toHaveText('Texto de Conversa mais antiga')
  await expect.poll(async () => (await first.page.evaluate(() => window.uni.prefs.get())).lastThreadId).toBe(older)
  expect(first.problems).toEqual([])
  await first.app.close()

  const again = await launch()
  await expect(again.page.locator('.user-text')).toHaveText('Texto de Conversa mais antiga')
  await expect(again.page.locator('.thread-item.active')).toContainText('Conversa mais antiga')
  await again.app.close()

  // A conversation removed while closed falls back to the latest.
  await rm(path.join(dataDir, 'threads', `${older}.json`))
  const last = await launch()
  await expect(last.page.locator('.user-text')).toHaveText('Texto de Conversa mais recente')
  expect([...again.problems, ...last.problems]).toEqual([])
  await last.app.close()
})

test('appearance: sidebar theme controls apply immediately and survive a restart', async () => {
  const { app, page, problems } = await launch()
  const themes = page.getByRole('group', { name: 'Tema da aparência' })
  await expect(themes.getByRole('button', { name: 'Seguir tema do sistema' })).toHaveAttribute('aria-pressed', 'true')
  for (const [label, source, background] of [
    ['Tema claro', 'light', '#f7f7f7'],
    ['Tema escuro', 'dark', '#1e1e1e']
  ] as const) {
    await themes.getByRole('button', { name: label, exact: true }).click()
    await expect(themes.getByRole('button', { name: label, exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim())).toBe(background)
    expect(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe(source)
  }
  await page.setViewportSize({ width: 760, height: 520 })
  await expect(page.getByRole('button', { name: 'Ajustes', exact: true })).toBeInViewport()
  await expect(themes).toBeInViewport()
  expect(await page.locator('.sidebar').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  expect(problems).toEqual([])
  await app.close()

  const restarted = await launch()
  const restored = restarted.page.getByRole('group', { name: 'Tema da aparência' })
  await expect(restored.getByRole('button', { name: 'Tema escuro', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(await restarted.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('dark')
  await restored.getByRole('button', { name: 'Seguir tema do sistema' }).click()
  await expect(restored.getByRole('button', { name: 'Seguir tema do sistema' })).toHaveAttribute('aria-pressed', 'true')
  expect(await restarted.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('system')
  expect(restarted.problems).toEqual([])
  await restarted.app.close()
})

test('conversation management: new, switch, delete, shortcuts, narrow window, light and dark', async () => {
  await seedProviders()
  const { app, page, problems } = await launch()
  await openProject(app, page)
  await pickModel(page, 'chat-mock')
  await send(page, 'Conversa número um')
  await idle(page)

  const sidebar = page.getByRole('complementary', { name: 'Navegação principal' })
  await expect(sidebar.getByRole('button', { name: 'Nova conversa', exact: true })).toBeVisible()
  await expect(sidebar.locator('.new-thread kbd')).toHaveText('Ctrl N')
  await expect(sidebar.locator('.sidebar-section-label')).toHaveText('Projetos')
  await expect(sidebar.locator('.thread-group-count')).toHaveText('1')
  await expect(sidebar.locator('.thread-open[aria-current="true"]')).toHaveText('Conversa número um')
  // Secondary actions remain keyboard-accessible without shifting the row on hover.
  const addInProject = sidebar.getByRole('button', { name: `Nova conversa em ${path.basename(workspace)}` })
  await addInProject.focus()
  await expect(addInProject).toBeFocused()
  await expect(addInProject).toHaveCSS('opacity', '1')
  await sidebar.locator('.thread-open').focus()
  await page.keyboard.press('Tab')
  const renameFirst = sidebar.getByRole('button', { name: 'Renomear “Conversa número um”' })
  await expect(renameFirst).toBeFocused()
  const iconAlignment = await sidebar.locator('.thread-item.active').evaluate((row) => {
    const rename = row.querySelector('.thread-rename svg')!.getBoundingClientRect()
    const remove = row.querySelector('.thread-delete svg')!.getBoundingClientRect()
    return Math.abs((rename.top + rename.height / 2) - (remove.top + remove.height / 2))
  })
  expect(iconAlignment).toBeLessThanOrEqual(0.5)
  await renameFirst.click()
  const titleInput = sidebar.getByRole('textbox', { name: 'Título da conversa' })
  await titleInput.fill('Título personalizado')
  await titleInput.press('Enter')
  await expect(sidebar.locator('.thread-open[aria-current="true"]')).toHaveText('Título personalizado')
  await sidebar.locator('.thread-open').dblclick()
  await titleInput.fill('Não salvar')
  await titleInput.press('Escape')
  await expect(sidebar.locator('.thread-open')).toHaveText('Título personalizado')
  await sidebar.getByRole('button', { name: 'Renomear “Título personalizado”', exact: true }).click()
  await titleInput.fill('Conversa número um')
  await titleInput.press('Enter')
  await expect(sidebar.locator('.thread-open')).toHaveText('Conversa número um')
  await sidebar.locator('.thread-open').focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await expect(sidebar.getByRole('button', { name: 'Arquivar “Conversa número um”' })).toBeFocused()
  await page.keyboard.press('Tab')
  const deleteFirst = sidebar.getByRole('button', { name: 'Apagar “Conversa número um”' })
  await expect(deleteFirst).toBeFocused()
  await expect(deleteFirst).toHaveCSS('opacity', '1')

  // The wider sidebar lets project headings toggle their conversations by mouse or keyboard.
  expect((await sidebar.boundingBox())!.width).toBe(280)
  const projectToggle = sidebar.getByRole('button', { name: `Conversas de ${path.basename(workspace)}`, exact: true })
  await expect(projectToggle).toHaveAttribute('aria-expanded', 'true')
  await projectToggle.click()
  await expect(projectToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(sidebar.locator('.thread-open').first()).toBeHidden()
  await expect(sidebar.locator('.thread-group-count')).toHaveText('1')
  await projectToggle.press('Enter')
  await expect(sidebar.locator('.thread-open').first()).toBeVisible()
  await projectToggle.press('Space')
  await expect(sidebar.locator('.thread-open').first()).toBeHidden()

  // A new conversation reveals its project, even when the group was collapsed.
  await page.keyboard.press('Control+n')
  await expect(projectToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('heading', { name: 'Claudio, o queridinho dos devs.' })).toBeVisible()
  await send(page, 'Conversa número dois')
  await idle(page)
  await expect(page.locator('.thread-item')).toHaveCount(2)
  await expect(page.locator('.thread-group')).toHaveCount(1)
  await expect(page.locator('.thread-group-name')).toHaveText(path.basename(workspace))
  await expect(sidebar.locator('.thread-group-count')).toHaveText('2')
  await expect(sidebar.locator('.thread-open[aria-current="true"]')).toHaveText('Conversa número dois')

  // A second project gets its own group, and the first one stays one click away.
  const otherProject = await mkdtemp(path.join(tmpdir(), 'uni-e2e-outro-'))
  execFileSync('git', ['init', '-q'], { cwd: otherProject })
  await page.getByRole('button', { name: 'Abrir outro projeto' }).click()
  await expect(page.getByRole('heading', { name: 'Em qual projeto vamos trabalhar?' })).toBeVisible()
  await expect(page.locator('.recent-name')).toHaveText(path.basename(workspace))
  await shot(page, '16-projetos-recentes')
  await answerFolderDialog(app, otherProject)
  await page.getByRole('button', { name: 'Escolher a pasta do projeto' }).click()
  await send(page, 'Conversa no outro projeto')
  await idle(page)
  await expect(page.locator('.thread-group')).toHaveCount(2)
  await projectToggle.click()
  await expect(sidebar.locator('.thread-open', { hasText: 'Conversa número um' })).toBeHidden()
  await expect(sidebar.locator('.thread-open', { hasText: 'Conversa no outro projeto' })).toBeVisible()
  await projectToggle.click()
  await shot(page, '17-dois-projetos')
  await page.locator('.thread-item', { hasText: 'Conversa no outro projeto' }).hover()
  await page.getByRole('button', { name: 'Apagar “Conversa no outro projeto”' }).click()
  await page.getByRole('button', { name: /^Confirmar/ }).click()
  await expect(page.locator('.thread-group')).toHaveCount(1)
  await rm(otherProject, { recursive: true, force: true }).catch(() => undefined)

  await page.locator('.thread-open', { hasText: 'Conversa número um' }).click()
  await expect(page.locator('.user-text')).toHaveText('Conversa número um')

  // The picker works from the keyboard.
  await page.keyboard.press('Control+k')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // Deleting takes a second click, and moving away cancels it.
  const second = page.locator('.thread-item', { hasText: 'Conversa número dois' })
  await second.hover()
  await page.getByRole('button', { name: 'Apagar “Conversa número dois”' }).click()
  await expect(page.locator('.thread-item')).toHaveCount(2)
  await page.locator('.topbar-title').hover()
  await expect(second.getByRole('button', { name: /Confirmar/ })).toHaveCount(0)
  await second.hover()
  await page.getByRole('button', { name: 'Apagar “Conversa número dois”' }).click()
  await page.getByRole('button', { name: /Confirmar: apagar “Conversa número dois”/ }).click()
  await expect(page.locator('.thread-item')).toHaveCount(1)

  // Deleting the open conversation lands somewhere sensible.
  await page.locator('.thread-item').hover()
  await page.getByRole('button', { name: /^Apagar/ }).click()
  await page.getByRole('button', { name: /^Confirmar/ }).click()
  await expect(page.getByRole('heading', { name: 'Claudio, o queridinho dos devs.' })).toBeVisible()

  await send(page, 'Conversa para ver a tela')
  await idle(page)

  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await expect(sidebar.locator('.thread-item.active')).toHaveCount(1)
    await expect(sidebar.locator('.sidebar-settings')).toBeInViewport()
    expect(await sidebar.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    const selection = await sidebar.locator('.thread-item.active').evaluate((element) => ({
      background: getComputedStyle(element).backgroundColor,
      indicator: getComputedStyle(element, '::before').width
    }))
    expect(selection.background).not.toBe('rgba(0, 0, 0, 0)')
    expect(selection.indicator).toBe('2px')
    await shot(page, colorScheme === 'light' ? '13-claro' : '14-escuro')
  }

  // The smallest window the app allows, with the busiest composer it can show.
  await page.setViewportSize({ width: 760, height: 520 })
  await expect(sidebar.getByRole('button', { name: 'Nova conversa', exact: true })).toBeInViewport()
  await expect(sidebar.getByRole('button', { name: 'Ajustes', exact: true })).toBeInViewport()
  expect(await sidebar.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.getByLabel('Escolher arquivos').setInputFiles({ name: 'um-nome-de-arquivo-bem-comprido-para-testar.txt', mimeType: 'text/plain', buffer: Buffer.from('x') })
  await shot(page, '15-janela-estreita')
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
  expect(overflow).toBe(false)
  await expect(page.getByRole('button', { name: 'Enviar', exact: true })).toBeInViewport()

  // The panel steps aside instead of covering the message box, and opens again on request.
  const projectPanel = page.locator('.project-panel')
  await expect(projectPanel).toHaveCount(0)
  await page.getByRole('button', { name: 'Enviar', exact: true }).click({ trial: true })
  await page.getByRole('button', { name: 'Abrir painel do projeto' }).click()
  await expect(projectPanel).toBeVisible()
  await expect(page.getByRole('tab', { name: /^Git/ })).toBeVisible({ timeout: 15_000 })
  expect(await projectPanel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await shot(page, '33-painel-flutuante')
  // Floating over the conversation, it has its own way out.
  await page.getByRole('button', { name: 'Fechar painel', exact: true }).click()
  await expect(projectPanel).toHaveCount(0)
  await page.getByRole('button', { name: 'Enviar', exact: true }).click({ trial: true })

  // With room again it comes back. Closed by hand there, it stays closed through both sizes.
  await page.setViewportSize({ width: 1240, height: 820 })
  await expect(projectPanel).toBeVisible()
  await expect(page.getByRole('button', { name: 'Fechar painel', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Fechar painel do projeto' }).click()
  await expect(projectPanel).toHaveCount(0)
  await page.setViewportSize({ width: 760, height: 520 })
  await page.setViewportSize({ width: 1240, height: 820 })
  await expect(projectPanel).toHaveCount(0)

  expect(problems).toEqual([])
  await app.close()
})

test('update settings show installed version without network access in development', async () => {
  const { app, page, problems } = await launch()
  // A card at the foot of the sidebar says which version runs and what became of updates.
  // Started from out/main here, Electron reports its own version: the installed app reports Claudio's.
  const card = page.getByRole('region', { name: 'Versão e atualizações' })
  const title = card.locator('.version-card-title')
  const pill = card.locator('.version-card-pill')
  await expect(title).toHaveText(/^Claudio\s*\d+\.\d+\.\d+$/)
  await expect(pill).toHaveText('Modo dev')
  await expect(pill).toHaveAttribute('title', /só no app instalado/)
  await expect(card).toHaveAttribute('data-tone', 'muted')
  await expect(card.getByRole('button', { name: 'Verificar atualizações' })).toHaveCount(0)
  expect(await card.evaluate((element) => [...element.querySelectorAll('.version-card-pill')].every((part) => part.scrollWidth <= part.clientWidth))).toBe(true)
  if (process.env.E2E_SHOTS) {
    await shot(page, 'versao-dev')
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.waitForTimeout(400)
    await shot(page, 'versao-dev-escuro')
    await page.emulateMedia({ colorScheme: 'light' })
  }
  await page.getByRole('button', { name: 'Ajustes', exact: true }).click()
  // Updates live in the General tab.
  await page.getByRole('button', { name: 'Geral', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Atualizações', exact: true })).toBeVisible()
  await expect(page.getByText('Nesta execução de desenvolvimento', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Verificar atualizações', exact: true })).toHaveCount(0)
  const status = await page.evaluate(() => window.uni.updates.check())
  expect(status.state).toBe('unavailable')
  await page.getByRole('button', { name: 'Voltar à conversa', exact: false }).click()
  const sendStatus = (status: Record<string, unknown>) => app.evaluate(({ BrowserWindow }, update) => {
    BrowserWindow.getAllWindows()[0].webContents.send('uni:event', { type: 'update', status: update })
  }, status)
  // The card takes the state's color from the theme: green for current, orange for a new version.
  const painted = (variable: string) => card.evaluate((element, name) =>
    getComputedStyle(element).getPropertyValue('--tone').trim() === getComputedStyle(document.documentElement).getPropertyValue(name).trim(), variable)
  // One line in every state, whatever it offers.
  const height = () => card.evaluate((element) => element.getBoundingClientRect().height)
  const oneLine = await height()
  expect(oneLine).toBeLessThanOrEqual(40)
  const both = async (name: string) => {
    expect(await height()).toBe(oneLine)
    // Nothing in the card may be cut short.
    expect(await card.evaluate((element) => [...element.querySelectorAll('.version-card-title, .version-card-version, .version-card-pill')].every((part) => part.scrollWidth <= part.clientWidth))).toBe(true)
    if (!process.env.E2E_SHOTS) return
    await page.mouse.move(700, 400)
    // Colors ease into a new theme: the capture waits for them to settle.
    await page.waitForTimeout(400)
    await shot(page, name)
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.waitForTimeout(400)
    await shot(page, `${name}-escuro`)
    await page.emulateMedia({ colorScheme: 'light' })
  }
  // "Em dia" only once the published version was really read.
  await sendStatus({ state: 'idle', currentVersion: '0.1.0' })
  await expect(card.getByRole('button', { name: 'Verificar atualizações', exact: true })).toHaveText('Verificar')
  await both('versao-nao-verificada')
  await sendStatus({ state: 'idle', currentVersion: '0.1.0', checkedAt: Date.now() })
  await expect(title).toHaveText('Claudio0.1.0')
  await expect(pill).toHaveText('Em dia')
  await expect(card).toHaveAttribute('data-tone', 'ok')
  await expect(card.getByRole('button', { name: 'Em dia. Verificar atualizações de novo' })).toHaveAttribute('title', /^Verificado agora mesmo, às \d\d:\d\d\./)
  expect(await painted('--ok')).toBe(true)
  await both('versao-em-dia')
  await sendStatus({ state: 'checking', currentVersion: '0.1.0', checkedAt: Date.now() })
  await expect(pill).toHaveText('Verificando')
  await both('versao-verificando')
  await sendStatus({ state: 'available', currentVersion: '0.1.0', version: '0.2.0' })
  await expect(title).toHaveText('0.1.0 → 0.2.0')
  await expect(card.getByRole('button', { name: 'Baixar atualização', exact: true })).toHaveText('Baixar')
  await expect(card).toHaveAttribute('data-tone', 'new')
  expect(await painted('--update')).toBe(true)
  await both('versao-nova')
  // The version opens the updates, already on the General tab.
  await card.locator('.version-card-main').click()
  await expect(page.getByRole('heading', { name: 'Atualizações', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Voltar à conversa', exact: false }).click()
  await sendStatus({ state: 'downloading', currentVersion: '0.1.0', version: '0.2.0', percent: 42 })
  await expect(pill).toHaveText('42%')
  await expect(card.getByRole('progressbar', { name: 'Download da atualização' })).toHaveAttribute('aria-valuenow', '42')
  await both('versao-baixando')
  await sendStatus({ state: 'downloaded', currentVersion: '0.1.0', version: '0.2.0' })
  await expect(card.getByRole('button', { name: 'Reiniciar e atualizar', exact: true })).toHaveText('Reiniciar')
  await both('versao-baixada')
  await sendStatus({ state: 'error', currentVersion: '0.1.0', message: 'Não foi possível atualizar.' })
  await expect(card.getByRole('button', { name: 'Tentar de novo: verificar atualizações' })).toBeVisible()
  await both('versao-erro')
  await sendStatus({ state: 'downloaded', currentVersion: '0.1.0', version: '0.2.0' })
  await card.getByRole('button', { name: 'Reiniciar e atualizar', exact: true }).click()
  // Synthetic UI events cannot bypass the main process download requirement.
  await expect(card.getByRole('alert')).toContainText('Baixe a atualização antes de instalar.')
  // The narrowest sidebar keeps the card inside it.
  await page.setViewportSize({ width: 760, height: 520 })
  await expect(card).toBeInViewport()
  expect(await page.locator('.sidebar').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  expect(problems).toEqual([])
  await app.close()
})

test('prices typed by hand fill in models the catalog does not know, and can be removed', async () => {
  await seedProviders()
  const { app, page, problems } = await launch()
  await page.getByRole('button', { name: 'Ajustes', exact: true }).click()
  await page.getByRole('button', { name: 'Custos', exact: true }).click()

  // Only the model without a catalog price is offered, and it starts without a price.
  await expect(page.getByRole('heading', { name: 'Preços dos modelos' })).toBeVisible()
  await expect(page.locator('.price-row')).toHaveCount(1)
  await expect(page.locator('.price-row')).toContainText('chat-sem-preco')

  // A price that isn't a number is explained instead of saved.
  await page.locator('.price-row').getByLabel(/^Entrada de/).fill('abc')
  await page.locator('.price-row').getByLabel(/^Saída de/).fill('2')
  await page.getByRole('button', { name: /^Salvar preço de/ }).click()
  await expect(page.locator('.price-problem')).toBeVisible()
  expect((await page.evaluate(() => window.uni.prefs.get())).priceOverrides ?? {}).toEqual({})

  await page.locator('.price-row').getByLabel(/^Entrada de/).fill('0.5')
  await page.locator('.price-row').getByLabel(/^Saída de/).fill('2')
  await page.getByRole('button', { name: /^Salvar preço de/ }).click()
  await expect(page.getByRole('button', { name: /^Remover preço de/ })).toBeVisible()

  // The price reaches the model list, so cost stops being partial and automatic choice can use it.
  const priced = async () =>
    (await page.evaluate(() => window.uni.models.list())).models.find((model: { id: string }) => model.id === 'chat-sem-preco')?.pricing
  await expect.poll(priced).toMatchObject({ input: 0.5, output: 2 })

  // And it survives a restart.
  await app.close()
  const again = await launch()
  await expect.poll(async () => (await again.page.evaluate(() => window.uni.models.list())).models.find((model: { id: string }) => model.id === 'chat-sem-preco')?.pricing).toMatchObject({ input: 0.5, output: 2 })

  await again.page.getByRole('button', { name: 'Ajustes', exact: true }).click()
  await again.page.getByRole('button', { name: 'Custos', exact: true }).click()
  await again.page.getByRole('button', { name: /^Remover preço de/ }).click()
  await expect.poll(async () => (await again.page.evaluate(() => window.uni.models.list())).models.find((model: { id: string }) => model.id === 'chat-sem-preco')?.pricing).toBeUndefined()
  expect([...problems, ...again.problems]).toEqual([])
  await again.app.close()
})

test('spending tab totals saved conversations by period and by project', async () => {
  await seedProviders()
  const { app, page, problems } = await launch()
  await openProject(app, page)
  await pickModel(page, 'Claude Simulado')
  await send(page, 'primeira pergunta')
  await idle(page)
  await send(page, 'segunda pergunta')
  await idle(page)

  await page.getByRole('button', { name: 'Ajustes', exact: true }).click()
  // Spending sits at the top of the Costs tab.
  await page.getByRole('button', { name: 'Custos', exact: true }).click()
  const days = page.getByRole('table', { name: 'Gastos por período' })
  await expect(days.getByRole('row', { name: /Hoje/ })).toContainText('2 resp.')
  await expect(days.getByRole('row', { name: /Hoje/ })).toContainText('US$')
  await expect(days.getByRole('row', { name: /Total/ })).toContainText('2 resp.')

  // The same answers fall in this week and this month, and in the project folder.
  await page.getByRole('button', { name: 'Semana', exact: true }).click()
  await expect(page.getByRole('table', { name: 'Gastos por período' }).getByRole('row', { name: /Total/ })).toContainText('2 resp.')
  await page.getByRole('button', { name: 'Mês', exact: true }).click()
  await expect(page.getByRole('table', { name: 'Gastos por período' }).getByRole('row', { name: /Total/ })).toContainText('2 resp.')
  const projects = page.getByRole('table', { name: 'Gastos por projeto' })
  await expect(projects.getByRole('row')).toHaveCount(1)
  await expect(projects).toContainText(path.basename(workspace))
  await expect(projects).toContainText('1 conversa')
  // Each request of the person is a task with the cost of all its responses.
  const tasks = page.getByRole('table', { name: 'Tarefas mais caras' })
  await expect(tasks.getByRole('row')).toHaveCount(2)
  await expect(tasks.getByRole('row', { name: /primeira pergunta/ })).toContainText('1 resp.')
  await expect(page.getByText('2 tarefas;')).toBeVisible()

  // The monthly plan is compared with this month's API cost, and is kept after a restart.
  await expect(page.getByLabel('Comparação com o plano')).toHaveCount(0)
  await page.getByLabel('Plano, em US$ por mês').fill('abc')
  await expect(page.getByRole('button', { name: 'Salvar plano' })).toBeDisabled()
  await page.getByLabel('Plano, em US$ por mês').fill('100')
  await page.getByRole('button', { name: 'Salvar plano' }).click()
  const comparison = page.getByLabel('Comparação com o plano')
  await expect(comparison).toContainText('Uso deste mês pela API')
  await expect(comparison).toContainText('Seu plano')
  await expect(comparison).toContainText('US$')
  expect((await page.evaluate(() => window.uni.prefs.get())).planUsd).toBe(100)
  expect(problems).toEqual([])
  await app.close()
})

test('sidebar shows which other conversations wait for you, finished or failed', async () => {
  await seedProviders()
  const { app, page, problems } = await launch()
  await openProject(app, page)
  await pickModel(page, 'Claude Simulado')
  const sidebar = page.getByRole('navigation', { name: 'Conversas por projeto' })
  const newConversation = sidebar.getByRole('button', { name: `Nova conversa em ${path.basename(workspace)}` })

  // An approval waits in a conversation the person left: the sidebar says so.
  await send(page, 'ferramenta: run_command {"command":"echo pendente"}')
  await expect(page.getByText('Executar este comando?')).toBeVisible({ timeout: 15_000 })
  await newConversation.focus()
  await page.keyboard.press('Enter')
  await expect(sidebar.locator('.thread-item')).toHaveCount(2)
  await expect(sidebar.getByRole('img', { name: 'Esperando você' })).toHaveCount(1)

  // Opening it shows the approval, and answering clears the marker.
  await sidebar.getByRole('img', { name: 'Esperando você' }).locator('xpath=ancestor::button').click()
  await page.getByRole('button', { name: 'Permitir', exact: true }).click()
  await idle(page)
  await expect(sidebar.getByRole('img')).toHaveCount(0)

  // A run that ends in a conversation that is not open leaves a marker until it is opened.
  await send(page, 'lento')
  await newConversation.focus()
  await page.keyboard.press('Enter')
  await expect(sidebar.getByRole('img', { name: 'Trabalhando' })).toHaveCount(1)
  await expect(sidebar.getByRole('img', { name: 'Terminou' })).toHaveCount(1, { timeout: 30_000 })
  await sidebar.getByRole('img', { name: 'Terminou' }).locator('xpath=ancestor::button').click()
  await expect(sidebar.getByRole('img')).toHaveCount(0)

  await send(page, 'falhe')
  await newConversation.focus()
  await page.keyboard.press('Enter')
  await expect(sidebar.getByRole('img', { name: 'Parou com erro' })).toHaveCount(1, { timeout: 30_000 })
  expect(problems.filter((problem) => !/500|falha simulada/i.test(problem))).toEqual([])
  await app.close()
})

test('system notifications can be turned off in Settings', async () => {
  const { app, page, problems } = await launch()
  await page.getByRole('button', { name: 'Ajustes', exact: true }).click()
  await page.getByRole('button', { name: 'Geral', exact: true }).click()
  const toggle = page.getByLabel(/Avisar quando eu precisar voltar/)
  await expect(toggle).toBeChecked()
  await toggle.click()
  await expect.poll(async () => (await page.evaluate(() => window.uni.prefs.get())).notifications).toBe(false)
  expect(problems).toEqual([])
  await app.close()
})

test('PowerShell scripts: run buttons in the tree and filter open dedicated interactive terminals', async () => {
  test.skip(process.platform !== 'win32', 'Requires Windows PowerShell.')
  await mkdir(path.join(workspace, 'scripts'))
  await writeFile(path.join(workspace, 'run sample.ps1'), "Set-Content -LiteralPath (Join-Path $PSScriptRoot 'ran.txt') -Value 'first-run'\nWrite-Output 'CLAUDIO_SCRIPT_FIRST'\n")
  await mkdir(path.join(workspace, 'empty-explorer-folder'))
  const nested = "scripts/run ' quoted.PS1"
  await writeFile(path.join(workspace, nested), "Set-Content -LiteralPath (Join-Path $PSScriptRoot 'nested-ran.txt') -Value 'second-run'\nWrite-Output 'CLAUDIO_SCRIPT_SECOND'\n")
  await writeFile(path.join(workspace, 'README.md'), 'not executable')
  const { app, page, problems } = await launch()
  await openProject(app, page)
  await page.getByRole('tab', { name: 'Arquivos', exact: true }).click()
  const emptyFolder = page.locator('.tree-row').filter({ hasText: 'empty-explorer-folder' })
  await expect(emptyFolder).toBeVisible()
  await emptyFolder.click()
  await expect(emptyFolder).toHaveAttribute('aria-expanded', 'true')
  const runFirst = page.getByRole('button', { name: 'Executar run sample.ps1 no terminal', exact: true })
  await expect(runFirst).toBeVisible()
  await expect(page.getByRole('button', { name: 'Executar README.md no terminal', exact: true })).toHaveCount(0)
  const row = runFirst.locator('..')
  const runBounds = await runFirst.boundingBox()
  const rowBounds = await row.boundingBox()
  expect(Math.abs(runBounds!.x + runBounds!.width - rowBounds!.x - rowBounds!.width)).toBeLessThanOrEqual(1)
  // Opening the file is independent from executing it.
  await row.locator('.tree-row').click()
  await expect(page.getByRole('dialog', { name: 'run sample.ps1', exact: true })).toBeVisible()
  expect(await page.evaluate(() => window.uni.terminal.list())).toEqual([])
  await page.getByRole('dialog').getByRole('button', { name: 'Fechar', exact: true }).click()
  await runFirst.click()
  const panel = page.getByRole('complementary', { name: 'Terminais do projeto' })
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('tab')).toHaveCount(1)
  await expect(panel.getByRole('tab').first()).toContainText('run sample.ps1')
  await expect.poll(() => readFile(path.join(workspace, 'ran.txt'), 'utf8').catch(() => '')).toContain('first-run')
  await expect(panel.locator('.terminal-view:not([hidden]) .xterm-rows')).toContainText('CLAUDIO_SCRIPT_FIRST')
  const input = panel.locator('.terminal-view:not([hidden]) textarea')
  await expect(input).toBeFocused()
  await input.fill('echo STILL_INTERACTIVE')
  await input.press('Enter')
  await expect(panel.locator('.terminal-view:not([hidden]) .xterm-rows')).toContainText('STILL_INTERACTIVE')

  await expect(page.getByRole('complementary', { name: /^Projeto / })).toBeVisible()
  await page.getByRole('tab', { name: 'Arquivos', exact: true }).click()
  await page.getByRole('button', { name: 'scripts', exact: true }).click()
  await expect(page.getByRole('button', { name: `Executar ${nested} no terminal`, exact: true })).toBeVisible()
  await page.getByLabel('Filtrar arquivos', { exact: true }).fill('quoted')
  await page.getByRole('button', { name: `Executar ${nested} no terminal`, exact: true }).click()
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('tab')).toHaveCount(2)
  await expect(panel.getByRole('tab').last()).toHaveAttribute('aria-selected', 'true')
  await expect.poll(() => readFile(path.join(workspace, 'scripts', 'nested-ran.txt'), 'utf8').catch(() => '')).toContain('second-run')
  await expect(panel.locator('.terminal-view:not([hidden]) .xterm-rows')).toContainText('CLAUDIO_SCRIPT_SECOND')
  expect(problems).toEqual([])
  await app.close()
})

test('terminal and project panels stay side by side and toggle independently', async () => {
  const { app, page, problems } = await launch()
  await openProject(app, page)
  const project = page.getByRole('complementary', { name: /^Projeto / })
  const terminal = page.getByRole('complementary', { name: 'Terminais do projeto' })
  await page.getByRole('tab', { name: 'Arquivos', exact: true }).click()
  // Chosen before the repositories are known, Files stays chosen once the Git tab shows up.
  await expect(project.getByRole('tab', { name: /^Git/ })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Arquivos', exact: true })).toHaveAttribute('aria-selected', 'true')
  await page.getByLabel('Filtrar arquivos', { exact: true }).fill('keep-filter')
  await page.getByRole('button', { name: 'Abrir painel de terminais', exact: true }).click()
  await expect(terminal.getByRole('tab')).toHaveCount(1)
  await expect(project).toBeVisible()
  await expect(page.getByLabel('Filtrar arquivos', { exact: true })).toHaveValue('keep-filter')

  for (const width of [1720, 1240, 1020, 760]) {
    await page.setViewportSize({ width, height: 820 })
    if (width === 1020) await expect(page.getByRole('button', { name: 'Abrir painel do projeto', exact: true })).toBeVisible()
    // Below the automatic-panel breakpoint the project must be explicitly requested.
    if (await page.getByRole('button', { name: 'Abrir painel do projeto', exact: true }).isVisible()) {
      await terminal.getByRole('button', { name: 'Mostrar Arquivos e Git', exact: true }).click()
    }
    await expect(project).toBeVisible()
    await expect(terminal).toBeVisible()
    const projectBounds = await project.boundingBox()
    const terminalBounds = await terminal.boundingBox()
    expect(terminalBounds!.x).toBeGreaterThanOrEqual(0)
    expect(terminalBounds!.width).toBeGreaterThanOrEqual(240)
    expect(projectBounds!.x).toBeGreaterThanOrEqual(0)
    expect(projectBounds!.x + projectBounds!.width).toBeLessThanOrEqual(terminalBounds!.x + 1)
    expect(terminalBounds!.x + terminalBounds!.width).toBeLessThanOrEqual(width + 1)
    if (width > 980) {
      const mainBounds = await page.locator('.main').boundingBox()
      expect(mainBounds!.width).toBeGreaterThanOrEqual(280)
      expect(mainBounds!.x + mainBounds!.width).toBeLessThanOrEqual(projectBounds!.x + 1)
    }
  }
  await project.getByRole('button', { name: 'Fechar painel', exact: true }).click()
  await expect(project).toHaveCount(0)
  await expect(terminal).toBeVisible()
  await terminal.getByRole('button', { name: 'Mostrar Arquivos e Git', exact: true }).click()
  await expect(project).toBeVisible()
  await expect(terminal).toBeVisible()
  await terminal.getByRole('button', { name: 'Ocultar terminais', exact: true }).click()
  await expect(terminal).toBeHidden()
  await expect(project).toBeVisible()
  expect(await page.evaluate(async () => (await window.uni.terminal.list()).length)).toBe(1)
  expect(problems).toEqual([])
  await app.close()
})

test('side columns: dragging an edge resizes, compacts or closes them, and the widths survive a restart', async () => {
  const { app, page, problems } = await launch()
  await openProject(app, page)
  const sidebar = page.getByRole('complementary', { name: 'Navegação principal' })
  const project = page.getByRole('complementary', { name: /^Projeto / })
  const widthOf = async (target: { boundingBox(): Promise<{ width: number } | null> }): Promise<number> => Math.round((await target.boundingBox())?.width ?? -1)
  const drag = async (target: Page, name: string, distance: number): Promise<void> => {
    const box = (await target.getByRole('separator', { name }).boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await target.mouse.move(x, y)
    await target.mouse.down()
    await target.mouse.move(x + distance, y, { steps: 8 })
    await target.mouse.up()
  }
  const saved = (target: Page) => target.evaluate(async () => {
    const prefs = await window.uni.prefs.get()
    return { widths: prefs.columnWidths, compact: prefs.sidebarCompact }
  })

  // At 1240px the layout gives the sidebar 280px and the project panel 360px.
  await expect(project).toBeVisible()
  await expect.poll(() => widthOf(sidebar)).toBe(280)
  await expect.poll(() => widthOf(project)).toBe(360)
  await drag(page, 'Largura da barra lateral', 60)
  await expect.poll(() => widthOf(sidebar)).toBe(340)
  await drag(page, 'Largura do painel do projeto', -80)
  await expect.poll(() => widthOf(project)).toBe(440)
  // Growing stops where the conversation would get narrower than 400px.
  await drag(page, 'Largura do painel do projeto', -300)
  await expect.poll(() => widthOf(page.locator('.main'))).toBe(400)
  expect(await widthOf(project)).toBe(500)
  await shot(page, 'colunas-alargadas')

  const sidebarEdge = page.getByRole('separator', { name: 'Largura da barra lateral' })
  await sidebarEdge.focus()
  await sidebarEdge.press('ArrowLeft')
  await expect.poll(() => widthOf(sidebar)).toBe(324)
  await expect(sidebarEdge).toHaveAttribute('aria-valuenow', '324')
  await expect.poll(() => saved(page)).toEqual({ widths: { sidebar: 324, panel: 500 }, compact: undefined })

  // A smaller window narrows the widened columns for the conversation, without changing what was saved.
  await page.setViewportSize({ width: 1120, height: 820 })
  await expect.poll(() => widthOf(page.locator('.main'))).toBeGreaterThanOrEqual(400)
  expect(await widthOf(sidebar)).toBeLessThan(324)
  expect(await widthOf(project)).toBeLessThan(500)
  expect((await saved(page)).widths).toEqual({ sidebar: 324, panel: 500 })
  await page.setViewportSize({ width: 1240, height: 820 })
  await expect.poll(() => widthOf(sidebar)).toBe(324)
  await expect.poll(() => widthOf(project)).toBe(500)

  // Pulled nearly shut, the sidebar compacts to a strip of buttons and opens again at the width it had.
  await drag(page, 'Largura da barra lateral', -290)
  await expect.poll(() => widthOf(sidebar)).toBe(52)
  await expect(sidebar.getByRole('button', { name: 'Expandir barra lateral' })).toBeVisible()
  await expect(sidebar.getByRole('button', { name: 'Abrir outro projeto' })).toBeVisible()
  await expect(sidebar.getByRole('navigation', { name: 'Conversas por projeto' })).toBeHidden()
  await expect.poll(() => saved(page)).toEqual({ widths: { sidebar: 324, panel: 500 }, compact: true })
  await shot(page, 'colunas-barra-compacta')
  await sidebar.getByRole('button', { name: 'Expandir barra lateral' }).click()
  await expect.poll(() => widthOf(sidebar)).toBe(324)
  await expect(sidebar.getByRole('navigation', { name: 'Conversas por projeto' })).toBeVisible()
  await sidebarEdge.focus()
  await sidebarEdge.press('Enter')
  await expect.poll(() => widthOf(sidebar)).toBe(52)

  // A panel pulled nearly shut closes, and opens again at its saved width.
  await drag(page, 'Largura do painel do projeto', 420)
  await expect(project).toHaveCount(0)
  await page.getByRole('button', { name: 'Abrir painel do projeto' }).click()
  await expect.poll(() => widthOf(project)).toBe(500)
  // A double click goes back to the layout's own width.
  await page.getByRole('separator', { name: 'Largura do painel do projeto' }).dblclick()
  await expect.poll(() => widthOf(project)).toBe(360)
  await expect.poll(() => saved(page)).toEqual({ widths: { sidebar: 324 }, compact: true })
  expect(problems).toEqual([])
  await app.close()

  const restarted = await launch()
  const restoredSidebar = restarted.page.getByRole('complementary', { name: 'Navegação principal' })
  await expect(restoredSidebar.getByRole('button', { name: 'Expandir barra lateral' })).toBeVisible()
  await expect.poll(() => widthOf(restoredSidebar)).toBe(52)
  // Dragged back out from the strip, it opens and follows the pointer.
  await drag(restarted.page, 'Largura da barra lateral', 200)
  await expect.poll(() => widthOf(restoredSidebar)).toBe(252)
  await expect(restoredSidebar.getByRole('button', { name: 'Expandir barra lateral' })).toHaveCount(0)
  await expect.poll(() => saved(restarted.page)).toEqual({ widths: { sidebar: 252 }, compact: false })
  expect(restarted.problems).toEqual([])
  await restarted.app.close()
})

test('interactive terminals: multiple shells, live output, hide, resize, and exit', async () => {
  const { app, page, problems } = await launch()
  await expect(page.getByRole('button', { name: 'Abrir painel de terminais' })).toHaveCount(0)
  const denied = await page.evaluate(async () => {
    const thread = (await window.uni.threads.list())[0]
    try { await window.uni.terminal.create(thread.id); return '' } catch (error) { return String(error) }
  })
  expect(denied).toContain('projeto')
  await openProject(app, page)
  await page.getByRole('button', { name: 'Abrir painel de terminais' }).click()
  const panel = page.getByRole('complementary', { name: 'Terminais do projeto' })
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('tab')).toHaveCount(1)
  const input = panel.locator('.terminal-view:not([hidden]) textarea')
  await expect(input).toBeFocused()
  const first = await page.evaluate(async () => (await window.uni.terminal.list())[0])
  // Commands go through the actual terminal input, not a simulated subprocess.
  await input.fill('echo CLAUDIO_TERMINAL_OK')
  await input.press('Enter')
  await expect.poll(() => page.evaluate(async (id) => (await window.uni.terminal.read(id)).data, first.id)).toContain('CLAUDIO_TERMINAL_OK')
  await expect(panel.locator('.terminal-view:not([hidden]) .xterm-rows')).toContainText('CLAUDIO_TERMINAL_OK')
  const output = await page.evaluate(async (id) => (await window.uni.terminal.read(id)).data, first.id)
  // The shell uses the resolved cwd; Windows TEMP can contain an 8.3 alias such as RUNNER~1.
  expect(output.toLowerCase()).toContain((await realpath(workspace)).toLowerCase())
  await page.getByRole('button', { name: 'Novo terminal', exact: true }).click()
  await expect(panel.getByRole('tab')).toHaveCount(2)
  await expect(panel.getByRole('tab').nth(1)).toHaveAttribute('aria-selected', 'true')
  await input.fill("node -e \"require('fs').writeFileSync('terminal-child.pid',String(process.pid));setInterval(()=>{},1000)\"")
  await input.press('Enter')
  const pidFile = path.join(workspace, 'terminal-child.pid')
  await expect.poll(() => readFile(pidFile, 'utf8').catch(() => '')).toMatch(/^\d+$/)
  const childPid = Number(await readFile(pidFile, 'utf8'))
  await page.getByRole('button', { name: 'Ocultar terminais', exact: true }).click()
  await expect(panel).toBeHidden()
  expect(await page.evaluate(async () => (await window.uni.terminal.list()).length)).toBe(2)
  await page.getByRole('button', { name: 'Abrir painel de terminais' }).click()
  await expect(panel.getByRole('tab')).toHaveCount(2)
  await panel.getByRole('tab').first().click()
  await expect(input).toBeFocused()
  await page.setViewportSize({ width: 760, height: 600 })
  await expect(panel).toBeVisible()
  const bounds = await panel.boundingBox()
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(761)
  await input.fill('exit')
  await input.press('Enter')
  await expect(panel.getByRole('tab').first()).toContainText('encerrado (0)', { timeout: 15_000 })
  await panel.getByRole('button', { name: `Encerrar ${first.title}`, exact: true }).click()
  await expect(panel.getByRole('tab')).toHaveCount(1)
  const remaining = await page.evaluate(async () => (await window.uni.terminal.list())[0])
  await panel.getByRole('button', { name: `Encerrar ${remaining.title}`, exact: true }).click()
  await expect(panel.getByRole('tab')).toHaveCount(0)
  await expect.poll(() => app.evaluate(({}, pid) => {
    try { process.kill(pid, 0); return true } catch { return false }
  }, childPid)).toBe(false)
  expect(await page.evaluate(async () => (await window.uni.terminal.list()).length)).toBe(0)
  expect(problems).toEqual([])
  await app.close()
})

test('interactive terminals: sessions follow conversations and close when their project changes', async () => {
  await seedProviders()
  const { app, page, problems } = await launch()
  await openProject(app, page)
  await page.getByRole('button', { name: 'Abrir painel de terminais' }).click()
  const panel = page.getByRole('complementary', { name: 'Terminais do projeto' })
  await expect(panel.getByRole('tab')).toHaveCount(1)
  const first = await page.evaluate(async () => (await window.uni.terminal.list())[0])
  // An empty conversation can change project; its old shell must not stay attached to the new folder.
  const another = path.join(dataDir, 'terminal-project')
  await mkdir(another)
  await answerFolderDialog(app, another)
  await page.getByRole('button', { name: 'Abrir outro projeto' }).click()
  await expect.poll(() => page.evaluate(async () => (await window.uni.terminal.list()).length)).toBe(0)
  await page.getByRole('button', { name: 'Escolher a pasta do projeto' }).click()
  await page.getByRole('button', { name: 'Abrir terminal', exact: true }).click()
  await expect(panel.getByRole('tab')).toHaveCount(1)
  const second = await page.evaluate(async () => (await window.uni.terminal.list())[0])
  expect(second.workspace).toBe(another)
  expect(second.id).not.toBe(first.id)
  await page.getByLabel('Mensagem', { exact: true }).click()
  await pickModel(page, 'Claude Simulado')
  await send(page, 'Olá')
  await idle(page)
  const oldThread = second.threadId
  await page.locator('.new-thread').click()
  await expect.poll(() => page.evaluate(async () => (await window.uni.terminal.list()).length)).toBe(2)
  const currentThread = await page.evaluate(async () => {
    const sessions = await window.uni.terminal.list()
    return sessions[sessions.length - 1].threadId
  })
  expect(currentThread).not.toBe(oldThread)
  // Returning to the first conversation restores its own tab instead of creating another shell.
  const summaries = await page.evaluate(() => window.uni.threads.list())
  const old = summaries.find((entry) => entry.id === oldThread)!
  await page.getByRole('button', { name: old.title, exact: true }).click()
  await expect(panel.getByRole('tab')).toHaveCount(1)
  expect(await page.evaluate(async () => (await window.uni.terminal.list()).length)).toBe(2)
  // Removing a conversation also terminates its shells.
  await page.evaluate((id) => window.uni.threads.remove(id), currentThread)
  await expect.poll(() => page.evaluate(async () => (await window.uni.terminal.list()).length)).toBe(1)
  expect(problems).toEqual([])
  await app.close()
})

test('a command block in an answer runs in a new terminal on click', async () => {
  await seedProviders()
  const { app, page, problems } = await launch()
  await openProject(app, page)
  await pickModel(page, 'chat-mock')
  await send(page, 'bloco-comando')
  await idle(page)
  // Nothing runs until the person clicks.
  const run = page.getByRole('button', { name: 'Executar no terminal', exact: true })
  await expect(run).toHaveCount(1)
  await expect(readFile(path.join(workspace, 'rodou-1.txt'), 'utf8')).rejects.toThrow()
  await page.locator('.code-block').hover()
  await run.click()
  await expect(page.getByRole('complementary', { name: 'Terminais do projeto' })).toBeVisible()
  // Every line of the block runs, in the project folder, with bash's && and || (translated on Windows).
  for (const file of ['rodou-1.txt', 'rodou-2.txt', 'rodou-3.txt']) {
    await expect.poll(() => readFile(path.join(workspace, file), 'utf8').catch(() => ''), { timeout: 20_000 }).toBe('ok')
  }
  await expect(readFile(path.join(workspace, 'nao-rodou.txt'), 'utf8')).rejects.toThrow()
  expect(problems).toEqual([])
  await app.close()
})

test('the run clock stops while a question waits for the person', async () => {
  await seedProviders()
  const { app, page, problems } = await launch()
  await openProject(app, page)
  await pickModel(page, 'chat-mock')
  await send(page, 'ferramenta: ask_user {"questions":[{"question":"Qual caminho?","options":[{"label":"A"},{"label":"B"}]}]}')
  await expect(page.getByRole('group', { name: 'Perguntas do modelo' })).toBeVisible({ timeout: 15_000 })
  const status = page.locator('.run-status')
  await expect(status).toContainText('Aguardando você')
  const before = await status.locator('.run-figure').first().textContent()
  await page.waitForTimeout(2500)
  await expect(status.locator('.run-figure').first()).toHaveText(before!)
  await page.getByRole('button', { name: 'A', exact: true }).click()
  await idle(page)
  expect(problems).toEqual([])
  await app.close()
})

test('a reply that closes asking yes or no gets Sim and Não, answered in one click', async () => {
  await seedProviders()
  const { app, page, problems } = await launch()
  await openProject(app, page)
  await pickModel(page, 'chat-mock')
  await send(page, 'pergunta-sim-nao')
  await idle(page)
  const answers = page.locator('.turn.assistant').last().getByRole('group', { name: 'Responder à pergunta' })
  await expect(answers.getByRole('button')).toHaveText(['Sim', 'Não'])
  // The buttons take no focus: an Enter meant for the message box answers nothing.
  await expect(page.getByLabel('Mensagem', { exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(answers).toBeVisible()
  await expect(page.locator('.turn.user')).toHaveCount(1)
  await shot(page, 'sim-nao')
  await answers.getByRole('button', { name: 'Sim', exact: true }).click()
  await expect(page.locator('.user-text').last()).toHaveText('Sim')
  await idle(page)
  expect(llm.last('openai-chat')!.body.messages.at(-1)).toMatchObject({ role: 'user', content: 'Sim' })
  // The next reply asks nothing, so nothing is offered.
  await expect(page.locator('.turn.assistant').last()).toContainText('caracteres de contexto.')
  await expect(page.getByRole('group', { name: 'Responder à pergunta' })).toHaveCount(0)
  expect(problems).toEqual([])
  await app.close()
})

test('a project can start from a cloned repository', async () => {
  const source = path.join(workspace, '..', `origem-${Date.now()}`)
  const parent = path.join(workspace, '..', `destino-${Date.now()}`)
  await mkdir(source, { recursive: true })
  await mkdir(parent, { recursive: true })
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Teste', '-c', 'user.email=t@t', ...args], { cwd: source })
  git('init', '-q')
  await writeFile(path.join(source, 'LEIAME.md'), 'clonado\n')
  git('add', '.')
  git('commit', '-qm', 'inicial')
  const { app, page, problems } = await launch()
  await page.getByRole('button', { name: 'Clonar um repositório' }).click()
  const address = page.getByLabel('Endereço do repositório')
  await address.fill('ext::sh -c touch x')
  await answerFolderDialog(app, parent)
  await page.getByRole('button', { name: 'Clonar', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('HTTPS ou SSH')
  await address.fill(pathToFileURL(source).href)
  await page.getByRole('button', { name: 'Clonar', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Claudio, o queridinho dos devs.' })).toBeVisible({ timeout: 30_000 })
  expect(await readFile(path.join(parent, path.basename(source), 'LEIAME.md'), 'utf8')).toMatch(/^clonado\r?\n$/)
  expect(problems).toEqual([])
  await app.close()
})
