// The app preview: the project's own app, running from a local server, drawn inside Claudio.
// See docs/adr-0005-previa-do-app.md.

/** What the preview panel shows above the page. */
export interface PreviewState {
  /** The page on screen, or null before anything was opened. */
  url: string | null
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  /** The CSS width the page is laid out at, or null to fill the panel. */
  width: number | null
  /** Below 1 when a fixed width is wider than the panel and the page is drawn smaller. */
  zoom: number
  /** Errors (console, network and loading) since the page was last opened or reloaded. */
  errors: number
  /** When the page on screen started loading: what was logged before belongs to an earlier page. */
  openedAt: number | null
}

/** One line of what the page reported: console messages, failed requests and failed loads. */
export interface PreviewLog {
  at: number
  kind: 'console' | 'network' | 'load'
  level: 'error' | 'warning' | 'info'
  text: string
  /** `file:line` of a console message, or the address of a request. */
  source?: string
}

export const EMPTY_PREVIEW: PreviewState = { url: null, title: '', loading: false, canGoBack: false, canGoForward: false, width: null, zoom: 1, errors: 0, openedAt: null }

/** Fixed widths, like the prototype window's. "Ajustar" (null) fills the panel. */
export const PREVIEW_WIDTHS = [
  { label: 'Celular', width: 390 },
  { label: 'Tablet', width: 768 },
  { label: 'Desktop', width: 1280 }
] as const

export function isPreviewWidth(value: unknown): value is number | null {
  return value === null || PREVIEW_WIDTHS.some((entry) => entry.width === value)
}

/**
 * A server on this computer. The agent may open these without asking: nothing leaves the machine
 * through the address itself. Anything else asks first, because the address could carry data out.
 */
export function isLocalUrl(value: string): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false
  const host = url.hostname.toLowerCase()
  return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host === '0.0.0.0' || /^127(?:\.\d{1,3}){3}$/.test(host)
}

/**
 * What the address bar turns typed text into: `localhost:5173` and `:3000` become local http
 * addresses. Only http and https load; null for anything else.
 */
export function previewAddress(typed: string): string | null {
  const text = typed.trim()
  if (!text || /[\s\u0000-\u001f]/.test(text)) return null
  const candidate = /^:\d{1,5}(\/|$)/.test(text)
    ? `http://localhost${text}`
    : /^[a-z][a-z0-9+.-]*:\/\//i.test(text)
      ? text
      : /^(localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\]|[\w-]+\.localhost)(:\d{1,5})?(\/|$)/i.test(text)
        ? `http://${text}`
        : `https://${text}`
  try {
    const url = new URL(candidate)
    if (!['http:', 'https:'].includes(url.protocol)) return null
    // 0.0.0.0 is where a server listens, not an address to visit.
    if (url.hostname === '0.0.0.0') url.hostname = 'localhost'
    return url.href
  } catch {
    return null
  }
}
