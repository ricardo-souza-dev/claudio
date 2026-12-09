import { session, type BrowserWindow, type Rectangle, type Session, type WebContents, WebContentsView } from 'electron'
import { EMPTY_PREVIEW, type PreviewLog, type PreviewState } from '../shared/app-preview'
import type { UniEvent } from '../shared/types'

// The project's own app, from its development server, drawn over a placeholder in the Prévia panel.
// Unlike the prototype window it may reach the network: it is the person's app, which often calls
// remote APIs. It shares nothing with Claudio's page: its own session, no preload, sandboxed.
// See docs/adr-0005-previa-do-app.md.
const PARTITION = 'persist:claudio-preview'
const MAX_LOGS = 500
const MAX_LOG_CHARS = 2000
const LOAD_TIMEOUT_MS = 20_000
/** Laid out at this size while it was never on screen, so a capture still has something to show. */
const HIDDEN_AREA: Rectangle = { x: 0, y: 0, width: 1280, height: 800 }
/** Longest side of a capture sent to a model. Larger images are scaled down by the providers anyway. */
const MAX_CAPTURE_EDGE = 1568
const PAGE_BACKGROUND = '#ffffff'

interface Preview {
  workspace: string
  view: WebContentsView
  logs: PreviewLog[]
  /** Logs before this index belong to an earlier page. */
  since: number
  openedAt: number | null
  width: number | null
  zoom: number
  /** Where the panel's viewport is, in the window; null while the panel does not show it. */
  area: Rectangle | null
  lastArea: Rectangle
  attached: boolean
}

export interface Capture {
  png: Buffer
  width: number
  height: number
  url: string
}

export class PreviewService {
  private previews = new Map<string, Preview>()
  /** Widths chosen before the project's preview existed. */
  private widths = new Map<string, number | null>()
  private ses: Session | null = null

  constructor(private host: () => BrowserWindow | null, private emit: (event: UniEvent) => void) {}

  private session(): Session {
    if (this.ses) return this.ses
    const ses = session.fromPartition(PARTITION)
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    ses.setPermissionCheckHandler(() => false)
    ses.setDevicePermissionHandler(() => false)
    ses.on('will-download', (event, item, contents) => {
      event.preventDefault()
      const preview = this.byContents(contents?.id)
      if (preview) this.log(preview, { kind: 'load', level: 'warning', text: `Download bloqueado na prévia: ${item.getURL()}`, source: item.getURL() })
    })
    ses.webRequest.onCompleted((details) => {
      if (details.statusCode < 400) return
      const preview = this.byContents(details.webContentsId)
      if (preview) this.log(preview, { kind: 'network', level: 'error', text: `${details.method} ${details.url} → ${details.statusCode}${details.statusLine ? ` (${details.statusLine.replace(/^HTTP\/[\d.]+ \d+ ?/, '')})` : ''}`.replace(/ \(\)$/, ''), source: details.url })
    })
    ses.webRequest.onErrorOccurred((details) => {
      // Cancelled requests are routine: navigations away, aborted fetches, replaced images.
      if (details.error === 'net::ERR_ABORTED') return
      const preview = this.byContents(details.webContentsId)
      if (preview) this.log(preview, { kind: 'network', level: 'error', text: `${details.method} ${details.url} → ${details.error}`, source: details.url })
    })
    this.ses = ses
    return ses
  }

  private byContents(id: number | undefined): Preview | undefined {
    if (id === undefined) return undefined
    for (const preview of this.previews.values()) if (!preview.view.webContents.isDestroyed() && preview.view.webContents.id === id) return preview
    return undefined
  }

  private ensure(workspace: string): Preview {
    const existing = this.previews.get(workspace)
    if (existing && !existing.view.webContents.isDestroyed()) return existing
    const view = new WebContentsView({
      webPreferences: { session: this.session(), sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: false }
    })
    view.setBackgroundColor(PAGE_BACKGROUND)
    view.setVisible(false)
    const preview: Preview = { workspace, view, logs: [], since: 0, openedAt: null, width: this.widths.get(workspace) ?? null, zoom: 1, area: null, lastArea: HIDDEN_AREA, attached: false }
    this.previews.set(workspace, preview)
    this.watch(preview, view.webContents)
    return preview
  }

  private watch(preview: Preview, contents: WebContents): void {
    const changed = (): void => this.emitState(preview)
    // A page may ask for a new window (an OAuth popup, a link with target=_blank): it stays in this one.
    contents.setWindowOpenHandler(({ url }) => {
      this.log(preview, { kind: 'load', level: 'warning', text: `Janela nova bloqueada na prévia: ${url}`, source: url })
      return { action: 'deny' }
    })
    // Only web pages: never a file of this computer or another app's scheme.
    contents.on('will-navigate', (event) => {
      if (!/^https?:/i.test(event.url)) event.preventDefault()
    })
    contents.on('will-redirect', (event) => {
      if (!/^https?:/i.test(event.url)) event.preventDefault()
    })
    contents.on('will-attach-webview', (event) => event.preventDefault())
    contents.setWebRTCIPHandlingPolicy('default_public_interface_only')
    contents.on('console-message', (event) => {
      const level = event.level === 'error' ? 'error' : event.level === 'warning' ? 'warning' : 'info'
      const where = event.sourceId ? `${event.sourceId}${event.lineNumber ? `:${event.lineNumber}` : ''}` : undefined
      this.log(preview, { kind: 'console', level, text: event.message, ...(where ? { source: where } : {}) })
    })
    contents.on('did-start-navigation', (event) => {
      if (!event.isMainFrame || event.isSameDocument) return
      // A new page: what the earlier one said no longer describes what is on screen.
      preview.since = preview.logs.length
      preview.openedAt = Date.now()
      changed()
    })
    contents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      // -3 is an aborted load, which another navigation replaced.
      if (errorCode === -3 || !isMainFrame) return
      this.log(preview, { kind: 'load', level: 'error', text: `Não foi possível abrir ${validatedURL}: ${errorDescription} (${errorCode})`, source: validatedURL })
    })
    contents.on('render-process-gone', (_event, details) => {
      this.log(preview, { kind: 'load', level: 'error', text: `A página parou de funcionar (${details.reason}).` })
    })
    contents.on('did-finish-load', () => {
      // Zoom belongs to the page's origin: set it again for each page.
      contents.setZoomFactor(preview.zoom)
      changed()
    })
    for (const name of ['did-navigate', 'did-navigate-in-page', 'page-title-updated', 'did-start-loading', 'did-stop-loading'] as const) {
      contents.on(name as 'did-stop-loading', changed)
    }
  }

  private log(preview: Preview, entry: Omit<PreviewLog, 'at'>): void {
    const text = entry.text.length > MAX_LOG_CHARS ? `${entry.text.slice(0, MAX_LOG_CHARS)}…` : entry.text
    const full: PreviewLog = { ...entry, text, at: Date.now() }
    preview.logs.push(full)
    if (preview.logs.length > MAX_LOGS) {
      const extra = preview.logs.length - MAX_LOGS
      preview.logs.splice(0, extra)
      preview.since = Math.max(0, preview.since - extra)
    }
    this.emit({ type: 'preview-log', workspace: preview.workspace, entry: full })
    if (full.level === 'error') this.emitState(preview)
  }

  state(workspace: string): PreviewState {
    const preview = this.previews.get(workspace)
    if (!preview || preview.view.webContents.isDestroyed()) return { ...EMPTY_PREVIEW, width: this.widths.get(workspace) ?? null }
    const contents = preview.view.webContents
    const url = contents.getURL()
    return {
      url: url && url !== 'about:blank' ? url : null,
      title: contents.getTitle(),
      loading: contents.isLoading(),
      canGoBack: contents.navigationHistory.canGoBack(),
      canGoForward: contents.navigationHistory.canGoForward(),
      width: preview.width,
      zoom: preview.zoom,
      errors: preview.logs.slice(preview.since).filter((entry) => entry.level === 'error').length,
      openedAt: preview.openedAt
    }
  }

  private emitState(preview: Preview): void {
    this.emit({ type: 'preview-state', workspace: preview.workspace, state: this.state(preview.workspace) })
  }

  /** What the page reported since it was last opened, or everything kept when `all`. */
  logs(workspace: string, all = false): PreviewLog[] {
    const preview = this.previews.get(workspace)
    if (!preview) return []
    return all ? [...preview.logs] : preview.logs.slice(preview.since)
  }

  clearLogs(workspace: string): void {
    const preview = this.previews.get(workspace)
    if (!preview) return
    preview.logs = []
    preview.since = 0
    this.emitState(preview)
  }

  /**
   * Opens `url` and waits for the page to finish loading, fail or take too long. Never rejects:
   * a server that is down is something to report, not a crash.
   */
  async navigate(workspace: string, url: string): Promise<PreviewState & { failure?: string }> {
    if (!/^https?:\/\//i.test(url)) throw new Error('A prévia só abre endereços http e https.')
    const preview = this.ensure(workspace)
    this.attach(preview)
    return this.settle(preview, preview.view.webContents.loadURL(url))
  }

  async reload(workspace: string): Promise<PreviewState & { failure?: string }> {
    const preview = this.previews.get(workspace)
    const contents = preview?.view.webContents
    if (!preview || !contents || contents.isDestroyed() || !this.state(workspace).url) throw new Error('Nenhuma página aberta na prévia.')
    const loaded = new Promise<void>((resolve, reject) => {
      const finish = (): void => { cleanup(); resolve() }
      const fail = (_event: unknown, code: number, description: string, _url: string, isMainFrame: boolean): void => {
        if (!isMainFrame || code === -3) return
        cleanup()
        reject(new Error(`${description} (${code})`))
      }
      const cleanup = (): void => { contents.off('did-finish-load', finish); contents.off('did-fail-load', fail) }
      contents.on('did-finish-load', finish)
      contents.on('did-fail-load', fail)
    })
    contents.reloadIgnoringCache()
    return this.settle(preview, loaded)
  }

  private async settle(preview: Preview, loading: Promise<unknown>): Promise<PreviewState & { failure?: string }> {
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<string>((resolve) => { timer = setTimeout(() => resolve(`A página não terminou de carregar em ${LOAD_TIMEOUT_MS / 1000} s.`), LOAD_TIMEOUT_MS) })
    const failure = await Promise.race([loading.then(() => undefined, (error: Error) => error.message), timeout])
    clearTimeout(timer)
    return { ...this.state(preview.workspace), ...(failure ? { failure } : {}) }
  }

  back(workspace: string): void {
    const contents = this.previews.get(workspace)?.view.webContents
    if (contents && !contents.isDestroyed() && contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack()
  }

  forward(workspace: string): void {
    const contents = this.previews.get(workspace)?.view.webContents
    if (contents && !contents.isDestroyed() && contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward()
  }

  /** The page laid out at a fixed CSS width, or filling the panel (null). Narrower panels draw it smaller. */
  setWidth(workspace: string, width: number | null): PreviewState {
    this.widths.set(workspace, width)
    const preview = this.previews.get(workspace)
    if (preview) {
      preview.width = width
      this.layout(preview)
      this.emitState(preview)
    }
    return this.state(workspace)
  }

  /**
   * Shows the project's preview over the panel's viewport (`area`, in window coordinates), or hides
   * it (null): when the panel closes, shows the terminals, or a dialog opens over it. Only one
   * preview is ever on screen.
   */
  place(workspace: string, area: Rectangle | null): void {
    for (const other of this.previews.values()) {
      if (other.workspace !== workspace && other.area) {
        other.area = null
        other.view.setVisible(false)
      }
    }
    const preview = area ? this.ensure(workspace) : this.previews.get(workspace)
    if (!preview) return
    preview.area = area && area.width > 0 && area.height > 0 ? roundArea(area) : null
    if (preview.area) preview.lastArea = preview.area
    this.attach(preview)
    this.layout(preview)
    preview.view.setVisible(preview.area !== null)
  }

  private attach(preview: Preview): void {
    const window = this.host()
    if (preview.attached || !window || window.isDestroyed()) return
    window.contentView.addChildView(preview.view)
    preview.attached = true
    this.layout(preview)
  }

  private layout(preview: Preview): void {
    const area = preview.area ?? preview.lastArea
    const width = preview.width
    preview.zoom = width === null ? 1 : Math.min(1, area.width / width)
    const shown = width === null ? area.width : Math.round(width * preview.zoom)
    preview.view.setBounds({ x: area.x + Math.max(0, Math.floor((area.width - shown) / 2)), y: area.y, width: shown, height: area.height })
    if (!preview.view.webContents.isDestroyed()) preview.view.webContents.setZoomFactor(preview.zoom)
  }

  /** The page as drawn, scaled down to a size models read well. Works while the panel is closed. */
  async capture(workspace: string): Promise<Capture> {
    const preview = this.previews.get(workspace)
    const url = this.state(workspace).url
    if (!preview || !url) throw new Error('Nenhuma página aberta na prévia. Abra uma com open_preview.')
    this.attach(preview)
    let image = await preview.view.webContents.capturePage(undefined, { stayHidden: true })
    if (image.isEmpty()) throw new Error('A captura da prévia veio vazia. Abra o painel Prévia e tente de novo.')
    const size = image.getSize()
    const longest = Math.max(size.width, size.height)
    if (longest > MAX_CAPTURE_EDGE) {
      const scale = MAX_CAPTURE_EDGE / longest
      image = image.resize({ width: Math.round(size.width * scale), height: Math.round(size.height * scale), quality: 'best' })
    }
    const final = image.getSize()
    return { png: image.toPNG(), width: final.width, height: final.height, url }
  }

  /** The window is going away: its views go with it. */
  dispose(): void {
    for (const preview of this.previews.values()) {
      if (!preview.view.webContents.isDestroyed()) preview.view.webContents.close()
    }
    this.previews.clear()
  }
}

function roundArea(area: Rectangle): Rectangle {
  return { x: Math.round(area.x), y: Math.round(area.y), width: Math.round(area.width), height: Math.round(area.height) }
}
