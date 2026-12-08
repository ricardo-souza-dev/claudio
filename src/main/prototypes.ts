import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { PROTOTYPES_DIR, type PrototypeListing } from '../shared/prototypes'
import { resolveInside } from './tools/builtin'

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

/** The screens in `prototypes/`, newest first, and whether the project has a DESIGN.md. */
export async function listPrototypes(workspace: string): Promise<PrototypeListing> {
  const folder = path.join(workspace, PROTOTYPES_DIR)
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
  const screens = await Promise.all(
    entries
      // A link could point anywhere; the window would refuse to serve it anyway.
      .filter((entry) => entry.isFile() && /\.html?$/i.test(entry.name))
      .map(async (entry) => {
        const info = await stat(path.join(folder, entry.name)).catch(() => null)
        return info ? { path: `${PROTOTYPES_DIR}/${entry.name}`, modified: Math.floor(info.mtimeMs / 1000) } : null
      })
  )
  const designMd = (await stat(path.join(workspace, 'DESIGN.md')).catch(() => null))?.isFile() ?? false
  return {
    screens: screens.filter((entry) => entry !== null).sort((a, b) => b.modified - a.modified || a.path.localeCompare(b.path)),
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
