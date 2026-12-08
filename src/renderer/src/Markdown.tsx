import { AlertTriangle, Check, Copy, Play } from 'lucide-react'
import { createContext, isValidElement, memo, useContext, useState, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { api } from './store'

function textContent(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textContent).join('')
  if (node && typeof node === 'object' && 'props' in node) return textContent((node.props as { children?: ReactNode }).children)
  return ''
}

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
  a: ({ href, children }) => (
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
  ),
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
  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={remarkPlugins} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  )
})
