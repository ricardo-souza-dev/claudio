import { isLocalUrl, PREVIEW_WIDTHS, previewAddress, type PreviewLog, type PreviewState } from '../../shared/app-preview'
import { lastLines, type ProcessInfo } from '../../shared/processes'
import type { ProcessService } from '../processes'
import type { Tool, ToolResult } from './types'
import { WINDOWS_SHELL_NOTE } from './builtin'

const DEFAULT_WAIT_SECONDS = 20
const MAX_WAIT_SECONDS = 60
const START_OUTPUT_LINES = 60
const DEFAULT_READ_LINES = 80
const MAX_READ_LINES = 400
const MAX_LOG_ENTRIES = 100
const MAX_RESULT_CHARS = 30_000
/** Scripts often report errors right after the load event (hydration, the first fetch): wait for them. */
const SETTLE_MS = 800
const LAYOUT_MS = 300

/** The tools only reach the preview through this, which lets the tests use a fake one. */
export interface PreviewControl {
  /** Asks the screen to show the project's preview. */
  show(workspace: string): void
  navigate(workspace: string, url: string): Promise<PreviewState & { failure?: string }>
  reload(workspace: string): Promise<PreviewState & { failure?: string }>
  state(workspace: string): PreviewState
  logs(workspace: string, all?: boolean): PreviewLog[]
  setWidth(workspace: string, width: number | null): PreviewState
  capture(workspace: string): Promise<{ png: Buffer; width: number; height: number; url: string }>
}

/** Read-only: these may run in the Plan and read-only modes too. */
export const APP_READ_TOOLS = ['read_process', 'read_preview_logs', 'screenshot_preview']

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const text = (input: Record<string, unknown>, key: string): string => (typeof input[key] === 'string' ? (input[key] as string).trim() : '')

function clip(value: string): string {
  return value.length > MAX_RESULT_CHARS ? `${value.slice(0, MAX_RESULT_CHARS)}\n[… ${value.length - MAX_RESULT_CHARS} caracteres omitidos]` : value
}

function statusLine(info: ProcessInfo): string {
  if (info.status === 'running') return 'rodando'
  if (info.status === 'stopped') return 'parado'
  return info.exitCode === null || info.exitCode === undefined ? 'terminou' : `terminou com código ${info.exitCode}`
}

function describeProcess(info: ProcessInfo): string {
  const who = info.origin === 'agent' ? 'iniciado por você' : 'iniciado pelo usuário'
  return `${info.id} · ${statusLine(info)} · ${info.command}${info.url ? ` · ${info.url}` : ''} (${who})`
}

const LEVEL: Record<PreviewLog['level'], string> = { error: 'erro', warning: 'aviso', info: 'info' }
const KIND: Record<PreviewLog['kind'], string> = { console: 'console', network: 'rede', load: 'carregamento' }

export function describeLogs(entries: PreviewLog[]): string {
  const shown = entries.slice(-MAX_LOG_ENTRIES)
  const lines = shown.map((entry) => `[${LEVEL[entry.level]}] ${KIND[entry.kind]}: ${entry.text}${entry.source && entry.kind === 'console' ? ` (${entry.source})` : ''}`)
  if (entries.length > shown.length) lines.unshift(`[… ${entries.length - shown.length} registros anteriores omitidos]`)
  return lines.join('\n')
}

/** One line about what went wrong on the page, for the result of opening it. */
function errorSummary(entries: PreviewLog[]): string {
  const errors = entries.filter((entry) => entry.level === 'error')
  if (!errors.length) return 'Nenhum erro no console, na rede ou no carregamento.'
  const count = (kind: PreviewLog['kind']): number => errors.filter((entry) => entry.kind === kind).length
  const parts = (['console', 'network', 'load'] as const).filter((kind) => count(kind) > 0).map((kind) => `${count(kind)} de ${KIND[kind]}`)
  return `${errors.length} ${errors.length === 1 ? 'erro' : 'erros'} (${parts.join(', ')}):\n${describeLogs(errors.slice(-10))}\nUse read_preview_logs para ver tudo.`
}

/** Tools to run the project's app and look at it, for a conversation with a project folder. */
export function appTools(workspace: string, processes: ProcessService, preview: PreviewControl): Tool[] {
  const ownProcess = (id: string): ProcessInfo | null => processes.list(workspace).find((info) => info.id === id) ?? null

  const tools: Tool[] = [
    {
      name: 'start_process',
      description:
        'Start a command that keeps running in the project folder, such as its development server (npm run dev), and return its first output and the local address it serves. Use this instead of run_command for anything that does not end on its own. It keeps running after your turn, in the Prévia panel the user sees. If the same command is already running, its status is returned instead.' + (process.platform === 'win32' ? ` ${WINDOWS_SHELL_NOTE}` : ''),
      schema: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'The command line to run.' },
          wait_seconds: { type: 'integer', minimum: 1, maximum: MAX_WAIT_SECONDS, description: `How long to wait for a local address to appear in the output. Defaults to ${DEFAULT_WAIT_SECONDS}.` }
        },
        required: ['command']
      },
      risk: () => 'exec',
      preview: (input) => ({ kind: 'command', command: text(input, 'command'), cwd: workspace }),
      async run(input, signal) {
        const command = text(input, 'command')
        const existing = processes.running(workspace, command)
        if (existing) {
          const { output } = processes.read(existing.id)
          return { content: clip(`Este comando já estava rodando: ${describeProcess(existing)}\n\nÚltimas linhas da saída:\n${lastLines(output, START_OUTPUT_LINES) || '(sem saída)'}`) }
        }
        const started = await processes.start(workspace, command, 'agent')
        const seconds = Math.min(MAX_WAIT_SECONDS, Number(input.wait_seconds) || DEFAULT_WAIT_SECONDS)
        const info = await processes.waitForUrl(started.id, seconds * 1000, signal)
        const { output } = processes.read(started.id)
        const tail = `Saída até agora:\n${lastLines(output, START_OUTPUT_LINES) || '(sem saída)'}`
        if (info.status !== 'running') {
          return { content: clip(`O processo ${info.id} ${statusLine(info)} logo depois de começar.\n\n${tail}`), isError: info.exitCode !== 0 }
        }
        const address = info.url
          ? `Endereço: ${info.url}. Abra com open_preview.`
          : `Nenhum endereço local apareceu na saída em ${seconds} s. Ele continua rodando: leia a saída com read_process.`
        return { content: clip(`Processo ${info.id} rodando: ${info.command}\n${address}\n\n${tail}`) }
      }
    },
    {
      name: 'read_process',
      description: 'Without id, list the processes of the project (the ones the user started too) with their status and address. With id, return the end of that process output.',
      schema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The process id, such as p_1a2b3c4d.' },
          lines: { type: 'integer', minimum: 1, maximum: MAX_READ_LINES, description: `How many lines from the end of its output. Defaults to ${DEFAULT_READ_LINES}.` }
        }
      },
      risk: () => 'read',
      preview: (input) => ({ kind: 'path', path: text(input, 'id') || 'processos do projeto' }),
      async run(input) {
        const id = text(input, 'id')
        if (!id) {
          const list = processes.list(workspace)
          return { content: list.length ? list.map(describeProcess).join('\n') : 'Nenhum processo neste projeto. Inicie um com start_process.' }
        }
        if (!ownProcess(id)) return { content: 'Processo não encontrado neste projeto. Liste-os com read_process sem id.', isError: true }
        const { process: info, output } = processes.read(id)
        const lines = Math.min(MAX_READ_LINES, Number(input.lines) || DEFAULT_READ_LINES)
        return { content: clip(`${describeProcess(info)}\n\n${lastLines(output, lines) || '(sem saída)'}`) }
      }
    },
    {
      name: 'stop_process',
      description: 'Stop a process of the project and everything it started, such as a server you need to restart after changing its configuration.',
      schema: { type: 'object', properties: { id: { type: 'string', description: 'The process id.' } }, required: ['id'] },
      risk: () => 'exec',
      preview: (input) => ({ kind: 'command', command: ownProcess(text(input, 'id'))?.command ?? text(input, 'id'), cwd: workspace }),
      async run(input) {
        const id = text(input, 'id')
        if (!ownProcess(id)) return { content: 'Processo não encontrado neste projeto.', isError: true }
        const info = await processes.stop(id)
        return { content: `Processo ${info.id} ${statusLine(info)}: ${info.command}` }
      }
    },
    {
      name: 'open_preview',
      description:
        'Open a page of the project app in the preview the user sees, wait for it to load, and report the errors it shows in the console, the network and the loading. Without url, reload the current page. Local addresses (localhost) open directly; any other address needs the user approval.',
      schema: {
        type: 'object',
        properties: { url: { type: 'string', description: 'The address, such as http://localhost:5173/login.' } }
      },
      risk: (input) => {
        const url = text(input, 'url')
        if (!url) return 'read'
        const address = previewAddress(url)
        return address && isLocalUrl(address) ? 'read' : 'external'
      },
      preview: (input) => ({ kind: 'path', path: text(input, 'url') || 'recarregar a página da prévia' }),
      async run(input): Promise<ToolResult> {
        const typed = text(input, 'url')
        const address = typed ? previewAddress(typed) : null
        if (typed && !address) return { content: 'Endereço inválido: a prévia abre só endereços http e https.', isError: true }
        if (!typed && !preview.state(workspace).url) return { content: 'Nenhuma página aberta na prévia. Informe o endereço em url.', isError: true }
        preview.show(workspace)
        const result = address ? await preview.navigate(workspace, address) : await preview.reload(workspace)
        if (result.failure) {
          const servers = processes.list(workspace).filter((info) => info.status === 'running')
          const hint = servers.length ? 'Veja a saída do servidor com read_process.' : 'Nenhum processo está rodando neste projeto: inicie o servidor com start_process.'
          return { content: `Não foi possível abrir ${address ?? result.url ?? 'a página'}: ${result.failure}\n${hint}`, isError: true }
        }
        await wait(SETTLE_MS)
        const state = preview.state(workspace)
        return { content: clip(`Prévia aberta: ${state.title || '(sem título)'} — ${state.url}\n${errorSummary(preview.logs(workspace))}`) }
      }
    },
    {
      name: 'read_preview_logs',
      description: 'Read what the preview page reported since it was last opened or reloaded: console errors and warnings, failed network requests and failed loads. With all, also console info messages and what earlier pages reported.',
      schema: { type: 'object', properties: { all: { type: 'boolean', description: 'Include info messages and earlier pages.' } } },
      risk: () => 'read',
      preview: () => ({ kind: 'path', path: 'console da prévia' }),
      async run(input) {
        const state = preview.state(workspace)
        if (!state.url) return { content: 'Nenhuma página aberta na prévia.', isError: true }
        const all = input.all === true
        const entries = preview.logs(workspace, all).filter((entry) => all || entry.level !== 'info')
        return { content: clip(`${state.url}\n${entries.length ? describeLogs(entries) : 'Nada registrado desde que a página foi aberta.'}`) }
      }
    },
    {
      name: 'screenshot_preview',
      description: `Capture the preview page as an image, to check how the interface looks. width lays the page out at a phone (390), tablet (768) or desktop (1280) width first, which also changes what the user sees.`,
      schema: {
        type: 'object',
        properties: { width: { type: 'integer', enum: PREVIEW_WIDTHS.map((entry) => entry.width), description: 'Lay the page out at this CSS width before capturing.' } }
      },
      risk: () => 'read',
      preview: () => ({ kind: 'path', path: 'captura da prévia' }),
      async run(input) {
        if (typeof input.width === 'number') {
          preview.setWidth(workspace, input.width)
          await wait(LAYOUT_MS)
        }
        const shot = await preview.capture(workspace)
        const state = preview.state(workspace)
        const layout = state.width ? `, página com ${state.width} px de largura${state.zoom < 1 ? ` desenhada a ${Math.round(state.zoom * 100)}%` : ''}` : ''
        return {
          content: `Captura da prévia de ${shot.url} (${shot.width}×${shot.height} px${layout}).`,
          images: [{ name: 'previa.png', mediaType: 'image/png', data: shot.png }]
        }
      }
    }
  ]
  return tools
}
