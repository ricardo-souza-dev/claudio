import { AlertTriangle, Check, Copy, Eye, FolderOpen, Play, SquareArrowOutUpRight } from 'lucide-react'
import { createContext, isValidElement, memo, useContext, useState, type ReactNode } from 'react'
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { canPreviewFile, type FileOpenMode } from '../../shared/types'
import { fileLook } from './FileIcon'
import { remoteErrorMessage } from './format'
import { api } from './store'

function textContent(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textContent).join('')
  if (node && typeof node === 'object' && 'props' in node) return textContent((node.props as { children?: ReactNode }).children)
  return ''
}

/** The conversation whose project links to files point into. Provided only when it has a project. */
export const FileLinkContext = createContext<string | null>(null)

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
  properties?: { href?: unknown }
  children?: HastNode[]
}

function linksToFile(node: HastNode): boolean {
  if (node.tagName === 'a') return typeof node.properties?.href === 'string' && localPath(node.properties.href) !== null
  return node.children?.some(linksToFile) ?? false
}

const TRAILING_EMOJI = /(?:\p{Extended_Pictographic}\uFE0F?\s*)+$/u

/** Models often put an emoji like 📄 before a file link; the card already has its icon. */
function dropEmojiBeforeFileCards() {
  const visit = (node: HastNode): void => {
    node.children?.forEach((child, index) => {
      const before = node.children?.[index - 1]
      if (before?.type === 'text' && before.value && linksToFile(child)) before.value = before.value.replace(TRAILING_EMOJI, '')
      visit(child)
    })
  }
  return (tree: HastNode): void => visit(tree)
}

const fileCardPlugins = [dropEmojiBeforeFileCards]

function FileLink({ threadId, path }: { threadId: string; path: string }) {
  const [problem, setProblem] = useState<string | null>(null)
  const parts = path.split(/[\\/]/)
  const name = parts.pop() || path
  const folder = parts.filter((part) => part && part !== '.').join('/')
  const { Icon, tone } = fileLook(name)
  const previewable = canPreviewFile(name)
  const open = (mode: FileOpenMode): void => {
    setProblem(null)
    api.project.open(threadId, path, mode).catch((error: unknown) => setProblem(remoteErrorMessage(error)))
  }
  return (
    <span className={`file-link${problem ? ' failed' : ''}`}>
      <button className="file-link-main" title={problem ?? (previewable ? `Visualizar ${path}` : `Abrir ${path}`)} onClick={() => open(previewable ? 'preview' : 'external')}>
        <Icon size={20} className={`file-icon tone-${tone}`} aria-hidden />
        <span className="file-link-text">
          <span className="file-link-name">{name}</span>
          <span className="file-link-dir">{problem ?? (folder || 'pasta do projeto')}</span>
        </span>
        {previewable && (
          <span className="file-link-action">
            <Eye size={13} aria-hidden /> Visualizar
          </span>
        )}
      </button>
      {previewable && (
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

function Link({ href, children }: { href?: string; children?: ReactNode }) {
  const threadId = useContext(FileLinkContext)
  const path = localPath(href)
  if (threadId && path) return <FileLink threadId={threadId} path={path} />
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
  a: ({ href, children }) => <Link href={href}>{children}</Link>,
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
      <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={fileCards ? fileCardPlugins : undefined} components={components} urlTransform={urlTransform}>
        {text}
      </ReactMarkdown>
    </div>
  )
})
