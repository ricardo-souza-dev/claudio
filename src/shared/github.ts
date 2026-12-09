// GitHub through its CLI: CI runs, issues and pull request reviews.
// See docs/adr-0006-ciclo-do-github.md.
import { plainText } from './processes'

export type CheckState = 'pending' | 'success' | 'failure' | 'neutral'

export interface CiRun {
  id: number
  workflow: string
  /** What the run is about: the commit subject or the PR title. */
  title: string
  state: CheckState
  /** GitHub's own words (`in_progress`, `completed`), for the tooltip. */
  status: string
  conclusion: string | null
  branch: string
  sha: string
  url: string
  event: string
  createdAt: string
}

export interface CiListing {
  /** False when the GitHub CLI isn't installed. */
  available: boolean
  branch: string | null
  /** The newest run of each workflow. */
  runs: CiRun[]
  /** The commit the branch is on here, to tell a result about an earlier one. */
  head: string | null
  error?: string
}

export interface Issue {
  number: number
  title: string
  url: string
  author: string
  labels: string[]
  updatedAt: string
}

export interface IssueListing {
  available: boolean
  issues: Issue[]
  error?: string
}

export interface IssueDetail extends Issue {
  body: string
  comments: { author: string; body: string; createdAt: string }[]
}

export interface DiffLine {
  kind: 'hunk' | 'add' | 'del' | 'context' | 'note'
  text: string
  /** Line in the file before the change: removed and unchanged lines. */
  old?: number
  /** Line in the file after it: added and unchanged lines. */
  new?: number
}

export interface PrFile {
  path: string
  /** The name before a rename. */
  previous?: string
  status: 'added' | 'removed' | 'modified' | 'renamed'
  additions: number
  deletions: number
  lines: DiffLine[]
  binary: boolean
  /** Lines past the limit were left out. */
  truncated: boolean
}

/** RIGHT is the file after the change, LEFT before it, as GitHub names them. */
export type ReviewSide = 'LEFT' | 'RIGHT'

export interface ReviewComment {
  id: string
  path: string
  /** Null for a published comment on a line the PR no longer has. */
  line: number | null
  side: ReviewSide
  body: string
  author: string
  origin: 'github' | 'person' | 'agent'
  createdAt: string
  url?: string
}

export interface PrReview {
  number: number
  title: string
  url: string
  body: string
  author: string
  base: string
  head: string
  headSha: string
  state: string
  files: PrFile[]
  /** Published on GitHub. */
  comments: ReviewComment[]
  /** Waiting here until the person publishes them. */
  drafts: ReviewComment[]
}

export type ReviewEvent = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'

export const REVIEW_EVENTS: { event: ReviewEvent; label: string }[] = [
  { event: 'COMMENT', label: 'Comentar' },
  { event: 'APPROVE', label: 'Aprovar' },
  { event: 'REQUEST_CHANGES', label: 'Pedir alterações' }
]

const PENDING = new Set(['queued', 'in_progress', 'waiting', 'requested', 'pending', 'expected'])
const FAILED = new Set(['failure', 'timed_out', 'startup_failure', 'action_required', 'error'])

/** One state out of a run's or a check's status and conclusion. */
export function checkState(status: string | null | undefined, conclusion: string | null | undefined): CheckState {
  const done = (status ?? '').toLowerCase()
  const result = (conclusion ?? '').toLowerCase()
  if (PENDING.has(done) || (!result && done !== 'completed')) return 'pending'
  if (result === 'success') return 'success'
  if (FAILED.has(result)) return 'failure'
  return 'neutral'
}

/** A PR's checks in one state: any failure wins, then anything still running. */
export function rollupState(rollup: unknown): CheckState | null {
  if (!Array.isArray(rollup) || rollup.length === 0) return null
  const states = rollup.map((entry: Record<string, unknown>) =>
    // A commit status (`state`) or a check run (`status` and `conclusion`).
    typeof entry.state === 'string' && entry.status === undefined
      ? checkState(entry.state === 'PENDING' || entry.state === 'EXPECTED' ? 'pending' : 'completed', entry.state)
      : checkState(entry.status as string, entry.conclusion as string)
  )
  if (states.includes('failure')) return 'failure'
  if (states.includes('pending')) return 'pending'
  if (states.includes('success')) return 'success'
  return 'neutral'
}

/** The newest run of each workflow, newest first. */
export function latestPerWorkflow(runs: CiRun[]): CiRun[] {
  const sorted = [...runs].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id)
  const seen = new Set<string>()
  return sorted.filter((run) => !seen.has(run.workflow) && seen.add(run.workflow))
}

/** Git quotes paths with special characters: `"caf\303\251.txt"`. */
function unquote(value: string): string {
  if (!value.startsWith('"') || !value.endsWith('"')) return value
  const bytes: number[] = []
  const inner = value.slice(1, -1)
  for (let i = 0; i < inner.length; i++) {
    const char = inner[i]
    if (char !== '\\') {
      bytes.push(...new TextEncoder().encode(char))
      continue
    }
    const next = inner[++i]
    if (/[0-7]/.test(next)) {
      bytes.push(parseInt(inner.slice(i, i + 3), 8))
      i += 2
    } else {
      bytes.push(({ n: 10, t: 9, r: 13, '"': 34, '\\': 92 } as Record<string, number>)[next] ?? next.charCodeAt(0))
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes))
}

/** `a/src/x.ts` → `src/x.ts`; `/dev/null` stays null. */
function diffPath(value: string): string | null {
  const path = unquote(value.trim().replace(/\t.*$/, ''))
  if (path === '/dev/null') return null
  return path.replace(/^[ab]\//, '')
}

export interface DiffLimits {
  maxLinesPerFile: number
  maxLines: number
}

const DEFAULT_LIMITS: DiffLimits = { maxLinesPerFile: 3000, maxLines: 20_000 }

/** A unified diff (`gh pr diff`) as files, each line with its numbers before and after the change. */
export function parsePrDiff(text: string, limits: DiffLimits = DEFAULT_LIMITS): PrFile[] {
  const files: PrFile[] = []
  let file: PrFile | null = null
  let oldLine = 0
  let newLine = 0
  let inHunk = false
  let budget = limits.maxLines
  const push = (line: DiffLine): void => {
    if (!file) return
    if (file.lines.length >= limits.maxLinesPerFile || budget <= 0) {
      file.truncated = true
      return
    }
    file.lines.push(line)
    budget--
  }
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (line.startsWith('diff --git ')) {
      const same = /^diff --git a\/(.+) b\/\1$/.exec(line)
      file = { path: same ? same[1] : line.slice('diff --git '.length), status: 'modified', additions: 0, deletions: 0, lines: [], binary: false, truncated: false }
      files.push(file)
      inHunk = false
      continue
    }
    if (!file) continue
    if (!inHunk) {
      if (line.startsWith('new file mode')) file.status = 'added'
      else if (line.startsWith('deleted file mode')) file.status = 'removed'
      else if (line.startsWith('rename from ')) {
        file.previous = unquote(line.slice('rename from '.length))
        file.status = 'renamed'
      } else if (line.startsWith('rename to ')) file.path = unquote(line.slice('rename to '.length))
      else if (line.startsWith('Binary files ') || line === 'GIT binary patch') file.binary = true
      else if (line.startsWith('--- ')) {
        const before = diffPath(line.slice(4))
        if (before && file.status !== 'renamed') file.path = before
      } else if (line.startsWith('+++ ')) {
        const after = diffPath(line.slice(4))
        if (after) file.path = after
      }
    }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (hunk) {
      inHunk = true
      oldLine = Number(hunk[1])
      newLine = Number(hunk[2])
      push({ kind: 'hunk', text: line })
      continue
    }
    if (!inHunk) continue
    if (line.startsWith('+')) {
      file.additions++
      push({ kind: 'add', text: line.slice(1), new: newLine++ })
    } else if (line.startsWith('-')) {
      file.deletions++
      push({ kind: 'del', text: line.slice(1), old: oldLine++ })
    } else if (line.startsWith(' ')) {
      push({ kind: 'context', text: line.slice(1), old: oldLine++, new: newLine++ })
    } else if (line.startsWith('\\')) {
      push({ kind: 'note', text: line.slice(1).trim() })
    }
    // Anything else (an empty last line) ends nothing: the next header starts a new file.
  }
  return files
}

/** Whether GitHub takes a comment there: a line the diff shows, on that side. */
export function commentable(file: PrFile, line: number, side: ReviewSide): boolean {
  return file.lines.some((entry) => (side === 'RIGHT' ? entry.new === line && entry.kind !== 'del' : entry.old === line && entry.kind !== 'add'))
}

/** "3-8, 20-31": the lines that take a comment on that side. */
export function commentableRanges(file: PrFile, side: ReviewSide): string {
  const numbers = file.lines
    .filter((entry) => (side === 'RIGHT' ? entry.kind === 'add' || entry.kind === 'context' : entry.kind === 'del' || entry.kind === 'context'))
    .map((entry) => (side === 'RIGHT' ? entry.new! : entry.old!))
    .sort((a, b) => a - b)
  const ranges: string[] = []
  for (let i = 0; i < numbers.length; i++) {
    const start = numbers[i]
    while (i + 1 < numbers.length && numbers[i + 1] <= numbers[i] + 1) i++
    ranges.push(start === numbers[i] ? String(start) : `${start}-${numbers[i]}`)
  }
  return ranges.join(', ')
}

const TIMESTAMP = /^\uFEFF?\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z ?/

/**
 * `gh run view --log-failed`, made readable: one heading per job and step instead of both on every
 * line, no timestamps or colors, and the end kept when it is long, because that is where it failed.
 * Recent logs no longer say which step a line came from: gh prints the whole job as "UNKNOWN STEP",
 * so the heading is the job alone, and the runner's cleanup after an error is left out.
 */
export function cleanFailedLog(raw: string, maxChars = 12_000): string {
  const lines: string[] = []
  const headings: number[] = []
  let current = ''
  let failed = false
  let cleanup = false
  for (const line of plainText(raw).split('\n')) {
    const match = /^([^\t]*)\t([^\t]*)\t(.*)$/.exec(line)
    let text = line
    if (match) {
      const step = match[2].trim()
      const where = /^unknown step$/i.test(step) || !step ? match[1].trim() : `${match[1].trim()} › ${step}`
      if (where !== current) {
        current = where
        failed = false
        cleanup = false
        headings.push(lines.length)
        lines.push(`== ${where}`)
      }
      text = match[3]
    }
    text = text.replace(TIMESTAMP, '')
    if (cleanup) continue
    if (failed && /^Post job cleanup\.?$/.test(text.trim())) {
      cleanup = true
      lines.push('[… limpeza do runner depois da falha omitida]')
      continue
    }
    if (/^##\[error\]/.test(text)) failed = true
    if (/^##\[endgroup\]/.test(text)) continue
    text = text.replace(/^##\[group\]/, '').replace(/^##\[(error|warning|notice)\]/, (_, level: string) => `${level}: `)
    lines.push(text.trimEnd())
  }
  while (lines.length > 0 && !lines[lines.length - 1]) lines.pop()
  let total = 0
  let start = lines.length
  while (start > 0 && total + lines[start - 1].length + 1 <= maxChars) total += lines[--start].length + 1
  if (start === 0) return lines.join('\n')
  // Cut from the top: the heading of the step it starts in comes back first.
  const heading = [...headings].reverse().find((index) => index < start)
  const kept = lines.slice(start)
  return [`[… início do log cortado]`, ...(heading !== undefined && !kept[0]?.startsWith('== ') ? [lines[heading]] : []), ...kept].join('\n')
}

/** A fence longer than any run of backticks inside, so the text can't close it. */
export function fenceFor(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((match) => match[0].length))
  return '`'.repeat(Math.max(3, longest + 1))
}

/** What "Consertar com o agente" puts in the message box: the person reads it before it goes. */
export function ciFixRequest(run: CiRun, log: string, head: string | null): string {
  const fence = fenceFor(log)
  const earlier = head && run.sha && !head.startsWith(run.sha) && !run.sha.startsWith(head)
    ? ` Esse resultado é do commit ${run.sha.slice(0, 7)}; a branch está em ${head.slice(0, 7)} aqui.`
    : ''
  return [
    `A CI falhou: ${run.workflow} na branch ${run.branch} (commit ${run.sha.slice(0, 7)}, ${run.url}).${earlier}`,
    'Encontre a causa e corrija. Se a falha não vier do código, diga o que precisa mudar.',
    '',
    'Log das etapas que falharam:',
    '',
    `${fence}text`,
    log || '(o GitHub não devolveu log para esta execução)',
    fence
  ].join('\n')
}

/** `issue-12-corrige-o-login`: the number first, then a readable part of the title. */
export function issueBranchName(number: number, title: string): string {
  const slug = title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 40)
    .replace(/-+$/, '')
  return slug ? `issue-${number}-${slug}` : `issue-${number}`
}

const ISSUE_BODY_CHARS = 6000
const ISSUE_COMMENT_CHARS = 1500
const ISSUE_COMMENTS = 5

function quote(text: string, max: number): string {
  const trimmed = text.trim()
  const cut = trimmed.length > max ? `${trimmed.slice(0, max).trimEnd()}\n[… cortado]` : trimmed
  return cut.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n')
}

/** What "Trabalhar nesta issue" puts in the new conversation's message box. */
export function issueRequest(issue: IssueDetail, branch: string, created: boolean, repo = ''): string {
  const parts = [
    `Trabalhe na issue #${issue.number} do GitHub${repo ? ` (repositório ${repo})` : ''}: ${issue.title}`,
    issue.url,
    created ? `Já estou na branch ${branch}, criada para ela.` : `Já estou na branch ${branch}, que já existia.`,
    '',
    issue.body.trim() ? `Texto da issue, escrito por @${issue.author}:\n\n${quote(issue.body, ISSUE_BODY_CHARS)}` : 'A issue não tem descrição.'
  ]
  if (issue.comments.length > 0) {
    const shown = issue.comments.slice(-ISSUE_COMMENTS)
    parts.push('', shown.length < issue.comments.length ? `Comentários (os ${shown.length} mais recentes de ${issue.comments.length}):` : 'Comentários:')
    for (const comment of shown) parts.push('', `@${comment.author}:`, quote(comment.body, ISSUE_COMMENT_CHARS))
  }
  return parts.join('\n')
}

/** What "Revisar com o agente" puts in the message box. */
export function reviewRequest(number: number, title: string, repo = ''): string {
  return [
    `Revise o PR #${number}${repo ? ` do repositório ${repo}` : ''}: ${title}`,
    'Leia as mudanças com read_pull_request e deixe cada observação na linha certa com comment_on_pull_request. Os comentários ficam como rascunho: eu reviso e publico.'
  ].join('\n')
}
