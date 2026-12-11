import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { discoverRepositories, GitService, parseStatus } from '../src/main/git'

const FAKE_GH = [process.execPath, path.resolve('tests/fixtures/fake-gh.mjs')]

let root: string
let remoteRoot: string | null = null
let service: GitService

const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
const fileOf = async (name: string) => (await service.status()).files.find((file) => file.path === name)

async function commitBase(): Promise<void> {
  git('init', '-q', '-b', 'principal')
  git('config', 'user.name', 'Teste')
  git('config', 'user.email', 'teste@example.com')
  git('config', 'commit.gpgsign', 'false')
  await writeFile(path.join(root, 'README.md'), 'um\n')
  git('add', '.')
  git('commit', '-q', '-m', 'Primeiro commit')
}

async function addRemote(): Promise<void> {
  remoteRoot = await mkdtemp(path.join(tmpdir(), 'uni-git-remoto-'))
  execFileSync('git', ['init', '-q', '--bare', remoteRoot])
  git('remote', 'add', 'origin', remoteRoot)
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'uni-git-'))
  service = new GitService(root, FAKE_GH)
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true }).catch(() => undefined)
  if (remoteRoot) await rm(remoteRoot, { recursive: true, force: true }).catch(() => undefined)
  remoteRoot = null
})

describe('leitura do status', () => {
  it('understands every kind of entry, including paths with spaces', () => {
    const output = [
      '# branch.oid abc',
      '# branch.head principal',
      '# branch.upstream origin/principal',
      '# branch.ab +2 -1',
      '1 .M N... 100644 100644 100644 a b src/com espaco.ts',
      '1 A. N... 000000 100644 100644 0 b novo.ts',
      '2 R. N... 100644 100644 100644 a b R100 depois.ts',
      'antes.ts',
      'u UU N... 100644 100644 100644 100644 a b c conflito.ts',
      '? solto.txt',
      ''
    ].join('\0')
    const status = parseStatus(output)
    expect(status).toMatchObject({ branch: 'principal', upstream: 'origin/principal', ahead: 2, behind: 1 })
    expect(status.files).toEqual([
      { path: 'src/com espaco.ts', index: '.', worktree: 'M' },
      { path: 'novo.ts', index: 'A', worktree: '.' },
      { path: 'depois.ts', index: 'R', worktree: '.', renamedFrom: 'antes.ts' },
      { path: 'conflito.ts', index: 'U', worktree: 'U', conflicted: true },
      { path: 'solto.txt', index: '.', worktree: '?', untracked: true }
    ])
  })

  it('reports a detached HEAD as no branch', () => {
    expect(parseStatus('# branch.head (detached)\0').branch).toBeNull()
  })
})

describe('filesystem explorer', () => {
  it('includes ignored files and empty folders, loads only one level, and hides .git', async () => {
    await commitBase()
    await writeFile(path.join(root, '.gitignore'), 'ignored/\n')
    await mkdir(path.join(root, 'ignored'))
    await mkdir(path.join(root, 'empty'))
    await writeFile(path.join(root, 'ignored', 'secret.txt'), 'test')
    const entries = await service.listDirectory()
    expect(entries).toContain('ignored/')
    expect(entries).toContain('empty/')
    expect(entries).not.toContain('.git/')
    expect(entries).not.toContain('ignored/secret.txt')
    expect(await service.listDirectory('ignored')).toEqual(['ignored/secret.txt'])
    expect(await service.searchFiles()).toContain('ignored/secret.txt')
    await expect(service.listDirectory('../')).rejects.toThrow()
  })
})

describe('projeto sem Git', () => {
  it('reports it, lists files without dependency folders, and can start a repository', async () => {
    await mkdir(path.join(root, 'node_modules', 'x'), { recursive: true })
    await writeFile(path.join(root, 'node_modules', 'x', 'y.js'), '')
    await writeFile(path.join(root, 'a.txt'), 'oi')
    expect((await service.status()).isRepo).toBe(false)
    expect(await service.listFiles()).toEqual(['a.txt'])

    await service.act({ type: 'init' })
    expect((await service.status()).isRepo).toBe(true)
  })
})

describe('alterações', () => {
  beforeEach(commitBase)

  it('follows a file from changed, to staged, to committed', async () => {
    await writeFile(path.join(root, 'README.md'), 'dois\n')
    await writeFile(path.join(root, 'novo.txt'), 'novo\n')
    expect(await fileOf('README.md')).toMatchObject({ index: '.', worktree: 'M' })
    expect(await fileOf('novo.txt')).toMatchObject({ untracked: true })

    await service.act({ type: 'stage', paths: ['README.md', 'novo.txt'] })
    expect(await fileOf('README.md')).toMatchObject({ index: 'M', worktree: '.' })
    expect(await fileOf('novo.txt')).toMatchObject({ index: 'A' })

    await service.act({ type: 'unstage', paths: ['novo.txt'] })
    expect(await fileOf('novo.txt')).toMatchObject({ untracked: true })

    await service.act({ type: 'commit', message: 'Muda o README' })
    const status = await service.status()
    expect(status.commits[0].subject).toBe('Muda o README')
    expect(status.commits[0].author).toBe('Teste')
    expect(status.files.map((file) => file.path)).toEqual(['novo.txt'])
  })

  it('shows diffs for changed, staged and brand-new files', async () => {
    await writeFile(path.join(root, 'README.md'), 'dois\n')
    await writeFile(path.join(root, 'novo.txt'), 'primeira\nsegunda')
    expect(await service.diff('README.md', false)).toContain('+dois')
    expect(await service.diff('novo.txt', false)).toBe('+primeira\n+segunda')
    await service.act({ type: 'stage', paths: ['README.md'] })
    expect(await service.diff('README.md', true)).toContain('-um')
    await expect(service.diff('../fora.txt', false)).rejects.toThrow('Fora da pasta')
  })

  it('discards changes of every kind', async () => {
    await writeFile(path.join(root, 'README.md'), 'alterado\n')
    await writeFile(path.join(root, 'solto.txt'), 'x')
    await writeFile(path.join(root, 'preparado.txt'), 'y')
    await service.act({ type: 'stage', paths: ['preparado.txt'] })
    await service.act({ type: 'discard', paths: ['README.md', 'solto.txt', 'preparado.txt'] })

    expect((await readFile(path.join(root, 'README.md'), 'utf8')).replaceAll('\r\n', '\n')).toBe('um\n')
    expect((await service.status()).files).toEqual([])
    await expect(readFile(path.join(root, 'solto.txt'))).rejects.toThrow()
    await expect(readFile(path.join(root, 'preparado.txt'))).rejects.toThrow()
  })

  it('refuses a commit with no message, and reports git errors', async () => {
    await expect(service.act({ type: 'commit', message: '   ' })).rejects.toThrow('Escreva o texto')
    await expect(service.act({ type: 'commit', message: 'nada preparado' })).rejects.toThrow()
  })

  it('unstages in a repository with no commits yet', async () => {
    await rm(path.join(root, '.git'), { recursive: true, force: true })
    git('init', '-q')
    await writeFile(path.join(root, 'a.txt'), 'oi')
    await service.act({ type: 'stage', paths: ['a.txt'] })
    expect(await fileOf('a.txt')).toMatchObject({ index: 'A' })
    await service.act({ type: 'unstage', paths: ['a.txt'] })
    expect(await fileOf('a.txt')).toMatchObject({ untracked: true })
  })

  it('treats a path that looks like an option as a path', async () => {
    await writeFile(path.join(root, '--force'), 'x')
    await service.act({ type: 'stage', paths: ['--force'] })
    expect(await fileOf('--force')).toMatchObject({ index: 'A' })
  })

  it('lists tracked and new files, following .gitignore, and reads them', async () => {
    await writeFile(path.join(root, '.gitignore'), 'ignorado.txt\n')
    await writeFile(path.join(root, 'ignorado.txt'), 'x')
    await mkdir(path.join(root, 'src'))
    await writeFile(path.join(root, 'src', 'a.ts'), 'conteúdo')
    await writeFile(path.join(root, 'binario.bin'), Buffer.from([1, 0, 2]))
    const files = await service.listFiles()
    expect(files).toEqual(['.gitignore', 'binario.bin', 'README.md', 'src/a.ts'].sort((a, b) => a.localeCompare(b)))

    expect(await service.read('src/a.ts')).toEqual({ text: 'conteúdo', truncated: false, binary: false, hash: expect.stringMatching(/^[0-9a-f]{64}$/) })
    expect((await service.read('binario.bin')).binary).toBe(true)
    await expect(service.read('../fora.txt')).rejects.toThrow('Fora da pasta')

    // A submodule that was never downloaded is an empty folder listed like a file.
    await mkdir(path.join(root, 'nao-baixado'))
    await expect(service.read('nao-baixado')).rejects.toThrow('git submodule update --init')
  })

  it('saves what the person edited, unless the file changed on disk since it was read', async () => {
    await writeFile(path.join(root, 'notas.txt'), 'um\r\ndois\r\n')
    const read = await service.read('notas.txt')
    const saved = await service.write('notas.txt', 'um\r\ndois\r\ntrês\r\n', read.hash)
    expect(saved).toMatchObject({ status: 'saved', file: { text: 'um\r\ndois\r\ntrês\r\n' } })
    expect(await readFile(path.join(root, 'notas.txt'), 'utf8')).toBe('um\r\ndois\r\ntrês\r\n')

    // The agent, or another editor, wrote in between: nothing is overwritten.
    await writeFile(path.join(root, 'notas.txt'), 'do agente\n')
    expect(await service.write('notas.txt', 'meu texto\n', read.hash)).toEqual({ status: 'changed' })
    expect(await readFile(path.join(root, 'notas.txt'), 'utf8')).toBe('do agente\n')

    // Only existing text files inside the project.
    await expect(service.write('novo.txt', 'x', read.hash)).rejects.toThrow('não existe mais')
    await expect(service.write('../fora.txt', 'x', read.hash)).rejects.toThrow('Fora da pasta')
    await writeFile(path.join(root, 'binario.bin'), Buffer.from([1, 0, 2]))
    await expect(service.write('binario.bin', 'x', (await service.read('binario.bin')).hash)).rejects.toThrow('binários')
  })

  it('reads a file in another encoding without letting it be saved over', async () => {
    await writeFile(path.join(root, 'latin1.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9]))
    expect(await service.read('latin1.txt')).toMatchObject({ binary: false, notUtf8: true })
    expect((await service.read('README.md')).notUtf8).toBeUndefined()
  })

  it('sends an image as a data URL typed by its extension, and nothing else', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
    await writeFile(path.join(root, 'logo.png'), png)
    expect(await service.image('logo.png')).toBe(`data:image/png;base64,${png.toString('base64')}`)
    await expect(service.image('README.md')).rejects.toThrow('não é uma imagem')
    await expect(service.image('../fora.png')).rejects.toThrow('Fora da pasta')
  })
})

describe('branches', () => {
  beforeEach(commitBase)

  it('creates and switches branches', async () => {
    await service.act({ type: 'create-branch', branch: 'recurso/novo' })
    let status = await service.status()
    expect(status.branch).toBe('recurso/novo')
    expect(status.branches.map((branch) => [branch.name, branch.current])).toEqual([
      ['principal', false],
      ['recurso/novo', true]
    ])
    await service.act({ type: 'switch', branch: 'principal' })
    status = await service.status()
    expect(status.branch).toBe('principal')
  })

  it('refuses names that git would not accept, or that look like options', async () => {
    await expect(service.act({ type: 'create-branch', branch: 'nome com espaço' })).rejects.toThrow('inválido')
    await expect(service.act({ type: 'create-branch', branch: '-f' })).rejects.toThrow('inválido')
    await expect(service.act({ type: 'switch', branch: '--detach' })).rejects.toThrow('inválido')
    expect((await service.status()).branch).toBe('principal')
  })

  it('reports why a switch failed, keeping the work in place', async () => {
    await service.act({ type: 'create-branch', branch: 'outra' })
    await writeFile(path.join(root, 'README.md'), 'na outra\n')
    await service.act({ type: 'stage', paths: ['README.md'] })
    await service.act({ type: 'commit', message: 'Na outra' })
    await service.act({ type: 'switch', branch: 'principal' })
    await writeFile(path.join(root, 'README.md'), 'em andamento\n')
    await expect(service.act({ type: 'switch', branch: 'outra' })).rejects.toThrow()
    expect((await readFile(path.join(root, 'README.md'), 'utf8')).replaceAll('\r\n', '\n')).toBe('em andamento\n')
  })
})

describe('ignorar arquivo', () => {
  beforeEach(commitBase)

  it('ignores a new file, or its folder, anchored to the root', async () => {
    await mkdir(path.join(root, 'saida'), { recursive: true })
    await writeFile(path.join(root, 'saida', 'log.txt'), 'x\n')
    await writeFile(path.join(root, 'solto.txt'), 'x\n')
    await service.act({ type: 'ignore', path: 'solto.txt', scope: 'file' })
    await service.act({ type: 'ignore', path: 'saida/log.txt', scope: 'folder' })
    expect(await readFile(path.join(root, '.gitignore'), 'utf8')).toBe('/solto.txt\n/saida/\n')
    expect((await service.status()).files.map((file) => file.path)).toEqual(['.gitignore'])
    await writeFile(path.join(root, 'outro.txt'), 'x\n')
    await expect(service.act({ type: 'ignore', path: 'outro.txt', scope: 'folder' })).rejects.toThrow('raiz do repositório')
  })

  it('stops tracking what Git already tracked, and keeps the file on disk', async () => {
    await service.act({ type: 'ignore', path: 'README.md', scope: 'file' }).catch(() => undefined)
    await writeFile(path.join(root, 'README.md'), 'mudou\n')
    await service.act({ type: 'ignore', path: 'README.md', scope: 'file' })
    const files = (await service.status()).files
    expect(files.find((file) => file.path === 'README.md')?.index).toBe('D')
    expect(await readFile(path.join(root, 'README.md'), 'utf8')).toBe('mudou\n')
    expect(await readFile(path.join(root, '.gitignore'), 'utf8')).toBe('/README.md\n')
  })

  it('ignores a folder that is clean and tracked, from the file tree', async () => {
    await mkdir(path.join(root, 'dist'), { recursive: true })
    await writeFile(path.join(root, 'dist', 'a.js'), 'a\n')
    git('add', 'dist')
    git('commit', '-q', '-m', 'dist')
    await service.act({ type: 'ignore', path: 'dist', scope: 'file' })
    expect(await readFile(path.join(root, '.gitignore'), 'utf8')).toBe('/dist/\n')
    expect((await service.status()).files.filter((file) => file.index === 'D').map((file) => file.path)).toEqual(['dist/a.js'])
    expect(await readFile(path.join(root, 'dist', 'a.js'), 'utf8')).toBe('a\n')
    await expect(service.act({ type: 'ignore', path: '../fora', scope: 'file' })).rejects.toThrow('terminal')
  })
})
describe('remoto', () => {
  beforeEach(commitBase)

  it('explains when there is no remote', async () => {
    expect((await service.status()).hasRemote).toBe(false)
    await expect(service.act({ type: 'push' })).rejects.toThrow('não tem um remoto')
  })

  it('publishes a new branch, then pushes, pulls and fetches', async () => {
    await addRemote()
    let status = await service.status()
    expect(status.hasRemote).toBe(true)
    expect(status.upstream).toBeNull()

    await service.act({ type: 'push' })
    status = await service.status()
    expect(status.upstream).toBe('origin/principal')
    expect(status.ahead).toBe(0)

    await writeFile(path.join(root, 'README.md'), 'dois\n')
    await service.act({ type: 'stage', paths: ['README.md'] })
    await service.act({ type: 'commit', message: 'Segundo' })
    expect((await service.status()).ahead).toBe(1)
    await service.act({ type: 'push' })
    expect((await service.status()).ahead).toBe(0)

    await service.act({ type: 'fetch' })
    await service.act({ type: 'pull' })
    expect((await service.status()).commits[0].subject).toBe('Segundo')
  })

  it('syncs in one click: publishes, brings, sends, and stops when both sides moved', async () => {
    await addRemote()
    // Without an upstream yet, syncing publishes the branch.
    await service.act({ type: 'sync' })
    expect((await service.status()).upstream).toBe('origin/principal')
    const remoteSubject = () => execFileSync('git', ['-C', remoteRoot!, 'log', '-1', '--format=%s', 'principal'], { encoding: 'utf8' }).trim()

    const colleague = await mkdtemp(path.join(tmpdir(), 'uni-git-colega-'))
    const inColleague = (...args: string[]) => execFileSync('git', ['-C', colleague, ...args], { stdio: 'ignore' })
    const colleaguePushes = async (subject: string): Promise<void> => {
      await writeFile(path.join(colleague, `${subject}.txt`), subject)
      inColleague('add', '.')
      inColleague('commit', '-q', '-m', subject)
      inColleague('push', '-q')
    }
    const commitHere = async (content: string, subject: string): Promise<void> => {
      await writeFile(path.join(root, 'README.md'), content)
      await service.act({ type: 'stage', paths: ['README.md'] })
      await service.act({ type: 'commit', message: subject })
    }
    try {
      execFileSync('git', ['clone', '-q', '-b', 'principal', remoteRoot!, colleague], { stdio: 'ignore' })
      inColleague('config', 'user.name', 'Colega')
      inColleague('config', 'user.email', 'colega@example.com')
      inColleague('config', 'commit.gpgsign', 'false')

      // What someone else pushed comes in, with no fetch beforehand.
      await colleaguePushes('Do colega')
      await service.act({ type: 'sync' })
      expect((await service.status()).commits[0].subject).toBe('Do colega')

      // What was committed here goes out.
      await commitHere('dois\n', 'Daqui')
      await service.act({ type: 'sync' })
      expect(remoteSubject()).toBe('Daqui')

      // Both sides moved: nothing is merged, rebased or forced.
      inColleague('pull', '-q', '--ff-only')
      await colleaguePushes('Outro do colega')
      await commitHere('três\n', 'Outro daqui')
      await expect(service.act({ type: 'sync' })).rejects.toThrow('divergiram')
      expect((await service.status()).commits[0].subject).toBe('Outro daqui')
      expect(remoteSubject()).toBe('Outro do colega')
    } finally {
      await rm(colleague, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  it('reports both sides when a branch diverged', async () => {
    await addRemote()
    await service.act({ type: 'push' })
    const colleague = await mkdtemp(path.join(tmpdir(), 'uni-git-colega-'))
    try {
      execFileSync('git', ['clone', '-q', '-b', 'principal', remoteRoot!, colleague], { stdio: 'ignore' })
      for (const subject of ['Um do colega', 'Dois do colega']) {
        await writeFile(path.join(colleague, `${subject}.txt`), subject)
        execFileSync('git', ['-C', colleague, 'add', '.'], { stdio: 'ignore' })
        execFileSync('git', ['-C', colleague, '-c', 'user.name=Colega', '-c', 'user.email=colega@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', subject], { stdio: 'ignore' })
      }
      execFileSync('git', ['-C', colleague, 'push', '-q'], { stdio: 'ignore' })
      await writeFile(path.join(root, 'README.md'), 'daqui\n')
      git('commit', '-q', '-am', 'Daqui')
      await expect(service.act({ type: 'sync' })).rejects.toThrow('há 2 commits novos no remoto e 1 commit aqui')
    } finally {
      await rm(colleague, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  it('never forces a push over remote history', async () => {
    await addRemote()
    await service.act({ type: 'push' })
    await writeFile(path.join(root, 'README.md'), 'dois\n')
    await service.act({ type: 'stage', paths: ['README.md'] })
    await service.act({ type: 'commit', message: 'Remoto' })
    await service.act({ type: 'push' })

    git('reset', '-q', '--hard', 'HEAD~1')
    await writeFile(path.join(root, 'README.md'), 'divergente\n')
    await service.act({ type: 'stage', paths: ['README.md'] })
    await service.act({ type: 'commit', message: 'Divergente' })

    await expect(service.act({ type: 'push' })).rejects.toThrow()
    expect(execFileSync('git', ['-C', remoteRoot!, 'log', '-1', '--format=%s', 'principal'], { encoding: 'utf8' }).trim()).toBe('Remoto')
  })
})

describe('sincronizar com alterações locais', () => {
  let colleague: string
  const inColleague = (...args: string[]) => execFileSync('git', ['-C', colleague, ...args], { stdio: 'ignore' })
  const read = async (name: string) => (await readFile(path.join(root, name), 'utf8')).replaceAll('\r\n', '\n')
  const write = (name: string, content: string) => writeFile(path.join(root, name), content)
  const stashes = () => git('stash', 'list', '--format=%gs').split('\n').filter(Boolean)
  const colleaguePushes = async (files: Record<string, string>): Promise<void> => {
    for (const [name, content] of Object.entries(files)) await writeFile(path.join(colleague, name), content)
    inColleague('add', '.')
    inColleague('commit', '-q', '-m', 'Do colega')
    inColleague('push', '-q')
  }

  beforeEach(async () => {
    await commitBase()
    await write('lista.txt', 'a\nb\nc\nd\ne\n')
    await write('outro.txt', 'outro\n')
    git('add', '.')
    git('commit', '-q', '-m', 'Base')
    await addRemote()
    await service.act({ type: 'push' })
    colleague = await mkdtemp(path.join(tmpdir(), 'uni-git-colega-'))
    execFileSync('git', ['clone', '-q', '-b', 'principal', remoteRoot!, colleague], { stdio: 'ignore' })
    inColleague('config', 'user.name', 'Colega')
    inColleague('config', 'user.email', 'colega@example.com')
    inColleague('config', 'commit.gpgsign', 'false')
  })
  afterEach(async () => {
    await rm(colleague, { recursive: true, force: true }).catch(() => undefined)
  })

  /** The case in the panel's screenshot: changed files and new ones that the remote also brings. */
  async function changesInTheWay(): Promise<void> {
    await colleaguePushes({ 'lista.txt': 'a do colega\nb\nc\nd\ne\n', 'novo.txt': 'do colega\n', 'igual.txt': 'igual\n' })
    await write('lista.txt', 'a\nb\nc\nd\ne minha\n')
    await write('outro.txt', 'outro meu\n')
    await write('novo.txt', 'meu\n')
    await write('igual.txt', 'igual\n')
  }

  it('says which local changes are in the way, and the one-click sync leaves them alone', async () => {
    await changesInTheWay()
    const head = git('rev-parse', 'HEAD')
    await service.act({ type: 'sync' })

    const status = await service.status()
    expect(git('rev-parse', 'HEAD')).toBe(head)
    expect(status.behind).toBe(1)
    expect([...status.overlap!].sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: 'igual.txt', untracked: true, same: true },
      { path: 'lista.txt' },
      { path: 'novo.txt', untracked: true }
    ])
    expect(await read('lista.txt')).toBe('a\nb\nc\nd\ne minha\n')
    expect(await read('novo.txt')).toBe('meu\n')
    expect(stashes()).toEqual([])
  })

  it('still brings commits in one click when local changes are elsewhere', async () => {
    await colleaguePushes({ 'novo.txt': 'do colega\n' })
    await write('outro.txt', 'outro meu\n')
    await service.act({ type: 'sync' })
    const status = await service.status()
    expect(status.commits[0].subject).toBe('Do colega')
    expect(status.overlap).toBeUndefined()
    expect(await read('outro.txt')).toBe('outro meu\n')
  })

  it('keeps, brings and puts back, setting a different new file aside only when asked', async () => {
    await changesInTheWay()
    const head = git('rev-parse', 'HEAD')
    await expect(service.act({ type: 'stash-and-sync', replace: [] })).rejects.toThrow('novo.txt')
    expect(git('rev-parse', 'HEAD')).toBe(head)
    expect(stashes()).toEqual([])
    expect(await read('novo.txt')).toBe('meu\n')

    await service.act({ type: 'stash-and-sync', replace: ['novo.txt'] })
    const status = await service.status()
    expect(status.commits[0].subject).toBe('Do colega')
    expect(status).toMatchObject({ behind: 0, ahead: 0 })
    expect(status.overlap).toBeUndefined()
    expect(status.reapply).toBeUndefined()
    // Both edits to lista.txt survive, and the change elsewhere never moved.
    expect(await read('lista.txt')).toBe('a do colega\nb\nc\nd\ne minha\n')
    expect(await read('outro.txt')).toBe('outro meu\n')
    expect(await read('novo.txt')).toBe('do colega\n')
    expect(await read('igual.txt')).toBe('igual\n')
    expect(status.files.map(({ path: where, index, worktree }) => [where, index, worktree])).toEqual([
      ['lista.txt', '.', 'M'],
      ['outro.txt', '.', 'M']
    ])
    // The person's own novo.txt stays in the stash, under a name that says where it came from.
    const kept = stashes()
    expect(kept).toHaveLength(1)
    expect(kept[0]).toContain('arquivos novos seus que também chegam de origin/principal')
    expect(git('show', 'stash@{0}^3:novo.txt')).toBe('meu')
  })

  it('waits for a choice when putting changes back conflicts, and refuses to finish with markers left', async () => {
    await colleaguePushes({ 'lista.txt': 'a\nb\nc\nd\ne do colega\n' })
    await write('lista.txt', 'a\nb\nc\nd\ne minha\n')
    await service.act({ type: 'stash-and-sync', replace: [] })

    let status = await service.status()
    expect(status.commits[0].subject).toBe('Do colega')
    expect(status.reapply).toEqual({ upstream: 'origin/principal', conflicted: ['lista.txt'], unresolved: ['lista.txt'], ready: [] })
    expect(await read('lista.txt')).toContain('<<<<<<< Updated upstream')
    await expect(service.act({ type: 'finish-reapply' })).rejects.toThrow('marcadores de conflito em lista.txt')
    await expect(service.act({ type: 'take', path: 'outro.txt', side: 'mine' })).rejects.toThrow('não está em conflito')

    await service.act({ type: 'take', path: 'lista.txt', side: 'mine' })
    status = await service.status()
    expect(status.reapply).toMatchObject({ conflicted: [], unresolved: [], ready: ['lista.txt'] })
    expect(await read('lista.txt')).toBe('a\nb\nc\nd\ne minha\n')

    await service.act({ type: 'finish-reapply' })
    status = await service.status()
    expect(status.reapply).toBeUndefined()
    expect(stashes()).toEqual([])
    expect(status.files).toEqual([{ path: 'lista.txt', index: '.', worktree: 'M' }])
    await expect(service.act({ type: 'finish-reapply' })).rejects.toThrow('Não há alterações sendo reaplicadas')
  })

  it('settles a conflict with the remote version or with an edit by hand', async () => {
    await colleaguePushes({ 'lista.txt': 'a\nb\nc\nd\ne do colega\n', 'outro.txt': 'outro do colega\n' })
    await write('lista.txt', 'a\nb\nc\nd\ne minha\n')
    await write('outro.txt', 'outro meu\n')
    await service.act({ type: 'stash-and-sync', replace: [] })
    expect((await service.status()).reapply?.unresolved).toEqual(['lista.txt', 'outro.txt'])

    await service.act({ type: 'take', path: 'lista.txt', side: 'remote' })
    await write('outro.txt', 'outro dos dois\n')
    expect((await service.status()).reapply).toMatchObject({ conflicted: ['outro.txt'], unresolved: [] })

    await service.act({ type: 'finish-reapply' })
    const status = await service.status()
    expect(await read('lista.txt')).toBe('a\nb\nc\nd\ne do colega\n')
    expect(await read('outro.txt')).toBe('outro dos dois\n')
    expect(status.files).toEqual([{ path: 'outro.txt', index: '.', worktree: 'M' }])
    expect(stashes()).toEqual([])
  })

  it('cancels back to how everything was before the click', async () => {
    await colleaguePushes({ 'lista.txt': 'a\nb\nc\nd\ne do colega\n', 'igual.txt': 'igual\n', 'README.md': 'um do colega\n' })
    await write('lista.txt', 'a\nb\nc\nd\ne minha\n')
    await write('outro.txt', 'outro meu\n')
    await write('igual.txt', 'igual\n')
    await write('solto.txt', 'solto\n')
    const head = git('rev-parse', 'HEAD')
    await service.act({ type: 'stash-and-sync', replace: [] })
    expect((await service.status()).reapply?.conflicted).toEqual(['lista.txt'])

    // Going back would lose an edit to a file the commits brought: it refuses instead.
    await write('README.md', 'editado depois\n')
    await expect(service.act({ type: 'cancel-reapply' })).rejects.toThrow('README.md mudou depois da sincronização')
    git('checkout', '--', 'README.md')

    // An edit to the conflicted file is part of the attempt, and goes with it.
    await write('lista.txt', 'pela metade\n')
    await service.act({ type: 'cancel-reapply' })
    const status = await service.status()
    expect(git('rev-parse', 'HEAD')).toBe(head)
    expect(status.behind).toBe(1)
    expect(status.reapply).toBeUndefined()
    expect(stashes()).toEqual([])
    expect(await read('lista.txt')).toBe('a\nb\nc\nd\ne minha\n')
    expect(await read('outro.txt')).toBe('outro meu\n')
    expect(await read('igual.txt')).toBe('igual\n')
    expect(await read('solto.txt')).toBe('solto\n')
    expect(await read('README.md')).toBe('um\n')
    expect(status.files.map((file) => file.path).sort()).toEqual(['igual.txt', 'lista.txt', 'outro.txt', 'solto.txt'])
  })
})

describe('vários repositórios', () => {
  // Git refuses local paths for submodules unless told otherwise.
  const addSubmodule = (source: string, where: string) => git('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', source, where)
  const sources: string[] = []

  async function makeSource(name: string): Promise<string> {
    const source = await mkdtemp(path.join(tmpdir(), `uni-git-${name}-`))
    sources.push(source)
    const inSource = (...args: string[]) => execFileSync('git', ['-C', source, ...args], { stdio: 'ignore' })
    inSource('init', '-q', '-b', 'trunk')
    inSource('config', 'user.name', 'Teste')
    inSource('config', 'user.email', 'teste@example.com')
    inSource('config', 'commit.gpgsign', 'false')
    await writeFile(path.join(source, 'lib.txt'), 'biblioteca\n')
    inSource('add', '.')
    inSource('commit', '-q', '-m', 'Base da biblioteca')
    return source
  }

  afterEach(async () => {
    await Promise.all(sources.splice(0).map((source) => rm(source, { recursive: true, force: true }).catch(() => undefined)))
  })

  it('finds the root, its submodules and clones kept in subfolders', async () => {
    await commitBase()
    addSubmodule(await makeSource('sub'), 'libs/sub')
    git('commit', '-q', '-m', 'Adiciona submódulo')
    await mkdir(path.join(root, 'apps', 'clone'), { recursive: true })
    execFileSync('git', ['-C', path.join(root, 'apps', 'clone'), 'init', '-q'])
    await mkdir(path.join(root, 'node_modules', 'pacote'), { recursive: true })
    execFileSync('git', ['-C', path.join(root, 'node_modules', 'pacote'), 'init', '-q'])

    const { repos, uninitializedSubmodules } = await discoverRepositories(root)
    expect(repos.map(({ path: where, kind, name }) => [where, kind, name])).toEqual([
      ['', 'root', path.basename(root)],
      ['apps/clone', 'nested', 'clone'],
      ['libs/sub', 'submodule', 'sub']
    ])
    expect(uninitializedSubmodules).toEqual([])
  })

  it('finds repositories inside a folder that is not one itself, as in a workspace', async () => {
    for (const name of ['api', 'web']) {
      await mkdir(path.join(root, name))
      execFileSync('git', ['-C', path.join(root, name), 'init', '-q'])
    }
    await writeFile(path.join(root, 'api', 'a.ts'), '')
    await writeFile(path.join(root, 'solto.txt'), '')
    const { repos } = await discoverRepositories(root)
    expect(repos.map((repo) => [repo.path, repo.kind])).toEqual([
      ['api', 'nested'],
      ['web', 'nested']
    ])
    expect(await service.listFiles()).toEqual(expect.arrayContaining(['api/a.ts', 'solto.txt']))
  })

  it('finds nothing in a project without Git', async () => {
    await writeFile(path.join(root, 'a.txt'), '')
    expect(await discoverRepositories(root)).toEqual({ repos: [], uninitializedSubmodules: [] })
  })

  it('finds a repository without submodules quickly, so starting Git shows its tab at once', async () => {
    // `git submodule status` alone takes about 2 s on Windows; without .gitmodules it is skipped.
    await commitBase()
    const startedAt = Date.now()
    const { repos, uninitializedSubmodules } = await discoverRepositories(root)
    expect(repos.map((repo) => [repo.path, repo.kind])).toEqual([['', 'root']])
    expect(uninitializedSubmodules).toEqual([])
    expect(Date.now() - startedAt).toBeLessThan(1500)
  })

  it('reports submodules not downloaded yet, and can download them', async () => {
    await commitBase()
    addSubmodule(await makeSource('sub'), 'libs/sub')
    git('commit', '-q', '-m', 'Adiciona submódulo')
    git('submodule', 'deinit', '-q', '-f', 'libs/sub')
    expect((await discoverRepositories(root)).uninitializedSubmodules).toEqual(['libs/sub'])

    git('config', 'protocol.file.allow', 'always')
    await service.act({ type: 'init-submodules' })
    const found = await discoverRepositories(root)
    expect(found.uninitializedSubmodules).toEqual([])
    expect(found.repos.map((repo) => repo.path)).toContain('libs/sub')
  })

  it('works inside a submodule on its own, and flags it in the parent', async () => {
    await commitBase()
    addSubmodule(await makeSource('sub'), 'libs/sub')
    git('commit', '-q', '-m', 'Adiciona submódulo')
    const inner = path.join(root, 'libs', 'sub')
    execFileSync('git', ['-C', inner, 'config', 'user.name', 'Teste'])
    execFileSync('git', ['-C', inner, 'config', 'user.email', 'teste@example.com'])
    execFileSync('git', ['-C', inner, 'config', 'commit.gpgsign', 'false'])
    const submodule = new GitService(inner, FAKE_GH)
    expect((await submodule.status()).branch).toBe('trunk')

    await writeFile(path.join(inner, 'lib.txt'), 'alterada\n')
    expect((await submodule.status()).files[0]).toMatchObject({ path: 'lib.txt', worktree: 'M' })
    expect((await service.status()).files[0]).toMatchObject({ path: 'libs/sub', submodule: true })

    await submodule.act({ type: 'stage', paths: ['lib.txt'] })
    await submodule.act({ type: 'commit', message: 'Muda a biblioteca' })
    expect((await submodule.status()).commits[0].subject).toBe('Muda a biblioteca')
    // The parent records the new commit as a change of its own.
    expect((await service.status()).files[0]).toMatchObject({ path: 'libs/sub', worktree: 'M', submodule: true })
    await service.act({ type: 'stage', paths: ['libs/sub'] })
    await service.act({ type: 'commit', message: 'Atualiza o submódulo' })
    expect((await service.status()).files).toEqual([])
  })

  it('keeps the parent and its other repositories working when a submodule is broken', async () => {
    await commitBase()
    addSubmodule(await makeSource('sub'), 'libs/sub')
    addSubmodule(await makeSource('boa'), 'libs/boa')
    git('commit', '-q', '-m', 'Adiciona submódulos')
    const inner = path.join(root, 'libs', 'sub')
    // HEAD points to a commit the submodule doesn't have, as after an interrupted clone.
    const gitDir = execFileSync('git', ['-C', inner, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8' }).trim()
    await writeFile(path.join(gitDir, 'HEAD'), `${'1'.repeat(40)}\n`)
    await writeFile(path.join(root, 'README.md'), 'dois\n')
    await writeFile(path.join(root, 'libs', 'boa', 'lib.txt'), 'alterada\n')

    const status = await service.status()
    expect(status.files.map((file) => file.path)).toEqual(expect.arrayContaining(['README.md', 'libs/sub']))
    await service.act({ type: 'discard', paths: ['README.md'] })
    expect((await service.status()).files.map((file) => file.path)).not.toContain('README.md')

    // Every submodule still gets its own block, and only the broken one shows an error.
    expect((await discoverRepositories(root)).repos.map((repo) => repo.path)).toEqual(['', 'libs/boa', 'libs/sub'])
    expect((await new GitService(path.join(root, 'libs', 'boa'), FAKE_GH).status()).files[0]).toMatchObject({ path: 'lib.txt', worktree: 'M' })
    await expect(new GitService(inner, FAKE_GH).status()).rejects.toThrow()
  })

  it('lists files from submodules and clones without a stray folder entry', async () => {
    await commitBase()
    addSubmodule(await makeSource('sub'), 'libs/sub')
    git('commit', '-q', '-m', 'Adiciona submódulo')
    await mkdir(path.join(root, 'clone'))
    execFileSync('git', ['-C', path.join(root, 'clone'), 'init', '-q'])
    await writeFile(path.join(root, 'clone', 'c.txt'), '')
    const files = await service.listFiles()
    expect(files).toEqual(expect.arrayContaining(['README.md', 'libs/sub/lib.txt', 'clone/c.txt']))
    expect(files.some((file) => file.endsWith('/'))).toBe(false)
    expect(files).not.toContain('libs/sub')
  })
})

describe('pull requests', () => {
  beforeEach(commitBase)

  it('says when the GitHub CLI is not installed', async () => {
    const without = new GitService(root, ['comando-que-nao-existe-xyz'])
    expect(await without.pullRequests()).toEqual({ available: false, prs: [] })
  })

  it('lists open pull requests', async () => {
    const { prs, available } = await service.pullRequests()
    expect(available).toBe(true)
    expect(prs[0]).toEqual({ number: 42, title: 'Corrige o login', branch: 'corrige-login', url: 'https://github.com/a/b/pull/42', author: 'ana', draft: false, review: 'APPROVED', checks: 'success' })
    // A failed check counts more than one still running.
    expect(prs[1]).toMatchObject({ draft: true, review: null, checks: 'failure' })
  })

  it('shows why listing failed, such as not being logged in', async () => {
    process.env.FAKE_GH_FAIL = '1'
    const listing = await service.pullRequests()
    delete process.env.FAKE_GH_FAIL
    expect(listing.available).toBe(true)
    expect(listing.error).toContain('gh auth login')
  })

  it('publishes the branch before creating a pull request', async () => {
    await addRemote()
    await service.act({ type: 'create-branch', branch: 'minha-pr' })
    const log = path.join(root, '..', `gh-${path.basename(root)}.log`)
    process.env.FAKE_GH_LOG = log
    const url = await service.createPullRequest({ title: 'Título com "aspas" e; ponto', body: 'Descrição' })
    delete process.env.FAKE_GH_LOG
    expect(url).toBe('https://github.com/a/b/pull/44')
    expect((await service.status()).upstream).toBe('origin/minha-pr')
    expect(JSON.parse((await readFile(log, 'utf8')).trim())).toEqual(['pr', 'create', '--title', 'Título com "aspas" e; ponto', '--body', 'Descrição'])
    await rm(log, { force: true })
  })

  it('refuses to create one without a title', async () => {
    await expect(service.createPullRequest({ title: ' ', body: '' })).rejects.toThrow('título')
  })
})
