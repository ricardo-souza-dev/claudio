// GitHub through its CLI (`gh`), which brings the person's own login: CI runs, issues and pull
// request reviews. Arguments never pass through a shell. See docs/adr-0006-ciclo-do-github.md.
import {
  checkState,
  cleanFailedLog,
  latestPerWorkflow,
  parsePrDiff,
  type CiListing,
  type CiRun,
  type IssueDetail,
  type IssueListing,
  type PrReview,
  type ReviewComment,
  type ReviewEvent,
  type ReviewSide
} from '../shared/github'
import { NETWORK_TIMEOUT_MS, run, type RunOptions } from './git'

const RUN_FIELDS = 'databaseId,workflowName,displayTitle,status,conclusion,headBranch,headSha,url,event,createdAt'
const RUNS_LISTED = 20
const ISSUES_LISTED = 30
/** GitHub's own page size for review comments. More than that on one PR is rare. */
const COMMENTS_PER_PAGE = 100

/** "gh" is missing: the panel explains how to install it instead of failing. */
export const isMissingCli = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

interface RawRun {
  databaseId: number
  workflowName?: string
  displayTitle?: string
  status?: string
  conclusion?: string | null
  headBranch?: string
  headSha?: string
  url?: string
  event?: string
  createdAt?: string
}

function toRun(raw: RawRun): CiRun {
  return {
    id: raw.databaseId,
    workflow: raw.workflowName || 'Workflow',
    title: raw.displayTitle ?? '',
    state: checkState(raw.status, raw.conclusion),
    status: raw.status ?? '',
    conclusion: raw.conclusion || null,
    branch: raw.headBranch ?? '',
    sha: raw.headSha ?? '',
    url: raw.url ?? '',
    event: raw.event ?? '',
    createdAt: raw.createdAt ?? ''
  }
}

export interface PublishInput {
  body: string
  event: ReviewEvent
  commitId: string
  comments: { path: string; line: number; side: ReviewSide; body: string }[]
}

export class GitHubService {
  constructor(
    private root: string,
    private ghCommand: string[] = ['gh']
  ) {}

  private gh(args: string[], options: RunOptions = {}): Promise<string> {
    const [command, ...prefix] = this.ghCommand
    return run(command, [...prefix, ...args], this.root, { timeout: NETWORK_TIMEOUT_MS, ...options })
  }

  private async git(args: string[]): Promise<string> {
    return (await run('git', ['-C', this.root, ...args], this.root)).trim()
  }

  /** The branch checked out here and its commit; null for both outside a repository or detached. */
  async head(): Promise<{ branch: string | null; sha: string | null }> {
    const [branch, sha] = await Promise.all([this.git(['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => null), this.git(['rev-parse', 'HEAD']).catch(() => null)])
    return { branch: branch || null, sha: sha || null }
  }

  /** The newest run of each workflow on the branch checked out here. */
  async ci(): Promise<CiListing> {
    const { branch, sha } = await this.head()
    if (!branch) return { available: true, branch: null, runs: [], head: sha }
    try {
      const output = await this.gh(['run', 'list', '--branch', branch, '--limit', String(RUNS_LISTED), '--json', RUN_FIELDS])
      return { available: true, branch, runs: latestPerWorkflow((JSON.parse(output) as RawRun[]).map(toRun)), head: sha }
    } catch (error) {
      if (isMissingCli(error)) return { available: false, branch, runs: [], head: sha }
      return { available: true, branch, runs: [], head: sha, error: (error as Error).message }
    }
  }

  async run(id: number): Promise<CiRun> {
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Execução inválida.')
    return toRun(JSON.parse(await this.gh(['run', 'view', String(id), '--json', RUN_FIELDS])) as RawRun)
  }

  /** The log of the steps that failed, cleaned and cut to its end. */
  async failedLog(id: number, maxChars?: number): Promise<string> {
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Execução inválida.')
    return cleanFailedLog(await this.gh(['run', 'view', String(id), '--log-failed']), maxChars)
  }

  async issues(): Promise<IssueListing> {
    try {
      const output = await this.gh(['issue', 'list', '--state', 'open', '--limit', String(ISSUES_LISTED), '--json', 'number,title,url,author,labels,updatedAt'])
      const list = JSON.parse(output) as { number: number; title: string; url: string; author?: { login?: string }; labels?: { name?: string }[]; updatedAt?: string }[]
      return {
        available: true,
        issues: list.map((entry) => ({
          number: entry.number,
          title: entry.title,
          url: entry.url,
          author: entry.author?.login ?? '',
          labels: (entry.labels ?? []).map((label) => label.name ?? '').filter(Boolean),
          updatedAt: entry.updatedAt ?? ''
        }))
      }
    } catch (error) {
      if (isMissingCli(error)) return { available: false, issues: [] }
      return { available: true, issues: [], error: (error as Error).message }
    }
  }

  async issue(number: number): Promise<IssueDetail> {
    if (!Number.isSafeInteger(number) || number <= 0) throw new Error('Issue inválida.')
    const raw = JSON.parse(await this.gh(['issue', 'view', String(number), '--json', 'number,title,body,url,author,labels,updatedAt,comments'])) as {
      number: number
      title: string
      body?: string
      url: string
      author?: { login?: string }
      labels?: { name?: string }[]
      updatedAt?: string
      comments?: { author?: { login?: string }; body?: string; createdAt?: string }[]
    }
    return {
      number: raw.number,
      title: raw.title,
      body: raw.body ?? '',
      url: raw.url,
      author: raw.author?.login ?? '',
      labels: (raw.labels ?? []).map((label) => label.name ?? '').filter(Boolean),
      updatedAt: raw.updatedAt ?? '',
      comments: (raw.comments ?? []).map((comment) => ({ author: comment.author?.login ?? '', body: comment.body ?? '', createdAt: comment.createdAt ?? '' }))
    }
  }

  /** The PR, its changes line by line and the review comments already on it. Drafts are added by the caller. */
  async review(number: number): Promise<PrReview> {
    if (!Number.isSafeInteger(number) || number <= 0) throw new Error('PR inválido.')
    const [view, diff, comments] = await Promise.all([
      this.gh(['pr', 'view', String(number), '--json', 'number,title,body,url,author,baseRefName,headRefName,headRefOid,state']),
      this.gh(['pr', 'diff', String(number)]),
      this.gh(['api', `repos/{owner}/{repo}/pulls/${number}/comments?per_page=${COMMENTS_PER_PAGE}`])
    ])
    const pr = JSON.parse(view) as { number: number; title: string; body?: string; url: string; author?: { login?: string }; baseRefName?: string; headRefName?: string; headRefOid?: string; state?: string }
    const published = (JSON.parse(comments) as { id: number; path: string; line?: number | null; side?: string; body?: string; user?: { login?: string }; created_at?: string; html_url?: string }[]).map(
      (comment): ReviewComment => ({
        id: `gh-${comment.id}`,
        path: comment.path,
        line: comment.line ?? null,
        side: comment.side === 'LEFT' ? 'LEFT' : 'RIGHT',
        body: comment.body ?? '',
        author: comment.user?.login ?? '',
        origin: 'github',
        createdAt: comment.created_at ?? '',
        ...(comment.html_url ? { url: comment.html_url } : {})
      })
    )
    return {
      number: pr.number,
      title: pr.title,
      url: pr.url,
      body: pr.body ?? '',
      author: pr.author?.login ?? '',
      base: pr.baseRefName ?? '',
      head: pr.headRefName ?? '',
      headSha: pr.headRefOid ?? '',
      state: pr.state ?? '',
      files: parsePrDiff(diff),
      comments: published,
      drafts: []
    }
  }

  /** One review with all its line comments, as GitHub shows them together. Returns its address. */
  async publishReview(number: number, input: PublishInput): Promise<string> {
    if (!Number.isSafeInteger(number) || number <= 0) throw new Error('PR inválido.')
    if (input.event !== 'APPROVE' && !input.body.trim() && input.comments.length === 0) throw new Error('Escreva um comentário antes de publicar.')
    const payload = {
      commit_id: input.commitId,
      event: input.event,
      ...(input.body.trim() ? { body: input.body } : {}),
      comments: input.comments.map((comment) => ({ path: comment.path, line: comment.line, side: comment.side, body: comment.body }))
    }
    const output = await this.gh(['api', '--method', 'POST', `repos/{owner}/{repo}/pulls/${number}/reviews`, '--input', '-'], { input: JSON.stringify(payload) })
    return (JSON.parse(output) as { html_url?: string }).html_url ?? ''
  }
}
