import { CheckCircle2, CircleDot, ExternalLink, Hammer, Loader2, MinusCircle, RefreshCw, Sparkles, XCircle } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { issueBranchName, type CheckState, type CiListing, type IssueListing } from '../../shared/github'
import type { GitStatus } from '../../shared/types'
import { remoteErrorMessage } from './format'
import { ExtraHead } from './PanelSection'
import { api } from './store'

/** What the GitHub parts of the panel can ask of the conversation. Both leave text for the person to send. */
export interface GitHubActions {
  askAgent?(text: string): void
  startConversation?(text: string): void
}

export const GitHubContext = createContext<GitHubActions>({})

/** The CLI's way of saying the repository isn't on GitHub: there is nothing to show. */
export function notOnGitHub(error?: string): boolean {
  return !!error && /no git remotes|known GitHub host|none of the git remotes|not a git repository/i.test(error)
}

/**
 * Errors CI and issues keep to themselves: the repository isn't on GitHub, or the CLI isn't
 * logged in, which the pull requests item right beside them already says.
 */
export function quietError(error?: string): boolean {
  return notOnGitHub(error) || (!!error && /gh auth login/i.test(error))
}

export const CHECK_TEXT: Record<CheckState, string> = { pending: 'rodando', success: 'passou', failure: 'falhou', neutral: 'sem resultado' }

export function CheckIcon({ state, size = 12 }: { state: CheckState; size?: number }) {
  const props = { size, className: `check-icon ${state}`, 'aria-hidden': true as const }
  if (state === 'pending') return <Loader2 {...props} className={`check-icon ${state} spin`} />
  if (state === 'success') return <CheckCircle2 {...props} />
  if (state === 'failure') return <XCircle {...props} />
  return <MinusCircle {...props} />
}

const RUN_POLL_MS = 15_000

/** The newest result of each workflow on the branch checked out, read again while one runs. */
export function useCi(threadId: string, repo: string, status: GitStatus): { listing: CiListing | null; load(): Promise<void> } {
  const [listing, setListing] = useState<CiListing | null>(null)

  const load = useCallback(async () => {
    setListing(await api.github.ci(threadId, repo).catch((error: unknown) => ({ available: true, branch: null, runs: [], head: null, error: remoteErrorMessage(error) })))
  }, [threadId, repo])

  // A new commit or a push starts new runs.
  const head = status.commits[0]?.hash
  useEffect(() => {
    void load()
  }, [load, status.branch, head, status.ahead])

  const pending = listing?.runs.some((run) => run.state === 'pending') ?? false
  useEffect(() => {
    if (!pending) return
    const timer = setInterval(() => {
      if (document.hasFocus()) void load()
    }, RUN_POLL_MS)
    return () => clearInterval(timer)
  }, [pending, load])

  return { listing, load }
}

/** The CI has something to say here: the CLI is there, the repository is on GitHub and on a branch. */
export function ciShown(listing: CiListing | null, status: GitStatus): listing is CiListing {
  return !!listing && listing.available && status.hasRemote && !!listing.branch && !quietError(listing.error)
}

/** The state of the runs in one word, the worst first: a failure matters more than what passed. */
export function ciState(listing: CiListing): CheckState | null {
  for (const state of ['failure', 'pending', 'success', 'neutral'] as const) {
    if (listing.runs.some((run) => run.state === state)) return state
  }
  return null
}

/** The runs, each a click away from GitHub, and a failure a click away from the agent. */
export function CiRuns({ threadId, repo, listing, onReload, onError }: { threadId: string; repo: string; listing: CiListing; onReload(): void; onError(message: string | null): void }) {
  const { askAgent } = useContext(GitHubContext)
  const [fixing, setFixing] = useState<number | null>(null)

  const fix = async (id: number): Promise<void> => {
    if (!askAgent) return
    setFixing(id)
    onError(null)
    try {
      askAgent(await api.github.ciFix(threadId, repo, id))
    } catch (error) {
      onError(remoteErrorMessage(error))
    } finally {
      setFixing(null)
    }
  }

  return (
    <>
      <ExtraHead note={listing.runs.length === 0 && !listing.error ? `Nenhuma execução em ${listing.branch}` : undefined}>
        <button className="icon-button" aria-label="Atualizar CI" title="Atualizar" onClick={onReload}>
          <RefreshCw size={12} />
        </button>
      </ExtraHead>
      {listing.error && <p className="panel-empty">{listing.error.split('\n')[0]}</p>}
      {listing.runs.length > 0 && (
        <ul className="ci-list" aria-label="Execuções da CI">
          {listing.runs.map((run) => {
            const earlier = listing.head && run.sha && !listing.head.startsWith(run.sha) && !run.sha.startsWith(listing.head)
            return (
              <li key={run.id} className={`ci-run ${run.state}`}>
                <button
                  className="pr-open"
                  title={`${run.workflow}: ${CHECK_TEXT[run.state]}${run.conclusion && run.state !== 'success' ? ` (${run.conclusion})` : ''}\n${run.title}\nCommit ${run.sha.slice(0, 7)}${earlier ? `; a branch está em ${listing.head!.slice(0, 7)}` : ''}\nAbrir no navegador: ${run.url}`}
                  onClick={() => void api.system.openExternal(run.url)}
                >
                  <CheckIcon state={run.state} />
                  <span className="pr-title">{run.workflow}</span>
                  <span className={`pr-tag ${run.state === 'failure' ? 'bad' : run.state === 'success' ? 'ok' : ''}`}>{CHECK_TEXT[run.state]}</span>
                  {earlier && <span className="pr-tag">commit anterior</span>}
                  <ExternalLink size={11} aria-hidden className="pr-external" />
                </button>
                {run.state === 'failure' && askAgent && (
                  <button className="button primary ci-fix" disabled={fixing !== null} title="Põe o log das etapas que falharam na caixa de mensagem, para você enviar" onClick={() => void fix(run.id)}>
                    {fixing === run.id ? <Loader2 size={12} className="spin" aria-hidden /> : <Sparkles size={12} aria-hidden />}
                    Fix Magic IA
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}

const ISSUES_SHOWN = 8

/** The open issues of the repository, read once when it opens and again on request. */
export function useIssues(threadId: string, repo: string): { listing: IssueListing | null; load(): Promise<void> } {
  const [listing, setListing] = useState<IssueListing | null>(null)

  const load = useCallback(async () => {
    setListing(await api.github.issues(threadId, repo).catch((error: unknown) => ({ available: true, issues: [], error: remoteErrorMessage(error) })))
  }, [threadId, repo])

  useEffect(() => {
    void load()
  }, [load])

  return { listing, load }
}

/** Issues have something to say here: the CLI is there and the repository is on GitHub. */
export function issuesShown(listing: IssueListing | null, status: GitStatus): listing is IssueListing {
  return !!listing && listing.available && status.hasRemote && !quietError(listing.error)
}

/** Open issues, each one a click away from a branch and a conversation about it. */
export function IssueList({ threadId, repo, status, listing, onReload, onStatus, onError }: { threadId: string; repo: string; status: GitStatus; listing: IssueListing; onReload(): void; onStatus(status: GitStatus): void; onError(message: string | null): void }) {
  const { startConversation } = useContext(GitHubContext)
  const [confirming, setConfirming] = useState<number | null>(null)
  const [starting, setStarting] = useState(false)
  const [all, setAll] = useState(false)

  const start = async (number: number): Promise<void> => {
    if (!startConversation) return
    setStarting(true)
    onError(null)
    try {
      const result = await api.github.startIssue(threadId, repo, number)
      onStatus(result.status)
      setConfirming(null)
      startConversation(result.text)
    } catch (error) {
      onError(remoteErrorMessage(error))
    } finally {
      setStarting(false)
    }
  }

  const shown = all ? listing.issues : listing.issues.slice(0, ISSUES_SHOWN)
  return (
    <>
      <ExtraHead note={listing.issues.length === 0 && !listing.error ? 'Nenhuma issue aberta' : undefined}>
        <button className="icon-button" aria-label="Atualizar issues" title="Atualizar" onClick={onReload}>
          <RefreshCw size={12} />
        </button>
      </ExtraHead>
      {listing.error && <p className="panel-empty">{listing.error.split('\n')[0]}</p>}
      {shown.length > 0 && (
        <ul className="pr-list" aria-label="Issues abertas">
          {shown.map((issue) => {
            const branch = issueBranchName(issue.number, issue.title)
            const exists = status.branches.some((entry) => entry.name === branch && !entry.remote)
            return (
              <li key={issue.number} className="issue">
                <div className={`pr${status.branch === branch ? ' current' : ''}`}>
                  <button className="pr-open" title={`#${issue.number} ${issue.title}${issue.author ? `\nde @${issue.author}` : ''}\nAbrir no navegador: ${issue.url}`} onClick={() => void api.system.openExternal(issue.url)}>
                    <CircleDot size={12} aria-hidden className="issue-icon" />
                    <span className="pr-number">#{issue.number}</span>
                    <span className="pr-title">{issue.title}</span>
                    {issue.labels.slice(0, 2).map((label) => <span key={label} className="pr-tag">{label}</span>)}
                    <ExternalLink size={11} aria-hidden className="pr-external" />
                  </button>
                  {startConversation && status.branch !== branch && (
                    <button className="pr-checkout" aria-label={`Trabalhar na issue ${issue.number}`} title="Trabalhar nesta issue" aria-expanded={confirming === issue.number} onClick={() => setConfirming(confirming === issue.number ? null : issue.number)}>
                      <Hammer size={12} />
                    </button>
                  )}
                </div>
                {confirming === issue.number && (
                  <div className="issue-confirm">
                    <p>
                      {exists ? <>Trocar para <code>{branch}</code>, que já existe,</> : <>Criar <code>{branch}</code> a partir de <code>{status.branch ?? 'HEAD'}</code></>} e abrir uma conversa com o texto da issue, para você revisar e enviar.
                    </p>
                    <div className="issue-confirm-actions">
                      <button className="button primary" disabled={starting} onClick={() => void start(issue.number)}>
                        {starting ? 'Preparando…' : 'Começar'}
                      </button>
                      <button className="button" disabled={starting} onClick={() => setConfirming(null)}>
                        Cancelar
                      </button>
                    </div>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {listing.issues.length > ISSUES_SHOWN && (
        <button className="panel-link" onClick={() => setAll(!all)}>
          {all ? 'Mostrar menos' : `Mostrar todas (${listing.issues.length})`}
        </button>
      )}
    </>
  )
}
