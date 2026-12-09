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
 * that climbs out. Which subfolders count is for the main process to check.
 */
export function prototypePath(requested: unknown): string | null {
  if (typeof requested !== 'string') return null
  const parts = requested.trim().replace(/\\/g, '/').split('/').filter((part) => part && part !== '.')
  if (parts.length < 2 || parts.at(-2) !== PROTOTYPES_DIR || parts.some((part) => part === '..')) return null
  return /^[^/]+\.html?$/i.test(parts.at(-1)!) ? parts.join('/') : null
}

/** The folder that holds the screen's `prototypes/`: '' for the project, `web` for `web/prototypes/a.html`. */
export function prototypeRoot(path: string): string {
  return path.split('/').slice(0, -2).join('/')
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
