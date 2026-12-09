import { modelKey, type Effort, type ModelInfo, type ModelRef } from '../../shared/types'

const compact = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 })
const usd = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 })

export const EFFORT_LABELS: Record<Effort, string> = { low: 'Baixa', medium: 'Média', high: 'Alta', xhigh: 'Extra', max: 'Máxima' }

export function formatUsd(amount: number): string {
  return usd.format(amount)
}

export function formatEstimatedUsd(amount: number): string {
  if (amount > 0 && amount < 0.001) return '<US$ 0,001'
  return `~${usd.format(Number(amount.toPrecision(2)))}`
}

export function formatEstimatedSeconds(seconds: number): string {
  if (seconds < 60) return `~${Math.max(1, Math.round(seconds))}s`
  return `~${Math.round(seconds / 60)}min`
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`
}

const relative = new Intl.RelativeTimeFormat('pt-BR', { numeric: 'auto', style: 'short' })

export function timeAgo(epochSeconds: number): string {
  const seconds = Math.round(Date.now() / 1000 - epochSeconds)
  if (seconds < 60) return 'agora'
  if (seconds < 3600) return relative.format(-Math.floor(seconds / 60), 'minute')
  if (seconds < 86_400) return relative.format(-Math.floor(seconds / 3600), 'hour')
  if (seconds < 2_592_000) return relative.format(-Math.floor(seconds / 86_400), 'day')
  return new Date(epochSeconds * 1000).toLocaleDateString('pt-BR')
}

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}min ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}min`
}

/** Number and unit stay together ("2,5mil"), so a row of figures reads as pairs. */
export function formatTokens(count: number): string {
  return compact.format(count).replace(/\s/g, '')
}

export function modelLabel(ref: ModelRef | null | undefined, models: ModelInfo[]): string {
  if (!ref) return 'Escolher modelo'
  return models.find((model) => modelKey(model) === modelKey(ref))?.label ?? ref.id
}

export function providerLabel(ref: ModelRef | null | undefined, models: ModelInfo[]): string {
  if (!ref) return ''
  return models.find((model) => model.provider === ref.provider)?.providerName ?? ref.provider
}

export function folderName(path: string | null): string {
  if (!path) return ''
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

/** Electron wraps errors from the main process in a technical prefix the user shouldn't see. */
export function remoteErrorMessage(error: unknown): string {
  return ((error as Error).message ?? String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

const GIT_OUTPUT = /^(?:error|fatal|hint|warning): |^ ?! \[/m

/** What Git said, in a sentence of the interface's language. Git's own words go in `detail`. */
function gitLead(output: string): string {
  if (/would be overwritten by checkout/.test(output)) return 'A troca de branch sobrescreveria arquivos que você alterou.'
  if (/would be overwritten by merge/.test(output)) return 'Os commits que chegam mudam arquivos que você alterou.'
  if (/Authentication failed|could not read Username|terminal prompts disabled|Permission denied \(publickey\)/i.test(output)) {
    return 'O remoto pediu credenciais que o Git não tem. Entre pelo terminal ou pelo gerenciador de credenciais e tente de novo.'
  }
  if (/Could not resolve host|Failed to connect|Connection (?:timed out|refused)|Could not read from remote repository/i.test(output)) {
    return 'Não foi possível falar com o remoto. Confira a conexão e o endereço.'
  }
  if (/\[rejected\]|non-fast-forward|fetch first/.test(output)) return 'O remoto tem commits que esta branch ainda não tem. Sincronize antes de enviar.'
  return 'O Git recusou a operação.'
}

/**
 * Splits a panel error into a short lead and the text from Git, shown only on request. The app's
 * own messages already lead; when they carry Git's output, it comes after a blank line.
 */
export function describeGitProblem(message: string): { lead: string; detail: string | null } {
  const text = message.trim()
  const split = text.indexOf('\n\n')
  if (split > 0 && !GIT_OUTPUT.test(text.slice(0, split))) return { lead: text.slice(0, split), detail: text.slice(split + 2).trim() || null }
  if (!GIT_OUTPUT.test(text)) return { lead: text, detail: null }
  return { lead: gitLead(text), detail: text }
}

/** The most telling argument of a tool call, for its one-line summary. */
export function toolSummary(input: unknown): string {
  if (!input || typeof input !== 'object') return ''
  const record = input as Record<string, unknown>
  for (const key of ['command', 'path', 'pattern', 'query', 'url', 'name']) {
    if (typeof record[key] === 'string' && record[key]) return record[key] as string
  }
  const first = Object.values(record).find((value) => typeof value === 'string' || typeof value === 'number')
  return first === undefined ? '' : String(first)
}

/** Local, bounded labels: never send tool arguments to another model just to name an action. */
export function toolActivity(name: string, input: unknown): string {
  const record = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  const value = (key: string): string => typeof record[key] === 'string' ? (record[key] as string).replace(/\s+/g, ' ').trim() : ''
  const brief = (text: string): string => text.length > 90 ? `${text.slice(0, 89)}…` : text
  const path = value('path')
  switch (name) {
    case 'read_file': return `Leitura de ${folderName(path) || 'arquivo'}`
    case 'edit_file': return `Edição de ${folderName(path) || 'arquivo'}`
    case 'write_file': return `Gravação de ${folderName(path) || 'arquivo'}`
    case 'list_dir': return `Arquivos de ${path ? folderName(path) : 'projeto'}`
    case 'search': return `Busca${value('pattern') ? ` por “${brief(value('pattern'))}”` : ' no projeto'}`
    case 'ask_user': return 'Perguntas para você'
    case 'use_skill': return value('file') ? `Skill ${brief(value('name'))}: ${folderName(value('file'))}` : `Skill${value('name') ? ` ${brief(value('name'))}` : ''}`
    case 'start_process': return `Processo${value('command') ? `: ${brief(value('command'))}` : ''}`
    case 'read_process': return record.id ? 'Saída de processo' : 'Processos do projeto'
    case 'stop_process': return 'Parada de processo'
    case 'open_preview': return value('url') ? `Prévia: ${brief(value('url').replace(/^https?:\/\//, ''))}` : 'Recarga da prévia'
    case 'read_preview_logs': return 'Console da prévia'
    case 'screenshot_preview': return 'Captura da prévia'
    case 'run_command': {
      const command = value('command')
      const tasks: string[] = []
      if (/\b(?:npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:run\s+)?typecheck\b/i.test(command)) tasks.push('tipos')
      if (/\b(?:npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:run\s+)?build\b/i.test(command)) tasks.push('build')
      if (/\b(?:npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:run\s+)?test(?::[\w-]+)?\b|\b(?:npx\s+)?(?:vitest|playwright)\s+(?:run|test)\b/i.test(command)) tasks.push('testes')
      if (tasks.length) return `Validação: ${tasks.join(', ')}`
      return `Comando${command ? `: ${brief(command)}` : ''}`
    }
    default: {
      const raw = toolSummary(input)
      // A script as the first argument (browser_evaluate, for one) is noise in a one-line label: it stays in the details.
      const detail = looksLikeCode(raw) ? '' : raw.replace(/\s+/g, ' ').trim()
      return brief(`${shortToolName(name)}${detail ? ` · ${detail}` : ''}`)
    }
  }
}

const MAX_LABEL_DETAIL = 80

/** Code, or anything too long to read at a glance. URLs, selectors and short values pass. */
export function looksLikeCode(text: string): boolean {
  if (text.length > MAX_LABEL_DETAIL || /\n/.test(text)) return true
  return /=>|\bfunction\b|[{};]|\bawait\b|\breturn\b/.test(text)
}

export function shortToolName(name: string): string {
  const match = /^mcp__(.+?)__(.+)$/.exec(name)
  return match ? `${match[1]} · ${match[2]}` : name
}

/**
 * A chained command split for reading, one step per line. Splits at `;`, `&&`, `||` and
 * line breaks outside quotes, keeping `&&` and `||` because they change what runs. Display only.
 */
export function commandSteps(command: string): { text: string; joiner: '' | '&&' | '||' }[] {
  const steps: { text: string; joiner: '' | '&&' | '||' }[] = []
  let current = ''
  let quote: string | null = null
  const push = (joiner: '' | '&&' | '||'): void => {
    if (current.trim()) steps.push({ text: current.trim(), joiner })
    else if (joiner && steps.length) steps[steps.length - 1].joiner = joiner
    current = ''
  }
  for (let index = 0; index < command.length; index++) {
    const char = command[index]
    const pair = command.slice(index, index + 2)
    if (quote) {
      if ((char === '\\' || char === '`') && quote === '"' && index + 1 < command.length) {
        current += char + command[++index]
        continue
      }
      if (char === quote) quote = null
      current += char
    } else if (char === '"' || char === "'") {
      quote = char
      current += char
    } else if (pair === '&&' || pair === '||') {
      push(pair)
      index++
    } else if (char === ';' || char === '\n') {
      push('')
    } else {
      current += char
    }
  }
  push('')
  if (steps.length) steps[steps.length - 1].joiner = ''
  return steps
}

/** Terminal output as plain lines: colour codes dropped, and a carriage return overwrites its line, as on a terminal. */
export function readableOutput(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .split('\n')
    .map((line) => {
      const trimmed = line.replace(/\r+$/, '')
      return trimmed.slice(trimmed.lastIndexOf('\r') + 1)
    })
    .join('\n')
}
