import { randomUUID } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { readFile, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, protocol, screen, session, WebContentsView, type Session, type WebContents } from 'electron'
import { PROTOTYPE_WIDTHS, PROTOTYPES_DIR, prototypeInner, prototypePath, prototypeRoot } from '../shared/prototypes'
import { BAR_HEIGHT, barHtml } from './prototype-bar'
import { allowedPreviewUrl, PREVIEW_CSP, PREVIEW_SCHEME, previewType, resolvePreviewRequest } from './prototypes'
import { resolveInside } from './tools/builtin'

// The prototype is HTML a model wrote, so it runs in a view of its own that shares nothing
// with the app: an in-memory session (no `persist:`), no preload, no network. The toolbar
// above it is the app's own page, with a preload that can only ask for its three actions.
// See docs/adr-0004-prototipos-de-tela.md.
const PARTITION = 'claudio-prototypes'
const RELOAD_DELAY_MS = 150
const DEFAULT_WIDTH = 1440
const PAGE_BACKGROUND = '#ffffff'

export interface PreviewOptions {
  icon: string
  background: string
  /** The toolbar's preload, built next to the app's. */
  barPreload: string
  /** "Implementar no projeto": leave the request in that conversation's message box. Prototypes only. */
  onImplement?(threadId: string, path: string): void
}

interface Preview {
  window: BrowserWindow
  page: WebContentsView
  /** A screen in `prototypes/`, or any other HTML file of the project, which has no "Implementar". */
  kind: 'prototype' | 'page'
  /** The conversation that opened it last: "Implementar no projeto" goes there. */
  threadId: string
  /** `prototypes/<name>.html`, as the project names it. */
  path: string
  width: number
  zoom: number
  options: PreviewOptions
  /** Hosts the page tried to load from since it last loaded. */
  blocked: Set<string>
  /** The download being written, one at a time. */
  exporting: ExportFormat | null
  /** How the last download went, shown in the toolbar for a while. */
  notice: string
  noticeTimer: NodeJS.Timeout | null
}

type ExportFormat = 'pdf' | 'jpg'
const NOTICE_MS = 6000
/** Taller pages are cut here: JPEG can't go past 65,535 px, and a PDF page past 200 inches. */
const MAX_EXPORT_HEIGHT = 16_000
const JPEG_QUALITY = 90
/** CSS pixels per inch, for the PDF page size. */
const CSS_DPI = 96

/** Each window's URL host is a random token that maps to the folder it serves: a `prototypes/`, or the folder of an HTML file. */
const folders = new Map<string, string>()
const previews = new Map<string, Preview>()
let configured: Session | null = null

/** Must run before the app is ready. */
export function registerPreviewScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: PREVIEW_SCHEME, privileges: { standard: true, secure: true } }])
}

const notFound = (text: string): Response => new Response(text, { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } })

function previewSession(): Session {
  if (configured) return configured
  const ses = session.fromPartition(PARTITION, { cache: false })
  ses.protocol.handle(PREVIEW_SCHEME, async (request) => {
    const url = new URL(request.url)
    const folder = folders.get(url.host)
    const file = folder && request.method === 'GET' ? await resolvePreviewRequest(folder, url.pathname) : null
    if (!file) return notFound('Arquivo não encontrado na pasta desta prévia.')
    const body = await readFile(file).catch(() => null)
    if (!body) return notFound('O arquivo não pôde ser lido.')
    return new Response(new Uint8Array(body), {
      headers: { 'content-type': previewType(file) ?? 'application/octet-stream', 'content-security-policy': PREVIEW_CSP, 'cache-control': 'no-store' }
    })
  })
  // Every request that is not the preview's own file is cancelled, WebSocket included.
  ses.webRequest.onBeforeRequest((details, callback) => {
    const allowed = allowedPreviewUrl(details.url)
    callback({ cancel: !allowed })
    // The toolbar says what didn't load, so an unstyled page has an explanation.
    if (allowed) return
    const preview = [...previews.values()].find((entry) => !entry.page.webContents.isDestroyed() && entry.page.webContents.id === details.webContentsId)
    if (preview) noteBlocked(preview, details.url)
  })
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
  ses.setDevicePermissionHandler(() => false)
  ses.on('will-download', (event) => event.preventDefault())

  // Only a toolbar the app opened is listened to, and only about its own window.
  ipcMain.on('prototype-bar:act', (event, action: unknown) => {
    const preview = [...previews.values()].find((entry) => !entry.window.isDestroyed() && entry.window.webContents === event.sender)
    if (!preview || typeof action !== 'object' || action === null) return
    const { type, width } = action as { type?: unknown; width?: unknown }
    if (type === 'width' && PROTOTYPE_WIDTHS.some((entry) => entry.width === width)) fit(preview, width as number)
    else if (type === 'reload') reload(preview)
    else if (type === 'implement' && preview.kind === 'prototype') preview.options.onImplement?.(preview.threadId, preview.path)
    else if (type === 'export') {
      const { format } = action as { format?: unknown }
      if (format === 'pdf' || format === 'jpg') void exportPage(preview, format)
    }
  })
  configured = ses
  return ses
}

/**
 * The CSP refuses a load before any request leaves, so the session never sees it; only the console
 * does. Chromium's wording changes between versions ("Refused to load the image '…'", "Loading the
 * image '…' violates…"), but the address is always the first quoted URL in the message.
 */
const CSP_REFUSAL = /'((?:https?|wss?):\/\/[^']+)'/
const isCspRefusal = (message: string): boolean => message.includes('Content Security Policy')

/** Remembers a host the page couldn't reach, for the toolbar. Only network addresses count. */
function noteBlocked(preview: Preview, url: string): void {
  let host = ''
  try {
    const parsed = new URL(url)
    if (/^(?:https?|wss?):$/.test(parsed.protocol)) host = parsed.host
  } catch {
    return
  }
  if (!host || preview.blocked.has(host)) return
  preview.blocked.add(host)
  sendState(preview)
}

function reload(preview: Preview): void {
  if (!preview.page.webContents.isDestroyed()) preview.page.webContents.reloadIgnoringCache()
}

/** The prototype fills what the toolbar leaves. */
function layout(preview: Preview): void {
  const [width, height] = preview.window.getContentSize()
  preview.page.setBounds({ x: 0, y: BAR_HEIGHT, width, height: Math.max(0, height - BAR_HEIGHT) })
}

function sendState(preview: Preview): void {
  if (preview.window.isDestroyed()) return
  preview.window.webContents.send('prototype-bar:state', { width: preview.width, zoom: preview.zoom, blocked: [...preview.blocked], exporting: preview.exporting, notice: preview.notice })
}

function showNotice(preview: Preview, text: string): void {
  if (preview.noticeTimer) clearTimeout(preview.noticeTimer)
  preview.notice = text
  preview.noticeTimer = setTimeout(() => {
    preview.notice = ''
    preview.noticeTimer = null
    sendState(preview)
  }, NOTICE_MS)
  sendState(preview)
}

/** Size of the whole page in CSS pixels, read by the debugger so nothing runs inside the prototype. */
async function contentSize(contents: WebContents): Promise<{ width: number; height: number }> {
  const metrics = (await contents.debugger.sendCommand('Page.getLayoutMetrics')) as { cssContentSize?: { width?: unknown; height?: unknown } }
  const width = Number(metrics.cssContentSize?.width)
  const height = Number(metrics.cssContentSize?.height)
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) throw new Error('A página não informou o tamanho.')
  return { width: Math.ceil(width), height: Math.min(MAX_EXPORT_HEIGHT, Math.ceil(height)) }
}

/** The whole page, not just what fits in the window, at the width chosen in the toolbar. */
async function render(preview: Preview, format: ExportFormat): Promise<Buffer> {
  const contents = preview.page.webContents
  const attached = contents.debugger.isAttached()
  if (!attached) contents.debugger.attach('1.3')
  try {
    const size = await contentSize(contents)
    if (format === 'pdf') {
      // One page as tall as the screen: a prototype is a screen, not a document to paginate.
      return await contents.printToPDF({
        printBackground: true,
        pageSize: { width: preview.width / CSS_DPI, height: size.height / CSS_DPI },
        margins: { top: 0, bottom: 0, left: 0, right: 0 }
      })
    }
    // The zoom that fits a wide screen in the window would shrink the image too: undo it here.
    const { data } = (await contents.debugger.sendCommand('Page.captureScreenshot', {
      format: 'jpeg',
      quality: JPEG_QUALITY,
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: Math.max(size.width, preview.width), height: size.height, scale: 1 / preview.zoom }
    })) as { data: string }
    return Buffer.from(data, 'base64')
  } finally {
    if (!attached && contents.debugger.isAttached()) contents.debugger.detach()
  }
}

/** "Baixar como PDF" and "Baixar como JPG": asks where, then writes the file. */
async function exportPage(preview: Preview, format: ExportFormat): Promise<void> {
  if (preview.exporting || preview.window.isDestroyed() || preview.page.webContents.isDestroyed()) return
  const label = format.toUpperCase()
  const name = `${path.basename(preview.path, '.html')}-${preview.width}px.${format}`
  const choice = await dialog.showSaveDialog(preview.window, {
    title: `Baixar protótipo como ${label}`,
    defaultPath: path.join(app.getPath('downloads'), name),
    filters: [format === 'pdf' ? { name: 'PDF', extensions: ['pdf'] } : { name: 'Imagem JPG', extensions: ['jpg', 'jpeg'] }]
  })
  if (choice.canceled || !choice.filePath) return
  preview.exporting = format
  sendState(preview)
  try {
    await writeFile(choice.filePath, await render(preview, format))
    preview.exporting = null
    showNotice(preview, `${label} salvo: ${path.basename(choice.filePath)}`)
  } catch (error) {
    preview.exporting = null
    showNotice(preview, `Não foi possível gerar o ${label}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** Shows the page at `width` CSS pixels. On a narrower screen it zooms out instead of squeezing the layout. */
function fit(preview: Preview, width: number): void {
  const { window } = preview
  const [outer] = window.getSize()
  const [content, height] = window.getContentSize()
  const area = screen.getDisplayMatching(window.getBounds()).workArea
  preview.width = width
  preview.zoom = Math.min(1, (area.width - (outer - content)) / width)
  preview.page.webContents.setZoomFactor(preview.zoom)
  window.setContentSize(Math.round(width * preview.zoom), height)
  const bounds = window.getBounds()
  if (bounds.x < area.x || bounds.x + bounds.width > area.x + area.width) {
    window.setPosition(area.x + Math.max(0, Math.round((area.width - bounds.width) / 2)), bounds.y)
  }
  window.setTitle(`${path.basename(preview.path)} · ${width} px`)
  layout(preview)
  sendState(preview)
}

/** Ctrl+R (Cmd+R) reloads the prototype from either part of the window. */
function reloadShortcut(contents: WebContents, preview: Preview): void {
  contents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && (input.control || input.meta) && !input.alt && input.key.toLowerCase() === 'r') {
      event.preventDefault()
      reload(preview)
    }
  })
}

/** Nothing in it may open windows, navigate away or embed other pages. */
function lockDown(contents: WebContents): void {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  // Not even in the browser: the address could carry data from the conversation.
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.on('will-redirect', (event) => event.preventDefault())
  contents.on('will-attach-webview', (event) => event.preventDefault())
}

/** Opens `prototypes/<name>.html` of the project in the isolated preview, or brings its window forward. */
export async function openPrototype(threadId: string, workspace: string, requested: string, options: PreviewOptions): Promise<void> {
  const project = prototypePath(requested)
  if (!project) throw new Error('Só arquivos .html dentro de prototypes/ abrem como protótipo.')
  const root = prototypeRoot(project)
  const where = root ? `${root}/${PROTOTYPES_DIR}` : PROTOTYPES_DIR
  const folder = await resolveInside(workspace, where).then((dir) => realpath(dir)).catch(() => null)
  if (!folder) throw new Error(`Este projeto não tem a pasta ${where}/.`)
  const name = path.basename(project)
  // Inside prototypes/, subfolders included: the page's relative links resolve from there.
  const inner = prototypeInner(project)
  const address = inner.split('/').map(encodeURIComponent).join('/')
  const file = await resolvePreviewRequest(folder, `/${address}`)
  if (!file) throw new Error('O protótipo não existe mais.')
  // Recursive: the screen and what it loads may sit in subfolders.
  await show({ kind: 'prototype', threadId, project, folder, file, address, name, options, recursive: true })
}

/**
 * Opens any other HTML file of the project in the same isolated window. It is served from its
 * own folder, subfolders included: what it loads from above that folder doesn't load.
 */
export async function openPage(threadId: string, workspace: string, requested: string, options: PreviewOptions): Promise<void> {
  if (typeof requested !== 'string' || !/\.html?$/i.test(requested)) throw new Error('Só arquivos .html abrem na prévia.')
  const project = requested.replace(/\\/g, '/')
  const real = await resolveInside(workspace, project).then((file) => realpath(file)).catch(() => null)
  if (!real) throw new Error('O arquivo não existe mais.')
  const folder = path.dirname(real)
  const name = path.basename(real)
  const address = encodeURIComponent(name)
  const file = await resolvePreviewRequest(folder, `/${address}`)
  if (!file) throw new Error('O arquivo não existe mais.')
  // Not recursive: the folder may be the whole project, node_modules included.
  await show({ kind: 'page', threadId, project, folder, file, address, name, options, recursive: false })
}

interface Showing {
  kind: Preview['kind']
  threadId: string
  /** The file as the project names it. */
  project: string
  /** The folder served: nothing outside it loads. */
  folder: string
  file: string
  /** The file's address inside `folder`, percent-encoded. */
  address: string
  name: string
  options: PreviewOptions
  /** Watch subfolders for changes too. */
  recursive: boolean
}

async function show({ kind, threadId, project, folder, file, address, name, options, recursive }: Showing): Promise<void> {
  const existing = previews.get(file)
  if (existing && !existing.window.isDestroyed()) {
    existing.threadId = threadId
    existing.options = options
    if (existing.window.isMinimized()) existing.window.restore()
    existing.window.focus()
    return
  }

  const pageSession = previewSession()
  const token = randomUUID()
  folders.set(token, folder)
  const window = new BrowserWindow({
    width: 1024,
    height: 860,
    minWidth: 360,
    minHeight: 240,
    title: name,
    icon: options.icon,
    backgroundColor: options.background,
    autoHideMenuBar: true,
    webPreferences: { preload: options.barPreload, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false }
  })
  window.setMenu(null)
  const page = new WebContentsView({
    webPreferences: { session: pageSession, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: false }
  })
  // The browser's own default: a prototype that sets no background is drawn on white.
  page.setBackgroundColor(PAGE_BACKGROUND)
  window.contentView.addChildView(page)
  const preview: Preview = { window, page, kind, threadId, path: project, width: DEFAULT_WIDTH, zoom: 1, options, blocked: new Set(), exporting: null, notice: '', noticeTimer: null }
  previews.set(file, preview)

  const contents = page.webContents
  // No UDP outside a proxy, and there is none: WebRTC can't reach a server either.
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  lockDown(contents)
  lockDown(window.webContents)
  reloadShortcut(contents, preview)
  reloadShortcut(window.webContents, preview)
  // The window shows the file's name, never the title the HTML sets.
  window.on('page-title-updated', (event) => event.preventDefault())
  // Zoom belongs to the page: set it again once the page exists, and after each reload.
  contents.on('did-finish-load', () => contents.setZoomFactor(preview.zoom))
  contents.on('console-message', (event) => {
    const refused = isCspRefusal(event.message) ? CSP_REFUSAL.exec(event.message) : null
    if (refused) noteBlocked(preview, refused[1])
  })
  // Each load starts over: a fixed page no longer warns.
  contents.on('did-start-loading', () => {
    if (preview.blocked.size === 0) return
    preview.blocked.clear()
    sendState(preview)
  })
  window.webContents.on('did-finish-load', () => sendState(preview))
  window.on('resize', () => layout(preview))

  // Reloads when the agent (or anyone) changes the file. Editors often write twice in a row.
  let timer: NodeJS.Timeout | null = null
  let watcher: FSWatcher | null = null
  try {
    watcher = watch(folder, { recursive }, (_event, changed) => {
      if (changed && path.basename(changed.toString()) !== name) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => reload(preview), RELOAD_DELAY_MS)
    })
    watcher.on('error', () => watcher?.close())
  } catch {
    watcher = null
  }

  window.on('closed', () => {
    if (timer) clearTimeout(timer)
    if (preview.noticeTimer) clearTimeout(preview.noticeTimer)
    watcher?.close()
    folders.delete(token)
    if (!contents.isDestroyed()) contents.close()
    if (previews.get(file) === preview) previews.delete(file)
  })

  fit(preview, DEFAULT_WIDTH)
  await Promise.all([
    window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(barHtml({ implement: kind === 'prototype' }))}`),
    contents.loadURL(`${PREVIEW_SCHEME}://${token}/${address}`)
  ])
}
