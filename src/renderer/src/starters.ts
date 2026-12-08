import { INSTRUCTION_FILES } from '../../shared/instructions'

export type StarterIcon = 'map' | 'changes' | 'bug' | 'tests' | 'plan' | 'design'

/** A way to begin. The text only fills the message box: the person reviews it and sends. */
export interface Starter {
  icon: StarterIcon
  label: string
  text: string
}

/** A starter shown on its own row: it also says what it is for and which files come out. */
export interface FeaturedStarter extends Starter {
  description: string
  outputs: string[]
}

const EXPLAIN: Starter = {
  icon: 'map',
  label: 'Explique como o projeto está organizado',
  text: 'Explique como este projeto está organizado: as pastas principais, onde fica cada parte e como elas se conectam.'
}

const FIND_BUG: Starter = {
  icon: 'bug',
  label: 'Encontre a causa de um erro',
  text: 'Encontre a causa deste erro no código antes de propor uma correção. O erro: '
}

/**
 * Four ways to start, shaped by the project's state. `changes` is how many files Git sees
 * changed, or null outside a repository. Reviewing and testing what changed only make
 * sense when something did.
 */
export function welcomeStarters(changes: number | null): Starter[] {
  if (changes && changes > 0) {
    return [
      EXPLAIN,
      {
        icon: 'changes',
        label: changes === 1 ? 'Revise a alteração não commitada' : `Revise as ${changes} alterações não commitadas`,
        text: 'Revise as alterações ainda não commitadas: aponte erros, riscos e o que falta antes do commit.'
      },
      FIND_BUG,
      {
        icon: 'tests',
        label: 'Escreva testes para o que mudou',
        text: 'Escreva testes para as alterações ainda não commitadas, seguindo o padrão de testes do projeto.'
      }
    ]
  }
  return [
    EXPLAIN,
    {
      icon: 'plan',
      label: 'Planeje uma nova funcionalidade',
      text: 'Quero planejar uma nova funcionalidade. Antes de escrever código, faça as perguntas que faltarem e proponha um plano. A funcionalidade: '
    },
    FIND_BUG,
    {
      icon: 'tests',
      label: 'Encontre o que falta testar',
      text: 'Veja quais partes do projeto não têm testes e sugira por onde começar.'
    }
  ]
}

// The rules a model needs to write a good design system travel in the message itself,
// so the person sees them before sending. They are in Portuguese because they are the
// person's own words once sent. See docs/adr-0004-prototipos-de-tela.md.
const DESIGN_SYSTEM: FeaturedStarter = {
  icon: 'design',
  label: 'Crie o design system do projeto',
  description: 'Cores, tipografia e componentes premium que todo modelo segue.',
  outputs: ['DESIGN.md', 'design-system.html'],
  text: [
    'Crie o design system deste projeto.',
    '1. Descubra de onde partir, nesta ordem: o código de interface que já existe (variáveis CSS, configuração do Tailwind, arquivos de tema, componentes) e depois os anexos desta mensagem. Se o código e os anexos discordarem, pergunte qual vale. Se não houver nenhum dos dois, me pergunte com opções: o tom (sóbrio, caloroso ou técnico), a cor da marca, se houver, e se quero tema claro, escuro ou os dois.',
    "2. Escreva DESIGN.md na raiz, no formato DESIGN.md: tokens em YAML (colors, typography, spacing, rounded, motion, components) e as seções Overview, Colors, Typography, Layout, Elevation & Depth, Shapes, Motion, Voice & Content Strategy, Components e Do's and Don'ts, nessa ordem.",
    '3. Escreva prototypes/design-system.html: um único HTML, com CSS, JavaScript e SVG no próprio arquivo e nada carregado da internet. Mostre tipografia, cores, botões, campos, tabela, etiquetas de status, cards e os estados vazio, carregando e erro, funcionando em 390, 768 e 1440 px.',
    '4. O acabamento é premium: uma família tipográfica com escala clara e números tabulares; espaçamento numa escala de 4 ou 8 px; neutros com leve tom, uma cor de ação e no máximo uma de destaque; contraste WCAG AA; bordas de 1 px e sombras suaves; conteúdo realista em português; hover e foco visível; um só conjunto de ícones; transições curtas que respeitem prefers-reduced-motion. Nada de gradiente roxo, emoji no lugar de ícone ou card dentro de card.',
    '5. Não altere nenhum outro arquivo. No fim, liste as escolhas que fez e o que ficou em aberto.'
  ].join('\n\n')
}

/** The same request as the welcome card, for the Design tab's "Criar design system". */
export const DESIGN_SYSTEM_REQUEST = DESIGN_SYSTEM.text

// Files and folders at the root that say the project has, or builds, a screen. Simple on
// purpose: a wrong guess costs one card, and a project with nothing to design (an API, a
// CLI) is better off without it.
const INTERFACE_FILES = [
  /^index\.html?$/i,
  /\.(css|scss|sass|less)$/i,
  /^(tailwind|vite|next|nuxt|svelte|astro|remix|quasar|vue|electron\.vite|postcss|uno|panda)\.config\.[cm]?[jt]s$/i,
  /^gatsby-config\.[cm]?[jt]s$/i,
  /^(angular|components|ionic\.config)\.json$/i,
  /^capacitor\.config\.(json|[cm]?[jt]s)$/i,
  /^metro\.config\.[cm]?js$/i,
  /^pubspec\.yaml$/i
]
const INTERFACE_FOLDERS = /^(public|components|pages|src-tauri|[^/]+\.xcodeproj)\/$/i
// What a project holds before any code: a README, a license, instructions, editor settings.
const META_ENTRY = /^(readme|license|licence|changelog|contributing)(\.[a-z]+)?$|^\.[^/]+\/?$|^(agents|claude|gemini)\.md$|^docs\/$/i
// Root folders never worth opening to look for an app: dependencies, builds, scripts.
const SKIPPED_FOLDERS = /^(node_modules|vendor|dist|build|out|target|coverage|tmp|temp|scripts|infra)\/$/i
const MAX_INSPECTED_FOLDERS = 40

/** The last part of a listed path, keeping the slash that marks a folder. */
function nameOf(entry: string): string {
  const folder = entry.endsWith('/')
  const path = folder ? entry.slice(0, -1) : entry
  const name = path.slice(path.lastIndexOf('/') + 1)
  return folder ? `${name}/` : name
}

function looksLikeInterface(entries: string[]): boolean {
  return entries.some((entry) => {
    const name = nameOf(entry)
    return name.endsWith('/') ? INTERFACE_FOLDERS.test(name) : INTERFACE_FILES.some((pattern) => pattern.test(name))
  })
}

/**
 * Root folders whose own entries may show an interface, as the apps of a monorepo do.
 * Paths without the trailing slash, ready to list.
 */
export function foldersToInspect(entries: string[]): string[] {
  return entries
    .filter((entry) => entry.endsWith('/') && !META_ENTRY.test(entry) && !SKIPPED_FOLDERS.test(entry))
    .slice(0, MAX_INSPECTED_FOLDERS)
    .map((entry) => entry.slice(0, -1))
}

/**
 * The design system card, when it fits: the root has no DESIGN.md yet, and the project
 * is empty or shows an interface, at the root or one folder down (`nested`, the entries
 * of `foldersToInspect`). `entries` is the root listing, null while it loads, so the card
 * never shows and then vanishes. Work in progress does not hide it: almost every project
 * has some.
 */
export function designSystemStarter(entries: string[] | null, nested: string[] = []): FeaturedStarter | null {
  if (!entries) return null
  if (entries.some((entry) => entry.toLowerCase() === 'design.md')) return null
  const empty = entries.every((entry) => META_ENTRY.test(entry))
  return empty || looksLikeInterface(entries) || looksLikeInterface(nested) ? DESIGN_SYSTEM : null
}

/** The instruction files among the entries of the project's root, in the order models read them. */
export function instructionFilesIn(entries: string[]): string[] {
  const present = new Set(entries)
  return INSTRUCTION_FILES.filter((name) => present.has(name))
}

export function toolCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'ferramenta' : 'ferramentas'}`
}
