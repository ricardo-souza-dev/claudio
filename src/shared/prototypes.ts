/** Screen prototypes: one self-contained HTML file per screen. See docs/adr-0004-prototipos-de-tela.md. */
export const PROTOTYPES_DIR = 'prototypes'

/** The widths the preview window offers, in CSS pixels. */
export const PROTOTYPE_WIDTHS = [
  { label: 'Celular', width: 390 },
  { label: 'Tablet', width: 768 },
  { label: 'Desktop', width: 1440 }
] as const

export interface PrototypeEntry {
  /**
   * Relative to the project, with forward slashes: `prototypes/login.html`, or
   * `web/prototypes/login.html` for a repository inside the project.
   */
  path: string
  /** Last change, in epoch seconds. */
  modified: number
  /** The DESIGN.md that applies: its repository's, else the project's. */
  design: string | null
}

export interface PrototypeListing {
  screens: PrototypeEntry[]
  /** Whether the project has a DESIGN.md at its root. */
  designMd: boolean
}

/**
 * The project path of a prototype a tool wrote, or null when the path is anything else.
 * Accepts the shapes models write (`./prototypes/x.html`, backslashes), in the project's
 * `prototypes/` or in one under a subfolder (a repository inside the project), and nothing
 * that climbs out.
 */
export function prototypePath(requested: unknown): string | null {
  if (typeof requested !== 'string') return null
  const parts = requested.trim().replace(/\\/g, '/').split('/').filter((part) => part && part !== '.')
  const at = parts.indexOf(PROTOTYPES_DIR)
  if (at < 0 || at > parts.length - 2 || parts.some((part) => part === '..')) return null
  return /^[^/]+\.html?$/i.test(parts.at(-1)!) ? parts.join('/') : null
}

/** The folder that holds the screen's `prototypes/`: '' for the project, `web` for `web/prototypes/a.html`. */
export function prototypeRoot(path: string): string {
  const parts = path.split('/')
  return parts.slice(0, parts.indexOf(PROTOTYPES_DIR)).join('/')
}

/** The screen inside its `prototypes/`, subfolders included: `fechamento/dre.html` for `web/prototypes/fechamento/dre.html`. */
export function prototypeInner(path: string): string {
  const parts = path.split('/')
  return parts.slice(parts.indexOf(PROTOTYPES_DIR) + 1).join('/')
}

/** What to show beside the name: the folders around it, or nothing for a screen right in the project's `prototypes/`. */
export function prototypePlace(path: string): string {
  const folder = path.slice(0, Math.max(0, path.lastIndexOf('/')))
  return folder === PROTOTYPES_DIR ? '' : folder
}

// What a page loads by itself: scripts, styles, images, frames, media, CSS url() and @import.
// Plain links (<a href>) are left out: they only matter on a click, and navigation is blocked anyway.
const LOADED_FROM = [
  /<(?:script|img|iframe|source|video|audio|embed|track|input)\b[^>]*?\ssrc\s*=\s*["']?((?:https?:)?\/\/[^\s"'>]+)/gi,
  /<link\b[^>]*?\shref\s*=\s*["']?((?:https?:)?\/\/[^\s"'>]+)/gi,
  /url\(\s*["']?((?:https?:)?\/\/[^\s"')]+)/gi,
  /@import\s+["']((?:https?:)?\/\/[^"']+)/gi
]

/** The hosts a prototype tries to load from. The preview blocks all of them, so the page shows without them. */
export function externalHosts(html: string): string[] {
  const hosts = new Set<string>()
  for (const pattern of LOADED_FROM) {
    for (const match of html.matchAll(pattern)) {
      try {
        hosts.add(new URL(match[1].startsWith('//') ? `https:${match[1]}` : match[1]).host)
      } catch {
        // Not a URL after all: nothing loads from it either.
      }
    }
  }
  return [...hosts]
}

/** Added to a write_file or edit_file result when the prototype it touched depends on the network. */
export function externalResourcesNote(hosts: string[]): string {
  return `[The prototype preview has no network, so nothing from ${hosts.join(', ')} will load and the page shows without it. Replace those resources: write the CSS in the file instead of a CDN or Tailwind's play script, use system fonts or fonts embedded as data:, and inline SVG for icons and images.]`
}

/** The screen's name as people say it: `prototypes/tela-login.html` is "tela-login". */
export function prototypeName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1).replace(/\.html?$/i, '')
}

/** The ready-made request "Implementar no projeto" leaves in the message box, for the person to review. */
export function implementRequest(path: string, design: string | null): string {
  return [
    `Implemente no código real do projeto a tela do protótipo ${path}.`,
    `1. Leia ${path}${design ? ` e o ${design}` : ''} antes de escrever. Use a tecnologia, os componentes e os estilos que o projeto já tem; o HTML do protótipo é a referência visual, não código para copiar.`,
    '2. Mantenha o que o protótipo mostra: os mesmos estados (hover, foco, desabilitado, vazio, carregando e erro) e a mesma reorganização em 390, 768 e 1440 px.',
    '3. Não altere o protótipo. No fim, diga onde a tela ficou e o que não foi possível reproduzir.'
  ].join('\n\n')
}
