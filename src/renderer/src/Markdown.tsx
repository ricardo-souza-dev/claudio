import { AlertTriangle, Check, Copy, Eye, FolderOpen, Play, SquareArrowOutUpRight } from 'lucide-react'
import { createContext, isValidElement, memo, useContext, useEffect, useState, type ReactNode } from 'react'
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { canOpenExternally, fileLinkAction, type FileOpenMode } from '../../shared/types'
import { fileLook } from './FileIcon'
import { remoteErrorMessage } from './format'
import { api } from './store'

function textContent(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textContent).join('')
  if (node && typeof node === 'object' && 'props' in node) return textContent((node.props as { children?: ReactNode }).children)
  return ''
}

export interface FileLinks {
  /** The conversation whose project the links point into. */
  threadId: string
  /** Shows a text or code file in the app's viewer. */
  view(path: string): void
}

/** Provided only when the conversation has a project. */
export const FileLinkContext = createContext<FileLinks | null>(null)

/** The project path a link points to, or null for web addresses and anchors. */
function localPath(href: string | undefined): string | null {
  if (!href || href.startsWith('#')) return null
  let target = href
  if (/^file:/i.test(href)) {
    try {
      target = decodeURIComponent(new URL(href).pathname).replace(/^\/([A-Za-z]:)/, '$1')
    } catch {
      return null
    }
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^[A-Za-z]:[\\/]/.test(href)) {
    return null
  } else {
    try {
      target = decodeURIComponent(href.split('#')[0])
    } catch {
      target = href.split('#')[0]
    }
  }
  return target.trim() || null
}

interface HastNode {
  type: string
  tagName?: string
  value?: string
  properties?: { href?: unknown; dataFileCard?: unknown; dataFilePath?: unknown }
  children?: HastNode[]
}

function isFileLink(node: HastNode): boolean {
  return node.tagName === 'a' && typeof node.properties?.href === 'string' && localPath(node.properties.href) !== null
}

// One path with a file extension and no spaces, maybe absolute: `docs/report.pdf`, `C:\proj\a.ts`.
const PATH_LIKE = /^(?:[A-Za-z]:[\\/]|\.{0,2}[\\/])?(?:[^\s\\/:*?"<>|`]+[\\/])*[^\s\\/:*?"<>|`]+\.[A-Za-z0-9]{1,10}$/

/**
 * Inline code that may name a project file. Models often write a file as `code` instead of a link;
 * whether it really is a file is only known once the main process looks (CodePath).
 */
function codePath(node: HastNode): string | null {
  if (node.tagName !== 'code' || node.children?.length !== 1 || node.children[0].type !== 'text') return null
  const text = node.children[0].value?.trim() ?? ''
  return text.length <= 500 && PATH_LIKE.test(text) ? text : null
}

function isPathCode(node: HastNode): boolean {
  return typeof node.properties?.dataFilePath === 'string'
}

function linksToFile(node: HastNode): boolean {
  return isFileLink(node) || (node.children?.some(linksToFile) ?? false)
}

const TRAILING_EMOJI = /(?:\p{Extended_Pictographic}\uFE0F?\s*)+$/u
const ONLY_DECORATION = /^[\s\p{Extended_Pictographic}\uFE0F:–—-]*$/u

/** The file link a paragraph holds by itself, maybe in bold or beside an emoji. Null if there is other text. */
function loneFileLink(paragraph: HastNode): HastNode | null {
  let found: HastNode | null = null
  const visit = (node: HastNode): boolean => {
    if (node.type === 'text') return ONLY_DECORATION.test(node.value ?? '')
    if (isFileLink(node) || isPathCode(node)) {
      if (found) return false
      found = node
      return true
    }
    if (node.tagName !== 'strong' && node.tagName !== 'em') return false
    return (node.children ?? []).every(visit)
  }
  return (paragraph.children ?? []).every(visit) ? found : null
}

/**
 * A link alone in its paragraph becomes a card; one inside a sentence stays inline.
 * Models often put an emoji like 📄 before a file link, and both already show the file's icon.
 */
function markFileLinks() {
  // Code blocks and code already inside a link stay as they are.
  const markPaths = (node: HastNode): void => {
    if (node.tagName === 'pre' || node.tagName === 'a') return
    const path = codePath(node)
    if (path) node.properties = { ...node.properties, dataFilePath: path }
    node.children?.forEach(markPaths)
  }
  const visit = (node: HastNode): void => {
    if (node.tagName === 'p') {
      const lone = loneFileLink(node)
      if (lone) lone.properties = { ...lone.properties, dataFileCard: true }
    }
    node.children?.forEach((child, index) => {
      const before = node.children?.[index - 1]
      if (before?.type === 'text' && before.value && linksToFile(child)) before.value = before.value.replace(TRAILING_EMOJI, '')
      visit(child)
    })
  }
  return (tree: HastNode): void => {
    markPaths(tree)
    visit(tree)
  }
}

const fileLinkPlugins = [markFileLinks]

function splitPath(path: string): { name: string; folder: string } {
  const parts = path.split(/[\\/]/)
  const name = parts.pop() || path
  return { name, folder: parts.filter((part) => part && part !== '.').join('/') }
}

function useOpenFile(files: FileLinks, path: string) {
  const [problem, setProblem] = useState<string | null>(null)
  const open = (mode: FileOpenMode | 'text'): void => {
    setProblem(null)
    if (mode === 'text') files.view(path)
    else api.project.open(files.threadId, path, mode).catch((error: unknown) => setProblem(remoteErrorMessage(error)))
  }
  return { problem, open }
}

const ACTION_LABEL = { preview: 'Visualizar', text: 'Ver conteúdo', external: 'Abrir' } as const

function FileCard({ files, path }: { files: FileLinks; path: string }) {
  const { problem, open } = useOpenFile(files, path)
  const { name, folder } = splitPath(path)
  const { Icon, tone } = fileLook(name)
  const action = fileLinkAction(name)
  const label = ACTION_LABEL[action]
  return (
    <span className={`file-link${problem ? ' failed' : ''}`}>
      <button className="file-link-main" title={problem ?? `${label}: ${path}`} onClick={() => open(action)}>
        <Icon size={20} className={`file-icon tone-${tone}`} aria-hidden />
        <span className="file-link-text">
          <span className="file-link-name">{name}</span>
          <span className="file-link-dir">{problem ?? (folder || 'pasta do projeto')}</span>
        </span>
        <span className="file-link-action">
          {action === 'external' ? <SquareArrowOutUpRight size={13} aria-hidden /> : <Eye size={13} aria-hidden />} {label}
        </span>
      </button>
      {action !== 'external' && canOpenExternally(name) && (
        <button className="icon-button" aria-label="Abrir no app padrão" title="Abrir no app padrão" onClick={() => open('external')}>
          <SquareArrowOutUpRight size={13} />
        </button>
      )}
      <button className="icon-button" aria-label="Mostrar na pasta" title="Mostrar na pasta" onClick={() => open('folder')}>
        <FolderOpen size={13} />
      </button>
    </span>
  )
}

/** A file named inside a sentence: opens like the card, without breaking the line. */
function InlineFileLink({ files, path, children }: { files: FileLinks; path: string; children?: ReactNode }) {
  const { problem, open } = useOpenFile(files, path)
  const { name } = splitPath(path)
  const { Icon, tone } = fileLook(name)
  const action = fileLinkAction(name)
  return (
    <button className={`file-inline${problem ? ' failed' : ''}`} title={problem ?? `${ACTION_LABEL[action]}: ${path}`} onClick={() => open(action)}>
      <Icon size={13} className={`file-icon tone-${tone}`} aria-hidden />
      {children}
    </button>
  )
}

// Files known to exist, per conversation. A path that wasn't a file is asked again next time it
// appears on screen, since the agent may create it later.
const confirmedFiles = new Set<string>()
const pendingChecks = new Map<string, Promise<boolean>>()
let batch: { threadId: string; path: string; resolve(exists: boolean): void }[] = []

/** Every path rendered in one pass goes to the main process in one request per conversation. */
function flushChecks(): void {
  const current = batch
  batch = []
  const byThread = new Map<string, typeof current>()
  for (const entry of current) byThread.set(entry.threadId, [...(byThread.get(entry.threadId) ?? []), entry])
  for (const [threadId, entries] of byThread) {
    for (let start = 0; start < entries.length; start += 50) {
      const chunk = entries.slice(start, start + 50)
      api.project
        .existingFiles(threadId, chunk.map((entry) => entry.path))
        .then((found) => chunk.forEach((entry) => entry.resolve(found.includes(entry.path))))
        .catch(() => chunk.forEach((entry) => entry.resolve(false)))
    }
  }
}

function fileExists(threadId: string, path: string): Promise<boolean> {
  const key = `${threadId}\n${path}`
  if (confirmedFiles.has(key)) return Promise.resolve(true)
  let check = pendingChecks.get(key)
  if (!check) {
    check = new Promise<boolean>((resolve) => {
      if (!batch.length) queueMicrotask(flushChecks)
      batch.push({ threadId, path, resolve })
    }).then((exists) => {
      pendingChecks.delete(key)
      if (exists) confirmedFiles.add(key)
      return exists
    })
    pendingChecks.set(key, check)
  }
  return check
}

/** Inline code naming a project file opens it like a link; anything else stays plain code. */
function CodePath({ path, card, children }: { path: string; card: boolean; children?: ReactNode }) {
  const files = useContext(FileLinkContext)
  const threadId = files?.threadId
  const [exists, setExists] = useState(() => !!threadId && confirmedFiles.has(`${threadId}\n${path}`))
  useEffect(() => {
    if (!threadId) return
    let live = true
    void fileExists(threadId, path).then((found) => live && setExists(found))
    return () => { live = false }
  }, [threadId, path])
  const code = <code>{children}</code>
  if (!files || !exists) return code
  return card ? <FileCard files={files} path={path} /> : <InlineFileLink files={files} path={path}>{code}</InlineFileLink>
}

function Link({ href, card, children }: { href?: string; card: boolean; children?: ReactNode }) {
  const files = useContext(FileLinkContext)
  const path = localPath(href)
  if (files && path) return card ? <FileCard files={files} path={path} /> : <InlineFileLink files={files} path={path}>{children}</InlineFileLink>
  return (
    <a
      href={href}
      title={href}
      onClick={(event) => {
        event.preventDefault()
        if (href) void api.system.openExternal(href)
      }}
    >
      {children}
    </a>
  )
}

// Paths on this computer stay as written, so they can be shown as project files.
const urlTransform = (url: string): string => (/^(file:|[A-Za-z]:[\\/])/i.test(url) ? url : defaultUrlTransform(url))

/** Provided only where a command may be run: finished answers in a project. */
export const RunCommandContext = createContext<((command: string) => Promise<void>) | null>(null)

const SHELL_LANGUAGES = /^(powershell|pwsh|ps1|cmd|bat|batch|sh|bash|zsh|shell)$/i
// Models often leave the language out. Only an unmistakable command line counts then.
const COMMAND_START = /^(\.{1,2}[\\/]\S|(cd|npm|npx|pnpm|yarn|node|git|go|python|pip|cargo|dotnet|docker) )/

function isCommand(node: ReactNode, text: string): boolean {
  const className = isValidElement<{ className?: string }>(node) ? node.props.className : undefined
  // Control characters would act as keystrokes the reader cannot see.
  if (!text.trim() || /[\x00-\x08\x0b-\x1f\x7f]/.test(text)) return false
  const language = /language-(\S+)/.exec(className ?? '')?.[1]
  return language ? SHELL_LANGUAGES.test(language) : COMMAND_START.test(text)
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'error'>('idle')
  const [runError, setRunError] = useState(false)
  const runCommand = useContext(RunCommandContext)
  const text = textContent(children).replace(/\n$/, '')
  const copy = async (): Promise<void> => {
    try {
      await api.system.copyText(text)
      setStatus('copied')
    } catch {
      setStatus('error')
    }
    setTimeout(() => setStatus('idle'), 1500)
  }
  return (
    <div className="code-block">
      {runCommand && isCommand(children, text) && (
        <button
          className="code-copy code-run"
          aria-label="Executar no terminal"
          title={runError ? 'Não foi possível executar' : 'Executar em um novo terminal (sem sandbox)'}
          onClick={() => {
            setRunError(false)
            void runCommand(text).catch(() => setRunError(true))
          }}
        >
          {runError ? <AlertTriangle size={13} /> : <Play size={13} />}
        </button>
      )}
      <button className="code-copy" onClick={() => void copy()} aria-label={status === 'copied' ? 'Copiado' : status === 'error' ? 'Não foi possível copiar' : 'Copiar código'} title={status === 'error' ? 'Não foi possível copiar' : status === 'copied' ? 'Copiado' : 'Copiar'}>
        {status === 'copied' ? <Check size={13} /> : <Copy size={13} />}
      </button>
      <pre>{children}</pre>
    </div>
  )
}

// react-markdown does not render raw HTML, so model output can't inject markup.
const components: Components = {
  a: ({ href, node, children }) => (
    <Link href={href} card={node?.properties?.dataFileCard === true}>
      {children}
    </Link>
  ),
  code: ({ node, className, children }) => {
    const path = node?.properties?.dataFilePath
    if (typeof path === 'string') return <CodePath path={path} card={node?.properties?.dataFileCard === true}>{children}</CodePath>
    return <code className={className}>{children}</code>
  },
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  table: ({ children }) => (
    <div className="table-wrap">
      <table>{children}</table>
    </div>
  ),
  // Remote images would phone home with whatever a prompt injection put in the URL.
  img: ({ alt, src }) => <span className="blocked-image" title={src}>[imagem: {alt || 'sem descrição'}]</span>
}

const remarkPlugins = [remarkGfm]

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  // File links only become cards inside a project; elsewhere the emoji stays with its link.
  const fileCards = useContext(FileLinkContext) !== null
  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={fileCards ? fileLinkPlugins : undefined} components={components} urlTransform={urlTransform}>
        {text}
      </ReactMarkdown>
    </div>
  )
})
