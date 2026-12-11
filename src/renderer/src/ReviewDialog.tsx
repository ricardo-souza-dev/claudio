import { ExternalLink, Loader2, MessageSquarePlus, Pencil, Sparkles, Trash2, X } from 'lucide-react'
import { Fragment, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { REVIEW_EVENTS, reviewRequest, type DiffLine, type PrFile, type PrReview, type ReviewComment, type ReviewEvent, type ReviewSide } from '../../shared/github'
import { remoteErrorMessage } from './format'
import { GitHubContext } from './GitHubSections'
import { api } from './store'

interface Target {
  path: string
  line: number
  side: ReviewSide
}

const keyOf = (path: string, side: ReviewSide, line: number): string => `${path}|${side}|${line}`

/** The places a line can take a comment: an added line after the change, a removed one before it. */
function targetsOf(path: string, line: DiffLine): string[] {
  if (line.kind === 'add') return [keyOf(path, 'RIGHT', line.new!)]
  if (line.kind === 'del') return [keyOf(path, 'LEFT', line.old!)]
  if (line.kind === 'context') return [keyOf(path, 'RIGHT', line.new!), keyOf(path, 'LEFT', line.old!)]
  return []
}

function targetOf(path: string, line: DiffLine): Target | null {
  if (line.kind === 'del') return { path, line: line.old!, side: 'LEFT' }
  if (line.kind === 'add' || line.kind === 'context') return { path, line: line.new!, side: 'RIGHT' }
  return null
}

function CommentView({ comment, onRemove, onEdit }: { comment: ReviewComment; onRemove?(): void; onEdit?(body: string): Promise<void> }) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(comment.body)
  const draft = comment.origin !== 'github'
  return (
    <div className={`review-comment${draft ? ' draft' : ''}`}>
      <div className="review-comment-head">
        {draft ? <span className="review-draft-tag">rascunho · {comment.origin === 'agent' ? 'agente' : 'você'}</span> : <strong>@{comment.author}</strong>}
        {comment.url && (
          <button className="icon-button" aria-label="Abrir o comentário no GitHub" title="Abrir no GitHub" onClick={() => void api.system.openExternal(comment.url!)}>
            <ExternalLink size={11} />
          </button>
        )}
        {draft && onEdit && !editing && (
          <button className="icon-button" aria-label="Editar o rascunho" title="Editar" onClick={() => setEditing(true)}>
            <Pencil size={11} />
          </button>
        )}
        {draft && onRemove && (
          <button className="icon-button" aria-label="Remover o rascunho" title="Remover" onClick={onRemove}>
            <Trash2 size={11} />
          </button>
        )}
      </div>
      {editing ? (
        <div className="review-editor">
          <textarea aria-label="Texto do rascunho" rows={3} value={text} autoFocus onChange={(event) => setText(event.target.value)} />
          <div className="review-editor-actions">
            <button className="button primary" disabled={!text.trim()} onClick={() => void onEdit?.(text).then(() => setEditing(false))}>
              Salvar
            </button>
            <button className="button" onClick={() => { setText(comment.body); setEditing(false) }}>
              Cancelar
            </button>
          </div>
        </div>
      ) : (
        <div className="review-comment-body">{comment.body}</div>
      )}
    </div>
  )
}

interface FileDiffProps {
  file: PrFile
  threads: Map<string, ReviewComment[]>
  composing: Target | null
  onCompose(target: Target | null): void
  renderComment(comment: ReviewComment): ReactNode
  renderEditor(target: Target): ReactNode
}

function FileDiff({ file, threads, composing, onCompose, renderComment, renderEditor }: FileDiffProps) {
  const shownKeys = new Set<string>()
  return (
    <section className="review-file" aria-label={file.path}>
      <header className="review-file-head">
        <span className="review-file-path" title={file.previous ? `${file.previous} → ${file.path}` : file.path}>{file.path}</span>
        <span className="review-file-stat">
          <span className="add">+{file.additions}</span> <span className="del">−{file.deletions}</span>
        </span>
      </header>
      {file.binary ? (
        <p className="panel-empty">Arquivo binário.</p>
      ) : (
        <div className="review-lines" role="table" aria-label={`Diff de ${file.path}`}>
          {file.lines.map((line, index) => {
            const target = targetOf(file.path, line)
            const keys = targetsOf(file.path, line).filter((key) => !shownKeys.has(key))
            keys.forEach((key) => shownKeys.add(key))
            const comments = keys.flatMap((key) => threads.get(key) ?? [])
            const open = composing && target && composing.path === target.path && composing.line === target.line && composing.side === target.side
            return (
              <Fragment key={index}>
                <div className={`review-line ${line.kind}`} role="row">
                  <span className="review-number" role="cell">{line.old ?? ''}</span>
                  <span className="review-number" role="cell">{line.new ?? ''}</span>
                  <span className="review-code" role="cell">
                    {target && (
                      <button className="review-add" aria-label={`Comentar na linha ${target.line}${target.side === 'LEFT' ? ' (antes)' : ''} de ${file.path}`} title="Comentar nesta linha" onClick={() => onCompose(open ? null : target)}>
                        <MessageSquarePlus size={12} />
                      </button>
                    )}
                    <span className="review-sign">{line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : line.kind === 'context' ? ' ' : ''}</span>
                    {line.text || ' '}
                  </span>
                </div>
                {(comments.length > 0 || open) && (
                  <div className="review-thread">
                    {comments.map((comment) => <Fragment key={comment.id}>{renderComment(comment)}</Fragment>)}
                    {open && target && renderEditor(target)}
                  </div>
                )}
              </Fragment>
            )
          })}
          {file.truncated && <p className="panel-empty">O diff deste arquivo é grande demais para mostrar inteiro aqui. Veja o resto no GitHub.</p>}
        </div>
      )}
    </section>
  )
}

/**
 * A pull request's changes with its review comments on their lines. Comments written here, by the
 * person or by the agent, are drafts until the person publishes the review: only that click sends them.
 */
export function ReviewDialog({ threadId, repo, number, onClose }: { threadId: string; repo: string; number: number; onClose(): void }) {
  const { askAgent } = useContext(GitHubContext)
  const [review, setReview] = useState<PrReview | null>(null)
  const [drafts, setDrafts] = useState<ReviewComment[]>([])
  const [problem, setProblem] = useState<string | null>(null)
  const [composing, setComposing] = useState<Target | null>(null)
  const [text, setText] = useState('')
  const [summary, setSummary] = useState('')
  const [event, setEvent] = useState<ReviewEvent>('COMMENT')
  const [publishing, setPublishing] = useState(false)
  const [published, setPublished] = useState<string | null>(null)

  const load = useCallback(async () => {
    setProblem(null)
    try {
      const next = await api.github.review(threadId, repo, number)
      setReview(next)
      setDrafts(next.drafts)
    } catch (error) {
      setProblem(remoteErrorMessage(error))
    }
  }, [threadId, repo, number])

  useEffect(() => {
    void load()
  }, [load])

  // The agent drafts comments while this is open: they show up as they come.
  useEffect(() => api.on((incoming) => {
    if (incoming.type === 'review-drafts' && incoming.number === number) void api.github.drafts(threadId, repo, number).then(setDrafts).catch(() => undefined)
  }), [threadId, repo, number])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (composing) setComposing(null)
      else onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [composing, onClose])

  const threads = useMemo(() => {
    const map = new Map<string, ReviewComment[]>()
    for (const comment of [...(review?.comments ?? []), ...drafts]) {
      if (comment.line === null) continue
      const key = keyOf(comment.path, comment.side, comment.line)
      map.set(key, [...(map.get(key) ?? []), comment])
    }
    return map
  }, [review, drafts])

  // Comments with no line in the diff as it is now: published on code that changed since, or drafts left behind.
  const placed = useMemo(() => {
    const keys = new Set<string>()
    for (const file of review?.files ?? []) for (const line of file.lines) for (const key of targetsOf(file.path, line)) keys.add(key)
    return keys
  }, [review])
  const loose = [...(review?.comments ?? []), ...drafts].filter((comment) => comment.line === null || !placed.has(keyOf(comment.path, comment.side, comment.line)))

  const addDraft = async (): Promise<void> => {
    if (!composing || !text.trim()) return
    try {
      await api.github.addDraft(threadId, repo, number, { ...composing, body: text })
      setDrafts(await api.github.drafts(threadId, repo, number))
      setComposing(null)
      setText('')
    } catch (error) {
      setProblem(remoteErrorMessage(error))
    }
  }
  const removeDraft = async (id: string): Promise<void> => {
    await api.github.removeDraft(threadId, repo, number, id).catch((error: unknown) => setProblem(remoteErrorMessage(error)))
    setDrafts(await api.github.drafts(threadId, repo, number))
  }
  const editDraft = async (id: string, body: string): Promise<void> => {
    await api.github.updateDraft(threadId, repo, number, id, body).catch((error: unknown) => setProblem(remoteErrorMessage(error)))
    setDrafts(await api.github.drafts(threadId, repo, number))
  }
  const publish = async (): Promise<void> => {
    setPublishing(true)
    setProblem(null)
    try {
      const url = await api.github.publishReview(threadId, repo, number, { body: summary, event })
      setPublished(url || review?.url || '')
      setSummary('')
      await load()
    } catch (error) {
      setProblem(remoteErrorMessage(error))
    } finally {
      setPublishing(false)
    }
  }

  const renderComment = (comment: ReviewComment): ReactNode => (
    <CommentView comment={comment} onRemove={comment.origin !== 'github' ? () => void removeDraft(comment.id) : undefined} onEdit={comment.origin !== 'github' ? (body) => editDraft(comment.id, body) : undefined} />
  )
  const renderEditor = (item: Target): ReactNode => {
    return (
      <div className="review-editor">
        <textarea aria-label={`Comentário na linha ${item.line} de ${item.path}`} rows={3} autoFocus placeholder="Comentário (fica como rascunho até você publicar a revisão)" value={text} onChange={(change) => setText(change.target.value)}
          onKeyDown={(key) => { if (key.key === 'Enter' && (key.ctrlKey || key.metaKey)) { key.preventDefault(); void addDraft() } }} />
        <div className="review-editor-actions">
          <button className="button primary" disabled={!text.trim()} onClick={() => void addDraft()}>Adicionar comentário</button>
          <button className="button" onClick={() => setComposing(null)}>Cancelar</button>
        </div>
      </div>
    )
  }

  const canPublish = !publishing && review !== null && (event === 'APPROVE' || drafts.length > 0 || summary.trim().length > 0)
  return (
    <div className="overlay" onMouseDown={(mouse) => mouse.target === mouse.currentTarget && onClose()}>
      <div className="viewer review" role="dialog" aria-modal="true" aria-label={`Revisão do PR ${number}`}>
        <header className="viewer-head">
          <span className="viewer-path">PR #{number}{review ? ` · ${review.title}` : ''}</span>
          {review && <span className="viewer-tag">{review.base} ← {review.head}{review.author ? ` · @${review.author}` : ''}</span>}
          {review && (
            <button className="icon-button" aria-label="Abrir o PR no GitHub" title="Abrir no GitHub" onClick={() => void api.system.openExternal(review.url)}>
              <ExternalLink size={14} />
            </button>
          )}
          <button className="icon-button" aria-label="Fechar" title="Fechar (Esc)" onClick={onClose}>
            <X size={15} />
          </button>
        </header>
        <div className="viewer-body review-body">
          {problem && <p className="result failed review-problem">{problem}</p>}
          {!review && !problem && <p className="panel-empty"><Loader2 size={12} className="spin" aria-hidden /> Lendo o PR…</p>}
          {review && (
            <>
              {review.body.trim() && (
                <details className="review-description">
                  <summary>Descrição</summary>
                  <div className="review-comment-body">{review.body}</div>
                </details>
              )}
              {loose.length > 0 && (
                <div className="review-loose">
                  <p className="panel-empty">Comentários em linhas que não estão mais no PR:</p>
                  {loose.map((comment) => (
                    <div key={comment.id}>
                      <span className="review-loose-where">{comment.path}{comment.line ? `:${comment.line}` : ''}</span>
                      {renderComment(comment)}
                    </div>
                  ))}
                </div>
              )}
              {review.files.map((file) => (
                <FileDiff key={file.path} file={file} threads={threads} composing={composing} onCompose={(target) => { setComposing(target); setText('') }} renderComment={renderComment} renderEditor={renderEditor} />
              ))}
              {review.files.length === 0 && <p className="panel-empty">Este PR não muda nenhum arquivo.</p>}
            </>
          )}
        </div>
        {review && (
          <footer className="review-foot">
            {published !== null && (
              <p className="review-published">
                Revisão publicada.{' '}
                {published && <a href={published} onClick={(click) => { click.preventDefault(); void api.system.openExternal(published) }}>Ver no GitHub</a>}
              </p>
            )}
            <textarea className="review-summary" aria-label="Resumo da revisão" rows={2} placeholder="Resumo da revisão (opcional)" value={summary} onChange={(change) => setSummary(change.target.value)} />
            <div className="review-foot-row">
              <div className="review-events" role="radiogroup" aria-label="Tipo de revisão">
                {REVIEW_EVENTS.map((entry) => (
                  <button key={entry.event} role="radio" aria-checked={event === entry.event} className={event === entry.event ? 'on' : ''} onClick={() => setEvent(entry.event)}>
                    {entry.label}
                  </button>
                ))}
              </div>
              <span className="review-count">{drafts.length === 0 ? 'nenhum comentário pendente' : drafts.length === 1 ? '1 comentário pendente' : `${drafts.length} comentários pendentes`}</span>
              {askAgent && (
                <button className="button primary" title="Põe um pedido de revisão na caixa de mensagem: o agente deixa comentários como rascunho" onClick={() => { askAgent(reviewRequest(number, review.title, repo)); onClose() }}>
                  <Sparkles size={13} aria-hidden /> Revisar com o agente
                </button>
              )}
              <button className="button primary" disabled={!canPublish} onClick={() => void publish()}>
                {publishing ? 'Publicando…' : 'Publicar revisão'}
              </button>
            </div>
          </footer>
        )}
      </div>
    </div>
  )
}
