import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { EMPTY_PREVIEW, type PreviewLog, type PreviewState } from '../src/shared/app-preview'
import type { ModelInfo, ModelRef, PermissionMode, Thread, ToolResultPart } from '../src/shared/types'
import { Runner } from '../src/main/agent/runner'
import { ProcessService } from '../src/main/processes'
import { createAdapter } from '../src/main/providers/catalog'
import { appTools, type PreviewControl } from '../src/main/tools/app-tools'
import type { Tool } from '../src/main/tools/types'
import { startMockLlm, type MockLlm } from './fixtures/mock-llm'

/** Stands in for the Electron view: records what the tools asked for. */
function fakePreview(): PreviewControl & { calls: string[]; state_: PreviewState; logs_: PreviewLog[]; failure?: string } {
  const fake = {
    calls: [] as string[],
    state_: { ...EMPTY_PREVIEW },
    logs_: [] as PreviewLog[],
    failure: undefined as string | undefined,
    show: (workspace: string) => { fake.calls.push(`show ${path.basename(workspace)}`) },
    navigate: async (_workspace: string, url: string) => {
      fake.calls.push(`navigate ${url}`)
      if (fake.failure) return { ...fake.state_, failure: fake.failure }
      fake.state_ = { ...fake.state_, url, title: 'Loja' }
      return fake.state_
    },
    reload: async () => {
      fake.calls.push('reload')
      return fake.state_
    },
    state: () => fake.state_,
    logs: (_workspace: string, all?: boolean) => (all ? fake.logs_ : fake.logs_.filter((entry) => entry.at > 1)),
    setWidth: (_workspace: string, width: number | null) => {
      fake.calls.push(`width ${width}`)
      fake.state_ = { ...fake.state_, width, zoom: width && width > 500 ? 0.5 : 1 }
      return fake.state_
    },
    capture: async () => {
      fake.calls.push('capture')
      if (!fake.state_.url) throw new Error('Nenhuma página aberta na prévia. Abra uma com open_preview.')
      return { png: Buffer.from('png'), width: 640, height: 400, url: fake.state_.url }
    }
  }
  return fake
}

let folder: string
let processes: ProcessService
let preview: ReturnType<typeof fakePreview>
let tools: Tool[]
const signal = new AbortController().signal
const tool = (name: string): Tool => tools.find((entry) => entry.name === name)!

beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'claudio-app-'))
  await writeFile(path.join(folder, 'server.js'), "console.log('pronto em http://localhost:4310/'); setInterval(() => {}, 1000)")
  processes = new ProcessService(() => undefined)
  preview = fakePreview()
  tools = appTools(folder, processes, preview)
})
afterEach(async () => {
  // Windows keeps a folder busy until the processes started in it are gone.
  await processes.dispose()
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

describe('riscos das ferramentas do app', () => {
  it('asks before starting or stopping, and before opening an address outside this computer', () => {
    expect(tool('start_process').risk({ command: 'npm run dev' })).toBe('exec')
    expect(tool('stop_process').risk({ id: 'p_1' })).toBe('exec')
    expect(tool('open_preview').risk({ url: 'http://localhost:5173/' })).toBe('read')
    expect(tool('open_preview').risk({ url: 'localhost:5173' })).toBe('read')
    expect(tool('open_preview').risk({})).toBe('read')
    // The address itself could carry data out.
    expect(tool('open_preview').risk({ url: 'https://example.com/?dados=1' })).toBe('external')
    expect(tool('open_preview').risk({ url: 'http://user:senha@localhost:3000' })).toBe('external')
    for (const name of ['read_process', 'read_preview_logs', 'screenshot_preview']) expect(tool(name).risk({}), name).toBe('read')
  })
})

describe('processos pelo agente', () => {
  it('starts a server, reports its address, and does not start it twice', async () => {
    const first = await tool('start_process').run({ command: 'node server.js' }, signal)
    expect(first.isError).toBeFalsy()
    expect(first.content).toMatch(/^Processo p_\w+ rodando: node server\.js\nEndereço: http:\/\/localhost:4310\/\. Abra com open_preview\./)
    expect(processes.list(folder)[0].origin).toBe('agent')
    const again = await tool('start_process').run({ command: 'node server.js' }, signal)
    expect(again.content).toContain('Este comando já estava rodando')
    expect(processes.list(folder)).toHaveLength(1)

    const listed = await tool('read_process').run({}, signal)
    expect(listed.content).toMatch(/p_\w+ · rodando · node server\.js · http:\/\/localhost:4310\/ \(iniciado por você\)/)
    const id = processes.list(folder)[0].id
    expect((await tool('read_process').run({ id }, signal)).content).toContain('pronto em http://localhost:4310/')
    expect((await tool('stop_process').run({ id }, signal)).content).toBe(`Processo ${id} parado: node server.js`)
  }, 20_000)

  it('reports a command that fails at once as an error, with its output', async () => {
    const result = await tool('start_process').run({ command: 'node -e "console.error(\'porta ocupada\'); process.exit(1)"' }, signal)
    expect(result.isError).toBe(true)
    expect(result.content).toContain('terminou com código 1 logo depois de começar')
    expect(result.content).toContain('porta ocupada')
  }, 20_000)

  it('only reaches processes of its own project', async () => {
    const other = await mkdtemp(path.join(tmpdir(), 'claudio-outro-'))
    const foreign = await processes.start(other, 'node -e "setInterval(() => {}, 1000)"', 'user')
    try {
      expect((await tool('read_process').run({ id: foreign.id }, signal)).isError).toBe(true)
      expect((await tool('stop_process').run({ id: foreign.id }, signal)).isError).toBe(true)
      expect(processes.info(foreign.id).status).toBe('running')
      expect((await tool('read_process').run({}, signal)).content).toContain('Nenhum processo neste projeto')
    } finally {
      await processes.stop(foreign.id)
      await rm(other, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    }
  }, 20_000)
})

describe('prévia pelo agente', () => {
  it('opens a page on screen and sums up what went wrong there', async () => {
    preview.logs_ = [
      { at: 2, kind: 'console', level: 'error', text: 'TypeError: x is undefined', source: 'http://localhost:5173/src/App.tsx:12' },
      { at: 3, kind: 'network', level: 'error', text: 'GET http://localhost:5173/api/produtos → 404' },
      { at: 4, kind: 'console', level: 'info', text: 'montado' }
    ]
    const result = await tool('open_preview').run({ url: 'localhost:5173' }, signal)
    expect(preview.calls.slice(0, 2)).toEqual([`show ${path.basename(folder)}`, 'navigate http://localhost:5173/'])
    expect(result.content).toContain('Prévia aberta: Loja — http://localhost:5173/')
    expect(result.content).toContain('2 erros (1 de console, 1 de rede):')
    expect(result.content).toContain('[erro] console: TypeError: x is undefined (http://localhost:5173/src/App.tsx:12)')

    const logs = await tool('read_preview_logs').run({}, signal)
    expect(logs.content).toContain('[erro] rede: GET http://localhost:5173/api/produtos → 404')
    expect(logs.content).not.toContain('montado')
    expect((await tool('read_preview_logs').run({ all: true }, signal)).content).toContain('[info] console: montado')
  })

  it('points to the server when the page does not open', async () => {
    preview.failure = 'ERR_CONNECTION_REFUSED (-102)'
    const result = await tool('open_preview').run({ url: 'http://localhost:5999/' }, signal)
    expect(result.isError).toBe(true)
    expect(result.content).toContain('Nenhum processo está rodando neste projeto: inicie o servidor com start_process.')
    expect((await tool('open_preview').run({ url: 'ftp://localhost' }, signal)).isError).toBe(true)
  })

  it('returns a capture as an image, at the width asked for', async () => {
    expect((await tool('screenshot_preview').run({}, signal).catch((error: Error) => ({ content: error.message, isError: true }))).content).toContain('Nenhuma página aberta')
    await tool('open_preview').run({ url: 'http://localhost:5173/' }, signal)
    const shot = await tool('screenshot_preview').run({ width: 1280 }, signal)
    expect(preview.calls).toContain('width 1280')
    expect(shot.content).toBe('Captura da prévia de http://localhost:5173/ (640×400 px, página com 1280 px de largura desenhada a 50%).')
    expect(shot.images).toEqual([{ name: 'previa.png', mediaType: 'image/png', data: Buffer.from('png') }])
  })
})

describe('modos que só leem', () => {
  let llm: MockLlm
  beforeAll(async () => {
    llm = await startMockLlm()
  })
  afterAll(() => llm.close())

  const run = async (text: string, mode: PermissionMode): Promise<ToolResultPart> => {
    const ref: ModelRef = { provider: 'anthropic', id: 'claude-mock' }
    const runner = new Runner({
      resolveModel: async () => ({ adapter: createAdapter({ id: 'anthropic', official: false, apiKey: 'k', protocol: 'anthropic', baseUrl: `${llm.url}/anthropic`, name: 'Anthropic' }), info: { ...ref, label: 'Claude', providerName: 'Anthropic' } as ModelInfo }),
      toolsFor: () => tools,
      memory: () => '',
      emit: () => undefined,
      save: async () => undefined,
      requestApproval: async () => 'deny'
    })
    const thread: Thread = { id: 't', title: 'x', createdAt: 1, updatedAt: 1, workspace: folder, model: null, system: null, contextFiles: [], allowedTools: [], messages: [] }
    await runner.send(thread, { threadId: thread.id, text, model: ref, permissionMode: mode })
    return thread.messages.find((message) => message.role === 'tool')!.parts[0] as ToolResultPart
  }

  it('may look at the app, but not start anything', async () => {
    preview.state_ = { ...EMPTY_PREVIEW, url: 'http://localhost:5173/' }
    expect((await run('ferramenta: read_preview_logs {}', 'read-only')).denied).toBeUndefined()
    expect((await run('ferramenta: read_process {}', 'plan')).denied).toBeUndefined()
    const blocked = await run('ferramenta: start_process {"command":"node server.js"}', 'read-only')
    expect(blocked.denied).toBe(true)
    expect(processes.list(folder)).toEqual([])
  })
})
