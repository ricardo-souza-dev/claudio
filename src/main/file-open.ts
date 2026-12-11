import { stat } from 'node:fs/promises'
import path from 'node:path'
import { BrowserWindow, shell } from 'electron'
import { canOpenExternally, canPreviewFile, type FileOpenMode } from '../shared/types'

const previews = new Map<string, BrowserWindow>()

function openWebLink(url: string): void {
  if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
}

function preview(file: string, options: { icon: string; background: string }): void {
  const open = previews.get(file)
  if (open && !open.isDestroyed()) {
    if (open.isMinimized()) open.restore()
    open.focus()
    return
  }
  const viewer = new BrowserWindow({
    width: 980,
    height: 860,
    title: path.basename(file),
    icon: options.icon,
    backgroundColor: options.background,
    autoHideMenuBar: true,
    // No preload: the page gets no access to the app. Plugins only for the PDF viewer.
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, plugins: true }
  })
  previews.set(file, viewer)
  viewer.on('closed', () => previews.delete(file))
  viewer.on('page-title-updated', (event) => event.preventDefault())
  // Links inside the document (a PDF's, for example) open in the browser, never in this window.
  viewer.webContents.setWindowOpenHandler(({ url }) => {
    openWebLink(url)
    return { action: 'deny' }
  })
  viewer.webContents.on('will-navigate', (event, url) => {
    event.preventDefault()
    openWebLink(url)
  })
  void viewer.loadFile(file)
}

/** `file` is already resolved inside the project. */
export async function openProjectFile(file: string, mode: FileOpenMode, options: { icon: string; background: string }): Promise<void> {
  const info = await stat(file).catch(() => null)
  // A folder is shown by opening it; a file, by selecting it in its folder.
  if (mode === 'folder' && info?.isDirectory()) {
    const problem = await shell.openPath(file)
    if (problem) throw new Error(problem)
    return
  }
  if (!info?.isFile()) throw new Error('O arquivo não existe mais.')
  if (mode === 'folder') {
    shell.showItemInFolder(file)
  } else if (mode === 'preview') {
    if (!canPreviewFile(file)) throw new Error('Este tipo de arquivo não tem visualização no app.')
    preview(file, options)
  } else {
    if (!canOpenExternally(file)) throw new Error('Por segurança, só documentos podem ser abertos no app padrão. Use “Mostrar na pasta”.')
    const problem = await shell.openPath(file)
    if (problem) throw new Error(problem)
  }
}
