import { isLocalUrl } from './app-preview'

/**
 * A command that keeps running in the project, such as a development server. Started by the
 * person in the Prévia panel, or by the agent after approval. Never a shell to type into: that is
 * what the terminals are for.
 */
export interface ProcessInfo {
  id: string
  /** The project folder, exactly as the conversation stores it. */
  workspace: string
  command: string
  status: 'running' | 'exited' | 'stopped'
  /** Set once it ended on its own. Null when it was killed by a signal or could not start. */
  exitCode?: number | null
  /** The first local address it printed, which the preview can open. */
  url?: string
  startedAt: number
  endedAt?: number
  origin: 'user' | 'agent'
}

/** Colors, cursor moves and window titles out; what is left of a line rewritten with `\r`, kept. */
export function plainText(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-_]/g, '')
    .split('\n')
    .map((line) => {
      const trimmed = line.replace(/\r+$/, '')
      return trimmed.slice(trimmed.lastIndexOf('\r') + 1)
    })
    .join('\n')
}

const URL_IN_TEXT = /\bhttps?:\/\/(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\]|[a-z0-9-]+\.localhost)(?::\d{1,5})?(?:\/[^\s'"<>`)\]]*)?/gi
const PORT_IN_TEXT = /\b(?:listening|running|started|serving|server|available|ready)\b[^\n]{0,40}?\bport\s*:?\s*(\d{2,5})\b|\blistening on\s*:(\d{2,5})\b/i

/**
 * The address a development server says it serves, from its output: Vite's "Local:", Next's
 * "- Local:", Django's "at http://127.0.0.1:8000/", or "listening on port 3000". Only addresses on
 * this computer count. Null until one appears.
 */
export function detectLocalUrl(output: string): string | null {
  const text = plainText(output)
  for (const match of text.matchAll(URL_IN_TEXT)) {
    const found = match[0].replace(/[.,;:!?]+$/, '')
    let url: URL
    try {
      url = new URL(found)
    } catch {
      continue
    }
    if (url.port && (Number(url.port) < 1 || Number(url.port) > 65535)) continue
    // Where a server listens is not an address to open.
    if (url.hostname === '0.0.0.0' || url.hostname === '[::]') url.hostname = 'localhost'
    if (isLocalUrl(url.href)) return url.href
  }
  const port = PORT_IN_TEXT.exec(text)
  const number = Number(port?.[1] ?? port?.[2])
  if (number >= 1 && number <= 65535) return `http://localhost:${number}/`
  return null
}

/** The end of a process's output, as plain text: at most `lines` lines. */
export function lastLines(output: string, lines: number): string {
  const all = plainText(output).replace(/\n+$/, '').split('\n')
  if (all.length <= lines) return all.join('\n')
  return [`[… ${all.length - lines} linhas anteriores omitidas]`, ...all.slice(-lines)].join('\n')
}
