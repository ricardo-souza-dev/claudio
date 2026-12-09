import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { PROTOTYPES_DIR, type PrototypeListing } from '../shared/prototypes'
import { resolveInside, SKIPPED_DIRS } from './tools/builtin'

/** Served only to the preview window, which only ever loads prototypes. */
export const PREVIEW_SCHEME = 'claudio-prototype'

/**
 * Sent with every response, on top of the blocked network: the page may run its own
 * scripts and styles, and nothing it does can reach a server or post a form.
 */
export const PREVIEW_CSP = [
  "default-src 'self' data: blob:",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:",
  "style-src 'self' 'unsafe-inline' data:",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "object-src 'none'"
].join('; ')

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf'
}

/** What the preview may serve. Anything else (a `.env` beside the screens, say) is refused. */
export function previewType(file: string): string | null {
  return TYPES[path.extname(file).toLowerCase()] ?? null
}

const isFile = async (file: string): Promise<boolean> => (await stat(file).catch(() => null))?.isFile() ?? false

/** How far below the project a `prototypes/` is looked for: `web/prototypes` is 1, `apps/web/prototypes` 2. */
const PROTOTYPE_SCAN_DEPTH = 3
const MAX_PROTOTYPE_ROOTS = 50

/**
 * The folders that hold a `prototypes/`: the project's own, and those of subfolders such as a
 * submodule or one repository among several. Only folders are read, never Git, so the Design
 * tab doesn't wait for it. Hidden and build folders are skipped, and links are not followed.
 */
export async function findPrototypeRoots(workspace: string): Promise<string[]> {
  const roots: string[] = []
  const scan = async (relative: string, depth: number): Promise<void> => {
    const entries = await readdir(path.join(workspace, relative), { withFileTypes: true }).catch(() => [])
    const folders = entries.filter((entry) => entry.isDirectory())
    if (folders.some((entry) => entry.name === PROTOTYPES_DIR) && roots.length < MAX_PROTOTYPE_ROOTS) roots.push(relative)
    if (depth >= PROTOTYPE_SCAN_DEPTH) return
    await Promise.all(
      folders
        .filter((entry) => entry.name !== PROTOTYPES_DIR && !entry.name.startsWith('.') && !SKIPPED_DIRS.has(entry.name))
        .map((entry) => scan(relative ? `${relative}/${entry.name}` : entry.name, depth + 1))
    )
  }
  await scan('', 0)
  return roots
}

/** How many folders down inside a `prototypes/` screens are looked for: `fechamento/dre.html` is 1. */
const SCREEN_SCAN_DEPTH = 3
const MAX_SCREENS = 500

/** The HTML files of a `prototypes/` folder, relative to it, subfolders included. */
async function screensIn(folder: string): Promise<string[]> {
  const found: string[] = []
  const scan = async (relative: string, depth: number): Promise<void> => {
    const entries = await readdir(path.join(folder, relative), { withFileTypes: true }).catch(() => [])
    const name = (entry: { name: string }): string => (relative ? `${relative}/${entry.name}` : entry.name)
    // A link could point anywhere; the window would refuse to serve it anyway.
    for (const entry of entries) if (entry.isFile() && /\.html?$/i.test(entry.name) && found.length < MAX_SCREENS) found.push(name(entry))
    if (depth >= SCREEN_SCAN_DEPTH) return
    await Promise.all(
      entries
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !SKIPPED_DIRS.has(entry.name))
        .map((entry) => scan(name(entry), depth + 1))
    )
  }
  await scan('', 0)
  return found
}

/** The screens in each `prototypes/` of the project, newest first, and whether the project has a DESIGN.md. */
export async function listPrototypes(workspace: string): Promise<PrototypeListing> {
  const designMd = await isFile(path.join(workspace, 'DESIGN.md'))
  const lists = await Promise.all(
    (await findPrototypeRoots(workspace)).map(async (root) => {
      const folder = path.join(workspace, root, PROTOTYPES_DIR)
      const screens = await screensIn(folder)
      if (screens.length === 0) return []
      const own = root ? `${root}/DESIGN.md` : 'DESIGN.md'
      const design = root && (await isFile(path.join(workspace, root, 'DESIGN.md'))) ? own : designMd ? 'DESIGN.md' : null
      const prefix = root ? `${root}/${PROTOTYPES_DIR}` : PROTOTYPES_DIR
      return Promise.all(
        screens.map(async (inner) => {
          const info = await stat(path.join(folder, inner)).catch(() => null)
          return info ? { path: `${prefix}/${inner}`, modified: Math.floor(info.mtimeMs / 1000), design } : null
        })
      )
    })
  )
  return {
    screens: lists.flat().filter((entry) => entry !== null).sort((a, b) => b.modified - a.modified || a.path.localeCompare(b.path)),
    designMd
  }
}

/**
 * The file a preview request names, inside `folder` (the project's `prototypes/`), or null.
 * `pathname` is the URL's, still percent-encoded.
 */
export async function resolvePreviewRequest(folder: string, pathname: string): Promise<string | null> {
  let relative: string
  try {
    relative = decodeURIComponent(pathname).replace(/^\/+/, '')
  } catch {
    return null
  }
  if (!relative || relative.includes('\0') || !previewType(relative)) return null
  try {
    const file = await resolveInside(folder, relative)
    return (await stat(file)).isFile() ? file : null
  } catch {
    return null
  }
}

/** Only the preview's own scheme and inline data leave the page. Everything else is cancelled. */
export function allowedPreviewUrl(url: string): boolean {
  return url.startsWith(`${PREVIEW_SCHEME}:`) || url.startsWith('data:') || url.startsWith('blob:')
}
