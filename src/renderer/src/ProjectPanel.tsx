import { ArrowDown, AtSign, ClipboardPaste, Copy, EyeOff, FolderOpen, Link2, Pencil, Terminal, Trash2, ArrowDownUp, ArrowUp, Check, CheckCircle2, ChevronRight, ChevronsDownUp, ChevronsUpDown, CircleDot, CloudUpload, ExternalLink, Eye, FileCode, FileDiff, GitBranch as BranchIcon, GitPullRequest, History, Loader2, Minus, MinusCircle, MoreHorizontal, Play, Plus, RefreshCw, RotateCcw, Save, Search, ShieldCheck, Sparkles, TriangleAlert, X } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { fileView, type GitAction, type GitCommit, type GitFile, type GitStatus, type ModelInfo, type ModelRef, type PrListing, type ProjectFile, type ProjectRepos, type RepoRef } from '../../shared/types'
import { prototypePath } from '../../shared/prototypes'
import { ActivityTab } from './ActivityTab'
import { CodeEditor } from './CodeEditor'
import { CHECK_TEXT, CheckIcon, CiRuns, ciShown, ciState, GitHubContext, IssueList, issuesShown, notOnGitHub, useCi, useIssues } from './GitHubSections'
import { ExtraHead, Section } from './PanelSection'
import { ReviewDialog } from './ReviewDialog'
import { DesignTab } from './DesignTab'
import { FileIcon, FolderIcon } from './FileIcon'
import { describeGitProblem, folderName, remoteErrorMessage, timeAgo } from './format'
import { FileLinkContext, Markdown, RunCommandContext, type FileLinks } from './Markdown'
import { api } from './store'

const POLL_MS = 5000

/** The model that writes commit messages, and how to name it on the button. */
export interface CommitModel {
  ref: ModelRef
  label: string
}

export type Viewing = { kind: 'diff'; repo: string; path: string; staged: boolean } | { kind: 'file'; path: string }

const STATUS_NAMES: Record<string, string> = {
  M: 'Modificado',
  A: 'Adicionado',
  D: 'Removido',
  R: 'Renomeado',
  C: 'Copiado',
  T: 'Tipo alterado',
  U: 'Novo, ainda fora do Git',
  '!': 'Em conflito'
}

function fileCode(file: GitFile, staged: boolean): string {
  if (file.conflicted) return '!'
  if (file.untracked) return 'U'
  return staged ? file.index : file.worktree
}

function StatusBadge({ code }: { code: string }) {
  return (
    <span className={`git-code code-${code === '!' ? 'conflict' : code}`} title={STATUS_NAMES[code] ?? code}>
      {code}
    </span>
  )
}

function FileLabel({ path }: { path: string }) {
  const slash = path.lastIndexOf('/')
  return (
    <span className="git-file-label" title={path}>
      <span className="git-file-name">{path.slice(slash + 1)}</span>
      {slash > 0 && <span className="git-file-dir">{path.slice(0, slash)}</span>}
    </span>
  )
}

function DiffView({ text }: { text: string }) {
  return (
    <pre className="viewer-diff">
      {text.split('\n').map((line, index) => {
        const kind = line.startsWith('@@') ? 'hunk' : line.startsWith('+') && !line.startsWith('+++') ? 'add' : line.startsWith('-') && !line.startsWith('---') ? 'del' : /^(diff|index|---|\+\+\+) ?/.test(line) ? 'meta' : ''
        return (
          <span key={index} className={`viewer-line ${kind}`}>
            {line || ' '}
          </span>
        )
      })}
    </pre>
  )
}

/** A link in a document points next to the document; absolute paths stay as written. */
function besideDocument(documentPath: string, href: string): string {
  if (/^([A-Za-z]:[\\/]|[\\/])/.test(href)) return href
  const parts = documentPath.split(/[\\/]/).slice(0, -1)
  for (const part of href.split(/[\\/]/)) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return parts.join('/')
}

/** A textarea keeps LF line breaks only: the file's own come back on save. */
const toLf = (text: string): string => text.replace(/\r\n/g, '\n')

/** Drawn as an image, an SVG runs none of its scripts and loads nothing from outside. */
const svgUrl = (text: string): string => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`

/**
 * A project file or a diff. Images are drawn here; HTML and PDF open in windows of their own,
 * isolated from the app; Markdown and SVG show rendered with their code a click away; any other
 * text opens in an editor that saves on the person's click.
 */
export function Viewer({ threadId, viewing: requested, onClose, onSaved }: { threadId: string; viewing: Viewing; onClose(): void; /** A file was saved: the panel reads Git again. */ onSaved?(): void }) {
  // Links inside a document open the next file here, without leaving the viewer.
  const [viewing, setViewing] = useState<Viewing>(requested)
  useEffect(() => setViewing(requested), [requested])
  const [diff, setDiff] = useState<string | null>(null)
  const [file, setFile] = useState<ProjectFile | null>(null)
  const [image, setImage] = useState<string | null>(null)
  const [imageSize, setImageSize] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [source, setSource] = useState(false)
  // The text being edited, with LF line breaks.
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveProblem, setSaveProblem] = useState<{ message: string; changed: boolean } | null>(null)
  // What waits while unsaved changes are there: closing the viewer, or opening another file.
  const [leaving, setLeaving] = useState<{ run(): void } | null>(null)
  const [reloads, setReloads] = useState(0)
  const label = viewing.kind === 'diff' && viewing.repo ? `${viewing.repo}/${viewing.path}` : viewing.path
  const view = viewing.kind === 'file' ? fileView(viewing.path) : null
  const documentPath = viewing.kind === 'file' ? viewing.path : ''
  const bodyRef = useRef<HTMLDivElement>(null)

  const editable = !!file && !file.binary && !file.truncated && !file.notUtf8
  const original = useMemo(() => (file ? toLf(file.text) : ''), [file])
  const dirty = editable && draft !== original
  // Markdown and SVG open rendered; their code, and every other text, opens in the editor.
  const rendered = (view === 'markdown' || view === 'svg') && !source
  const editing = editable && !rendered

  const guard = (run: () => void): void => {
    if (dirty) setLeaving({ run })
    else run()
  }
  const guardRef = useRef(guard)
  guardRef.current = guard
  const links = useMemo<FileLinks>(() => ({ threadId, view: (path) => guardRef.current(() => setViewing({ kind: 'file', path: besideDocument(documentPath, path) })) }), [threadId, documentPath])

  useEffect(() => {
    setDiff(null)
    setFile(null)
    setImage(null)
    setImageSize(null)
    setProblem(null)
    setSaveProblem(null)
    setLeaving(null)
    setDraft('')
    bodyRef.current?.scrollTo(0, 0)
    let cancelled = false
    const kind = viewing.kind === 'file' ? fileView(viewing.path) : null
    const load =
      viewing.kind === 'diff'
        ? api.project.diff(threadId, viewing.repo, viewing.path, viewing.staged).then((text) => !cancelled && setDiff(text))
        : kind === 'image'
          ? api.project.image(threadId, viewing.path).then((url) => !cancelled && setImage(url))
          : kind === 'pdf'
            ? Promise.resolve()
            : api.project.read(threadId, viewing.path).then((content) => {
                if (cancelled) return
                setFile(content)
                setDraft(toLf(content.text))
              })
    load.catch((error: unknown) => {
      // A link in a message can name a file that was never written, or was removed since.
      const message = remoteErrorMessage(error)
      if (!cancelled) setProblem(message.includes('ENOENT') ? 'Este arquivo não existe (mais) no projeto.' : message)
    })
    return () => {
      cancelled = true
    }
  }, [threadId, viewing, reloads])

  const save = async (): Promise<boolean> => {
    if (!file || viewing.kind !== 'file' || !dirty || saving) return false
    setSaving(true)
    setSaveProblem(null)
    // Line breaks go back as the file had them: a CRLF file stays CRLF.
    const text = file.text.includes('\r\n') ? draft.replace(/\n/g, '\r\n') : draft
    try {
      const result = await api.project.write(threadId, viewing.path, text, file.hash)
      if (result.status === 'changed') {
        setSaveProblem({ changed: true, message: 'O arquivo mudou no disco depois que você o abriu, talvez pelo agente. Nada foi salvo, para não apagar essa mudança.' })
        return false
      }
      // The draft stays as it is: what was typed while saving is still there, and still unsaved.
      setFile(result.file)
      onSaved?.()
      return true
    } catch (error) {
      setSaveProblem({ changed: false, message: remoteErrorMessage(error) })
      return false
    } finally {
      setSaving(false)
    }
  }

  // The keys read the latest state without subscribing again on every keystroke.
  const keys = useRef({ close: () => {}, save: () => {}, leaving: false, stay: () => {} })
  keys.current = { close: () => guard(onClose), save: () => void save(), leaving: leaving !== null, stay: () => setLeaving(null) }
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        if (keys.current.leaving) keys.current.stay()
        else keys.current.close()
      } else if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
        event.preventDefault()
        keys.current.save()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const openRendered = (open: Promise<void>): void => {
    setProblem(null)
    open.catch((error: unknown) => setProblem(remoteErrorMessage(error)))
  }
  const openPage = (path: string): void => openRendered(prototypePath(path) ? api.project.openPrototype(threadId, path) : api.project.openPage(threadId, path))

  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && guard(onClose)}>
      <div className="viewer" role="dialog" aria-modal="true" aria-label={label}>
        <header className="viewer-head">
          <span className="viewer-path">{label}</span>
          {viewing.kind === 'diff' && <span className="viewer-tag">{viewing.staged ? 'preparado' : 'alterações'}</span>}
          {imageSize && <span className="viewer-tag">{imageSize}</span>}
          {dirty && <span className="viewer-tag dirty">não salvo</span>}
          {(view === 'markdown' || view === 'svg') && file && !file.binary && (
            <div className="viewer-mode" role="group" aria-label="Modo de exibição">
              <button className={source ? '' : 'on'} aria-pressed={!source} onClick={() => setSource(false)}>
                {view === 'svg' ? 'Imagem' : 'Formatado'}
              </button>
              <button className={source ? 'on' : ''} aria-pressed={source} onClick={() => setSource(true)}>
                Código
              </button>
            </div>
          )}
          {view === 'html' && viewing.kind === 'file' && (
            <button className="button viewer-action" title="Abre numa janela isolada, sem internet e sem acesso ao app" onClick={() => openPage(viewing.path)}>
              <Eye size={13} aria-hidden />
              Ver página
            </button>
          )}
          {editable && (
            <button className="button primary viewer-action" disabled={!dirty || saving} title="Salvar (Ctrl+S)" onClick={() => void save()}>
              {saving ? <Loader2 size={13} className="spin" aria-hidden /> : <Save size={13} aria-hidden />}
              Salvar
            </button>
          )}
          <button className="icon-button" aria-label="Fechar" title="Fechar (Esc)" onClick={() => guard(onClose)}>
            <X size={15} />
          </button>
        </header>
        {leaving && (
          <div className="viewer-leave" role="alertdialog" aria-label="Alterações não salvas">
            <span>As alterações neste arquivo não foram salvas.</span>
            <button
              className="button primary"
              autoFocus
              disabled={saving}
              onClick={async () => {
                const { run } = leaving
                if (!(await save())) return setLeaving(null)
                setLeaving(null)
                run()
              }}
            >
              Salvar
            </button>
            <button
              className="button"
              onClick={() => {
                const { run } = leaving
                setLeaving(null)
                setDraft(original)
                run()
              }}
            >
              Descartar
            </button>
            <button className="button quiet" onClick={() => setLeaving(null)}>
              Continuar editando
            </button>
          </div>
        )}
        <div className={`viewer-body${editing ? ' editing' : ''}`} ref={bodyRef}>
          {problem && <p className="result failed">{problem}</p>}
          {saveProblem && (
            <div className="result failed viewer-save-problem" role="alert">
              <p>{saveProblem.message}</p>
              {saveProblem.changed && (
                <button className="panel-link" onClick={() => setReloads((count) => count + 1)}>
                  Descartar minhas alterações e recarregar
                </button>
              )}
            </div>
          )}
          {diff !== null && (diff ? <DiffView text={diff} /> : <p className="panel-empty">Nenhuma diferença.</p>)}
          {image && (
            <div className="viewer-image">
              <img
                src={image}
                alt={label}
                onLoad={(event) => setImageSize(`${event.currentTarget.naturalWidth} × ${event.currentTarget.naturalHeight}`)}
                onError={() => setProblem('A imagem não pôde ser desenhada. O arquivo pode estar corrompido.')}
              />
            </div>
          )}
          {view === 'pdf' && viewing.kind === 'file' && (
            <div className="viewer-outside">
              <p>PDFs abrem numa janela própria, no leitor de PDF do app.</p>
              <button className="button" onClick={() => openRendered(api.project.open(threadId, viewing.path, 'preview'))}>
                Abrir PDF
              </button>
            </div>
          )}
          {file &&
            (file.binary ? (
              <p className="panel-empty">Arquivo binário: não dá para mostrar nem editar aqui.</p>
            ) : view === 'markdown' && !source ? (
              // A document is read, not run: its code blocks get no "run" button.
              <FileLinkContext.Provider value={links}>
                <RunCommandContext.Provider value={null}>
                  <article className="viewer-document">
                    <Markdown text={editable ? draft : file.text} />
                  </article>
                </RunCommandContext.Provider>
              </FileLinkContext.Provider>
            ) : view === 'svg' && !source ? (
              <div className="viewer-image">
                <img src={svgUrl(editable ? draft : file.text)} alt={label} />
              </div>
            ) : editing ? (
              <CodeEditor key={`${viewing.path}:${reloads}`} value={draft} label={`Conteúdo de ${label}`} onChange={setDraft} />
            ) : (
              <pre className={`viewer-text${view === 'markdown' ? ' wrap' : ''}`}>{file.text}</pre>
            ))}
          {file?.truncated && <p className="panel-empty">Mostrando só o início do arquivo. Por ser grande, ele não é editado aqui.</p>}
          {file?.notUtf8 && <p className="panel-empty">Este arquivo não está em UTF-8: dá para ler, mas não editar aqui.</p>}
        </div>
      </div>
    </div>
  )
}

/** `note` sits beside the title, for a section with nothing to list ("nenhum aberto"). */
/** Opens the block of a repository in this project. False when it isn't one of them. */
const RepoJumpContext = createContext<(path: string) => boolean>(() => false)

function ChangeRow({ file, staged, onOpen, onPreview, onAct, onMenu }: { file: GitFile; staged: boolean; onOpen(): void; /** Right click, or the menu key: where to open the file's menu. */ onMenu?(file: GitFile, staged: boolean, x: number, y: number): void; /** A screen in prototypes/: the click opens it in the simulator, and the diff moves to a button. */ onPreview?(): void; onAct(action: GitAction): void }) {
  const [confirming, setConfirming] = useState(false)
  return (
    <li
      className={`git-file${file.submodule ? ' submodule' : ''}`}
      onMouseLeave={() => setConfirming(false)}
      onContextMenu={(event) => {
        if (!onMenu) return
        event.preventDefault()
        // From the keyboard the event has no position: the menu opens at the row.
        const box = event.currentTarget.getBoundingClientRect()
        const keyboard = event.clientX === 0 && event.clientY === 0
        onMenu(file, staged, keyboard ? box.left + 24 : event.clientX, keyboard ? box.bottom : event.clientY)
      }}
    >
      <button className="git-file-open" title={onPreview ? `Abrir ${file.path} no simulador` : undefined} onClick={onPreview ?? onOpen}>
        {file.submodule ? (
          <>
          <FolderIcon name={file.path} open={false} repository />
          <span className="git-file-label" title={`Submódulo ${file.path}: aponta para outro commit`}>
            <span className="git-file-name">{file.path.slice(file.path.lastIndexOf('/') + 1)}</span>
            <span className="git-file-dir">ponteiro alterado</span>
          </span>
          </>
        ) : (
          <>
            <FileIcon path={file.path} />
            <FileLabel path={file.path} />
          </>
        )}
      </button>
      <span className="git-file-actions">
        {onPreview && (
          <button className="icon-button" aria-label={`Ver alterações em ${file.path}`} title="Ver alterações" onClick={onOpen}>
            <FileDiff size={12} />
          </button>
        )}
        {/* In a conflict, "discard" would silently pick a side, or delete a file both sides created. */}
        {!staged &&
          !file.submodule &&
          !file.conflicted &&
          (confirming ? (
            <button className="git-confirm" aria-label={`Confirmar: descartar alterações em ${file.path}`} onBlur={() => setConfirming(false)} onClick={() => onAct({ type: 'discard', paths: [file.path] })}>
              Descartar?
            </button>
          ) : (
            <button className="icon-button" aria-label={`Descartar alterações em ${file.path}`} title="Descartar alterações" onClick={() => setConfirming(true)}>
              <RotateCcw size={12} />
            </button>
          ))}
        <button
          className="icon-button"
          aria-label={staged ? `Tirar ${file.path} do commit` : `Preparar ${file.path}`}
          title={staged ? 'Tirar do commit' : 'Preparar para o commit'}
          onClick={() => onAct({ type: staged ? 'unstage' : 'stage', paths: [file.path] })}
        >
          {staged ? <Minus size={12} /> : <Plus size={12} />}
        </button>
      </span>
      <StatusBadge code={fileCode(file, staged)} />
    </li>
  )
}

/**
 * Discards every change that the row's own button could discard: submodules and conflicts
 * stay, for the same reasons. Asks once, with the count, because it can't be undone.
 */
function DiscardAll({ files, onAct }: { files: GitFile[]; onAct(action: GitAction): void }) {
  const [confirming, setConfirming] = useState(false)
  const paths = files.filter((file) => !file.submodule && !file.conflicted).map((file) => file.path)
  if (paths.length === 0) return null
  const what = paths.length === 1 ? '1 alteração' : `${paths.length} alterações`
  return confirming ? (
    <button
      className="panel-link git-confirm"
      autoFocus
      aria-label={`Confirmar: descartar ${what}`}
      onBlur={() => setConfirming(false)}
      onClick={() => {
        setConfirming(false)
        onAct({ type: 'discard', paths })
      }}
    >
      Descartar {what}?
    </button>
  ) : (
    <button
      className="panel-link"
      title={paths.length < files.length ? 'Submódulos e conflitos ficam como estão' : 'Não dá para desfazer'}
      onClick={() => setConfirming(true)}
    >
      Descartar todas
    </button>
  )
}

/** Open pull requests, and how many review comments wait on each one to be published. */
function usePullRequests(threadId: string, repo: string): { listing: PrListing | null; load(): Promise<void>; drafts: Record<number, number>; loadDrafts(): void } {
  const [listing, setListing] = useState<PrListing | null>(null)
  const [drafts, setDrafts] = useState<Record<number, number>>({})

  const load = useCallback(async () => {
    setListing(await api.project.prs(threadId, repo).catch((error: unknown) => ({ available: true, prs: [], error: remoteErrorMessage(error) })))
  }, [threadId, repo])

  useEffect(() => {
    void load()
  }, [load])

  // Drafts change from the review window and from the agent.
  const loadDrafts = useCallback(() => void api.github.draftCounts(threadId, repo).then(setDrafts).catch(() => undefined), [threadId, repo])
  useEffect(() => {
    loadDrafts()
    return api.on((event) => {
      if (event.type === 'review-drafts') loadDrafts()
    })
  }, [loadDrafts])

  return { listing, load, drafts, loadDrafts }
}

function PullRequests({ threadId, repo, status, listing, drafts, onReload, onDraftsChange, onStatus, onError }: { threadId: string; repo: string; status: GitStatus; listing: PrListing | null; drafts: Record<number, number>; onReload(): Promise<void>; onDraftsChange(): void; onStatus(status: GitStatus): void; onError(message: string | null): void }) {
  const [reviewing, setReviewing] = useState<number | null>(null)
  const [creating, setCreating] = useState(false)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const load = onReload

  const create = async (): Promise<void> => {
    setBusy(true)
    onError(null)
    try {
      const url = await api.project.createPr(threadId, repo, { title, body })
      setCreating(false)
      setTitle('')
      setBody('')
      await load()
      onStatus(await api.project.git(threadId, repo))
      if (/^https?:\/\//.test(url)) void api.system.openExternal(url)
    } catch (error) {
      onError(remoteErrorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const checkout = async (number: number): Promise<void> => {
    onError(null)
    try {
      onStatus(await api.project.checkoutPr(threadId, repo, number))
    } catch (error) {
      onError(remoteErrorMessage(error))
    }
  }

  if (listing && !listing.available) {
    return (
      <p className="panel-empty">
        Para ver e criar PRs, instale o{' '}
        <a
          href="https://cli.github.com"
          onClick={(event) => {
            event.preventDefault()
            void api.system.openExternal('https://cli.github.com')
          }}
        >
          GitHub CLI
        </a>{' '}
        e rode <code>gh auth login</code>.
      </p>
    )
  }

  const none = listing !== null && !listing.error && listing.prs.length === 0
  return (
    <>
      <ExtraHead note={none ? 'Nenhum PR aberto' : listing === null ? 'Carregando…' : undefined}>
        <button className="icon-button" aria-label="Atualizar pull requests" title="Atualizar" onClick={() => void load()}>
          <RefreshCw size={12} />
        </button>
        {status.hasRemote && (
          <button
            className="icon-button"
            aria-label="Criar pull request"
            title="Criar pull request"
            aria-expanded={creating}
            onClick={() => {
              setTitle((current) => current || status.commits[0]?.subject || '')
              setCreating(!creating)
            }}
          >
            <Plus size={12} />
          </button>
        )}
      </ExtraHead>
      {creating && (
        <div className="pr-form">
          <input aria-label="Título do PR" placeholder="Título" value={title} onChange={(event) => setTitle(event.target.value)} />
          <textarea aria-label="Descrição do PR" placeholder="Descrição" rows={3} value={body} onChange={(event) => setBody(event.target.value)} />
          <button className="button primary" disabled={busy || !title.trim()} onClick={() => void create()}>
            {busy ? 'Criando…' : `Enviar ${status.branch ?? ''} e criar PR`}
          </button>
        </div>
      )}
      {listing?.error && <p className="panel-empty">{listing.error.split('\n')[0]}</p>}
      {!none && <ul className="pr-list">
        {listing?.prs.map((pr) => (
          <li key={pr.number} className={`pr${pr.branch === status.branch ? ' current' : ''}`}>
            <button className="pr-open" aria-label={`Revisar o PR ${pr.number}: ${pr.title}`} title={`#${pr.number} ${pr.title}${pr.checks ? `\nCI: ${CHECK_TEXT[pr.checks]}` : ''}\nAbrir a revisão`} onClick={() => setReviewing(pr.number)}>
              {pr.checks ? <CheckIcon state={pr.checks} /> : <GitPullRequest size={12} aria-hidden />}
              <span className="pr-number">#{pr.number}</span>
              <span className="pr-title">{pr.title}</span>
              {pr.draft && <span className="pr-tag">rascunho</span>}
              {pr.review === 'APPROVED' && <span className="pr-tag ok">aprovado</span>}
              {pr.review === 'CHANGES_REQUESTED' && <span className="pr-tag warn">ajustes</span>}
              {drafts[pr.number] ? <span className="pr-tag pending" title="Comentários esperando você publicar a revisão">{drafts[pr.number]} pendente{drafts[pr.number] === 1 ? '' : 's'}</span> : null}
            </button>
            <button className="pr-checkout" aria-label={`Abrir o PR ${pr.number} no navegador`} title={`Abrir no navegador: ${pr.url}`} onClick={() => void api.system.openExternal(pr.url)}>
              <ExternalLink size={12} />
            </button>
            {pr.branch !== status.branch && (
              <button className="pr-checkout" aria-label={`Trocar para a branch do PR ${pr.number}`} title={`Trocar para ${pr.branch}`} onClick={() => void checkout(pr.number)}>
                <BranchIcon size={12} />
              </button>
            )}
          </li>
        ))}
      </ul>}
      {reviewing !== null && <ReviewDialog threadId={threadId} repo={repo} number={reviewing} onClose={() => { setReviewing(null); onDraftsChange() }} />}
    </>
  )
}

/** What a repository has beyond its changes. Each one opens below the row, one at a time. */
export type RepoExtra = 'commits' | 'prs' | 'ci' | 'issues'

const EXTRA_NAMES: Record<RepoExtra, string> = { commits: 'Commits recentes', prs: 'Pull requests', ci: 'CI', issues: 'Issues' }

const openCount = (count: number, one: string, many: string): string => (count === 0 ? '' : count === 1 ? `1 ${one}` : `${count} ${many}`)

/**
 * History, pull requests, CI and issues folded into one row, so several repositories fit open at
 * once with their changes in view, as editors show them. Closed, each item still says its state:
 * how many are open, and whether the CI passed.
 */
function RepoExtras({ threadId, repo, status, open, onOpen, onStatus, onError }: { threadId: string; repo: string; status: GitStatus; open: RepoExtra | null; onOpen(extra: RepoExtra | null): void; onStatus(status: GitStatus): void; onError(message: string | null): void }) {
  const id = useId()
  const { listing: ciListing, load: loadCi } = useCi(threadId, repo, status)
  const { listing: prListing, load: loadPrs, drafts, loadDrafts } = usePullRequests(threadId, repo)
  const { listing: issueListing, load: loadIssues } = useIssues(threadId, repo)
  const ci = ciShown(ciListing, status) ? ciListing : null
  const issues = issuesShown(issueListing, status) ? issueListing : null

  const prs = prListing?.prs ?? []
  const pendingComments = Object.values(drafts).reduce((sum, count) => sum + count, 0)
  const ciNow = ci ? ciState(ci) : null
  const prSummary = !prListing ? '' : !prListing.available ? 'instale o GitHub CLI' : prListing.error ? (/gh auth login/i.test(prListing.error) ? 'faça login no GitHub CLI' : 'erro ao ler') : openCount(prs.length, 'aberto', 'abertos') || 'nenhum aberto'
  const issueSummary = !issues ? '' : issues.error ? 'erro ao ler' : openCount(issues.issues.length, 'aberta', 'abertas') || 'nenhuma aberta'
  const ciSummary = !ci ? '' : ci.error ? 'erro ao ler' : ciNow ? CHECK_TEXT[ciNow] : `nada em ${ci.branch}`

  // `label` is what the row shows; the accessible name starts with it, then says the state.
  const items: { extra: RepoExtra; label: string; summary: string; details?: string[]; icon: ReactNode; count?: number; tone?: string }[] = []
  if (status.commits.length > 0) items.push({ extra: 'commits', label: 'Commits', summary: '', icon: <History size={12} aria-hidden /> })
  // Without a remote on GitHub there is no PR to list or create.
  if (status.hasRemote && !notOnGitHub(prListing?.error)) items.push({
    extra: 'prs',
    label: 'PRs',
    summary: prSummary,
    details: pendingComments > 0 ? [pendingComments === 1 ? '1 comentário esperando você publicar a revisão' : `${pendingComments} comentários esperando você publicar a revisão`] : [],
    icon: <GitPullRequest size={12} aria-hidden />,
    count: prs.length,
    tone: pendingComments > 0 ? 'pending' : undefined
  })
  if (ci) {
    items.push({
      extra: 'ci',
      label: 'CI',
      summary: ciSummary,
      details: ci.runs.map((run) => `${run.workflow}: ${CHECK_TEXT[run.state]}`),
      icon: ciNow ? <CheckIcon state={ciNow} /> : <MinusCircle size={12} className="check-icon" aria-hidden />,
      tone: ciNow === 'failure' ? 'bad' : undefined
    })
  }
  if (issues) items.push({ extra: 'issues', label: 'Issues', summary: issueSummary, icon: <CircleDot size={12} aria-hidden />, count: issues.issues.length })

  if (items.length === 0) return null
  // An item that is no longer there (the CI after a switch to a branch without runs) shows closed.
  const current = open && items.some((item) => item.extra === open) ? open : null
  return (
    <div className="repo-extras">
      <div className="repo-extras-bar">
        {items.map((item) => (
          <button
            key={item.extra}
            className={`repo-extra-chip${item.tone ? ` ${item.tone}` : ''}`}
            aria-expanded={current === item.extra}
            aria-controls={current === item.extra ? `${id}-${item.extra}` : undefined}
            aria-label={item.extra === 'commits' ? EXTRA_NAMES.commits : item.summary ? `${item.label}: ${item.summary}` : item.label}
            title={[`${EXTRA_NAMES[item.extra]}${item.summary ? `: ${item.summary}` : ''}`, ...(item.details ?? [])].join('\n')}
            onClick={() => onOpen(current === item.extra ? null : item.extra)}
          >
            {item.icon}
            <span>{item.label}</span>
            {item.count ? <span className="repo-extra-count">{item.count}</span> : null}
          </button>
        ))}
      </div>
      {current && (
        <section id={`${id}-${current}`} className="repo-extra-body" aria-label={EXTRA_NAMES[current]}>
          {current === 'commits' && <CommitList commits={status.commits} />}
          {current === 'prs' && <PullRequests threadId={threadId} repo={repo} status={status} listing={prListing} drafts={drafts} onReload={loadPrs} onDraftsChange={loadDrafts} onStatus={onStatus} onError={onError} />}
          {current === 'ci' && ci && <CiRuns threadId={threadId} repo={repo} listing={ci} onReload={() => void loadCi()} onError={onError} />}
          {current === 'issues' && issues && <IssueList threadId={threadId} repo={repo} status={status} listing={issues} onReload={() => void loadIssues()} onStatus={onStatus} onError={onError} />}
        </section>
      )}
    </div>
  )
}

const commitCount = (count: number): string => (count === 1 ? '1 commit' : `${count} commits`)

/** "Os 9 commits novos mudam 2 arquivos seus": why a fast-forward would stop, in one line. */
function overlapSummary(status: GitStatus): string {
  const files = status.overlap?.length ?? 0
  const commits = status.behind === 1 ? 'O commit novo muda' : `Os ${status.behind} commits novos mudam`
  return `${commits} ${files === 1 ? '1 arquivo seu' : `${files} arquivos seus`}`
}

/** Fetch, bring and send commits in one click. The counts are from the last status read. */
function SyncButton({ status, busy, disabled = false, onSync }: { status: GitStatus; busy: boolean; disabled?: boolean; onSync(): void }) {
  const { upstream, ahead, behind } = status
  const blocked = (status.overlap?.length ?? 0) > 0
  const moves = [behind > 0 ? `traz ${commitCount(behind)}` : '', ahead > 0 ? `envia ${commitCount(ahead)}` : ''].filter(Boolean)
  const summary = overlapSummary(status)
  const label = !upstream
    ? `Publicar ${status.branch} no remoto`
    : blocked
      ? `Sincronizar com ${upstream}: ${summary.charAt(0).toLowerCase()}${summary.slice(1)}`
      : `Sincronizar com ${upstream}${moves.length > 0 ? `: ${moves.join(' e ')}` : ''}`
  return (
    <button className={`sync-button${blocked ? ' warn' : ''}${upstream && ahead === 0 && behind === 0 && !busy ? ' idle' : ''}`} aria-label={label} title={label} disabled={busy || disabled} onClick={onSync}>
      {busy ? <Loader2 size={12} className="spin" aria-hidden /> : blocked ? <TriangleAlert size={12} aria-hidden /> : upstream ? <ArrowDownUp size={12} aria-hidden /> : <CloudUpload size={12} aria-hidden />}
      {upstream && behind > 0 && (
        <span className="sync-count">
          <ArrowDown size={10} aria-hidden />
          {behind}
        </span>
      )}
      {upstream && ahead > 0 && (
        <span className="sync-count">
          <ArrowUp size={10} aria-hidden />
          {ahead}
        </span>
      )}
    </button>
  )
}

const canSync = (status: GitStatus): boolean => status.hasRemote && status.branch !== null

/** A failed action: a sentence first, and Git's own output only when asked for. */
function ProblemNote({ message }: { message: string }) {
  const { lead, detail } = describeGitProblem(message)
  return (
    <div className="result failed panel-problem" role="alert">
      <p>{lead}</p>
      {detail && (
        <details>
          <summary>Detalhes do Git</summary>
          <pre>{detail}</pre>
        </details>
      )}
    </div>
  )
}

/** What the panel shows of a repository, to tell when an error no longer describes it. */
function statusPrint(status: GitStatus | null | undefined): string {
  if (!status) return ''
  const files = status.files.map((file) => `${file.index}${file.worktree}${file.path}`).join('\0')
  return [status.branch, status.upstream, status.ahead, status.behind, status.commits[0]?.hash ?? '', files].join('|')
}

/**
 * An error that belongs to the state it happened in: once the repository changes (a commit or a
 * stash in the terminal, say), it no longer applies and goes away. `after` is the status read
 * right after the failure, when the action may have changed something before failing.
 */
function useStatusProblem(status: GitStatus | undefined): [string | null, (message: string | null, after?: GitStatus | null) => void] {
  const print = useMemo(() => statusPrint(status), [status])
  const current = useRef(print)
  current.current = print
  const [problem, setProblem] = useState<{ message: string; print: string } | null>(null)
  const set = useCallback((message: string | null, after?: GitStatus | null) => {
    setProblem(message === null ? null : { message, print: after ? statusPrint(after) : current.current })
  }, [])
  return [problem && problem.print === print ? problem.message : null, set]
}

/** Whether the warning about local changes is open. It closes when there is nothing left to warn about. */
function useNoticeOpen(status: GitStatus | undefined): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false)
  const blocked = (status?.overlap?.length ?? 0) > 0
  useEffect(() => {
    if (!blocked) setOpen(false)
  }, [blocked])
  return [open, setOpen]
}

const BUSY_LABELS: Partial<Record<GitAction['type'], string>> = {
  sync: 'Sincronizando…',
  integrate: 'Juntando os históricos e enviando…',
  'stash-and-sync': 'Guardando, trazendo e reaplicando…',
  take: 'Escolhendo a versão…',
  'finish-reapply': 'Concluindo…',
  'cancel-reapply': 'Voltando ao estado anterior…'
}

/** The message "Resolver com o agente" leaves in the box. The person reads it, and sends it or not. */
function conflictRequest(files: string[]): string {
  const which = files.length === 1 ? `o conflito de Git em \`${files[0]}\`.` : `os conflitos de Git nestes arquivos:\n${files.map((file) => `- \`${file}\``).join('\n')}`
  return [
    `Resolva ${which}`,
    'Em cada bloco, o trecho entre `<<<<<<< Updated upstream` e `=======` é a versão que veio do remoto, e o trecho entre `=======` e `>>>>>>> Stashed changes` é a minha. Junte as duas mudanças quando fizer sentido, remova todos os marcadores e não rode comandos do Git: eu concluo pelo painel.'
  ].join('\n\n')
}

/** What "Resolver com o agente" leaves in the box for a diverged branch. The person reads it, and sends it or not. */
function divergedRequest(repo: string, upstream: string, behind: number, ahead: number): string {
  const where = repo ? `no repositório \`${repo}\`` : 'neste repositório'
  return [
    `A branch atual ${where} divergiu de \`${upstream}\`: o remoto tem ${commitCount(behind)} que não tenho e eu tenho ${commitCount(ahead)} que o remoto não tem.`,
    `Junte os dois históricos com \`git fetch\` e \`git rebase ${upstream}\`. Se houver conflitos, resolva-os mantendo as mudanças dos dois lados, e rode os testes ou o build do projeto se existirem. Se não conseguir resolver com segurança, rode \`git rebase --abort\` e me explique.`,
    'Não use `--force` e não faça push: me mostre o resultado e eu envio pelo painel.'
  ].join('\n\n')
}

interface SyncProps {
  status: GitStatus
  /** The repository's path in the project, empty for its root. */
  repo: string
  busy: boolean
  /** The agent is working in this conversation: nothing moves files under it. */
  locked: boolean
  onRun(action: GitAction): Promise<GitStatus | null>
  onView(viewing: Viewing): void
  onAskAgent?(text: string): void
}

/** The incoming commits touch local changes: one quiet line, and what to do when it opens. */
function SyncNotice({ status, repo, busy, locked, open, onOpenChange, onKeep, onView }: Omit<SyncProps, 'onRun' | 'onAskAgent'> & { open: boolean; onOpenChange(open: boolean): void; onKeep(replace: string[]): void }) {
  const overlap = status.overlap ?? []
  const summary = overlapSummary(status)
  if (!open) {
    return (
      <button className="sync-notice-line" aria-expanded={false} onClick={() => onOpenChange(true)}>
        <TriangleAlert size={13} aria-hidden />
        <span>{summary}</span>
        <span className="sync-notice-more">Ver</span>
      </button>
    )
  }
  const different = overlap.filter((entry) => entry.untracked && !entry.same)
  const submodule = overlap.find((entry) => entry.submodule)
  const name = (file: string): string => file.slice(file.lastIndexOf('/') + 1)
  return (
    <section className="sync-card" aria-label={summary}>
      <header className="sync-card-title">
        <TriangleAlert size={13} aria-hidden />
        <strong>{summary}</strong>
        <button className="icon-button" aria-label="Fechar aviso" onClick={() => onOpenChange(false)}>
          <X size={12} />
        </button>
      </header>
      <ul className="git-files">
        {overlap.map((entry) => {
          const file = status.files.find((candidate) => candidate.path === entry.path)
          return (
            <li key={entry.path} className="git-file">
              <button className="git-file-open" onClick={() => onView({ kind: 'diff', repo, path: entry.path, staged: false })}>
                <FileIcon path={entry.path} />
                <FileLabel path={entry.path} />
              </button>
              {entry.untracked && <span className="sync-card-tag">{entry.same ? 'igual ao do remoto' : 'diferente do remoto'}</span>}
              <StatusBadge code={file ? fileCode(file, false) : 'M'} />
            </li>
          )
        })}
      </ul>
      {different.length > 0 && (
        <p className="sync-card-text">
          {different.length === 1
            ? `Seu ${name(different[0].path)} é diferente do que chega: ao continuar, ele fica guardado no stash e o do remoto entra no lugar. Para manter o seu, renomeie ou mova o arquivo antes.`
            : `${different.length} arquivos novos seus são diferentes dos que chegam: ao continuar, eles ficam guardados no stash e os do remoto entram no lugar. Para manter os seus, renomeie ou mova os arquivos antes.`}
        </p>
      )}
      {submodule && <p className="sync-card-text">O submódulo {submodule.path} também muda nos commits novos. Atualize-o pelo terminal antes.</p>}
      <div className="sync-card-actions">
        <button className="button primary" disabled={busy || locked || submodule !== undefined} onClick={() => onKeep(different.map((entry) => entry.path))}>
          {busy && <Loader2 size={12} className="spin" aria-hidden />}
          Guardar, trazer e reaplicar
        </button>
      </div>
      <p className="sync-card-help">
        {locked ? 'Espere o agente terminar para continuar.' : 'Suas alterações voltam por cima dos commits novos. Se alguma conflitar, você escolhe aqui qual versão fica.'}
      </p>
    </section>
  )
}

/** "Guardar, trazer e reaplicar" stopped on a conflict: a choice per file, then finish or go back. */
function ReapplyCard({ status, repo, busy, locked, onRun, onView, onAskAgent }: SyncProps) {
  const state = status.reapply!
  const [confirming, setConfirming] = useState(false)
  const conflicted = state.conflicted.length > 0
  const title = conflicted ? 'Conflito ao reaplicar suas alterações' : 'Suas alterações voltaram'
  const disabled = busy || locked
  return (
    <section className={`sync-card${conflicted ? ' conflict' : ''}`} aria-label={title}>
      <header className="sync-card-title">
        {conflicted ? <TriangleAlert size={13} aria-hidden /> : <CheckCircle2 size={13} aria-hidden />}
        <strong>{title}</strong>
      </header>
      <p className="sync-card-text">Os commits de {state.upstream} chegaram. Sua versão continua guardada no stash até você concluir ou cancelar.</p>
      {conflicted && (
        <ul className="git-files">
          {state.conflicted.map((file) => {
            const marked = state.unresolved.includes(file)
            return (
              <li key={file} className="git-file">
                <button className="git-file-open" title={marked ? 'Ainda com marcadores de conflito' : 'Sem marcadores: pronto para concluir'} onClick={() => onView({ kind: 'diff', repo, path: file, staged: false })}>
                  <FileIcon path={file} />
                  <FileLabel path={file} />
                </button>
                <span className="sync-choices">
                  <button className="chip" disabled={disabled} aria-label={`Ficar com a sua versão de ${file}`} title="Ficar com a sua versão" onClick={() => void onRun({ type: 'take', path: file, side: 'mine' })}>
                    Minha
                  </button>
                  <button className="chip" disabled={disabled} aria-label={`Ficar com a versão do remoto de ${file}`} title="Ficar com a versão que chegou" onClick={() => void onRun({ type: 'take', path: file, side: 'remote' })}>
                    Do remoto
                  </button>
                </span>
                {marked ? <StatusBadge code="!" /> : <span className="git-code code-A" title="Sem marcadores">✓</span>}
              </li>
            )
          })}
        </ul>
      )}
      {state.ready.length > 0 && (
        <p className="sync-card-ready">
          <Check size={12} aria-hidden />
          {state.ready.length === 1 ? '1 arquivo sem conflito' : `${state.ready.length} arquivos sem conflito`}
        </p>
      )}
      <div className="sync-card-actions">
        {state.unresolved.length > 0 && onAskAgent && (
          <button className="button primary" onClick={() => onAskAgent(conflictRequest(state.unresolved.map((file) => (repo ? `${repo}/${file}` : file))))}>
            <Sparkles size={12} aria-hidden />
            Resolver com o agente
          </button>
        )}
        <button
          className={`button${state.unresolved.length === 0 ? ' primary' : ''}`}
          disabled={disabled || state.unresolved.length > 0}
          title={state.unresolved.length > 0 ? 'Escolha uma versão ou tire os marcadores de cada arquivo' : undefined}
          onClick={() => void onRun({ type: 'finish-reapply' })}
        >
          Concluir
        </button>
      </div>
      {confirming ? (
        <button className="panel-link sync-cancel confirming" disabled={disabled} onBlur={() => setConfirming(false)} onClick={() => {
          setConfirming(false)
          void onRun({ type: 'cancel-reapply' })
        }}>
          Confirmar: voltar como estava antes do clique
        </button>
      ) : (
        <button className="panel-link sync-cancel" disabled={disabled} onClick={() => setConfirming(true)}>
          Cancelar: volta como estava antes do clique
        </button>
      )}
      {locked && <p className="sync-card-help">Espere o agente terminar para continuar.</p>}
    </section>
  )
}

/** Both sides have new commits: one click joins them and sends, and a conflict leaves everything as it was. */
function DivergedCard({ status, repo, busy, locked, onRun, onAskAgent }: SyncProps) {
  const dirty = status.files.some((file) => !file.untracked)
  const disabled = busy || locked || dirty
  const upstream = status.upstream ?? 'o remoto'
  return (
    <section className="diverge-card" aria-label={`Histórico divergente de ${upstream}`}>
      <header className="diverge-head">
        <ArrowDownUp size={13} aria-hidden />
        <strong>Divergiu de {upstream}</strong>
        <span className="diverge-counts" title={`${commitCount(status.behind)} no remoto, ${commitCount(status.ahead)} aqui`}>
          <span><ArrowDown size={10} aria-hidden />{status.behind}</span>
          <span><ArrowUp size={10} aria-hidden />{status.ahead}</span>
        </span>
      </header>
      <div className="diverge-actions">
        <button className="button primary" disabled={disabled} title="Coloca seus commits por cima dos do remoto e envia, sem commit de merge" onClick={() => void onRun({ type: 'integrate', strategy: 'rebase' })}>
          {busy ? <Loader2 size={12} className="spin" aria-hidden /> : null}
          Reaplicar e enviar
        </button>
        <button className="button" disabled={disabled} title="Cria um commit de merge que une os dois lados e envia" onClick={() => void onRun({ type: 'integrate', strategy: 'merge' })}>
          Mesclar e enviar
        </button>
      </div>
      {onAskAgent && (
        <button
          className="button primary diverge-agent"
          disabled={busy || locked}
          title="Deixa o pedido na caixa de mensagem para você revisar e enviar"
          onClick={() => onAskAgent(divergedRequest(repo, upstream, status.behind, status.ahead))}
        >
          <Sparkles size={12} aria-hidden />
          Resolver com o agente
        </button>
      )}
      {(locked || dirty) && <p className="diverge-help">{locked ? 'Espere o agente terminar.' : 'Faça o commit ou desfaça as alterações antes.'}</p>}
    </section>
  )
}

/** Between a repository's sync button and its files: the warning, a reapply in progress, and what was kept. */
function SyncArea(props: SyncProps & { open: boolean; onOpenChange(open: boolean): void }) {
  const { status, onRun } = props
  const [kept, setKept] = useState<string[]>([])
  const keep = async (replace: string[]): Promise<void> => {
    setKept([])
    if ((await onRun({ type: 'stash-and-sync', replace })) && replace.length > 0) setKept(replace)
  }
  return (
    <>
      {kept.length > 0 && (
        <p className="sync-kept" role="status">
          <span>
            {kept.length === 1 ? `Sua versão de ${kept[0]}` : `Sua versão de ${kept.length} arquivos novos`} ficou guardada no stash, em “Claudio: arquivos novos seus…”.
          </span>
          <button className="icon-button" aria-label="Dispensar" onClick={() => setKept([])}>
            <X size={12} />
          </button>
        </p>
      )}
      {status.reapply ? (
        <ReapplyCard {...props} />
      ) : status.upstream && status.ahead > 0 && status.behind > 0 ? (
        <DivergedCard {...props} />
      ) : (status.overlap?.length ?? 0) > 0 ? (
        <SyncNotice {...props} onKeep={(replace) => void keep(replace)} />
      ) : null}
    </>
  )
}

/** What "Pedir ao agente" leaves in the box for a changed file. The person reads it, and sends it or not. */
function reviewRequest(path: string, file: GitFile, staged: boolean): string {
  if (file.conflicted) {
    return `Resolva o conflito de Git em \`${path}\`. Junte as duas mudanças quando fizer sentido, remova todos os marcadores (\`<<<<<<<\`, \`=======\` e \`>>>>>>>\`) e não faça commit: eu concluo pelo painel.`
  }
  const what = file.untracked ? `o arquivo novo \`${path}\`` : `a minha alteração ${staged ? 'preparada' : 'ainda não commitada'} em \`${path}\` (veja com \`git diff${staged ? ' --cached' : ''}\` nesse arquivo)`
  return `Revise ${what}. Aponte bugs, riscos e o que falta, e não edite nada.`
}

interface FileMenuState {
  file: GitFile
  staged: boolean
  x: number
  y: number
}

/**
 * A context menu where the click was: over everything, kept inside the window, closed by Esc, a
 * click outside, scrolling or resizing, and walked with the arrow keys. `resetKey` refocuses the
 * first item when the menu swaps its content.
 */
function PopupMenu({ x, y, label, resetKey, onClose, children }: { x: number; y: number; label: string; resetKey?: string; onClose(): void; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState({ left: x, top: y })
  useLayoutEffect(() => {
    const box = root.current?.getBoundingClientRect()
    if (!box) return
    setPlace({ left: Math.max(4, Math.min(x, window.innerWidth - box.width - 4)), top: Math.max(4, Math.min(y, window.innerHeight - box.height - 4)) })
    root.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }, [x, y, resetKey])
  useEffect(() => {
    const outside = (event: PointerEvent): void => {
      if (!root.current?.contains(event.target as Node)) onClose()
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape, true)
    window.addEventListener('resize', onClose)
    window.addEventListener('blur', onClose)
    document.addEventListener('scroll', onClose, true)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape, true)
      window.removeEventListener('resize', onClose)
      window.removeEventListener('blur', onClose)
      document.removeEventListener('scroll', onClose, true)
    }
  }, [onClose])
  return createPortal(
    <div
      ref={root}
      className="git-menu-items file-menu"
      role="menu"
      aria-label={label}
      style={place}
      onKeyDown={(event) => {
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
        const index = items.indexOf(document.activeElement as HTMLButtonElement)
        let next: number
        if (event.key === 'ArrowDown') next = (index + 1) % items.length
        else if (event.key === 'ArrowUp') next = (index - 1 + items.length) % items.length
        else if (event.key === 'Home') next = 0
        else if (event.key === 'End') next = items.length - 1
        else return
        event.preventDefault()
        items[next]?.focus()
      }}
    >
      {children}
    </div>,
    document.body
  )
}

/** "Adicionar ao .gitignore" asks what to ignore: the file, or the folder it is in. */
function IgnoreChoices({ name, folder, tracked, onChoose, onBack }: { name: string; folder: string | null; tracked: boolean; onChoose(scope: 'file' | 'folder'): void; onBack(): void }) {
  return (
    <>
      <p className="file-menu-title">Ignorar no Git</p>
      <button role="menuitem" onClick={() => onChoose('file')}>
        Só este arquivo <span className="file-menu-detail">{name}</span>
      </button>
      {folder && (
        <button role="menuitem" onClick={() => onChoose('folder')}>
          A pasta <span className="file-menu-detail">{folder.slice(folder.lastIndexOf('/') + 1)}/</span>
        </button>
      )}
      {tracked && <p className="file-menu-note">O Git deixa de acompanhar o que já estava versionado. Os arquivos continuam no disco, e a remoção aparece para você fazer o commit.</p>}
      <div role="separator" />
      <button role="menuitem" onClick={onBack}>Voltar</button>
    </>
  )
}

/** The right-click menu of a changed file: what the row's buttons don't do. */
function FileMenu({ menu, projectPath, onAct, onAskAgent, onFolder, onCopy, onClose }: { menu: FileMenuState; projectPath: string; onAct(action: GitAction): void; onAskAgent?(text: string): void; onFolder(): void; onCopy(): void; onClose(): void }) {
  const { file, staged } = menu
  const [step, setStep] = useState<'main' | 'ignore'>('main')
  const choose = (action: () => void): void => {
    onClose()
    action()
  }
  const deleted = file.index === 'D' || file.worktree === 'D'
  const name = file.path.slice(file.path.lastIndexOf('/') + 1)
  const folder = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : null
  return (
    <PopupMenu x={menu.x} y={menu.y} label={`Ações de ${file.path}`} resetKey={step} onClose={onClose}>
      {step === 'ignore' ? (
        <IgnoreChoices name={name} folder={folder} tracked={!file.untracked} onChoose={(scope) => choose(() => onAct({ type: 'ignore', path: file.path, scope }))} onBack={() => setStep('main')} />
      ) : (
        <>
          {!file.submodule && !file.conflicted && (
            <button role="menuitem" onClick={() => setStep('ignore')}><EyeOff size={13} aria-hidden />Adicionar ao .gitignore…</button>
          )}
          {onAskAgent && !file.submodule && (
            <button role="menuitem" onClick={() => choose(() => onAskAgent(reviewRequest(projectPath, file, staged)))}>
              <Sparkles size={13} aria-hidden />{file.conflicted ? 'Resolver com o agente' : 'Pedir ao agente para revisar'}
            </button>
          )}
          {!file.submodule && <div role="separator" />}
          <button role="menuitem" onClick={() => choose(onCopy)}><Link2 size={13} aria-hidden />Copiar caminho</button>
          {!file.submodule && (
            <button role="menuitem" disabled={deleted} onClick={() => choose(onFolder)}><FolderOpen size={13} aria-hidden />Mostrar na pasta</button>
          )}
        </>
      )}
    </PopupMenu>
  )
}

interface TreeMenuState {
  /** Relative to the project. */
  path: string
  directory: boolean
  x: number
  y: number
}

/** The right-click menu of the file tree: edit the item, copy where it is, show it, open a terminal there, ignore it. */
function TreeMenu({
  menu,
  repo,
  canPaste,
  onMention,
  onCopyEntry,
  onPaste,
  onRename,
  onDelete,
  onCopy,
  onFolder,
  onTerminal,
  onIgnore,
  onClose
}: {
  menu: TreeMenuState
  /** The repository the item belongs to, and its path inside it; null outside any repository. */
  repo: { path: string; inside: string } | null
  canPaste: boolean
  onMention?(path: string): void
  onCopyEntry(): void
  onPaste(): void
  onRename(): void
  onDelete(): void
  onCopy(kind: 'absolute' | 'relative'): void
  onFolder(): void
  onTerminal(directory: string): void
  onIgnore(scope: 'file' | 'folder'): void
  onClose(): void
}) {
  const { path: file, directory } = menu
  const [step, setStep] = useState<'main' | 'ignore' | 'delete'>('main')
  const choose = (action: () => void): void => {
    onClose()
    action()
  }
  const name = file.slice(file.lastIndexOf('/') + 1)
  const parent = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : ''
  // Inside the repository, the folder to offer is the file's own, unless the file sits at its root.
  const folderInside = repo && repo.inside.includes('/') ? repo.inside.slice(0, repo.inside.lastIndexOf('/')) : null
  return (
    <PopupMenu x={menu.x} y={menu.y} label={`Ações de ${file}`} resetKey={step} onClose={onClose}>
      {step === 'ignore' ? (
        <IgnoreChoices name={name} folder={folderInside} tracked={false} onChoose={(scope) => choose(() => onIgnore(scope))} onBack={() => setStep('main')} />
      ) : step === 'delete' ? (
        <>
          <p className="file-menu-title">{directory ? `Excluir a pasta ${name}/?` : `Excluir ${name}?`}</p>
          <p className="file-menu-note">{directory ? 'A pasta e tudo que está dentro dela vão' : 'O arquivo vai'} para a Lixeira, de onde dá para recuperar.</p>
          <button role="menuitem" className="file-menu-danger" onClick={() => choose(onDelete)}>Mover para a Lixeira</button>
          <div role="separator" />
          <button role="menuitem" onClick={() => setStep('main')}>Cancelar</button>
        </>
      ) : (
        <>
          {onMention && <button role="menuitem" onClick={() => choose(() => onMention(file))}><AtSign size={13} aria-hidden />Mencionar na conversa</button>}
          {onMention && <div role="separator" />}
          <button role="menuitem" onClick={() => choose(onCopyEntry)}><Copy size={13} aria-hidden />Copiar</button>
          <button role="menuitem" disabled={!canPaste} onClick={() => choose(onPaste)}><ClipboardPaste size={13} aria-hidden />Colar</button>
          <div role="separator" />
          <button role="menuitem" onClick={() => choose(() => onCopy('absolute'))}><Link2 size={13} aria-hidden />Copiar caminho</button>
          <button role="menuitem" onClick={() => choose(() => onCopy('relative'))}><Link2 size={13} aria-hidden />Copiar caminho relativo</button>
          <div role="separator" />
          <button role="menuitem" onClick={() => choose(onFolder)}><FolderOpen size={13} aria-hidden />{directory ? 'Abrir a pasta' : 'Mostrar na pasta'}</button>
          <button role="menuitem" onClick={() => choose(() => onTerminal(directory ? file : parent))}><Terminal size={13} aria-hidden />Abrir no terminal</button>
          <div role="separator" />
          <button role="menuitem" onClick={() => choose(onRename)}><Pencil size={13} aria-hidden />Renomear</button>
          <button role="menuitem" className="file-menu-danger" onClick={() => setStep('delete')}><Trash2 size={13} aria-hidden />Excluir…</button>
          {repo && (
            <>
              <div role="separator" />
              {directory ? (
                <button role="menuitem" onClick={() => choose(() => onIgnore('file'))}><EyeOff size={13} aria-hidden />Adicionar ao .gitignore</button>
              ) : (
                <button role="menuitem" onClick={() => setStep('ignore')}><EyeOff size={13} aria-hidden />Adicionar ao .gitignore…</button>
              )}
            </>
          )}
        </>
      )}
    </PopupMenu>
  )
}

function GitMenu({ status, busy, onAct, onNewBranch }: { status: GitStatus; busy: boolean; onAct(action: GitAction): void; onNewBranch(): void }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const id = useId()

  useEffect(() => {
    if (!open) return
    menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    const outside = (event: PointerEvent): void => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape, true)
    }
  }, [open])

  const choose = (action: () => void): void => {
    setOpen(false)
    trigger.current?.focus()
    action()
  }

  return (
    <div className="git-menu" ref={root} onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false)
    }}>
      <button ref={trigger} className="icon-button" aria-label="Mais ações do Git" title="Mais ações do Git" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} disabled={busy} onClick={() => setOpen(!open)} onKeyDown={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          setOpen(true)
        }
      }}>
        <MoreHorizontal size={15} aria-hidden />
      </button>
      {open && (
        <div ref={menu} id={id} className="git-menu-items" role="menu" aria-label="Ações do Git" onKeyDown={(event) => {
          const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
          const index = items.indexOf(document.activeElement as HTMLButtonElement)
          let next: number
          if (event.key === 'ArrowDown') next = (index + 1) % items.length
          else if (event.key === 'ArrowUp') next = (index - 1 + items.length) % items.length
          else if (event.key === 'Home') next = 0
          else if (event.key === 'End') next = items.length - 1
          else return
          event.preventDefault()
          items[next]?.focus()
        }}>
          <button role="menuitem" disabled={busy || !status.hasRemote || !status.upstream} onClick={() => choose(() => onAct({ type: 'pull' }))}>Pull</button>
          <button role="menuitem" disabled={busy || !canSync(status)} onClick={() => choose(() => onAct({ type: 'push' }))}>Push</button>
          <button role="menuitem" disabled={busy || !status.hasRemote} onClick={() => choose(() => onAct({ type: 'fetch' }))}>Fetch</button>
          <div role="separator" />
          <button role="menuitem" disabled={busy} onClick={() => choose(onNewBranch)}>Nova branch</button>
        </div>
      )}
    </div>
  )
}

/** Elements in a repository's header that its Git tab renders into. Null until they mount. */
interface HeadSlots {
  branch: HTMLElement | null
  menu: HTMLElement | null
}

function GitTab({
  threadId,
  repo,
  status,
  commitModel,
  withSync,
  agentRunning,
  extra,
  onExtra,
  headSlots,
  onStatus,
  onActionStart,
  onView,
  onAskAgent
}: {
  threadId: string
  repo: string
  status: GitStatus
  commitModel: CommitModel | null
  /** Alone in the project: this tab has the sync controls, since there is no block header. */
  withSync: boolean
  agentRunning: boolean
  /** Which of history, PRs, CI and issues is open, kept by the panel across tabs. */
  extra: RepoExtra | null
  onExtra(extra: RepoExtra | null): void
  /** Places in the block's header for the branch and the menu. Alone, they get a row of their own. */
  headSlots?: HeadSlots
  onStatus(status: GitStatus): void
  onActionStart(): void
  onView(viewing: Viewing): void
  onAskAgent?(text: string): void
}) {
  const [busy, setBusy] = useState<GitAction['type'] | null>(null)
  const [problem, setProblem] = useStatusProblem(status)
  const [noticeOpen, setNoticeOpen] = useNoticeOpen(status)
  const [message, setMessage] = useState('')
  const [newBranch, setNewBranch] = useState<string | null>(null)
  const [generating, setGenerating] = useState(false)

  // Up to date, on a branch that is not the main one, and without a PR yet: a PR is the next step.
  const prReady =
    status.hasRemote && !!status.upstream && !!status.branch && !/^(?:main|master)$/.test(status.branch) && status.ahead === 0 && status.behind === 0 && status.files.length === 0 && !status.reapply
  const [fileMenu, setFileMenu] = useState<FileMenuState | null>(null)
  const closeFileMenu = useCallback(() => setFileMenu(null), [])
  const projectPathOf = (file: GitFile): string => (repo ? `${repo}/${file.path}` : file.path)
  const [prFree, setPrFree] = useState(false)
  const [creatingPr, setCreatingPr] = useState(false)
  useEffect(() => {
    setPrFree(false)
    if (!prReady) return
    let live = true
    void api.project
      .prs(threadId, repo)
      .then((listing) => live && setPrFree(listing.available && !listing.error && !listing.prs.some((pr) => pr.branch === status.branch)))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [prReady, threadId, repo, status.branch, status.commits[0]?.hash])

  const createMagicPr = async (): Promise<void> => {
    if (!commitModel) return
    setCreatingPr(true)
    setProblem(null)
    try {
      const url = await api.project.magicPr(threadId, repo, commitModel.ref)
      setPrFree(false)
      onStatus(await api.project.git(threadId, repo))
      if (/^https?:\/\//.test(url)) void api.system.openExternal(url)
    } catch (error) {
      setProblem(remoteErrorMessage(error))
    } finally {
      setCreatingPr(false)
    }
  }

  const generateMessage = async (): Promise<void> => {
    if (!commitModel) return
    setGenerating(true)
    setProblem(null)
    try {
      setMessage(await api.project.commitMessage(threadId, repo, commitModel.ref))
    } catch (error) {
      setProblem(remoteErrorMessage(error))
    } finally {
      setGenerating(false)
    }
  }

  const act = useCallback(
    async (action: GitAction, onDone?: () => void): Promise<GitStatus | null> => {
      onActionStart()
      setBusy(action.type)
      setProblem(null)
      try {
        const next = await api.project.act(threadId, repo, action)
        onStatus(next)
        onDone?.()
        return next
      } catch (error) {
        // A fetch or a pull may have changed things before failing: the error goes with what is there now.
        const after = await api.project.git(threadId, repo).catch(() => null)
        if (after) onStatus(after)
        setProblem(remoteErrorMessage(error), after)
        return null
      } finally {
        setBusy(null)
      }
    },
    [threadId, repo, onStatus, onActionStart, setProblem]
  )
  const sync = async (): Promise<void> => {
    if (status.overlap?.length) setNoticeOpen(true)
    else if ((await act({ type: 'sync' }))?.overlap?.length) setNoticeOpen(true)
  }

  const staged = status.files.filter((file) => !file.untracked && !file.conflicted && file.index !== '.')
  const changed = status.files.filter((file) => file.untracked || file.conflicted || file.worktree !== '.')
  const pushPending = staged.length === 0 && canSync(status) && (status.ahead > 0 || (!status.upstream && status.commits.length > 0))
  const local = status.branches.filter((branch) => !branch.remote)
  const remote = status.branches.filter((branch) => branch.remote)
  const jump = useContext(RepoJumpContext)
  // A submodule's change is a pointer to another commit: its own block says more than this diff.
  const open = (file: GitFile, isStaged: boolean): void => {
    if (file.submodule && jump(repo ? `${repo}/${file.path}` : file.path)) return
    onView({ kind: 'diff', repo, path: file.path, staged: isStaged })
  }
  // A screen in prototypes/ is looked at, not read: it opens in the same simulator as the Design tab.
  const preview = (file: GitFile): (() => void) | undefined => {
    const project = repo ? `${repo}/${file.path}` : file.path
    if (file.submodule || file.conflicted || file.index === 'D' || file.worktree === 'D' || !prototypePath(project)) return undefined
    return () => void api.project.openPrototype(threadId, project).then(() => setProblem(null), (error: unknown) => setProblem(remoteErrorMessage(error)))
  }

  const branchPicker = (
    <>
      <BranchIcon size={13} aria-hidden />
      <select aria-label="Branch" value={status.branch ?? ''} disabled={busy !== null} onChange={(event) => void act({ type: 'switch', branch: event.target.value })}>
        {status.branch === null && <option value="">HEAD destacado</option>}
        {local.length === 0 && status.branch && <option value={status.branch}>{status.branch}</option>}
        {local.map((branch) => (
          <option key={branch.name} value={branch.name}>
            {branch.name}
          </option>
        ))}
        {remote.length > 0 && (
          <optgroup label="Remotas">
            {remote.map((branch) => (
              <option key={branch.name} value={branch.name}>
                {branch.name}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      {status.hasRemote && !status.upstream && <span className="git-local">Só local</span>}
    </>
  )
  const menu = <GitMenu status={status} busy={busy !== null} onAct={(action) => void act(action)} onNewBranch={() => setNewBranch('')} />

  return (
    <div className="git-workspace">
      {headSlots ? (
        // In a block, the branch and the menu sit in the repository's own row, as editors show them.
        <>
          {headSlots.branch && createPortal(<div className="git-branch in-head">{branchPicker}</div>, headSlots.branch)}
          {headSlots.menu && createPortal(menu, headSlots.menu)}
        </>
      ) : (
        <div className="git-branch">
          {branchPicker}
          {withSync && canSync(status) && !status.reapply && <SyncButton status={status} busy={busy === 'sync' || busy === 'stash-and-sync'} disabled={busy !== null} onSync={() => void sync()} />}
          {menu}
        </div>
      )}
      {newBranch !== null && (
        <input
          className="panel-input git-new-branch"
          autoFocus
          aria-label="Nome da nova branch"
          placeholder="nome-da-branch"
          spellCheck={false}
          value={newBranch}
          onChange={(event) => setNewBranch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && newBranch.trim()) void act({ type: 'create-branch', branch: newBranch.trim() }, () => setNewBranch(null))
            if (event.key === 'Escape') {
              event.stopPropagation()
              setNewBranch(null)
            }
          }}
        />
      )}


      {problem && !(withSync && status.upstream && status.ahead > 0 && status.behind > 0 && /divergiram/.test(problem)) && <ProblemNote message={problem} />}
      {withSync && (
        <SyncArea
          status={status}
          repo={repo}
          busy={busy !== null}
          locked={agentRunning}
          open={noticeOpen}
          onOpenChange={setNoticeOpen}
          onRun={(action) => act(action)}
          onView={onView}
          onAskAgent={onAskAgent}
        />
      )}

      <div className="commit-form">
        <div className="commit-box">
          <textarea
            className="panel-input commit-message"
            aria-label="Texto do commit"
            placeholder="Mensagem do commit"
            rows={message.includes('\n') ? Math.min(6, message.split('\n').length) : 1}
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && event.ctrlKey && busy === null) {
                event.preventDefault()
                if (pushPending) void act({ type: 'push' })
                else if (staged.length > 0 && message.trim()) void act({ type: 'commit', message }, () => setMessage(''))
              }
            }}
          />
          <div className="commit-box-footer">
            <button
              className="commit-generate"
              disabled={generating || !commitModel || status.files.length === 0}
              aria-label="Gerar mensagem do commit com IA"
              title={
                !commitModel
                  ? 'Conecte um modelo para gerar a mensagem'
                  : status.files.length === 0
                    ? 'Não há alterações para descrever'
                    : `Gerar com ${commitModel.label}, lendo ${staged.length > 0 ? 'o que está preparado' : 'todas as alterações'}`
              }
              onClick={() => void generateMessage()}
            >
              {generating ? <Loader2 size={13} className="spin" aria-hidden /> : <Sparkles size={13} aria-hidden />}
            </button>
          </div>
        </div>
        <button
          className={`button primary commit-button${!pushPending && staged.length === 0 ? ' idle' : ''}`}
          title={!pushPending && staged.length === 0 ? (changed.length > 0 ? 'Prepare as alterações para o commit' : 'Nada para o commit') : undefined}
          aria-label={pushPending ? 'Sync Changes' : 'Commit'}
          disabled={busy !== null || (!pushPending && (staged.length === 0 || !message.trim()))}
          onClick={() => pushPending ? void act({ type: 'push' }) : void act({ type: 'commit', message }, () => setMessage(''))}
        >
          {busy === 'commit' || busy === 'push' ? <Loader2 size={14} className="spin" aria-hidden /> : pushPending ? <RefreshCw size={14} aria-hidden /> : <Check size={14} aria-hidden />}
          <span>{busy === 'commit' ? 'Criando commit…' : busy === 'push' ? 'Enviando…' : pushPending ? 'Sync Changes' : 'Commit'}</span>
          <kbd aria-hidden>Ctrl ↵</kbd>
        </button>
      </div>

      {prFree && (
        <button
          className="button primary magic-pr"
          disabled={busy !== null || creatingPr || !commitModel}
          title={commitModel ? `Um modelo (${commitModel.label}) escreve o título e a descrição a partir dos commits e abre o PR no GitHub` : 'Conecte um modelo para criar o PR'}
          onClick={() => void createMagicPr()}
        >
          {creatingPr ? <Loader2 size={13} className="spin" aria-hidden /> : <Sparkles size={13} aria-hidden />}
          <span>{creatingPr ? 'Criando PR…' : 'Criar PR Magic IA'}</span>
        </button>
      )}

      {fileMenu && (
        <FileMenu
          menu={fileMenu}
          projectPath={projectPathOf(fileMenu.file)}
          onAct={(action) => void act(action)}
          onAskAgent={onAskAgent}
          onCopy={() => void api.system.copyText(projectPathOf(fileMenu.file)).catch((error: unknown) => setProblem(remoteErrorMessage(error)))}
          onFolder={() => void api.project.open(threadId, projectPathOf(fileMenu.file), 'folder').catch((error: unknown) => setProblem(remoteErrorMessage(error)))}
          onClose={closeFileMenu}
        />
      )}

      {staged.length > 0 && (
        <Section title="Preparadas" count={staged.length} actions={<button className="panel-link" onClick={() => void act({ type: 'unstage', paths: staged.map((file) => file.path) })}>Tirar todas</button>}>
          <ul className="git-files">
            {staged.map((file) => (
              <ChangeRow key={file.path} file={file} staged onOpen={() => open(file, true)} onPreview={preview(file)} onAct={(action) => void act(action)} onMenu={(f, s, x, y) => setFileMenu({ file: f, staged: s, x, y })} />
            ))}
          </ul>
        </Section>
      )}

      {changed.length > 0 && (
      <Section title="Alterações" count={changed.length} actions={
          <span className="panel-section-actions panel-links">
            <DiscardAll files={changed} onAct={(action) => void act(action)} />
            <button className="panel-link" onClick={() => void act({ type: 'stage', paths: changed.map((file) => file.path) })}>Preparar todas</button>
          </span>
        }>
        <ul className="git-files">
          {changed.map((file) => (
            <ChangeRow key={file.path} file={file} staged={false} onOpen={() => open(file, false)} onPreview={preview(file)} onAct={(action) => void act(action)} onMenu={(f, s, x, y) => setFileMenu({ file: f, staged: s, x, y })} />
          ))}
        </ul>
      </Section>
      )}

      <RepoExtras threadId={threadId} repo={repo} status={status} open={extra} onOpen={onExtra} onStatus={onStatus} onError={setProblem} />

      {busy && (
        <div className="git-busy-dock">
          <div className="git-busy" role="status">
            <Loader2 size={13} className="spin" aria-hidden />
            <span>{BUSY_LABELS[busy] ?? `Executando ${busy}…`}</span>
          </div>
        </div>
      )}
    </div>
  )
}

const VISIBLE_COMMITS = 5

/** Git's own merge subjects, shortened for the list. The full one stays in the tooltip. */
function mergeLabel(subject: string): string | null {
  const branch = /^Merge (?:remote-tracking )?branch '([^']+)'(?: of \S+)?(?: into (\S+))?$/.exec(subject)
  if (branch) return `Merge de ${branch[1]}${branch[2] ? ` em ${branch[2]}` : ''}`
  const pr = /^Merge pull request (#\d+) from \S+$/.exec(subject)
  if (pr) return `Merge do PR ${pr[1]}`
  return null
}

/** Conventional Commits: the type and scope ("feat(auth):") recede, so what changed leads. Same text, same spacing. */
function CommitSubject({ subject }: { subject: string }) {
  const match = /^([a-z]+(?:\([^)]*\))?!?:)(\s+)(\S[\s\S]*)$/i.exec(subject)
  if (!match) return <>{subject}</>
  return (
    <>
      <span className="commit-type">{match[1]}</span>
      {match[2]}
      {match[3]}
    </>
  )
}

/** The newest commits in view, the rest a scroll away. Subjects wrap, so the cut is measured. */
function CommitList({ commits }: { commits: GitCommit[] }) {
  const box = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState<number | undefined>(undefined)
  // Fades the bottom edge while there is more below, so the list says it scrolls.
  const [more, setMore] = useState(false)
  const check = useCallback(() => {
    const element = box.current
    if (element) setMore(element.scrollHeight - element.scrollTop - element.clientHeight > 2)
  }, [])
  useLayoutEffect(() => {
    const element = box.current
    if (!element) return
    const measure = (): void => {
      const items = element.querySelectorAll<HTMLElement>('.commit')
      const last = items[VISIBLE_COMMITS - 1]
      setHeight(items.length > VISIBLE_COMMITS && last ? last.offsetTop + last.offsetHeight : undefined)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [commits])
  useLayoutEffect(check, [check, height, commits])
  return (
    <div ref={box} className={`commit-scroll${more ? ' more' : ''}`} style={height ? { maxHeight: height } : undefined} onScroll={check}>
      <ul className="commit-list">
        {commits.map((commit) => {
          const merge = mergeLabel(commit.subject)
          return (
          <li key={commit.hash} className={`commit${merge ? ' merge' : ''}`} title={`${commit.subject}\n${commit.hash} · ${commit.author}`}>
            <span className="commit-subject">{merge ?? <CommitSubject subject={commit.subject} />}</span>
            <div className="commit-meta">
              <span className="commit-hash">{commit.hash.slice(0, 7)}</span>
              <span className="commit-author">{commit.author}</span>
              <span className="commit-when">{timeAgo(commit.at)}</span>
            </div>
          </li>
          )
        })}
      </ul>
    </div>
  )
}

interface TreeNode {
  name: string
  path: string
  children: TreeNode[] | null
}

function buildTree(paths: string[]): TreeNode[] {
  const root: TreeNode = { name: '', path: '', children: [] }
  for (const file of paths) {
    let node = root
    const pieces = file.replace(/\/$/, '').split('/')
    pieces.forEach((piece, index) => {
      const isFile = index === pieces.length - 1 && !file.endsWith('/')
      const path = pieces.slice(0, index + 1).join('/')
      let child = node.children!.find((entry) => entry.name === piece)
      if (!child) {
        child = { name: piece, path, children: isFile ? null : [] }
        node.children!.push(child)
      }
      node = child
    })
  }
  const sort = (nodes: TreeNode[]): TreeNode[] => {
    nodes.sort((a, b) => Number(b.children !== null) - Number(a.children !== null) || a.name.localeCompare(b.name))
    nodes.forEach((node) => node.children && sort(node.children))
    return nodes
  }
  return sort(root.children!)
}

let copiedEntries: { threadId: string; paths: string[] } | null = null

interface ScriptActions {
  launching: boolean
  onRunScript(path: string): void
  /** The code of a file whose click renders it: an HTML file opens in the isolated preview. */
  onSource(path: string): void
  /** Right click, or the menu key, on a file or a folder. */
  onMenu(path: string, directory: boolean, x: number, y: number): void
  /** The item whose name is being edited in the tree. */
  renaming: string | null
  /** The new name, or null when the person gave up. */
  onRenamed(path: string, name: string | null): void
}

/** Where a context menu opens: at the click, or at the row when it came from the keyboard. */
function menuPoint(event: ReactMouseEvent<HTMLElement>): [number, number] {
  event.preventDefault()
  event.stopPropagation()
  const box = event.currentTarget.getBoundingClientRect()
  return event.clientX === 0 && event.clientY === 0 ? [box.left + 24, box.bottom] : [event.clientX, event.clientY]
}

/** What the click on a file in the tree says it does, when it isn't opening it in the viewer. */
function openTitle(path: string): string | undefined {
  if (prototypePath(path)) return `Abrir ${path} no simulador`
  const view = fileView(path)
  if (view === 'html') return `Abrir ${path} na prévia isolada, sem internet`
  if (view === 'pdf') return `Abrir ${path} no leitor de PDF`
  return undefined
}

/** The name of an item being renamed, in the row itself. Enter or leaving it confirms; Esc gives up. */
function RenameInput({ path, onDone }: { path: string; onDone(name: string | null): void }) {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const finished = useRef(false)
  const finish = (value: string | null): void => {
    if (finished.current) return
    finished.current = true
    onDone(value)
  }
  return (
    <input
      className="tree-rename"
      aria-label={`Novo nome de ${name}`}
      defaultValue={name}
      spellCheck={false}
      autoFocus
      onFocus={(event) => {
        // Without the extension, as editors do: the name is what people change.
        const dot = name.lastIndexOf('.')
        event.currentTarget.setSelectionRange(0, dot > 0 ? dot : name.length)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          finish(event.currentTarget.value)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          finish(null)
        }
      }}
      onBlur={(event) => finish(event.currentTarget.value)}
    />
  )
}

function FileTreeRow({ path, depth, code, filtered, launching, onFile, onRunScript, onSource, onMenu, renaming, onRenamed }: ScriptActions & { path: string; depth: number; code?: string; filtered?: boolean; onFile(path: string): void }) {
  const screen = fileView(path) === 'html'
  return (
    <div className="tree-file-row" onContextMenu={(event) => onMenu(path, false, ...menuPoint(event))}>
      {renaming === path ? (
        <div className="tree-row tree-renaming" style={{ paddingLeft: filtered ? 6 : 18 + depth * 12 }}>
          <FileIcon path={path} />
          <RenameInput path={path} onDone={(name) => onRenamed(path, name)} />
        </div>
      ) : (
        <button className="tree-row" style={{ paddingLeft: filtered ? 6 : 18 + depth * 12 }} title={openTitle(path)} onClick={() => onFile(path)}>
          <FileIcon path={path} />
          {filtered ? <FileLabel path={path} /> : <span className={`tree-name${code ? ' changed' : ''}`}>{path.split('/').at(-1)}</span>}
          {code && <StatusBadge code={code} />}
        </button>
      )}
      {screen && <button className="tree-run" aria-label={`Ver o código de ${path}`} title="Ver o código" onClick={() => onSource(path)}>
        <FileCode size={12} aria-hidden />
      </button>}
      {/\.ps1$/i.test(path) && <button className="tree-run" aria-label={`Executar ${path} no terminal`} title="Executar em um novo terminal PowerShell (sem sandbox)" disabled={launching} onClick={() => onRunScript(path)}>
        <Play size={12} aria-hidden />
      </button>}
    </div>
  )
}

function TreeRows({ nodes, depth, codes, repos, open, onToggle, onFile, launching, onRunScript, onSource, onMenu, renaming, onRenamed }: ScriptActions & { nodes: TreeNode[]; depth: number; codes: Map<string, string>; repos: Set<string>; open: Set<string>; onToggle(path: string): void; onFile(path: string): void }) {
  return (
    <>
      {nodes.map((node) => {
        const code = codes.get(node.path)
        if (node.children) {
          const expanded = open.has(node.path)
          const changedInside = [...codes.keys()].some((path) => path.startsWith(`${node.path}/`))
          return (
            <div key={node.path}>
              {renaming === node.path ? (
                <div className="tree-row tree-renaming" style={{ paddingLeft: 6 + depth * 12 }}>
                  <ChevronRight size={12} className={`chevron${expanded ? ' rotated' : ''}`} aria-hidden />
                  <FolderIcon name={node.name} open={expanded} repository={repos.has(node.path)} />
                  <RenameInput path={node.path} onDone={(name) => onRenamed(node.path, name)} />
                </div>
              ) : (
                <button className="tree-row" style={{ paddingLeft: 6 + depth * 12 }} aria-expanded={expanded} onClick={() => onToggle(node.path)} onContextMenu={(event) => onMenu(node.path, true, ...menuPoint(event))}>
                  <ChevronRight size={12} className={`chevron${expanded ? ' rotated' : ''}`} aria-hidden />
                  <FolderIcon name={node.name} open={expanded} repository={repos.has(node.path)} />
                  <span className={`tree-name${changedInside ? ' changed' : ''}`}>{node.name}</span>
                </button>
              )}
              {expanded && <TreeRows nodes={node.children} depth={depth + 1} codes={codes} repos={repos} open={open} onToggle={onToggle} onFile={onFile} launching={launching} onRunScript={onRunScript} onSource={onSource} onMenu={onMenu} renaming={renaming} onRenamed={onRenamed} />}
            </div>
          )
        }
        return (
          <FileTreeRow key={node.path} path={node.path} depth={depth} code={code} onFile={onFile} launching={launching} onRunScript={onRunScript} onSource={onSource} onMenu={onMenu} renaming={renaming} onRenamed={onRenamed} />
        )
      })}
    </>
  )
}

function FilesTab({ threadId, workspace, statuses, repoPaths, refreshKey, onView, onRunScript, onOpenTerminal, onMention, onChanged }: { threadId: string; workspace: string; statuses: Record<string, GitStatus>; repoPaths: string[]; refreshKey: number; onView(viewing: Viewing): void; onRunScript(path: string): Promise<void>; onOpenTerminal(directory: string): Promise<void>; onMention?(text: string): void; /** The files' state in Git changed: the panel reads it again. */ onChanged(): void }) {
  const [menu, setMenu] = useState<TreeMenuState | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])
  const openMenu = (path: string, directory: boolean, x: number, y: number): void => setMenu({ path, directory, x, y })
  const [renaming, setRenaming] = useState<string | null>(null)
  // What "Copiar" took: kept outside the component so it survives a change of tab.
  const [copied, setCopied] = useState<string[]>(() => (copiedEntries?.threadId === threadId ? copiedEntries.paths : []))
  const [directories, setDirectories] = useState<Record<string, string[]>>({})
  const [treeError, setTreeError] = useState<string | null>(null)
  const [paths, setPaths] = useState<string[] | null>(null)
  const [launching, setLaunching] = useState(false)
  const launchingRef = useRef(false)
  const [launchError, setLaunchError] = useState<string | null>(null)
  const runScript = async (path: string): Promise<void> => {
    if (launchingRef.current) return
    launchingRef.current = true
    setLaunching(true)
    setLaunchError(null)
    try { await onRunScript(path) }
    catch (error) { setLaunchError(remoteErrorMessage(error)) }
    finally { launchingRef.current = false; setLaunching(false) }
  }
  const [filter, setFilter] = useState('')
  const [open, setOpen] = useState<Set<string>>(new Set())
  // Open folders follow a rename, and a deleted one is forgotten.
  const remapOpen = (from: string, to: string | null): void =>
    setOpen((current) => {
      const next = new Set<string>()
      for (const path of current) {
        if (path !== from && !path.startsWith(`${from}/`)) next.add(path)
        else if (to !== null) next.add(`${to}${path.slice(from.length)}`)
      }
      return next
    })
  const failed = (error: unknown): void => setLaunchError(remoteErrorMessage(error))
  const finishRename = (path: string, name: string | null): void => {
    setRenaming(null)
    if (name === null || !name.trim() || name.trim() === path.slice(path.lastIndexOf('/') + 1)) return
    setLaunchError(null)
    void api.project.renameEntry(threadId, path, name).then((to) => {
      remapOpen(path, to)
      onChanged()
    }, failed)
  }
  const trash = (path: string): void => {
    setLaunchError(null)
    void api.project.trashEntry(threadId, path).then(() => {
      remapOpen(path, null)
      onChanged()
    }, failed)
  }
  const paste = (directory: string): void => {
    setLaunchError(null)
    void api.project.copyEntries(threadId, copied, directory).then(() => {
      if (directory) setOpen((current) => new Set(current).add(directory))
      onChanged()
    }, failed)
  }
  // Folders that are repositories of their own (submodules, nested clones).
  const repos = useMemo(() => new Set(repoPaths.filter(Boolean)), [repoPaths])
  // The innermost repository an item belongs to, and where the item is inside it. The repository's own folder is not ignorable from here.
  const repoOf = (path: string): { path: string; inside: string } | null => {
    let best: string | null = null
    for (const candidate of repoPaths) {
      const holds = candidate === '' || path === candidate || path.startsWith(`${candidate}/`)
      if (holds && (best === null || candidate.length > best.length)) best = candidate
    }
    if (best === null) return null
    const inside = best === '' ? path : path.slice(best.length + 1)
    return inside ? { path: best, inside } : null
  }

  useEffect(() => {
    let cancelled = false
    setDirectories({})
    setTreeError(null)
    void Promise.all(['', ...open].map(async (directory) => [directory, await api.project.directory(threadId, directory)] as const))
      .then((entries) => !cancelled && setDirectories(Object.fromEntries(entries)))
      .catch((error) => !cancelled && setTreeError(remoteErrorMessage(error)))
    return () => {
      cancelled = true
    }
  }, [threadId, refreshKey])

  useEffect(() => {
    if (!filter.trim()) return
    let cancelled = false
    const timer = setTimeout(() => {
      void api.project.files(threadId).then((files) => !cancelled && setPaths(files))
        .catch((error) => !cancelled && setTreeError(remoteErrorMessage(error)))
    }, 200)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [threadId, refreshKey, filter])

  const codes = useMemo(() => {
    const map = new Map<string, string>()
    for (const [repo, status] of Object.entries(statuses)) {
      for (const file of status.files) map.set(repo ? `${repo}/${file.path}` : file.path, fileCode(file, file.worktree === '.'))
    }
    return map
  }, [statuses])
  const tree = useMemo(() => buildTree(Object.values(directories).flat()), [directories])
  const terms = filter.toLowerCase().split(/\s+/).filter(Boolean)
  const matches = terms.length > 0 ? (paths ?? []).filter((path) => terms.every((term) => path.toLowerCase().includes(term))) : null
  const showSource = (path: string): void => onView({ kind: 'file', path })
  // HTML renders in the isolated preview (a screen in prototypes/ in its simulator), with its code one
  // button away; a PDF in its reader. Everything else opens in the viewer: images drawn, text to edit.
  const openFile = (path: string): void => {
    const view = fileView(path)
    if (view !== 'html' && view !== 'pdf') return showSource(path)
    setLaunchError(null)
    const open = view === 'pdf' ? api.project.open(threadId, path, 'preview') : prototypePath(path) ? api.project.openPrototype(threadId, path) : api.project.openPage(threadId, path)
    open.catch((error: unknown) => setLaunchError(remoteErrorMessage(error)))
  }

  return (
    <>
      <input className="panel-input" aria-label="Filtrar arquivos" placeholder="Filtrar arquivos" spellCheck={false} value={filter} onChange={(event) => setFilter(event.target.value)} />
      {(launchError || treeError) && <p className="result failed" role="alert">{launchError || treeError}</p>}
      <div className="tree">
        {matches ? (
          matches.length === 0 ? (
            <p className="panel-empty">Nenhum arquivo com “{filter}”.</p>
          ) : (
            matches.map((path) => (
              <FileTreeRow key={path} path={path} depth={0} code={codes.get(path)} filtered onFile={openFile} launching={launching} onRunScript={(path) => void runScript(path)} onSource={showSource} onMenu={openMenu} renaming={renaming} onRenamed={finishRename} />
            ))
          )
        ) : (
          <TreeRows
            nodes={tree}
            depth={0}
            codes={codes}
            repos={repos}
            open={open}
            onFile={openFile}
            launching={launching}
            onRunScript={(path) => void runScript(path)}
            onSource={showSource}
            onMenu={openMenu}
            renaming={renaming}
            onRenamed={finishRename}
            onToggle={(path) => {
              if (!directories[path]) void api.project.directory(threadId, path)
                .then((entries) => setDirectories((current) => ({ ...current, [path]: entries })))
                .catch((error) => setTreeError(remoteErrorMessage(error)))
              setOpen((current) => {
                const next = new Set(current)
                if (next.has(path)) next.delete(path)
                else next.add(path)
                return next
              })
            }}
          />
        )}
        {directories['']?.length === 0 && <p className="panel-empty">Pasta vazia.</p>}
      </div>
      {menu && (
        <TreeMenu
          menu={menu}
          repo={repoOf(menu.path)}
          canPaste={copied.length > 0}
          onCopyEntry={() => {
            copiedEntries = { threadId, paths: [menu.path] }
            setCopied([menu.path])
          }}
          onPaste={() => paste(menu.directory ? menu.path : menu.path.includes('/') ? menu.path.slice(0, menu.path.lastIndexOf('/')) : '')}
          onRename={() => setRenaming(menu.path)}
          onDelete={() => trash(menu.path)}
          onMention={onMention && ((path) => onMention(`\`${path}${menu.directory ? '/' : ''}\``))}
          onCopy={(kind) => {
            const separator = window.uni.platform === 'win32' ? '\\' : '/'
            const text = kind === 'relative' ? menu.path : `${workspace.replace(/[\\/]+$/, '')}${separator}${menu.path.replaceAll('/', separator)}`
            void api.system.copyText(text).catch((error: unknown) => setLaunchError(remoteErrorMessage(error)))
          }}
          onFolder={() => {
            setLaunchError(null)
            void api.project.open(threadId, menu.path, 'folder').catch((error: unknown) => setLaunchError(remoteErrorMessage(error)))
          }}
          onTerminal={(directory) => {
            setLaunchError(null)
            void onOpenTerminal(directory).catch((error: unknown) => setLaunchError(remoteErrorMessage(error)))
          }}
          onIgnore={(scope) => {
            const repo = repoOf(menu.path)
            if (!repo) return
            setLaunchError(null)
            void api.project.act(threadId, repo.path, { type: 'ignore', path: repo.inside, scope }).then(onChanged, (error: unknown) => setLaunchError(remoteErrorMessage(error)))
          }}
          onClose={closeMenu}
        />
      )}
    </>
  )
}

const FILTER_FROM = 8

/** Something to do here: changes, or commits to send or bring. */
function needsAttention(status: GitStatus | undefined): boolean {
  return !!status && (status.files.length > 0 || status.ahead > 0 || status.behind > 0)
}

const KIND_LABELS: Record<RepoRef['kind'], string> = { root: 'Repositório principal', submodule: 'Submódulo', nested: 'Repositório nesta pasta' }

/** The last part of a repository's path; the project's own name for its root. */
const repoName = (repoPath: string): string => repoPath.slice(repoPath.lastIndexOf('/') + 1) || 'repositório principal'

/** A repository and the worktrees it has in this project, shown beneath it as Git tools do. */
interface RepoGroup {
  repo: RepoRef
  worktrees: RepoRef[]
}

/** Pulls at a time: enough to be quick, few enough not to flood the remote or the credential manager. */
const PULL_ALL_AT_ONCE = 4

/** What "Pull em todos" did, repository by repository. */
interface PullAllReport {
  updated: string[]
  current: number
  /** Not pulled, on purpose: what Git would refuse, or what needs a choice by the person. */
  skipped: { name: string; reason: string }[]
  failed: { name: string; reason: string }[]
}

/** Has a branch that follows a remote one, and no reapply waiting: a fast-forward can bring commits. */
const canPull = (status: GitStatus | undefined): boolean => !!status && status.upstream !== null && status.branch !== null && !status.reapply

const repoCount = (count: number): string => (count === 1 ? '1 repositório' : `${count} repositórios`)

function pullAllSummary(report: PullAllReport): string {
  const parts: string[] = []
  if (report.updated.length > 0) parts.push(`${repoCount(report.updated.length)} ${report.updated.length === 1 ? 'atualizado' : 'atualizados'}`)
  if (report.current > 0) parts.push(`${report.current === 1 ? '1 já estava' : `${report.current} já estavam`} em dia`)
  if (report.skipped.length > 0) parts.push(`${report.skipped.length === 1 ? '1 ficou' : `${report.skipped.length} ficaram`} de fora`)
  if (report.failed.length > 0) parts.push(`${report.failed.length === 1 ? '1 falhou' : `${report.failed.length} falharam`}`)
  if (parts.length === 0) return 'Nenhum repositório para atualizar.'
  const last = parts.pop()
  return `${parts.length > 0 ? `${parts.join(', ')} e ${last}` : last}.`
}

function PullAllNote({ report, onClose }: { report: PullAllReport; onClose(): void }) {
  const problems = [
    ...report.skipped.map((problem) => ({ ...problem, kind: 'warn' as const })),
    ...report.failed.map((problem) => ({ ...problem, kind: 'bad' as const }))
  ]
  const count = (n: number, one: string, many: string): string => (n === 1 ? `1 ${one}` : `${n} ${many}`)
  return (
    <div className={`pull-all-note${report.failed.length > 0 ? ' failed' : ''}`} role="status" aria-label="Resultado do pull em todos" title={pullAllSummary(report)}>
      <div className="pull-all-head">
        <ul className="pull-all-stats">
          {report.updated.length > 0 && (
            <li className="ok">
              <Check size={12} aria-hidden />
              {count(report.updated.length, 'atualizado', 'atualizados')}
            </li>
          )}
          {report.current > 0 && (
            <li>
              <CheckCircle2 size={12} aria-hidden />
              {report.current} em dia
            </li>
          )}
          {report.skipped.length > 0 && (
            <li className="warn">
              <TriangleAlert size={12} aria-hidden />
              {count(report.skipped.length, 'de fora', 'de fora')}
            </li>
          )}
          {report.failed.length > 0 && (
            <li className="bad">
              <X size={12} aria-hidden />
              {count(report.failed.length, 'falhou', 'falharam')}
            </li>
          )}
          {report.updated.length + report.current + problems.length === 0 && <li>Nenhum repositório para atualizar.</li>}
        </ul>
        <button className="icon-button" aria-label="Fechar resultado do pull" title="Fechar" onClick={onClose}>
          <X size={12} />
        </button>
      </div>
      {problems.length > 0 && (
        <ul className="pull-all-problems">
          {problems.map((problem, index) => (
            <li key={`${index}-${problem.name}`} className={problem.kind}>
              {problem.kind === 'bad' ? <X size={12} aria-hidden /> : <TriangleAlert size={12} aria-hidden />}
              <div>
                <strong>{problem.name}</strong>
                <span>{problem.reason}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
function groupRepos(repos: RepoRef[]): RepoGroup[] {
  const owners = new Set(repos.filter((repo) => !repo.worktreeOf).map((repo) => repo.path))
  const groups = new Map<string, RepoGroup>()
  for (const repo of repos) {
    if (repo.worktreeOf !== undefined && owners.has(repo.worktreeOf)) continue
    groups.set(repo.path, { repo, worktrees: [] })
  }
  for (const repo of repos) {
    if (repo.worktreeOf !== undefined) groups.get(repo.worktreeOf)?.worktrees.push(repo)
  }
  return [...groups.values()]
}

/** One repository, collapsible when the project has several. Only what is open keeps polling. */
function RepoBlock({
  threadId,
  repo,
  alone,
  refreshKey,
  status,
  commitModel,
  agentRunning,
  hidden = false,
  jump,
  open,
  onOpenChange,
  extra,
  onExtraChange,
  onStatus,
  onView,
  onAskAgent
}: {
  threadId: string
  repo: RepoRef
  alone: boolean
  /** Kept by the panel, so a repository stays open across a visit to another tab. */
  open: boolean
  onOpenChange(path: string, open: boolean): void
  /** The same for the item open under its changes: history, PRs, CI or issues. */
  extra: RepoExtra | null
  onExtraChange(path: string, extra: RepoExtra | null): void
  refreshKey: number
  status: GitStatus | undefined
  commitModel: CommitModel | null
  agentRunning: boolean
  /** Left out by the filter: still mounted, so its status keeps loading. */
  hidden?: boolean
  /** The latest request to open a block, from a submodule's row elsewhere. */
  jump: { path: string; at: number } | null
  onStatus(path: string, status: GitStatus): void
  onView(viewing: Viewing): void
  onAskAgent?(text: string): void
}) {
  const setOpen = (next: boolean): void => onOpenChange(repo.path, next)
  const section = useRef<HTMLElement>(null)
  useEffect(() => {
    if (jump?.path !== repo.path) return
    onOpenChange(repo.path, true)
    requestAnimationFrame(() => section.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }))
  }, [jump, repo.path, onOpenChange])
  const revision = useRef(0)
  const invalidate = useCallback(() => { revision.current++ }, [])
  const report = useCallback((next: GitStatus) => {
    revision.current++
    onStatus(repo.path, next)
  }, [onStatus, repo.path])
  const loadStatus = useCallback(() => {
    const current = ++revision.current
    void api.project.git(threadId, repo.path).then((next) => {
      if (revision.current === current) onStatus(repo.path, next)
    }).catch(() => undefined)
  }, [threadId, repo.path, onStatus])

  useEffect(() => {
    loadStatus()
    return invalidate
  }, [refreshKey, loadStatus, invalidate])

  // A conflict waiting on the person keeps polling too: they may be fixing it in their editor.
  const expanded = alone || open || status?.reapply !== undefined
  useEffect(() => {
    if (!expanded) return
    const timer = setInterval(() => {
      if (document.hasFocus()) loadStatus()
    }, POLL_MS)
    return () => clearInterval(timer)
  }, [expanded, loadStatus])

  // Syncing works from the header too, with the repository closed, and so does what follows from it.
  const [pending, setPending] = useState<GitAction['type'] | null>(null)
  const [problem, setProblem] = useStatusProblem(status)
  const [noticeOpen, setNoticeOpen] = useNoticeOpen(status)
  const run = async (action: GitAction): Promise<GitStatus | null> => {
    invalidate()
    setPending(action.type)
    setProblem(null)
    try {
      const next = await api.project.act(threadId, repo.path, action)
      report(next)
      return next
    } catch (error) {
      const after = await api.project.git(threadId, repo.path).catch(() => null)
      if (after) report(after)
      setProblem(remoteErrorMessage(error), after)
      return null
    } finally {
      setPending(null)
    }
  }
  const sync = async (): Promise<void> => {
    if (status?.overlap?.length) setNoticeOpen(true)
    else if ((await run({ type: 'sync' }))?.overlap?.length) setNoticeOpen(true)
  }

  // Open, the branch and the menu move up to the header: one row less per repository.
  const [branchSlot, setBranchSlot] = useState<HTMLElement | null>(null)
  const [menuSlot, setMenuSlot] = useState<HTMLElement | null>(null)
  const headSlots = useMemo<HeadSlots>(() => ({ branch: branchSlot, menu: menuSlot }), [branchSlot, menuSlot])

  const body = status ? (
    <GitTab threadId={threadId} repo={repo.path} status={status} commitModel={commitModel} withSync={alone} agentRunning={agentRunning} extra={extra} onExtra={(next) => onExtraChange(repo.path, next)} headSlots={alone ? undefined : headSlots} onStatus={report} onActionStart={invalidate} onView={onView} onAskAgent={onAskAgent} />
  ) : null
  if (alone) return body

  const changes = status?.files.length ?? 0
  // Every row says its branch, as editors list repositories; open, the branch picker takes its place.
  const branch = status?.branch ?? ''
  // Closed, a row shows the sync button only when there is something to send, bring or publish,
  // so the branches of quiet rows end at the right edge. Open, the header always has it.
  const inSync = !!status && status.upstream !== null && status.ahead === 0 && status.behind === 0 && !status.overlap?.length
  const kind = repo.worktree ? (repo.worktreeOf !== undefined ? `Worktree de ${repoName(repo.worktreeOf)}` : 'Worktree') : KIND_LABELS[repo.kind]
  return (
    <section
      ref={section}
      className={`repo-block${open ? ' open' : ''}${repo.worktreeOf !== undefined ? ' worktree' : ''}`}
      aria-label={repo.worktree ? `Worktree ${repo.name}` : `Repositório ${repo.name}`}
      hidden={hidden}
    >
      <div className="repo-head">
        <button className="repo-toggle" aria-expanded={open} title={`${kind}: ${repo.path || repo.name}`} onClick={() => setOpen(!open)}>
          <ChevronRight size={12} className={`chevron${open ? ' rotated' : ''}`} aria-hidden />
          {repo.worktree ? <BranchIcon size={14} className="repo-worktree-icon" aria-hidden /> : <FolderIcon name={repo.name} open={false} repository />}
          <span className="repo-name">{repo.name}</span>
          {changes > 0 && (
            <span className="panel-count" title={changes === 1 ? '1 arquivo alterado sem commit' : `${changes} arquivos alterados sem commit`}>
              {changes}
            </span>
          )}
          {branch && !open && (
            <span className="repo-branch" title={`Branch ${branch}`}>
              <BranchIcon size={12} aria-hidden />
              <span>{branch}</span>
            </span>
          )}
        </button>
        {open && <span ref={setBranchSlot} className="repo-head-branch" />}
        {status?.reapply
          ? status.reapply.conflicted.length > 0 && (
              <span className="repo-tag">{status.reapply.conflicted.length === 1 ? '1 conflito' : `${status.reapply.conflicted.length} conflitos`}</span>
            )
          : status && canSync(status) && (open || !inSync || pending !== null) && <SyncButton status={status} busy={pending !== null} onSync={() => void sync()} />}
        {open && <span ref={setMenuSlot} className="repo-head-menu" />}
      </div>
      {/* Open, the notes sit inside the indented body, on the same line as the commit box below them. */}
      {(() => {
        const notes = (
          <>
            {problem && !(status?.upstream && status.ahead > 0 && status.behind > 0 && /divergiram/.test(problem)) && <ProblemNote message={problem} />}
            {status && (
              <SyncArea
                status={status}
                repo={repo.path}
                busy={pending !== null}
                locked={agentRunning}
                open={noticeOpen}
                onOpenChange={setNoticeOpen}
                onRun={run}
                onView={onView}
                onAskAgent={onAskAgent}
              />
            )}
          </>
        )
        return open ? <div className="repo-body">{notes}{body}</div> : notes
      })()}
    </section>
  )
}

/** The command this project runs after the agent edits files. Saved on Enter or "Salvar"; empty turns it off. */
function CheckSettings({ threadId, check, onCheck, onClose }: { threadId: string; check: string; onCheck(command: string): void; onClose(): void }) {
  const [draft, setDraft] = useState(check)
  const [suggestions, setSuggestions] = useState<string[]>([])
  useEffect(() => {
    let cancelled = false
    void api.project.checkSuggestions(threadId).then((list) => !cancelled && setSuggestions(list)).catch(() => undefined)
    return () => { cancelled = true }
  }, [threadId])
  const save = (command: string): void => {
    onCheck(command.trim())
    onClose()
  }
  return (
    <div className="check-settings" role="group" aria-label="Verificação do projeto">
      <label className="check-settings-label" htmlFor={`${threadId}-check`}>Depois que o agente editar arquivos, rodar:</label>
      <div className="check-settings-row">
        <input
          id={`${threadId}-check`}
          className="panel-input"
          autoFocus
          spellCheck={false}
          placeholder="npm run typecheck"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') save(draft)
            if (event.key === 'Escape') {
              event.stopPropagation()
              onClose()
            }
          }}
        />
        <button className="button primary" onClick={() => save(draft)}>Salvar</button>
      </div>
      {suggestions.length > 0 && (
        <div className="check-suggestions" aria-label="Sugestões deste projeto">
          {suggestions.map((command) => (
            <button key={command} className="chip" onClick={() => setDraft(command)}>{command}</button>
          ))}
        </div>
      )}
      <p className="check-settings-note">
        Se falhar, a saída volta para o modelo corrigir, até 2 vezes por execução. Roda sem pedir confirmação, como um comando seu. Deixe vazio para desligar.
      </p>
    </div>
  )
}

export function ProjectPanel({ threadId, workspace, running, commitModel, models, check = '', onCheck, onClose, onRunScript, onOpenTerminal, onAskAgent, onStartConversation, resizer }: { threadId: string; workspace: string; running: boolean; commitModel: CommitModel | null; models: ModelInfo[]; check?: string; onCheck?(command: string): void; onClose(): void; onRunScript(path: string): Promise<void>; /** Opens a terminal that starts in a folder of the project ('' is the project's own). */ onOpenTerminal(directory: string): Promise<void>; /** Leaves a message in the box for the person to send. */ onAskAgent?(text: string): void; /** Opens a new conversation in this project with a message waiting in its box. */ onStartConversation?(text: string): void; /** The edge that changes the panel's width. */ resizer?: ReactNode }) {
  const [checkOpen, setCheckOpen] = useState(false)
  const github = useMemo(() => ({ askAgent: onAskAgent, startConversation: onStartConversation }), [onAskAgent, onStartConversation])
  const [found, setFound] = useState<ProjectRepos | null>(null)
  const [statuses, setStatuses] = useState<Record<string, GitStatus>>({})
  const [tab, setTab] = useState<'git' | 'files' | 'activity' | 'design'>('git')
  const [viewing, setViewing] = useState<Viewing | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [problem, setProblem] = useState<string | null>(null)
  const [initializing, setInitializing] = useState(false)

  const refresh = useCallback(async () => {
    const next = await api.project.repos(threadId).catch(() => null)
    if (next) setFound(next)
    setRefreshKey((key) => key + 1)
  }, [threadId])

  const reportStatus = useCallback((path: string, status: GitStatus) => {
    setStatuses((current) => ({ ...current, [path]: status }))
  }, [])

  // Stays current with what the agent changes, and with work done outside the app.
  useEffect(() => {
    setFound(null)
    setStatuses({})
    void refresh()
    const onFocus = (): void => void refresh()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [threadId, workspace, refresh])

  useEffect(() => {
    if (!running) void refresh()
  }, [running, refresh])

  const repos = found?.repos ?? []
  const hasGit = repos.length > 0
  const repoPaths = useMemo(() => (found?.repos ?? []).map((repo) => repo.path), [found])

  const [filter, setFilter] = useState('')
  const [jump, setJump] = useState<{ path: string; at: number } | null>(null)
  // Once a repository showed up with work, or was opened from a submodule, it opens by itself:
  // committing there must not close it from under the person.
  const pinned = useRef(new Set<string>())
  // Which repositories are open lives here, not in each block: the Git tab unmounts on another tab.
  const [openRepos, setOpenRepos] = useState<Record<string, boolean>>({})
  const setRepoOpen = useCallback((path: string, open: boolean) => {
    setOpenRepos((current) => (current[path] === open ? current : { ...current, [path]: open }))
  }, [])
  const [openExtras, setOpenExtras] = useState<Record<string, RepoExtra | null>>({})
  const setRepoExtra = useCallback((path: string, extra: RepoExtra | null) => {
    setOpenExtras((current) => (current[path] === extra ? current : { ...current, [path]: extra }))
  }, [])
  const [pullingAll, setPullingAll] = useState(false)
  const [pullReport, setPullReport] = useState<PullAllReport | null>(null)
  // A pull that finishes after the project changed reports to nobody.
  const pullRound = useRef(0)
  useEffect(() => {
    pinned.current = new Set()
    setFilter('')
    setJump(null)
    setOpenRepos({})
    setOpenExtras({})
    pullRound.current++
    setPullingAll(false)
    setPullReport(null)
  }, [threadId, workspace])
  for (const repo of repos) if (needsAttention(statuses[repo.path])) pinned.current.add(repo.path)
  const jumpTo = useCallback((path: string): boolean => {
    if (!found?.repos.some((repo) => repo.path === path)) return false
    pinned.current.add(path)
    setFilter('')
    setJump({ path, at: Date.now() })
    return true
  }, [found])
  const query = filter.trim().toLowerCase()
  // A repository and its worktrees are one entry of the list. Every one shows, in path order
  // (the project's own first), so none moves when its changes come or go.
  const groups = groupRepos(repos)
  const worktreeCount = repos.length - groups.length
  const ordered = groups.flatMap((group) => [group.repo, ...group.worktrees])
  // The filter also finds a worktree by its branch, the name people know it by.
  const matches = (repo: RepoRef): boolean => repo.name.toLowerCase().includes(query) || (statuses[repo.path]?.branch ?? '').toLowerCase().includes(query)
  const groupOf = (repo: RepoRef): RepoGroup => groups.find((group) => group.repo === repo || group.worktrees.includes(repo)) ?? { repo, worktrees: [] }
  const hiddenRepo = (repo: RepoRef): boolean => {
    const group = groupOf(repo)
    // A matching worktree brings its repository along, for context.
    if (!query) return false
    return group.repo === repo ? !matches(repo) && !group.worktrees.some(matches) : !matches(repo) && !matches(group.repo)
  }
  // A repository with work opens by itself, its changes in view, until the person closes it.
  const repoOpen = (repo: RepoRef): boolean => openRepos[repo.path] ?? (repo.kind === 'root' || pinned.current.has(repo.path))
  // One button for the whole list: with anything open it closes everything, to see the list
  // short; with all closed it opens what is in view. Filtered out stays closed, and so doesn't
  // start polling.
  const shown = ordered.filter((repo) => !hiddenRepo(repo))
  const anyOpen = shown.some(repoOpen)
  const toggleAll = (): void => {
    setOpenRepos((current) => {
      const next = { ...current }
      if (anyOpen) for (const repo of repos) next[repo.path] = false
      else for (const repo of shown) next[repo.path] = true
      return next
    })
  }
  const activeTab = hasGit || tab !== 'git' ? tab : 'files'
  // Each tab comes back where it was left, scrolled as it was.
  const body = useRef<HTMLDivElement>(null)
  const scrolls = useRef<Partial<Record<typeof tab, number>>>({})
  const switchTab = (next: typeof tab): void => {
    // Files shows in place of Git until the repositories are known: clicking it there must still
    // stick, or the panel jumps to Git when they arrive.
    if (next === activeTab) {
      setTab(next)
      return
    }
    scrolls.current[activeTab] = body.current?.scrollTop ?? 0
    // A jump already happened: coming back must not scroll to it again.
    setJump(null)
    setTab(next)
  }
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = scrolls.current[activeTab] ?? 0
  }, [activeTab])
  useEffect(() => {
    scrolls.current = {}
  }, [threadId, workspace])
  const changes = repos.reduce((sum, repo) => sum + (statuses[repo.path]?.files.length ?? 0), 0)
  const missing = found?.uninitializedSubmodules ?? []
  const pullable = repos.filter((repo) => canPull(statuses[repo.path]))

  /**
   * Fetches each repository and fast-forwards those behind. What a fast-forward can't do alone
   * (commits on both sides, local changes in the way) is left for the repository's own sync.
   */
  const pullAll = async (): Promise<void> => {
    const round = ++pullRound.current
    const queue = [...pullable]
    const report: PullAllReport = { updated: [], current: 0, skipped: [], failed: [] }
    setPullingAll(true)
    setPullReport(null)
    const step = async (repo: RepoRef): Promise<void> => {
      const fetched = await api.project.act(threadId, repo.path, { type: 'fetch' })
      if (round === pullRound.current) reportStatus(repo.path, fetched)
      if (fetched.behind === 0) {
        report.current++
        return
      }
      if (fetched.ahead > 0) {
        report.skipped.push({ name: repo.name, reason: `divergiu de ${fetched.upstream}: ${fetched.behind === 1 ? '1 commit novo' : `${fetched.behind} commits novos`} no remoto e ${commitCount(fetched.ahead)} aqui. Abra o repositório para reaplicar ou mesclar.` })
        return
      }
      if (fetched.overlap?.length) {
        const summary = overlapSummary(fetched)
        report.skipped.push({ name: repo.name, reason: `${summary.charAt(0).toLowerCase()}${summary.slice(1)}. Abra o repositório para guardar e reaplicar.` })
        return
      }
      const pulled = await api.project.act(threadId, repo.path, { type: 'pull' })
      if (round === pullRound.current) reportStatus(repo.path, pulled)
      report.updated.push(repo.name)
    }
    const worker = async (): Promise<void> => {
      for (;;) {
        const repo = queue.shift()
        if (!repo) return
        await step(repo).catch((error) => report.failed.push({ name: repo.name, reason: describeGitProblem(remoteErrorMessage(error)).lead }))
      }
    }
    await Promise.all(Array.from({ length: Math.min(PULL_ALL_AT_ONCE, queue.length) }, worker))
    if (round !== pullRound.current) return
    setPullReport(report)
    setPullingAll(false)
    void refresh()
  }

  const initialize = async (action: 'init' | 'init-submodules'): Promise<void> => {
    setProblem(null)
    setInitializing(true)
    try {
      await api.project.act(threadId, '', { type: action })
      setTab('git')
      await refresh()
    } catch (error) {
      setProblem(remoteErrorMessage(error))
    } finally {
      setInitializing(false)
    }
  }

  return (
    <GitHubContext.Provider value={github}>
    <aside className="project-panel" aria-label={`Projeto ${folderName(workspace)}`}>
      <header className="panel-head">
        <strong className="panel-title">Projeto</strong>
        {onCheck && (
          <button
            className={`icon-button${check ? ' on' : ''}`}
            aria-label={check ? `Verificação do projeto: ${check}` : 'Configurar verificação do projeto'}
            aria-expanded={checkOpen}
            title={check ? `Depois de editar, o agente roda: ${check}` : 'Rodar uma verificação depois que o agente editar arquivos'}
            onClick={() => setCheckOpen(!checkOpen)}
          >
            <ShieldCheck size={13} />
          </button>
        )}
        <button className="icon-button" aria-label="Atualizar painel" title="Atualizar" onClick={() => void refresh()}>
          <RefreshCw size={13} />
        </button>
        <button className="icon-button panel-close" aria-label="Fechar painel" title="Fechar painel" onClick={onClose}>
          <X size={13} />
        </button>
      </header>
      {checkOpen && onCheck && <CheckSettings threadId={threadId} check={check} onCheck={onCheck} onClose={() => setCheckOpen(false)} />}
      {/* Own row: beside the window controls the header has no room for the tabs. */}
      <div className="panel-tabs" role="tablist">
        {hasGit && (
          <button role="tab" aria-selected={activeTab === 'git'} className={activeTab === 'git' ? 'on' : ''} onClick={() => switchTab('git')}>
            Git
            {changes > 0 && <span className="panel-count">{changes}</span>}
          </button>
        )}
        <button role="tab" aria-selected={activeTab === 'files'} className={activeTab === 'files' ? 'on' : ''} onClick={() => switchTab('files')}>
          Arquivos
        </button>
        <button role="tab" aria-selected={activeTab === 'activity'} className={activeTab === 'activity' ? 'on' : ''} onClick={() => switchTab('activity')}>
          Atividade
        </button>
        <button role="tab" aria-selected={activeTab === 'design'} className={activeTab === 'design' ? 'on' : ''} onClick={() => switchTab('design')}>
          Design
        </button>
      </div>
      <div className="panel-body" ref={body}>
        {found && !hasGit && (
          <div className="no-git">
            <p>Este projeto não usa Git.</p>
            <button className="git-button" disabled={initializing} onClick={() => void initialize('init')}>
              Iniciar Git
            </button>
          </div>
        )}
        {activeTab === 'git' && missing.length > 0 && (
          <div className="no-git">
            <p>
              {missing.length === 1 ? 'Um submódulo ainda não foi baixado' : `${missing.length} submódulos ainda não foram baixados`}: {missing.join(', ')}
            </p>
            <button className="git-button" disabled={initializing} onClick={() => void initialize('init-submodules')}>
              {initializing ? 'Baixando…' : 'Baixar submódulos'}
            </button>
          </div>
        )}
        {problem && <ProblemNote message={problem} />}
        {activeTab === 'git' && repos.length > 1 && (
          <div className="repo-toolbar">
            {repos.length >= FILTER_FROM && (
              <label className="repo-filter">
              <Search size={13} aria-hidden />
              <input
                type="search"
                aria-label="Filtrar repositórios"
                placeholder={worktreeCount > 0 ? `Filtrar ${groups.length} repositórios e ${worktreeCount} worktrees` : `Filtrar ${repos.length} repositórios`}
                spellCheck={false}
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && filter) {
                    event.stopPropagation()
                    setFilter('')
                  }
                }}
              />
              </label>
            )}
            <button
              className="icon-button repo-pull-all"
              aria-label={pullingAll ? 'Fazendo pull em todos os repositórios' : 'Pull em todos os repositórios'}
              title={pullable.length > 0 ? `Pull em ${repoCount(pullable.length)} que ${pullable.length === 1 ? 'acompanha' : 'acompanham'} uma branch remota` : 'Nenhum repositório acompanha uma branch remota'}
              disabled={pullingAll || pullable.length === 0}
              onClick={() => void pullAll()}
            >
              <RefreshCw size={13} className={pullingAll ? 'spin' : undefined} aria-hidden />
            </button>
            <button
              className="icon-button repo-toggle-all"
              aria-label={anyOpen ? 'Fechar todos os repositórios' : 'Abrir todos os repositórios'}
              title={anyOpen ? 'Fechar todos' : query ? 'Abrir os que aparecem no filtro' : 'Abrir todos'}
              disabled={shown.length === 0}
              onClick={toggleAll}
            >
              {anyOpen ? <ChevronsDownUp size={13} aria-hidden /> : <ChevronsUpDown size={13} aria-hidden />}
            </button>
          </div>
        )}
        {activeTab === 'git' && pullReport && <PullAllNote report={pullReport} onClose={() => setPullReport(null)} />}
        {activeTab === 'git' && (
          <RepoJumpContext.Provider value={jumpTo}>
            {ordered.map((repo) => (
              <RepoBlock key={repo.path} threadId={threadId} repo={repo} alone={repos.length === 1} refreshKey={refreshKey} status={statuses[repo.path]} commitModel={commitModel} agentRunning={running} hidden={hiddenRepo(repo)} jump={jump} open={repoOpen(repo)} onOpenChange={setRepoOpen} extra={openExtras[repo.path] ?? null} onExtraChange={setRepoExtra} onStatus={reportStatus} onView={setViewing} onAskAgent={onAskAgent} />
            ))}
            {query && ordered.every(hiddenRepo) && <p className="panel-empty">Nenhum repositório com “{filter.trim()}”.</p>}
          </RepoJumpContext.Provider>
        )}
        {activeTab === 'activity' && <ActivityTab threadId={threadId} running={running} refreshKey={refreshKey} models={models} />}
        {activeTab === 'design' && <DesignTab threadId={threadId} refreshKey={refreshKey} onView={setViewing} onAskAgent={onAskAgent} />}
        {activeTab === 'files' && <FilesTab threadId={threadId} workspace={workspace} statuses={statuses} repoPaths={repoPaths} refreshKey={refreshKey} onView={setViewing} onRunScript={onRunScript} onOpenTerminal={onOpenTerminal} onMention={onAskAgent} onChanged={() => void refresh()} />}
      </div>
      {viewing && <Viewer threadId={threadId} viewing={viewing} onClose={() => setViewing(null)} onSaved={() => void refresh()} />}
      {resizer}
    </aside>
    </GitHubContext.Provider>
  )
}
