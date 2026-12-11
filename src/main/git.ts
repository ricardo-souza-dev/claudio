import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { open, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { viewerImageType, type GitAction, type GitBranch, type GitCommit, type GitFile, type GitOverlap, type GitReapply, type GitStatus, type PrListing, type ProjectFile, type ProjectRepos, type ProjectSave, type PullRequest, type RepoRef } from '../shared/types'
import { rollupState } from '../shared/github'
import { isSensitivePath, resolveInside, SKIPPED_DIRS, walk } from './tools/builtin'

export interface ChangesForMessage {
  staged: boolean
  stat: string
  diff: string
  untracked: string[]
  /** Changed files whose contents aren't sent, because they usually hold secrets. */
  omitted: string[]
  recent: string[]
}

export interface ChangesForPr {
  base: string
  commits: string[]
  stat: string
  diff: string
  /** Changed files whose contents aren't sent, because they usually hold secrets. */
  omitted: string[]
}

const PR_COMMITS = 50
const RECENT_SUBJECTS = 10
const NEW_FILES_SHOWN = 10
const NEW_FILE_CHARS = 8000
const MAX_REPOS = 50
const NESTED_SCAN_DEPTH = 3
const LOCAL_TIMEOUT_MS = 30_000
export const NETWORK_TIMEOUT_MS = 120_000
const MAX_FILES_LISTED = 5000
const MAX_STATUS_ENTRIES = 2000
const MAX_DIFF_CHARS = 200_000
const MAX_READ_BYTES = 300_000
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
/** What the file viewer may save. Files it can edit are at most MAX_READ_BYTES when opened. */
const MAX_WRITE_BYTES = 5 * 1024 * 1024
const RECENT_COMMITS = 15
const MAX_BUFFER = 32 * 1024 * 1024
const PATHS_PER_CALL = 200
/** Windows refuses command lines past 32 767 characters. */
const MAX_PATH_ARGS_CHARS = 24_000
const MAX_MARKER_BYTES = 5 * 1024 * 1024
const CONFLICT_MARKER = /^(?:<{7}|>{7})(?: |\r?$)/m
/**
 * Ends the message of each stash "Guardar, trazer e reaplicar" makes: what it holds, the commit it
 * brought in and from where. The panel finds its way back to an unfinished sync from this alone.
 */
const SYNC_TAG = /\[claudio-sync (changes|files) ([0-9a-f]{40,64}) (\S+)\]$/

interface SyncTag {
  kind: 'changes' | 'files'
  target: string
  upstream: string
}

function syncTag(subject: string): SyncTag | null {
  const match = SYNC_TAG.exec(subject.trim())
  return match ? { kind: match[1] as SyncTag['kind'], target: match[2], upstream: match[3] } : null
}

/** A path exactly as written: `[id]` in a route folder is a name, not a pattern. */
const literal = (file: string): string => `:(literal)${file}`
const splitNul = (text: string): string[] => text.split('\0').filter(Boolean)
const commitCount = (count: number): string => (count === 1 ? '1 commit' : `${count} commits`)

/** A few names for a message, and how many more. */
function fileNames(paths: string[]): string {
  const shown = paths.slice(0, 3).join(', ')
  return paths.length > 3 ? `${shown} e mais ${paths.length - 3}` : shown
}

function divergedError(upstream: string, ahead: number, behind: number): Error {
  const incoming = behind === 1 ? '1 commit novo' : `${behind} commits novos`
  return new Error(`Esta branch e ${upstream} divergiram: há ${incoming} no remoto e ${commitCount(ahead)} aqui. Junte os dois históricos: reaplicar seus commits por cima dos do remoto (rebase) ou mesclar (merge).`)
}

export interface RunOptions {
  timeout?: number
  /** Written to the command's standard input. */
  input?: string
}

export function run(command: string, args: string[], cwd: string, options: RunOptions = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      command,
      args,
      {
        cwd,
        windowsHide: true,
        timeout: options.timeout ?? LOCAL_TIMEOUT_MS,
        maxBuffer: MAX_BUFFER,
        // Without a terminal to answer on, a credentials prompt would otherwise hang until the timeout.
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' }
      },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout)
        const code = (error as NodeJS.ErrnoException).code
        const detail = String(stderr).trim() || String(stdout).trim() || error.message
        reject(Object.assign(new Error(detail), { code }))
      }
    )
    if (options.input !== undefined) child.stdin?.end(options.input)
    else child.stdin?.end()
  })
}

/** Reads `git status --porcelain=v2 --branch -z`. */
export function parseStatus(output: string): Pick<GitStatus, 'branch' | 'upstream' | 'ahead' | 'behind' | 'files'> {
  const result: ReturnType<typeof parseStatus> = { branch: null, upstream: null, ahead: 0, behind: 0, files: [] }
  const entries = output.split('\0')
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (!entry) continue
    if (entry.startsWith('# branch.head ')) {
      const head = entry.slice('# branch.head '.length)
      result.branch = head === '(detached)' ? null : head
    } else if (entry.startsWith('# branch.upstream ')) {
      result.upstream = entry.slice('# branch.upstream '.length)
    } else if (entry.startsWith('# branch.ab ')) {
      const [ahead, behind] = entry.slice('# branch.ab '.length).split(' ')
      result.ahead = Math.abs(Number(ahead))
      result.behind = Math.abs(Number(behind))
    } else if (result.files.length >= MAX_STATUS_ENTRIES) {
      continue
    } else if (entry.startsWith('? ')) {
      result.files.push({ path: entry.slice(2), index: '.', worktree: '?', untracked: true })
    } else if (entry.startsWith('1 ') || entry.startsWith('2 ') || entry.startsWith('u ')) {
      // The path is whatever follows a fixed number of space-separated fields, and may hold spaces.
      const fields = entry[0] === '1' ? 8 : entry[0] === '2' ? 9 : 10
      const pieces = entry.split(' ')
      const file: GitFile = { path: pieces.slice(fields).join(' '), index: pieces[1][0], worktree: pieces[1][1] }
      if (pieces[2]?.startsWith('S')) file.submodule = true
      if (entry[0] === 'u') file.conflicted = true
      if (entry[0] === '2') file.renamedFrom = entries[++i]
      result.files.push(file)
    }
  }
  return result
}

/**
 * Finds every repository in the project: the root, its submodules (at any depth), and
 * independent clones kept in subfolders, as in a workspace folder holding several projects.
 */
export async function discoverRepositories(root: string): Promise<ProjectRepos> {
  const found = new Map<string, RepoRef>()
  const uninitialized: string[] = []
  const add = (relative: string, kind: RepoRef['kind']): void => {
    if (!found.has(relative)) found.set(relative, { path: relative, name: path.basename(relative) || path.basename(root), kind })
  }

  if (await stat(path.join(root, '.git')).catch(() => null)) {
    add('', 'root')
    // Without .gitmodules there are no submodules, and `submodule status` costs about 2 s on Windows
    // even then, on every refresh of the panel.
    const hasSubmodules = await stat(path.join(root, '.gitmodules')).then(() => true, () => false)
    const output = hasSubmodules ? await run('git', ['-C', root, 'submodule', 'status', '--recursive'], root).catch(() => '') : ''
    for (const line of output.split('\n')) {
      // Each line: a state character, the commit, the path, and sometimes a description in parentheses.
      const match = /^(.)[0-9a-f]+ (.+?)(?: \(.*\))?$/.exec(line)
      if (!match) continue
      if (match[1] === '-') uninitialized.push(match[2])
      else add(match[2], 'submodule')
    }
  }

  const scan = async (dir: string, depth: number): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory() || SKIPPED_DIRS.has(entry.name) || found.size >= MAX_REPOS) continue
      const child = path.join(dir, entry.name)
      if (await stat(path.join(child, '.git')).catch(() => null)) {
        add(path.relative(root, child).replaceAll('\\', '/'), 'nested')
      } else if (depth < NESTED_SCAN_DEPTH) {
        await scan(child, depth + 1)
      }
    }
  }
  await scan(root, 1)

  const repos = [...found.values()].sort((a, b) => a.path.localeCompare(b.path))
  await markWorktrees(root, repos)
  return { repos, uninitializedSubmodules: uninitialized }
}

/** Paths compared as the file system does: Windows ignores case. */
const samePath = (value: string): string => {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/**
 * A worktree is another folder of a repository, on another branch: its Git folder sits under
 * the repository's own, which `--git-common-dir` names. It is marked, and tied to its
 * repository when that one is in the project too, so the panel can show it beneath it.
 */
async function markWorktrees(root: string, repos: RepoRef[]): Promise<void> {
  const dirs = await Promise.all(
    repos.map(async (repo) => {
      const output = await run('git', ['-C', path.join(root, repo.path), 'rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'], root).catch(() => '')
      const [gitDir, commonDir] = output.split('\n').map((line) => line.trim())
      return gitDir && commonDir ? { gitDir: samePath(gitDir), commonDir: samePath(commonDir) } : null
    })
  )
  const owners = new Map<string, string>()
  repos.forEach((repo, index) => {
    const dir = dirs[index]
    if (dir && dir.gitDir === dir.commonDir) owners.set(dir.gitDir, repo.path)
  })
  repos.forEach((repo, index) => {
    const dir = dirs[index]
    if (!dir || dir.gitDir === dir.commonDir) return
    repo.worktree = true
    const owner = owners.get(dir.commonDir)
    if (owner !== undefined && owner !== repo.path) repo.worktreeOf = owner
  })
}

/** Everything the project panel does with Git, with arguments never passing through a shell. */
export class GitService {
  constructor(
    private root: string,
    private ghCommand: string[] = ['gh']
  ) {}

  private git(args: string[], options?: RunOptions): Promise<string> {
    return run('git', ['-C', this.root, ...args], this.root, options)
  }

  private gh(args: string[], options?: RunOptions): Promise<string> {
    const [command, ...prefix] = this.ghCommand
    return run(command, [...prefix, ...args], this.root, options)
  }

  private async isRepo(): Promise<boolean> {
    return this.git(['rev-parse', '--is-inside-work-tree'])
      .then((output) => output.trim() === 'true')
      .catch(() => false)
  }

  private async hasHead(): Promise<boolean> {
    return this.git(['rev-parse', '--verify', '-q', 'HEAD'])
      .then(() => true)
      .catch(() => false)
  }

  private async remoteName(): Promise<string | null> {
    const remotes = (await this.git(['remote']).catch(() => '')).split('\n').map((name) => name.trim()).filter(Boolean)
    return remotes.includes('origin') ? 'origin' : (remotes[0] ?? null)
  }

  /**
   * Git enters each submodule to tell whether it has changes of its own, and one it can't read,
   * such as a submodule whose HEAD is missing, fails the whole status. Then submodules are
   * compared by commit only: each one has its own block in the panel, where its error shows.
   */
  private async porcelain(extra: string[] = []): Promise<string> {
    const args = ['status', '--porcelain=v2', '--branch', '-z', ...extra]
    return this.git(args).catch(() => this.git([...args, '--ignore-submodules=dirty']))
  }

  async status(): Promise<GitStatus> {
    if (!(await this.isRepo())) {
      return { isRepo: false, branch: null, upstream: null, ahead: 0, behind: 0, hasRemote: false, files: [], branches: [], commits: [] }
    }
    const [statusOutput, refs, commits, remote] = await Promise.all([
      this.porcelain(['--untracked-files=all']),
      this.refs(),
      this.commits(),
      this.remoteName()
    ])
    const parsed = parseStatus(statusOutput)
    const status: GitStatus = { isRepo: true, ...parsed, hasRemote: remote !== null, branches: refs.branches, commits }
    // Both are extras: if reading them fails, the panel works as it did without them.
    const blocked = parsed.upstream !== null && parsed.behind > 0 && parsed.ahead === 0 && parsed.files.length > 0
    const [overlap, reapply] = await Promise.all([
      blocked ? this.overlap(parsed.files).catch(() => []) : [],
      refs.stash ? this.reapplyState(parsed.files, refs.stash).catch(() => null) : null
    ])
    if (overlap.length > 0) status.overlap = overlap
    if (reapply) status.reapply = reapply
    return status
  }

  /** Branches, and the newest stash with its message, which says whether a sync waits on a choice. */
  private async refs(): Promise<{ branches: GitBranch[]; stash: { oid: string; subject: string } | null }> {
    const plain = '%(refname)%00%(refname:short)%00%(HEAD)'
    const output = await this.git(['for-each-ref', `--format=${plain}%00%(if:equals=refs/stash)%(refname)%(then)%(objectname) %(subject)%(end)`, 'refs/heads', 'refs/remotes', 'refs/stash'])
      // Conditions in the format arrived in Git 2.13: an older Git still lists the branches.
      .catch(() => this.git(['for-each-ref', `--format=${plain}`, 'refs/heads', 'refs/remotes']))
      .catch(() => '')
    const all: GitBranch[] = []
    let stash: { oid: string; subject: string } | null = null
    for (const line of output.split('\n')) {
      const [ref, name, head, top = ''] = line.split('\0')
      if (!ref) continue
      if (ref === 'refs/stash') {
        const space = top.indexOf(' ')
        if (space > 0) stash = { oid: top.slice(0, space), subject: top.slice(space + 1) }
        continue
      }
      if (ref.endsWith('/HEAD')) continue
      all.push({ name, current: head === '*', remote: ref.startsWith('refs/remotes/') })
    }
    // A remote branch that already exists locally would only be noise in the list.
    const local = new Set(all.filter((branch) => !branch.remote).map((branch) => branch.name))
    return { branches: all.filter((branch) => !branch.remote || !local.has(branch.name.split('/').slice(1).join('/'))), stash }
  }

  private async branches(): Promise<GitBranch[]> {
    return (await this.refs()).branches
  }

  /**
   * Local changes that the commits to bring also touch, which a fast-forward refuses: changed
   * files, and new ones with the name of a file that comes in. A rename counts on both sides.
   */
  private async overlap(files: GitFile[], target = '@{u}'): Promise<GitOverlap[]> {
    const incoming = new Set(splitNul(await this.git(['diff', '--name-only', '--no-renames', '-z', 'HEAD', target])))
    const found: GitOverlap[] = files
      .filter((file) => incoming.has(file.path) || (file.renamedFrom !== undefined && incoming.has(file.renamedFrom)))
      .map((file) => ({ path: file.path, ...(file.untracked ? { untracked: true } : {}), ...(file.submodule ? { submodule: true } : {}) }))
    const untracked = found.filter((entry) => entry.untracked)
    for (let start = 0; start < untracked.length; start += PATHS_PER_CALL) {
      const chunk = untracked.slice(start, start + PATHS_PER_CALL)
      // Hashed as Git would store them, so line endings converted on checkout still compare equal.
      const [mine, theirs] = await Promise.all([
        this.git(['hash-object', '--', ...chunk.map((entry) => entry.path)]),
        this.git(['rev-parse', ...chunk.map((entry) => `${target}:${entry.path}`)])
      ]).catch(() => ['', ''])
      const mineIds = mine.split('\n').map((line) => line.trim())
      const theirIds = theirs.split('\n').map((line) => line.trim())
      chunk.forEach((entry, index) => {
        if (mineIds[index] && mineIds[index] === theirIds[index]) entry.same = true
      })
    }
    return found
  }

  /** What "Guardar, trazer e reaplicar" left behind when a conflict stopped it, read from Git alone. */
  private async reapplyState(files: GitFile[], top: { oid: string; subject: string }): Promise<GitReapply | null> {
    const tag = syncTag(top.subject)
    if (tag?.kind !== 'changes') return null
    const [head, busy, stashed] = await Promise.all([this.git(['rev-parse', 'HEAD']), this.operationInProgress(), this.stashPaths(top.oid)])
    // Once the person moves on (a commit, a merge of their own), the stash is just a stash.
    if (head.trim() !== tag.target || busy) return null
    const conflicted = files.filter((file) => file.conflicted).map((file) => file.path)
    const unresolved: string[] = []
    for (const file of conflicted) if (await this.hasMarkers(file)) unresolved.push(file)
    return { upstream: tag.upstream, conflicted, unresolved, ready: stashed.filter((file) => !conflicted.includes(file)) }
  }

  /** The same, for an action about to change it: the newest stash has to be the sync's. */
  private async reapplyNow(): Promise<{ state: GitReapply; oid: string; tag: SyncTag }> {
    const [statusOutput, refs] = await Promise.all([this.porcelain(['--untracked-files=all']), this.refs()])
    const tag = refs.stash ? syncTag(refs.stash.subject) : null
    const state = refs.stash && tag ? await this.reapplyState(parseStatus(statusOutput).files, refs.stash) : null
    if (!state || !refs.stash || !tag) throw new Error('Não há alterações sendo reaplicadas neste repositório.')
    return { state, oid: refs.stash.oid, tag }
  }

  /** A merge, rebase, cherry-pick or revert that Git is in the middle of. */
  private async operationInProgress(): Promise<boolean> {
    const names = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply']
    const output = await this.git(['rev-parse', ...names.flatMap((name) => ['--git-path', name])])
    const places = output.split('\n').map((line) => line.trim()).filter(Boolean)
    const found = await Promise.all(places.map((place) => stat(path.resolve(this.root, place)).then(() => true, () => false)))
    return found.includes(true)
  }

  private async hasMarkers(file: string): Promise<boolean> {
    const absolute = await resolveInside(this.root, file).catch(() => null)
    const handle = absolute ? await open(absolute, 'r').catch(() => null) : null
    if (!handle) return false
    try {
      const size = Math.min((await handle.stat()).size, MAX_MARKER_BYTES)
      const buffer = Buffer.alloc(size)
      const { bytesRead } = await handle.read(buffer, 0, size, 0)
      return CONFLICT_MARKER.test(buffer.subarray(0, bytesRead).toString('utf8'))
    } finally {
      await handle.close()
    }
  }

  /** The tracked files a stash holds: what its commit changed from the one it was made on. */
  private async stashPaths(oid: string): Promise<string[]> {
    return splitNul(await this.git(['diff', '--name-only', '--no-renames', '-z', `${oid}^1`, oid]))
  }

  private async stashTop(): Promise<string | null> {
    return this.git(['rev-parse', '-q', '--verify', 'refs/stash']).then((output) => output.trim() || null, () => null)
  }

  /** `stash@{n}`, which is how stash commands name an entry. */
  private async stashRef(oid: string): Promise<string | null> {
    const list = (await this.git(['stash', 'list', '--format=%H']).catch(() => '')).split('\n').map((line) => line.trim())
    const index = list.indexOf(oid)
    return index < 0 ? null : `stash@{${index}}`
  }

  /** The stash of one kind that a sync to `target` made, wherever it is in the list now. */
  private async syncStash(kind: SyncTag['kind'], target: string): Promise<string | null> {
    for (const line of (await this.git(['stash', 'list', '--format=%H%x00%gs']).catch(() => '')).split('\n')) {
      const [oid, subject = ''] = line.split('\0')
      const tag = syncTag(subject)
      if (tag?.kind === kind && tag.target === target) return oid.trim()
    }
    return null
  }

  /** Stashes exactly these paths and returns the new stash commit. */
  private async stashPush(message: string, paths: string[], untracked: boolean): Promise<string> {
    const specs = paths.map(literal)
    if (specs.reduce((sum, spec) => sum + spec.length + 1, 0) > MAX_PATH_ARGS_CHARS) {
      throw new Error('São arquivos demais para guardar de uma vez. Sincronize pelo terminal.')
    }
    const before = await this.stashTop()
    await this.git(['stash', 'push', '-q', ...(untracked ? ['--include-untracked'] : []), '-m', message, '--', ...specs])
    const after = await this.stashTop()
    if (!after || after === before) throw new Error('O Git não guardou as alterações.')
    return after
  }

  private async popStash(oid: string): Promise<void> {
    const ref = await this.stashRef(oid)
    if (!ref) throw new Error('A cópia guardada não está mais no stash.')
    await this.git(['stash', 'pop', '-q', ref])
  }

  /** Drops a stash of new files when each one matches the file that came in: nothing is lost. */
  private async dropIfSame(oid: string, target: string): Promise<void> {
    const paths = splitNul(await this.git(['ls-tree', '-r', '--name-only', '-z', `${oid}^3`]).catch(() => ''))
    if (paths.length === 0) return
    const same = await this.git(['diff', '--quiet', `${oid}^3`, target, '--', ...paths.map(literal)]).then(() => true, () => false)
    const ref = same ? await this.stashRef(oid) : null
    if (ref) await this.git(['stash', 'drop', '-q', ref])
  }

  private async commits(): Promise<GitCommit[]> {
    const output = await this.git(['log', `-n${RECENT_COMMITS}`, '--format=%h%x00%s%x00%an%x00%at']).catch(() => '')
    return output
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [hash, subject, author, at] = line.split('\0')
        return { hash, subject, author, at: Number(at) }
      })
  }

  async diff(file: string, staged: boolean): Promise<string> {
    const absolute = await resolveInside(this.root, file)
    const output = await this.git(['diff', '--no-color', ...(staged ? ['--cached'] : []), '--', file])
    if (output) return output.length > MAX_DIFF_CHARS ? `${output.slice(0, MAX_DIFF_CHARS)}\n[… diff cortado]` : output
    // An untracked file has no diff yet: show all of it as new.
    const content = await this.readAbsolute(absolute).catch(() => null)
    if (!content) return ''
    if (content.binary) return 'Arquivo binário.'
    return content.text.split(/\r?\n/).map((line) => `+${line}`).join('\n')
  }

  /**
   * What a model reads to write the commit message: what is staged, or everything when
   * nothing is. Files that usually hold secrets are named but their contents never leave.
   */
  /** The remote branch a PR from this one would target: the remote's default, else main or master. */
  private async prBase(): Promise<string> {
    const head = (await this.git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).catch(() => '')).trim()
    if (head) return head
    for (const candidate of ['origin/main', 'origin/master']) {
      if ((await this.git(['rev-parse', '--verify', '--quiet', candidate]).catch(() => '')).trim()) return candidate
    }
    throw new Error('Não encontrei a branch principal do remoto para comparar.')
  }

  /** What a model reads to write a PR: the commits and the diff of this branch against the remote's default. */
  async changesForPr(): Promise<ChangesForPr> {
    const base = await this.prBase()
    const names = (await this.git(['diff', '--name-only', '-z', `${base}...HEAD`])).split('\0').filter(Boolean)
    if (names.length === 0) throw new Error(`Esta branch não tem diferenças em relação a ${base}.`)
    const omitted = names.filter(isSensitivePath)
    const pathspec = ['--', '.', ...omitted.map((file) => `:(exclude,literal)${file}`)]
    const [stat, diff, log] = await Promise.all([
      this.git(['diff', '--no-color', '--stat', `${base}...HEAD`, ...pathspec]),
      this.git(['diff', '--no-color', `${base}...HEAD`, ...pathspec]),
      this.git(['log', `-n${PR_COMMITS}`, '--format=%s', `${base}..HEAD`]).catch(() => '')
    ])
    return { base, commits: log.split('\n').filter(Boolean), stat: stat.trim(), diff: diff.trim(), omitted }
  }

  async changesForMessage(): Promise<ChangesForMessage> {
    const names = async (args: string[]): Promise<string[]> => (await this.git(args)).split('\0').filter(Boolean)
    const stagedNames = await names(['diff', '--cached', '--name-only', '-z'])
    const staged = stagedNames.length > 0
    const changedNames = staged ? stagedNames : await names(['diff', '--name-only', '-z'])
    const newFiles = staged ? [] : await names(['ls-files', '-o', '--exclude-standard', '-z'])
    if (changedNames.length === 0 && newFiles.length === 0) throw new Error('Não há alterações para descrever.')

    const omitted = [...changedNames, ...newFiles].filter(isSensitivePath)
    const base = ['diff', '--no-color', ...(staged ? ['--cached'] : [])]
    const pathspec = ['--', '.', ...omitted.map((file) => `:(exclude,literal)${file}`)]
    const [stat, diff, log] = await Promise.all([
      this.git([...base, '--stat', ...pathspec]),
      this.git([...base, ...pathspec]),
      this.git(['log', `-n${RECENT_SUBJECTS}`, '--format=%s']).catch(() => '')
    ])

    // New files have no diff, so the first few are shown whole.
    const untracked = newFiles.filter((file) => !isSensitivePath(file))
    let shown = diff
    for (const file of untracked.slice(0, NEW_FILES_SHOWN)) {
      const content = await this.read(file).catch(() => null)
      if (content && !content.binary) shown += `\n--- /dev/null\n+++ ${file}\n${content.text.slice(0, NEW_FILE_CHARS)}\n`
    }
    return { staged, stat: stat.trim(), diff: shown.trim(), untracked, omitted, recent: log.split('\n').filter(Boolean) }
  }

  async act(action: GitAction): Promise<void> {
    switch (action.type) {
      case 'init':
        await this.git(['init'])
        return
      case 'init-submodules':
        await this.git(['submodule', 'update', '--init', '--recursive'], { timeout: NETWORK_TIMEOUT_MS })
        return
      case 'stage':
        await this.git(['add', '--', ...action.paths])
        return
      case 'unstage':
        if (await this.hasHead()) await this.git(['restore', '--staged', '--', ...action.paths])
        else await this.git(['rm', '--cached', '-q', '--', ...action.paths])
        return
      case 'discard':
        await this.discard(action.paths)
        return
      case 'commit':
        if (!action.message.trim()) throw new Error('Escreva o texto do commit.')
        await this.git(['commit', '-m', action.message])
        return
      case 'switch':
        await this.validateBranchName(action.branch)
        if ((await this.branches()).find((branch) => branch.name === action.branch)?.remote) {
          await this.git(['switch', '--track', action.branch])
        } else {
          await this.git(['switch', action.branch])
        }
        return
      case 'create-branch':
        await this.validateBranchName(action.branch)
        await this.git(['switch', '-c', action.branch])
        return
      case 'fetch':
        await this.git(['fetch', '--prune'], { timeout: NETWORK_TIMEOUT_MS })
        return
      case 'pull':
        // Fast-forward only: a merge the user didn't ask for is harder to undo than this error.
        await this.git(['pull', '--ff-only'], { timeout: NETWORK_TIMEOUT_MS })
        return
      case 'push':
        await this.push()
        return
      case 'sync':
        await this.sync()
        return
      case 'ignore':
        if (typeof action.path !== 'string') throw new Error('Pedido inválido.')
        if (action.scope !== 'file' && action.scope !== 'folder') throw new Error('Pedido inválido.')
        await this.ignore(action.path, action.scope)
        return
      case 'integrate':
        if (action.strategy !== 'rebase' && action.strategy !== 'merge') throw new Error('Pedido inválido.')
        await this.integrate(action.strategy)
        return
      case 'stash-and-sync':
        if (!Array.isArray(action.replace) || action.replace.some((file) => typeof file !== 'string')) throw new Error('Pedido inválido.')
        await this.stashAndSync(action.replace)
        return
      case 'take':
        if (typeof action.path !== 'string' || (action.side !== 'mine' && action.side !== 'remote')) throw new Error('Pedido inválido.')
        await this.take(action.path, action.side)
        return
      case 'finish-reapply':
        await this.finishReapply()
        return
      case 'cancel-reapply':
        await this.cancelReapply()
        return
    }
  }

  /**
   * One click to be even with the remote: fetch, bring new commits by fast-forward, then send
   * local ones. When both sides have new commits it stops and says so, because choosing between
   * merge and rebase belongs to the person. It also stops, quietly, when local changes are in
   * the way: the status then lists them, and the panel offers to set them aside.
   */
  private async sync(): Promise<void> {
    if (!parseStatus(await this.porcelain()).upstream) {
      await this.push()
      return
    }
    await this.git(['fetch', '--prune'], { timeout: NETWORK_TIMEOUT_MS })
    const { upstream, ahead, behind, files } = parseStatus(await this.porcelain(['--untracked-files=all']))
    if (ahead > 0 && behind > 0) throw divergedError(upstream ?? 'o remoto', ahead, behind)
    if (behind > 0 && files.length > 0 && (await this.overlap(files).catch(() => [])).length > 0) return
    if (behind > 0) await this.git(['pull', '--ff-only'], { timeout: NETWORK_TIMEOUT_MS })
    if (ahead > 0) await this.git(['push'], { timeout: NETWORK_TIMEOUT_MS })
  }

  /**
   * Adds a file, or the folder it is in, to the repository's `.gitignore`, anchored to the root.
   * What Git already tracks would keep being tracked, so it is also taken out of the index: the
   * files stay on disk, and the removal shows up as a change to commit.
   */
  private async ignore(file: string, scope: 'file' | 'folder'): Promise<void> {
    if (typeof file !== 'string' || file === '' || file.startsWith('/') || file.split('/').includes('..') || /[\r\n]/.test(file)) throw new Error('Não dá para ignorar este caminho por aqui: use o terminal.')
    const info = await stat(path.join(this.root, file)).catch(() => null)
    const entry = parseStatus(await this.porcelain(['--untracked-files=all'])).files.find((candidate) => candidate.path === file)
    if (!info && !entry) throw new Error('Esse arquivo não existe mais.')
    if (entry?.conflicted) throw new Error('Resolva o conflito deste arquivo antes de ignorá-lo.')
    if (entry?.submodule) throw new Error('Um submódulo não se ignora por aqui.')
    const folder = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : null
    if (scope === 'folder' && !folder) throw new Error('Este arquivo está na raiz do repositório: ignore só o arquivo.')
    const subject = scope === 'folder' ? folder! : file
    const isFolder = scope === 'folder' || !!info?.isDirectory()
    const escaped = subject.replace(/[\\*?[\]]/g, '\\$&').replace(/ +$/, (spaces) => spaces.replace(/ /g, '\\ '))
    const rule = `/${escaped}${isFolder ? '/' : ''}`
    const target = path.join(this.root, '.gitignore')
    const current = await readFile(target, 'utf8').catch(() => '')
    const eol = current.includes('\r\n') ? '\r\n' : '\n'
    if (!current.split(/\r?\n/).includes(rule)) {
      const separator = current === '' || current.endsWith('\n') ? '' : eol
      await writeFile(target, `${current}${separator}${rule}${eol}`, 'utf8')
    }
    // Whatever Git tracks there would stay tracked: out of the index, but not off the disk.
    if ((await this.git(['ls-files', '-z', '--', literal(subject)])).length > 0) {
      await this.git(['rm', '-r', '-f', '--cached', '-q', '--ignore-unmatch', '--', literal(subject)])
    }
  }

  /**
   * Joins a diverged branch with its remote, then sends it. Rebase puts the local commits on top
   * of the remote's; merge adds a commit that ties both. Never forced. A conflict aborts the
   * operation, so the repository is left exactly as it was, and says which files collided.
   */
  private async integrate(strategy: 'rebase' | 'merge'): Promise<void> {
    if (await this.operationInProgress()) throw new Error('Há um merge, rebase ou cherry-pick em andamento nesta pasta. Conclua ou cancele antes.')
    if (!parseStatus(await this.porcelain()).upstream) throw new Error('Esta branch não acompanha uma branch remota.')
    await this.git(['fetch', '--prune'], { timeout: NETWORK_TIMEOUT_MS })
    const { upstream, ahead, behind, files } = parseStatus(await this.porcelain(['--untracked-files=all']))
    if (!upstream) throw new Error('Esta branch não acompanha uma branch remota.')
    if (files.some((file) => !file.untracked)) {
      throw new Error('Há alterações em arquivos já versionados. Faça o commit ou desfaça essas alterações antes de juntar os históricos.')
    }
    if (behind > 0 && ahead === 0) await this.git(['pull', '--ff-only'], { timeout: NETWORK_TIMEOUT_MS })
    else if (behind > 0) {
      try {
        await this.git(strategy === 'rebase' ? ['rebase', upstream] : ['merge', '--no-edit', upstream], { timeout: NETWORK_TIMEOUT_MS })
      } catch (error) {
        if (!(await this.operationInProgress().catch(() => false))) throw error
        const conflicted = await this.unmerged()
        await this.git([strategy, '--abort']).catch(() => undefined)
        const where = conflicted.length > 0 ? `em ${fileNames(conflicted)}` : 'nos mesmos arquivos'
        throw new Error(`Os dois lados mudaram as mesmas linhas ${where}, e o Git não sabe qual versão manter. Nada foi alterado aqui. Resolva pelo terminal ou peça ao agente para fazer o ${strategy} e resolver.`)
      }
    }
    const after = parseStatus(await this.porcelain())
    if (after.ahead > 0) await this.git(['push'], { timeout: NETWORK_TIMEOUT_MS })
  }

  /**
   * "Guardar, trazer e reaplicar". Only what the incoming commits touch is set aside, so other
   * changes never move, and the merge is still a fast-forward, to the very commit that was checked.
   * New files go to a stash of their own: when one differs from the file that comes in, that stash
   * is the person's copy and stays. A conflict while putting changes back stops here, with the
   * stash kept: `status().reapply` picks it up.
   */
  private async stashAndSync(replace: string[]): Promise<void> {
    if (!parseStatus(await this.porcelain()).upstream) throw new Error('Esta branch não acompanha uma branch remota.')
    await this.git(['fetch', '--prune'], { timeout: NETWORK_TIMEOUT_MS })
    const { upstream, ahead, behind, files } = parseStatus(await this.porcelain(['--untracked-files=all']))
    if (!upstream) throw new Error('Esta branch não acompanha uma branch remota.')
    if (ahead > 0 && behind > 0) throw divergedError(upstream, ahead, behind)
    if (behind === 0) {
      if (ahead > 0) await this.git(['push'], { timeout: NETWORK_TIMEOUT_MS })
      return
    }
    if (files.some((file) => file.conflicted)) throw new Error('Há arquivos em conflito nesta pasta. Resolva-os antes de sincronizar.')
    const [base, target] = (await this.git(['rev-parse', 'HEAD', '@{u}'])).split('\n').map((line) => line.trim())
    const overlap = await this.overlap(files, target)
    const submodule = overlap.find((entry) => entry.submodule)
    if (submodule) throw new Error(`O submódulo ${submodule.path} mudou aqui e nos commits que chegam. Atualize-o pelo terminal.`)
    const chosen = new Set(replace)
    const unchosen = overlap.filter((entry) => entry.untracked && !entry.same && !chosen.has(entry.path)).map((entry) => entry.path)
    if (unchosen.length > 0) {
      throw new Error(`Os commits que chegam também criam ${fileNames(unchosen)}, com conteúdo diferente do que está aqui. Confira e tente de novo.`)
    }

    const tag = (kind: SyncTag['kind']): string => `[claudio-sync ${kind} ${target} ${upstream}]`
    const newFiles = overlap.filter((entry) => entry.untracked).map((entry) => entry.path)
    const changed = overlap
      .filter((entry) => !entry.untracked)
      .flatMap((entry) => {
        const renamedFrom = files.find((file) => file.path === entry.path)?.renamedFrom
        return renamedFrom ? [entry.path, renamedFrom] : [entry.path]
      })
    const saved: { changes?: string; files?: string } = {}
    try {
      if (newFiles.length > 0) saved.files = await this.stashPush(`Claudio: arquivos novos seus que também chegam de ${upstream} ${tag('files')}`, newFiles, true)
      if (changed.length > 0) saved.changes = await this.stashPush(`Claudio: alterações guardadas para trazer ${upstream} ${tag('changes')}`, changed, false)
      await this.git(['merge', '--ff-only', '-q', target], { timeout: NETWORK_TIMEOUT_MS })
    } catch (error) {
      const head = (await this.git(['rev-parse', 'HEAD']).catch(() => '')).trim()
      if (head === base) {
        // Nothing came in, so everything goes back where it was.
        const stuck = await this.restoreSaved(saved)
        const where = stuck.length === 0 ? 'Suas alterações continuam como estavam.' : `Parte das suas alterações ficou guardada no stash (${stuck.join(', ')}).`
        throw new Error(`Os commits não vieram. ${where}\n\n${(error as Error).message}`)
      }
      if (head !== target) throw new Error(`O HEAD mudou durante a sincronização. Suas alterações estão guardadas no stash.\n\n${(error as Error).message}`)
      // The fast-forward went through even though Git complained: carry on putting things back.
    }
    if (saved.changes) {
      const ref = await this.stashRef(saved.changes)
      try {
        if (!ref) throw new Error('A cópia guardada não está mais no stash.')
        await this.git(['stash', 'pop', '-q', ref])
      } catch (error) {
        if ((await this.unmerged()).length > 0) return
        throw new Error(`Os commits chegaram, mas suas alterações não voltaram sozinhas. Elas continuam guardadas no stash${ref ? ` (${ref})` : ''}.\n\n${(error as Error).message}`)
      }
    }
    if (saved.files) await this.dropIfSame(saved.files, target)
  }

  /** Puts stashes made a moment ago back, newest first. Returns those that didn't come back. */
  private async restoreSaved(saved: { changes?: string; files?: string }): Promise<string[]> {
    const stuck: string[] = []
    for (const oid of [saved.changes, saved.files]) {
      if (!oid) continue
      await this.popStash(oid).catch(() => stuck.push(oid.slice(0, 7)))
    }
    return stuck
  }

  private async unmerged(): Promise<string[]> {
    return splitNul(await this.git(['diff', '--name-only', '--diff-filter=U', '-z']).catch(() => ''))
  }

  /** Keeps one side of a conflict. The file ends up as a plain change, unstaged, like before the sync. */
  private async take(file: string, side: 'mine' | 'remote'): Promise<void> {
    const { state } = await this.reapplyNow()
    if (!state.conflicted.includes(file)) throw new Error(`${file} não está em conflito.`)
    const absolute = await resolveInside(this.root, file)
    const stages = new Set(splitNul(await this.git(['ls-files', '-u', '-z', '--', literal(file)])).map((entry) => entry.split('\t')[0].split(' ')[2]))
    // Putting a stash back, Git's "ours" is what came in and "theirs" is the person's version.
    const stage = side === 'mine' ? '3' : '2'
    if (stages.has(stage)) await this.git(['checkout', side === 'mine' ? '--theirs' : '--ours', '--', literal(file)])
    else await rm(absolute, { force: true }) // That side deleted the file.
    await this.git(['reset', '-q', '--', literal(file)])
  }

  /** Conflicts settled: the changes stay in the files, unstaged, and the stash goes. */
  private async finishReapply(): Promise<void> {
    const { state, oid, tag } = await this.reapplyNow()
    if (state.unresolved.length > 0) {
      throw new Error(`Ainda há marcadores de conflito em ${fileNames(state.unresolved)}. Escolha uma versão ou edite o arquivo antes de concluir.`)
    }
    const paths = [...new Set([...state.ready, ...state.conflicted])]
    if (paths.length > 0) await this.git(['reset', '-q', '--', ...paths.map(literal)])
    const ref = await this.stashRef(oid)
    if (ref) await this.git(['stash', 'drop', '-q', ref])
    const files = await this.syncStash('files', tag.target)
    if (files) await this.dropIfSame(files, tag.target)
  }

  /**
   * Back to the moment before the click: the previous commit, the person's changes and their new
   * files. Edits made since to the files being reapplied go; anything else stops it.
   */
  private async cancelReapply(): Promise<void> {
    const { state, oid, tag } = await this.reapplyNow()
    const base = (await this.git(['rev-parse', `${oid}^1`])).trim()
    const touched = [...new Set([...state.ready, ...state.conflicted])]
    const [incoming, deleted] = await Promise.all([
      this.git(['diff', '--name-only', '--no-renames', '-z', base, 'HEAD']).then((output) => new Set(splitNul(output))),
      this.git(['diff', '--name-only', '--no-renames', '-z', '--diff-filter=D', base, 'HEAD']).then((output) => new Set(splitNul(output)))
    ])
    const edited = parseStatus(await this.porcelain(['--untracked-files=all']))
      .files.map((file) => file.path)
      .filter((file) => incoming.has(file) && !touched.includes(file))
    if (edited.length > 0) throw new Error(`${fileNames(edited)} mudou depois da sincronização. Desfaça essa alteração ou conclua em vez de cancelar.`)

    const present = touched.filter((file) => !deleted.has(file))
    if (present.length > 0) await this.git(['restore', '--source=HEAD', '--staged', '--worktree', '--', ...present.map(literal)])
    for (const file of touched.filter((file) => deleted.has(file))) {
      await this.git(['rm', '-q', '--cached', '--ignore-unmatch', '--', literal(file)])
      await rm(await resolveInside(this.root, file), { force: true })
    }
    try {
      await this.git(['reset', '-q', '--keep', base])
    } catch (error) {
      // The person's version goes back into the files, so nothing is lost while they decide.
      await this.git(['stash', 'apply', '-q', oid]).catch(() => undefined)
      throw new Error(`Não foi possível voltar ao commit anterior. Suas alterações continuam guardadas no stash.\n\n${(error as Error).message}`)
    }
    await this.popStash(oid)
    const files = await this.syncStash('files', tag.target)
    if (files) await this.popStash(files)
  }

  private async validateBranchName(name: string): Promise<void> {
    await this.git(['check-ref-format', '--branch', name]).catch(() => {
      throw new Error(`Nome de branch inválido: ${name}`)
    })
  }

  private async discard(paths: string[]): Promise<void> {
    const files = parseStatus(await this.porcelain(['--untracked-files=all'])).files
    for (const file of paths) {
      const entry = files.find((candidate) => candidate.path === file)
      if (!entry) continue
      if (entry.untracked) await this.git(['clean', '-f', '-q', '--', file])
      else if (entry.index === 'A') await this.git(['rm', '-f', '-q', '--', file])
      else await this.git(['restore', '--source=HEAD', '--staged', '--worktree', '--', file])
    }
  }

  /** Never forced: rewriting remote history is something to do on purpose, in a terminal. */
  private async push(): Promise<void> {
    const { upstream } = parseStatus(await this.porcelain())
    if (upstream) {
      try {
        await this.git(['push'], { timeout: NETWORK_TIMEOUT_MS })
      } catch (error) {
        // Rejected: the remote moved. Look at it now, so the panel can offer to join the two histories.
        if (/\[rejected\]|non-fast-forward|fetch first/.test((error as Error).message)) {
          await this.git(['fetch', '--prune'], { timeout: NETWORK_TIMEOUT_MS }).catch(() => undefined)
          const after = parseStatus(await this.porcelain())
          if (after.upstream && after.ahead > 0 && after.behind > 0) throw divergedError(after.upstream, after.ahead, after.behind)
        }
        throw error
      }
      return
    }
    const remote = await this.remoteName()
    if (!remote) throw new Error('Este repositório não tem um remoto configurado.')
    await this.git(['push', '-u', remote, 'HEAD'], { timeout: NETWORK_TIMEOUT_MS })
  }

  async pullRequests(): Promise<PrListing> {
    try {
      const output = await this.gh(['pr', 'list', '--limit', '30', '--json', 'number,title,headRefName,url,author,isDraft,reviewDecision,statusCheckRollup'], { timeout: NETWORK_TIMEOUT_MS })
      const list = JSON.parse(output) as {
        number: number
        title: string
        headRefName: string
        url: string
        author?: { login?: string }
        isDraft?: boolean
        reviewDecision?: string
        statusCheckRollup?: unknown
      }[]
      const prs: PullRequest[] = list.map((entry) => ({
        number: entry.number,
        title: entry.title,
        branch: entry.headRefName,
        url: entry.url,
        author: entry.author?.login ?? '',
        draft: entry.isDraft === true,
        review: entry.reviewDecision || null,
        checks: rollupState(entry.statusCheckRollup)
      }))
      return { available: true, prs }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { available: false, prs: [] }
      return { available: true, prs: [], error: (error as Error).message }
    }
  }

  /** The branch has to be on the remote first, and `gh` can't ask about that without a terminal. */
  async createPullRequest(input: { title: string; body: string }): Promise<string> {
    if (!input.title.trim()) throw new Error('Dê um título ao PR.')
    await this.push()
    const output = await this.gh(['pr', 'create', '--title', input.title, '--body', input.body], { timeout: NETWORK_TIMEOUT_MS })
    return output.trim().split('\n').at(-1) ?? ''
  }

  async checkoutPullRequest(number: number): Promise<void> {
    await this.gh(['pr', 'checkout', String(number)], { timeout: NETWORK_TIMEOUT_MS })
  }

  /** Full filesystem search, without Git filters or a global entry limit. */
  async searchFiles(directory = ''): Promise<string[]> {
    const files: string[] = []
    for (const entry of await this.listDirectory(directory)) {
      if (entry.endsWith('/')) {
        for (const file of await this.searchFiles(entry.slice(0, -1))) files.push(file)
      }
      else files.push(entry)
    }
    return files
  }

  /** Immediate filesystem entries, including ignored files and empty folders. */
  async listDirectory(directory = ''): Promise<string[]> {
    const absolute = await resolveInside(this.root, directory || '.')
    const entries = await readdir(absolute, { withFileTypes: true })
    return entries.filter((entry) => entry.name !== '.git' && !entry.isSymbolicLink())
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
      .map((entry) => (directory ? directory + '/' : '') + entry.name + (entry.isDirectory() ? '/' : ''))
  }

  /** Project-relative paths with forward slashes. In a repository, follows its .gitignore. */
  async listFiles(): Promise<string[]> {
    if (!(await stat(path.join(this.root, '.git')).catch(() => null))) {
      const files: string[] = []
      for await (const file of walk(this.root)) {
        files.push(path.relative(this.root, file).replaceAll('\\', '/'))
        if (files.length >= MAX_FILES_LISTED) break
      }
      return files.sort((a, b) => a.localeCompare(b))
    }
    const [tracked, untracked, { repos }] = await Promise.all([
      this.git(['ls-files', '-c', '-z', '--recurse-submodules']),
      this.git(['ls-files', '-o', '--exclude-standard', '-z']),
      discoverRepositories(this.root)
    ])
    // A clone in a subfolder shows up here as a single "folder/" entry: its files come from it instead.
    const files = [...tracked.split('\0'), ...untracked.split('\0')].filter((file) => file && !file.endsWith('/'))
    for (const repo of repos.filter((entry) => entry.kind === 'nested')) {
      const inner = await new GitService(path.join(this.root, repo.path), this.ghCommand).listFiles().catch(() => [])
      files.push(...inner.map((file) => `${repo.path}/${file}`))
    }
    return [...new Set(files)].slice(0, MAX_FILES_LISTED).sort((a, b) => a.localeCompare(b))
  }

  async read(file: string): Promise<ProjectFile> {
    const absolute = await resolveInside(this.root, file)
    // A submodule that was never downloaded is listed like a file, but on disk it's an empty folder.
    if ((await stat(absolute)).isDirectory()) throw new Error('Isto é uma pasta, provavelmente um submódulo que ainda não foi baixado. Para ver os arquivos dele, rode: git submodule update --init')
    return this.readAbsolute(absolute)
  }

  private async readAbsolute(absolute: string): Promise<ProjectFile> {
    const buffer = await readFile(absolute)
    const hash = sha256(buffer)
    if (looksBinary(buffer)) return { text: '', truncated: false, binary: true, hash }
    const truncated = buffer.length > MAX_READ_BYTES
    const text = buffer.subarray(0, MAX_READ_BYTES).toString('utf8')
    // Latin-1 and the like come out with replacement characters: saved back, the file would change where nobody typed.
    const notUtf8 = !truncated && !Buffer.from(text, 'utf8').equals(buffer)
    return { text, truncated, binary: false, hash, ...(notUtf8 ? { notUtf8: true } : {}) }
  }

  /** A raster image as a data URL. Its type comes from the extension, out of a fixed list, never from the bytes. */
  async image(file: string): Promise<string> {
    const type = typeof file === 'string' ? viewerImageType(file) : null
    if (!type) throw new Error('Este arquivo não é uma imagem que o visualizador mostra.')
    const absolute = await resolveInside(this.root, file)
    const info = await stat(absolute)
    if (!info.isFile()) throw new Error('Isto não é um arquivo.')
    if (info.size > MAX_IMAGE_BYTES) throw new Error(`A imagem tem ${Math.round(info.size / 1024 / 1024)} MB. O visualizador mostra até ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`)
    return `data:${type};base64,${(await readFile(absolute)).toString('base64')}`
  }

  /**
   * Saves what the person edited in the file viewer: an existing text file, and only while it
   * still has the bytes that were read. An agent or another editor may have changed it since,
   * and that change must not be overwritten.
   */
  async write(file: string, text: string, baseHash: string): Promise<ProjectSave> {
    if (typeof file !== 'string' || typeof text !== 'string' || typeof baseHash !== 'string') throw new Error('Pedido inválido.')
    const bytes = Buffer.from(text, 'utf8')
    if (bytes.length > MAX_WRITE_BYTES) throw new Error(`O texto passa de ${MAX_WRITE_BYTES / 1024 / 1024} MB, o limite do editor.`)
    const absolute = await resolveInside(this.root, file)
    if (!(await stat(absolute).catch(() => null))?.isFile()) throw new Error('O arquivo não existe mais. Copie o que escreveu antes de fechar.')
    const current = await readFile(absolute)
    if (sha256(current) !== baseHash) return { status: 'changed' }
    if (looksBinary(current)) throw new Error('Arquivos binários não são editados aqui.')
    await writeFile(absolute, bytes)
    return { status: 'saved', file: await this.readAbsolute(absolute) }
  }
}

const sha256 = (buffer: Buffer): string => createHash('sha256').update(buffer).digest('hex')
const looksBinary = (buffer: Buffer): boolean => buffer.subarray(0, 8000).includes(0)

const CLONE_TIMEOUT_MS = 10 * 60_000
// HTTPS, SSH (both spellings) and local file URLs. Anything else, like git's ext:: transport, is refused.
const CLONE_URL = /^(https:\/\/[^\s/]+\/\S+|ssh:\/\/[^\s/]+\/\S+|[\w.-]+@[\w.-]+:[^\s/]\S*|file:\/\/\/?\S+)$/i

/** The folder name git would pick for a repository address, or null when the address isn't accepted. */
export function cloneFolderName(url: string): string | null {
  if (typeof url !== 'string' || url.length > 2000 || /[\x00-\x1f\x7f]/.test(url) || !CLONE_URL.test(url)) return null
  const name = url.replace(/[?#].*$/, '').replace(/[/\\]+$/, '').split(/[/\\:]/).pop()!.replace(/\.git$/i, '')
  return /^[\w.-]+$/.test(name) && !/^\.+$/.test(name) ? name : null
}

/** Clones into a new folder inside `parent`. Credentials in the address never reach the error message. */
export async function cloneRepository(url: string, parent: string): Promise<string> {
  const trimmed = url.trim()
  const name = cloneFolderName(trimmed)
  if (!name) throw new Error('Use um endereço HTTPS ou SSH de repositório, como https://github.com/dono/projeto.git.')
  if (!(await stat(parent).catch(() => null))?.isDirectory()) throw new Error('A pasta escolhida não existe.')
  const target = path.join(parent, name)
  if (await stat(target).catch(() => null)) throw new Error(`Já existe uma pasta “${name}” em ${parent}. Escolha outro lugar.`)
  try {
    await run('git', ['clone', '--', trimmed, target], parent, { timeout: CLONE_TIMEOUT_MS })
  } catch (error) {
    const message = (error as Error).message.replace(/\/\/[^/@\s]+@/g, '//')
    throw new Error(`Não foi possível clonar: ${message}`)
  }
  return target
}
