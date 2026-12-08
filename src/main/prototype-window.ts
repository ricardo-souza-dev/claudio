import { randomUUID } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { BrowserWindow, Menu, protocol, screen, session, type MenuItemConstructorOptions, type Session } from 'electron'
import { PROTOTYPE_WIDTHS, PROTOTYPES_DIR, prototypePath } from '../shared/prototypes'
import { allowedPreviewUrl, PREVIEW_CSP, PREVIEW_SCHEME, previewType, resolvePreviewRequest } from './prototypes'
import { resolveInside } from './tools/builtin'

// The window renders HTML a model wrote, so it shares nothing with the app: its own
// in-memory session (no `persist:`), no preload, no network. See docs/adr-0004-prototipos-de-tela.md.
const PARTITION = 'claudio-prototypes'
const RELOAD_DELAY_MS = 150
const DEFAULT_WIDTH = 1440

export interface PreviewOptions {
  icon: string
  background: string
  /** "Implementar no projeto": leave the request in that conversation's message box. */
  onImplement(threadId: string, path: string): void
}

interface Preview {
  window: BrowserWindow
  /** The conversation that opened it last: "Implementar no projeto" goes there. */
  threadId: string
  /** `prototypes/<name>.html`, as the project names it. */
  path: string
  width: number
  zoom: number
  options: PreviewOptions
}

/** Each window's URL host is a random token that maps to the project's `prototypes/` folder. */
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
    if (!file) return notFound('Arquivo não encontrado em prototypes/.')
    const body = await readFile(file).catch(() => null)
    if (!body) return notFound('O arquivo não pôde ser lido.')
    return new Response(new Uint8Array(body), {
      headers: { 'content-type': previewType(file) ?? 'application/octet-stream', 'content-security-policy': PREVIEW_CSP, 'cache-control': 'no-store' }
    })
  })
  // Every request that is not the preview's own file is cancelled, WebSocket included.
  ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !allowedPreviewUrl(details.url) }))
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
  ses.setDevicePermissionHandler(() => false)
  ses.on('will-download', (event) => event.preventDefault())
  configured = ses
  return ses
}

/** Shows the page at `width` CSS pixels. On a narrower screen it zooms out instead of squeezing the layout. */
function fit(preview: Preview, width: number): void {
  const { window } = preview
  const [outer] = window.getSize()
  const [content, height] = window.getContentSize()
  const area = screen.getDisplayMatching(window.getBounds()).workArea
  preview.width = width
  preview.zoom = Math.min(1, (area.width - (outer - content)) / width)
  window.webContents.setZoomFactor(preview.zoom)
  window.setContentSize(Math.round(width * preview.zoom), height)
  const bounds = window.getBounds()
  if (bounds.x < area.x || bounds.x + bounds.width > area.x + area.width) {
    window.setPosition(area.x + Math.max(0, Math.round((area.width - bounds.width) / 2)), bounds.y)
  }
  const scale = preview.zoom < 1 ? ` (${Math.round(preview.zoom * 100)}%)` : ''
  window.setTitle(`${path.basename(preview.path)} · ${width} px${scale}`)
  buildMenu(preview)
}

function buildMenu(preview: Preview): void {
  const template: MenuItemConstructorOptions[] = [
    ...PROTOTYPE_WIDTHS.map(({ label, width }) => ({
      label: `${preview.width === width ? '● ' : ''}${label} ${width}`,
      click: () => fit(preview, width)
    })),
    { label: 'Recarregar', accelerator: 'CmdOrCtrl+R', click: () => preview.window.webContents.reloadIgnoringCache() },
    { label: 'Implementar no projeto', click: () => preview.options.onImplement(preview.threadId, preview.path) }
  ]
  preview.window.setMenu(Menu.buildFromTemplate(template))
}

/** Opens `prototypes/<name>.html` of the project in the isolated preview, or brings its window forward. */
export async function openPrototype(threadId: string, workspace: string, requested: string, options: PreviewOptions): Promise<void> {
  const project = prototypePath(requested)
  if (!project) throw new Error('Só arquivos .html dentro de prototypes/ abrem como protótipo.')
  const folder = await resolveInside(workspace, PROTOTYPES_DIR).then((dir) => realpath(dir)).catch(() => null)
  if (!folder) throw new Error('Este projeto não tem a pasta prototypes/.')
  const name = path.basename(project)
  const file = await resolvePreviewRequest(folder, `/${encodeURIComponent(name)}`)
  if (!file) throw new Error('O protótipo não existe mais.')

  const existing = previews.get(file)
  if (existing && !existing.window.isDestroyed()) {
    existing.threadId = threadId
    existing.options = options
    if (existing.window.isMinimized()) existing.window.restore()
    existing.window.focus()
    return
  }

  const token = randomUUID()
  folders.set(token, folder)
  const window = new BrowserWindow({
    width: 1024,
    height: 860,
    title: name,
    icon: options.icon,
    backgroundColor: options.background,
    // The menu bar holds the widths and actions: the page itself never gets app controls.
    autoHideMenuBar: false,
    webPreferences: { session: previewSession(), sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: false }
  })
  const preview: Preview = { window, threadId, path: project, width: DEFAULT_WIDTH, zoom: 1, options }
  previews.set(file, preview)

  // No UDP outside a proxy, and there is none: WebRTC can't reach a server either.
  window.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  // The window shows the file's name, never the title the HTML sets.
  window.on('page-title-updated', (event) => event.preventDefault())
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  // Not even in the browser: the address could carry data from the conversation.
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.on('will-redirect', (event) => event.preventDefault())
  window.webContents.on('will-attach-webview', (event) => event.preventDefault())
  // Zoom belongs to the page: set it again once the page exists, and after each reload.
  window.webContents.on('did-finish-load', () => window.webContents.setZoomFactor(preview.zoom))

  // Reloads when the agent (or anyone) changes the file. Editors often write twice in a row.
  let timer: NodeJS.Timeout | null = null
  let watcher: FSWatcher | null = null
  try {
    watcher = watch(folder, (_event, changed) => {
      if (changed && path.basename(changed.toString()) !== name) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        if (!window.isDestroyed()) window.webContents.reloadIgnoringCache()
      }, RELOAD_DELAY_MS)
    })
    watcher.on('error', () => watcher?.close())
  } catch {
    watcher = null
  }

  window.on('closed', () => {
    if (timer) clearTimeout(timer)
    watcher?.close()
    folders.delete(token)
    if (previews.get(file) === preview) previews.delete(file)
  })

  fit(preview, DEFAULT_WIDTH)
  await window.loadURL(`${PREVIEW_SCHEME}://${token}/${encodeURIComponent(name)}`)
}
