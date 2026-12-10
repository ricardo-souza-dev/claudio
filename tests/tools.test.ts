import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ModelInfo } from '../src/shared/types'
import { buildSystemPrompt, FILE_LINK_GUIDE, instructionText, LANGUAGE_GUIDE, MAX_INSTRUCTION_CHARS } from '../src/main/agent/context'
import { describeProject, existingFiles, resolveProjectRoot, withoutCredentials } from '../src/main/project'
import { buildAnthropicRequest } from '../src/main/providers/anthropic'
import { buildResponsesRequest, usageOf } from '../src/main/providers/openai-responses'
import { createAdapter } from '../src/main/providers/catalog'
import { toGeminiSchema } from '../src/main/providers/gemini'
import { contextOf, flattenHistory, safeToolId } from '../src/main/providers/history'
import { isSensitivePath, powershellScript, resolveInside, runCommand, workspaceTools } from '../src/main/tools/builtin'
import { mcpResult, mcpToolName, McpManager, parseMcpJson } from '../src/main/tools/mcp'
import { permissionFor, type Tool } from '../src/main/tools/types'
import { SettingsStore, ThreadStore, type Vault } from '../src/main/store'
import { startMockLlm } from './fixtures/mock-llm'

let root: string
let tools: Tool[]
const signal = new AbortController().signal
const tool = (name: string) => tools.find((entry) => entry.name === name)!

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'uni-tools-'))
  tools = workspaceTools(root)
})
afterEach(() => rm(root, { recursive: true, force: true }))

describe('pasta de trabalho', () => {
  it('refuses paths outside the folder', async () => {
    await expect(resolveInside(root, '../fora.txt')).rejects.toThrow('Fora da pasta')
    await expect(resolveInside(root, path.resolve(root, '..', 'fora.txt'))).rejects.toThrow('Fora da pasta')
    await expect(resolveInside(root, 'sub/../../fora.txt')).rejects.toThrow('Fora da pasta')
    expect(await resolveInside(root, 'novo/arquivo.txt')).toContain('arquivo.txt')
  })

  it('refuses a symlink that leaves the folder', async () => {
    const outside = await mkdtemp(path.join(tmpdir(), 'uni-outside-'))
    await writeFile(path.join(outside, 'segredo.txt'), 'x')
    try {
      await symlink(outside, path.join(root, 'atalho'), 'junction')
    } catch {
      await rm(outside, { recursive: true, force: true })
      return // Creating links needs privileges on some systems.
    }
    await expect(resolveInside(root, 'atalho/segredo.txt')).rejects.toThrow('Fora da pasta')
    const result = await tool('read_file').run({ path: 'atalho/segredo.txt' }, signal)
    expect(result.isError).toBe(true)
    await rm(outside, { recursive: true, force: true })
  })

  it('reads, writes and edits', async () => {
    await tool('write_file').run({ path: 'a/b.txt', content: 'um\ndois\ntrês' }, signal)
    expect((await tool('read_file').run({ path: 'a/b.txt', offset: 2, limit: 1 }, signal)).content).toContain('dois')

    const edit = await tool('edit_file').run({ path: 'a/b.txt', old_string: 'dois', new_string: '$& literal' }, signal)
    expect(edit.isError).toBeUndefined()
    expect(await readFile(path.join(root, 'a/b.txt'), 'utf8')).toBe('um\n$& literal\ntrês')
  })

  it('keeps read results short unless the model asks for more', async () => {
    await writeFile(path.join(root, 'long.txt'), Array.from({ length: 600 }, (_, index) => `linha ${index + 1}`).join('\n'))
    const defaultRead = await tool('read_file').run({ path: 'long.txt' }, signal)
    expect(defaultRead.content).toContain('linha 400')
    expect(defaultRead.content).not.toContain('linha 401')
    expect(defaultRead.content).toContain('[Mostrando linhas 1-400 de 600]')

    const explicitRead = await tool('read_file').run({ path: 'long.txt', limit: 450 }, signal)
    expect(explicitRead.content).toContain('linha 450')
  })

  it('requires an unambiguous match to edit', async () => {
    await writeFile(path.join(root, 'r.txt'), 'x x')
    const ambiguous = await tool('edit_file').run({ path: 'r.txt', old_string: 'x', new_string: 'y' }, signal)
    expect(ambiguous.isError).toBe(true)
    expect(await readFile(path.join(root, 'r.txt'), 'utf8')).toBe('x x')
    await tool('edit_file').run({ path: 'r.txt', old_string: 'x', new_string: 'y', replace_all: true }, signal)
    expect(await readFile(path.join(root, 'r.txt'), 'utf8')).toBe('y y')
  })

  it('searches but skips secrets and dependencies', async () => {
    await mkdir(path.join(root, 'node_modules'))
    await mkdir(path.join(root, 'src'))
    await writeFile(path.join(root, 'src/a.ts'), 'const chave = 1')
    await writeFile(path.join(root, 'src/b.md'), 'chave aqui')
    await writeFile(path.join(root, '.env'), 'chave=segredo')
    await writeFile(path.join(root, 'node_modules/x.js'), 'chave')
    const all = await tool('search').run({ pattern: 'chave' }, signal)
    expect(all.content).toContain('src/a.ts:1')
    expect(all.content).not.toContain('segredo')
    expect(all.content).not.toContain('node_modules')
    const scoped = await tool('search').run({ pattern: 'chave', glob: 'src/**/*.ts' }, signal)
    expect(scoped.content).toContain('a.ts')
    expect(scoped.content).not.toContain('b.md')
  })

  it('limits broad searches to protect the context', async () => {
    await mkdir(path.join(root, 'src'))
    await writeFile(path.join(root, 'src/many.txt'), Array.from({ length: 80 }, (_, index) => `hit ${index + 1}`).join('\n'))
    const found = await tool('search').run({ pattern: 'hit', path: 'src' }, signal)
    expect(found.content.split('\n').filter((line) => line.startsWith('src/many.txt:')).length).toBe(50)
    expect(found.content).toContain('[Limite de 50 resultados atingido]')
  })

  it('reports a missing file without throwing', async () => {
    expect(await tool('read_file').run({ path: 'nao.txt' }, signal)).toEqual({ content: 'Arquivo ou pasta não encontrado.', isError: true })
  })

  it('recognizes files that usually hold secrets', () => {
    for (const file of ['.env', '.env.local', 'a/.env.production', 'servidor.pem', 'chave.key', 'id_rsa', 'config/secrets.yml', '.npmrc']) {
      expect(isSensitivePath(file), file).toBe(true)
    }
    for (const file of ['.env.example', '.env.sample', 'envelope.ts', 'keyboard.ts', 'README.md']) {
      expect(isSensitivePath(file), file).toBe(false)
    }
  })
})

describe('projeto', () => {
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { stdio: 'ignore' })

  it('resolves any folder inside a repository to its root', async () => {
    git('init', '-q')
    await mkdir(path.join(root, 'src', 'interno'), { recursive: true })
    expect(await resolveProjectRoot(path.join(root, 'src', 'interno'))).toBe(path.resolve(root))
    expect(await resolveProjectRoot(root)).toBe(path.resolve(root))
  })

  it('accepts worktrees and submodules, where .git is a file', async () => {
    await mkdir(path.join(root, 'sub'))
    await writeFile(path.join(root, '.git'), 'gitdir: ../outro/.git/worktrees/x')
    expect(await resolveProjectRoot(path.join(root, 'sub'))).toBe(path.resolve(root))
  })

  it('accepts a folder without Git as it is, and refuses one that does not exist', async () => {
    await mkdir(path.join(root, 'sem-git'))
    expect(await resolveProjectRoot(path.join(root, 'sem-git'))).toBe(path.resolve(root, 'sem-git'))
    await expect(resolveProjectRoot(path.join(root, 'nao-existe'))).rejects.toThrow('A pasta não existe')
  })

  it('describes a project without Git too', async () => {
    await writeFile(path.join(root, 'a.txt'), '')
    const description = await describeProject(root)
    expect(description).toContain('a.txt')
    expect(description).not.toContain('Branch')
  })

  it('removes credentials from remote addresses', () => {
    expect(withoutCredentials('https://usuario:ghp_segredo@github.com/a/b.git')).toBe('https://github.com/a/b.git')
    expect(withoutCredentials('https://ghp_segredo@github.com/a/b.git')).toBe('https://github.com/a/b.git')
    expect(withoutCredentials('https://github.com/a/b.git')).toBe('https://github.com/a/b.git')
    expect(withoutCredentials('git@github.com:a/b.git')).toBe('git@github.com:a/b.git')
  })

  it('describes the project: branch, origin, files and README, with no credentials', async () => {
    git('init', '-q', '-b', 'principal')
    git('remote', 'add', 'origin', 'https://usuario:ghp_segredo@github.com/a/b.git')
    await mkdir(path.join(root, 'src'))
    await mkdir(path.join(root, 'node_modules', 'pacote'), { recursive: true })
    await writeFile(path.join(root, 'src', 'a.ts'), 'conteudo-do-codigo')
    await writeFile(path.join(root, 'README.md'), '# Meu projeto\nExplicação.')

    const description = await describeProject(root)
    expect(description).toContain('Branch when this conversation started: principal')
    expect(description).toContain('Origin: https://github.com/a/b.git')
    expect(description).not.toContain('ghp_segredo')
    expect(description).toContain('src/a.ts')
    expect(description).toContain('README.md')
    expect(description).toContain('# Meu projeto')
    // Names only, and nothing from inside dependency folders or .git.
    expect(description).not.toContain('conteudo-do-codigo')
    expect(description).toContain('node_modules/')
    expect(description).not.toContain('node_modules/pacote')
    expect(description).not.toContain('.git/')
  })

  it('keeps the description to a bounded size on a huge project', async () => {
    await mkdir(path.join(root, 'muitos'))
    await Promise.all(Array.from({ length: 400 }, (_, index) => writeFile(path.join(root, 'muitos', `arquivo-${index}.txt`), '')))
    await writeFile(path.join(root, 'README.md'), 'x'.repeat(50_000))
    const description = await describeProject(root)
    expect((description.match(/arquivo-/g) ?? []).length).toBeLessThanOrEqual(150)
    expect(description.length).toBeLessThan(20_000)
  })

  it('reaches every model through the system prompt', async () => {
    await writeFile(path.join(root, 'README.md'), 'Contexto geral do projeto.')
    const { system } = await buildSystemPrompt(root, '')
    expect(system).toContain('Contexto geral do projeto.')
    expect(system).toContain(`<project name="${path.basename(root)}">`)
    // Independent calls in one turn save a round trip each.
    expect(system).toContain('make them together in one turn')
    // Files the user should open come as links, which the screen turns into cards.
    expect(system).toContain(FILE_LINK_GUIDE)
    expect((await buildSystemPrompt(null, '')).system).not.toContain(FILE_LINK_GUIDE)
  })

  it('keeps every reply in the user’s language, with or without a project', async () => {
    // English tool output and app notes must not pull a reply into English halfway through.
    expect((await buildSystemPrompt(root, '')).system).toContain(LANGUAGE_GUIDE)
    expect((await buildSystemPrompt(null, '')).system).toContain(LANGUAGE_GUIDE)
    expect(LANGUAGE_GUIDE).toContain('headings, tables and lists included')
    expect(LANGUAGE_GUIDE).toContain('[Claudio: …], [Claudio mode: …]')
    expect(LANGUAGE_GUIDE).toContain('Brazilian Portuguese')
  })

  it('tells which named paths are files inside the project', async () => {
    await mkdir(path.join(root, 'docs'), { recursive: true })
    await writeFile(path.join(root, 'docs', 'relatorio.pdf'), '%PDF-1.4')
    const outside = path.join(path.dirname(root), 'fora.txt')
    const found = await existingFiles(root, ['docs/relatorio.pdf', path.join(root, 'docs', 'relatorio.pdf'), 'docs', 'nao-existe.pdf', '../fora.txt', outside, 42, ''])
    expect(found).toEqual(['docs/relatorio.pdf', path.join(root, 'docs', 'relatorio.pdf')])
    expect(await existingFiles(root, 'docs/relatorio.pdf')).toEqual([])
  })

  it('sends the same instructions once when two files hold them', async () => {
    await writeFile(path.join(root, 'AGENTS.md'), 'Sempre escreva testes.\n')
    await writeFile(path.join(root, 'CLAUDE.md'), 'Sempre escreva testes.')
    const { system, files } = await buildSystemPrompt(root, '')
    expect(files).toEqual(['AGENTS.md', 'CLAUDE.md'])
    expect(system.match(/Sempre escreva testes\./g)).toHaveLength(1)
    expect(system).toContain('<project_instructions file="AGENTS.md">')
  })

  it('says which instruction files were cut at the size limit', async () => {
    await writeFile(path.join(root, 'AGENTS.md'), 'curto')
    await writeFile(path.join(root, 'CLAUDE.md'), `${'a'.repeat(32_000)}FIM-QUE-NAO-CHEGA`)
    const { system, clipped } = await buildSystemPrompt(root, '')
    expect(clipped).toEqual(['CLAUDE.md'])
    expect(system).not.toContain('FIM-QUE-NAO-CHEGA')
  })

  it('reads Windows line endings as plain newlines, so they spend nothing of the limit', async () => {
    // 1170 lines of 26 characters: over the limit with \r\n, within it without.
    const lines = Array.from({ length: 1170 }, (_, index) => `linha ${String(index).padStart(4, '0')} das instruções.`)
    await writeFile(path.join(root, 'CLAUDE.md'), `${lines.join('\r\n')}\r\nFIM-QUE-CHEGA`)
    const { system, clipped } = await buildSystemPrompt(root, '')
    expect(clipped).toEqual([])
    expect(system).toContain('linha 1169 das instruções.\nFIM-QUE-CHEGA')
    expect(system).not.toContain('\r')
  })

  it('fits this repository’s own CLAUDE.md whole, so its last sections reach the models', async () => {
    // A checkout on Windows has \r\n: what counts is the text models get.
    const own = instructionText(await readFile(path.join(process.cwd(), 'CLAUDE.md'), 'utf8'))
    expect(own.length, 'CLAUDE.md passou de 32 mil caracteres: leve histórico para docs/estado-do-projeto.md').toBeLessThanOrEqual(MAX_INSTRUCTION_CHARS)
  })
})

describe('comandos', () => {
  it('reports a program’s own exit code, even after a comment at the end of the line', async () => {
    // PowerShell alone would say 1 for any failure, and a comment could swallow what follows it.
    const run = (command: string) => runCommand(command, root, 30_000, new AbortController().signal)
    expect((await run('node -e "process.exit(3)" # fim')).content).toContain('Código de saída: 3')
    const ok = await run('node -e "console.log(42)" # fim')
    expect(ok.content).toContain('42')
    expect(ok.content).not.toContain('Código de saída')
  })

  // Commands as models write them, out of bash habit: the same outcome in bash and, translated, in
  // Windows PowerShell 5.1, which has no && or ||. On Windows this runs against the real powershell.exe.
  describe('bash escrito por modelos dá o mesmo resultado nos dois sistemas', () => {
    const node = (code: string) => `node -e "${code}"`
    const say = (word: string) => node(`console.log('${word}')`)
    const cases: { name: string; command: string; ok: boolean; has?: string[]; lacks?: string[] }[] = [
      { name: '&& runs the next command after success', command: `${say('um')} && ${say('dois')}`, ok: true, has: ['um', 'dois'] },
      { name: '&& stops at a failure and reports its code', command: `${node('process.exit(4)')} && ${say('pulado')}`, ok: false, has: ['Código de saída: 4'], lacks: ['pulado'] },
      { name: '|| recovers from a failure', command: `${node('process.exit(4)')} || ${say('recuperado')}`, ok: true, has: ['recuperado'] },
      { name: '|| true ignores a failure', command: `${node('process.exit(4)')} || true`, ok: true },
      { name: '|| reports the last failure', command: `${node('process.exit(1)')} || ${node('process.exit(5)')}`, ok: false, has: ['Código de saída: 5'] },
      { name: '; runs whatever came before', command: `${node('process.exit(4)')} && ${say('pulado')}; ${say('depois')}`, ok: true, has: ['depois'], lacks: ['pulado'] },
      { name: 'cd carries over to the next command', command: `cd pasta-alvo && ${node("console.log(require('path').basename(process.cwd()))")}`, ok: true, has: ['pasta-alvo'] },
      { name: 'the exit code after cd', command: `cd pasta-alvo && ${node('process.exit(3)')}`, ok: false, has: ['Código de saída: 3'] },
      { name: '2>/dev/null hides errors', command: `${node("console.error('ruido')")} 2>/dev/null && ${say('limpo')}`, ok: true, has: ['limpo'], lacks: ['ruido'] },
      { name: '&>/dev/null hides everything', command: `${node("console.log('fala'); console.error('grito')")} &>/dev/null && ${say('fim')}`, ok: true, has: ['fim'], lacks: ['fala', 'grito'] },
      { name: '&& inside quotes is text', command: say('a && b'), ok: true, has: ['a && b'] },
      { name: 'a backslash continues the line', command: `${say('um')} \\\n  && ${say('dois')}`, ok: true, has: ['um', 'dois'] },
      { name: 'a comment swallows the rest of the line', command: `${say('primeiro')} # depois && ${say('segundo')}`, ok: true, has: ['primeiro'], lacks: ['segundo'] },
      { name: 'writing to stderr is not a failure', command: node("console.error('aviso')"), ok: true, has: ['aviso'] },
      // Windows PowerShell sets $? to false when a program writes to a redirected stderr, even on exit 0.
      { name: 'writing to a redirected stderr is not a failure', command: `${node("console.error('aviso')")} 2>&1`, ok: true, has: ['aviso'] },
      { name: 'a redirected stderr keeps the exit code', command: `${node("console.error('aviso'); process.exit(2)")} 2>&1`, ok: false, has: ['Código de saída: 2'] },
      { name: 'npm passes its status on', command: `npm --version && ${node("console.log('node ' + process.version)")}`, ok: true, has: ['node v'] },
      { name: 'npm stops a chain when it fails', command: `npm run inexistente --silent && ${say('pulado')}`, ok: false, lacks: ['pulado'] }
    ]
    for (const { name, command, ok, has = [], lacks = [] } of cases) {
      it(name, async () => {
        await mkdir(path.join(root, 'pasta-alvo'), { recursive: true })
        const result = await runCommand(command, root, 60_000, new AbortController().signal)
        expect(!result.isError, result.content).toBe(ok)
        for (const text of has) expect(result.content).toContain(text)
        for (const text of lacks) expect(result.content).not.toContain(text)
      }, 60_000)
    }
  })

  it('wraps a PowerShell command line with the exit code checks on lines of their own', () => {
    expect(powershellScript('npm test # fim').split('\n').slice(1)).toEqual([
      'npm test # fim',
      '$claudioOk = $?',
      'if (-not $claudioOk -and $LASTEXITCODE) { exit $LASTEXITCODE }',
      'if (-not $claudioOk) { exit 1 }'
    ])
    // A translated chain already ends with its status.
    expect(powershellScript('npm ci && npm test').split('\n').slice(-4)).toEqual([
      '$claudioOk = $?',
      '}',
      'if (-not $claudioOk -and $LASTEXITCODE) { exit $LASTEXITCODE }',
      'if (-not $claudioOk) { exit 1 }'
    ])
  })

  it('runs a command and returns its output and accents intact', async () => {
    const result = await tool('run_command').run({ command: 'echo "olá mundo"' }, signal)
    expect(result.isError).toBeFalsy()
    expect(result.content).toContain('olá mundo')
  }, 20_000)

  it('reports a failing exit code', async () => {
    const result = await tool('run_command').run({ command: 'exit 3' }, signal)
    expect(result.isError).toBe(true)
    expect(result.content).toContain('3')
  }, 20_000)

  it('does not expose API keys from the app environment to commands', async () => {
    process.env.TESTE_CLAUDIO_API_KEY = 'vazou'
    const command = process.platform === 'win32' ? 'echo "[$env:TESTE_CLAUDIO_API_KEY]"' : 'echo "[$TESTE_CLAUDIO_API_KEY]"'
    const result = await tool('run_command').run({ command }, signal)
    delete process.env.TESTE_CLAUDIO_API_KEY
    expect(result.content).not.toContain('vazou')
  }, 20_000)

  it('never starts a command whose signal was already cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    const command = process.platform === 'win32' ? 'Set-Content cancelado.txt executou' : 'echo executou > cancelado.txt'
    const result = await tool('run_command').run({ command }, controller.signal)
    expect(result).toEqual({ content: 'Cancelado pelo usuário.', isError: true })
    await expect(readFile(path.join(root, 'cancelado.txt'))).rejects.toThrow()
  })

  it('stops a command when interrupted', async () => {
    const controller = new AbortController()
    const command = process.platform === 'win32' ? 'Start-Sleep -Seconds 30' : 'sleep 30'
    const started = Date.now()
    const running = tool('run_command').run({ command }, controller.signal)
    setTimeout(() => controller.abort(), 1500)
    const result = await running
    expect(result.isError).toBe(true)
    expect(result.content).toContain('Cancelado')
    expect(Date.now() - started).toBeLessThan(15_000)
  }, 25_000)

  it('enforces its time limit', async () => {
    const command = process.platform === 'win32' ? 'Start-Sleep -Seconds 30' : 'sleep 30'
    const result = await tool('run_command').run({ command, timeout_ms: 1500 }, signal)
    expect(result.isError).toBe(true)
    expect(result.content).toContain('Tempo esgotado')
  }, 25_000)

  it('compacts very long command output but keeps the beginning and end', async () => {
    const command = process.platform === 'win32'
      ? "1..520 | ForEach-Object { 'linha ' + $_ }"
      : "for i in $(seq 1 520); do echo \"linha $i\"; done"
    const result = await tool('run_command').run({ command }, signal)
    expect(result.isError).toBeFalsy()
    expect(result.content).toContain('linha 1')
    expect(result.content).toContain('linha 520')
    expect(result.content).toContain('linhas de saída omitidas')
    expect(result.content.split('\n').length).toBeLessThan(430)
  }, 20_000)
})

describe('permissões', () => {
  it('keeps local automatic rules, bypass protection, and planning restrictions explicit', () => {
    expect(permissionFor('write', 'auto', false)).toBe('allow')
    expect(permissionFor('exec', 'auto', false)).toBe('ask')
    expect(permissionFor('external', 'auto', false)).toBe('ask')
    for (const risk of ['read', 'write', 'exec', 'external'] as const) {
      expect(permissionFor(risk, 'bypass', false)).toBe('allow')
    }
    expect(permissionFor('sensitive', 'bypass', true)).toBe('ask')
    for (const risk of ['write', 'exec', 'external'] as const) {
      expect(permissionFor(risk, 'plan', true)).toBe('deny')
      expect(permissionFor(risk, 'read-only', true)).toBe('deny')
    }
    expect(permissionFor('read', 'plan', false)).toBe('allow')
    expect(permissionFor('sensitive', 'plan', true)).toBe('ask')
  })

  it('follows the mode', () => {
    expect(permissionFor('read', 'read-only', false)).toBe('allow')
    expect(permissionFor('write', 'ask', false)).toBe('ask')
    expect(permissionFor('write', 'auto-edit', false)).toBe('allow')
    expect(permissionFor('exec', 'auto-edit', false)).toBe('ask')
    expect(permissionFor('external', 'auto-edit', false)).toBe('ask')
    expect(permissionFor('write', 'read-only', false)).toBe('deny')
    expect(permissionFor('sensitive', 'auto-edit', false)).toBe('ask')
    expect(permissionFor('sensitive', 'read-only', false)).toBe('ask')
    expect(permissionFor('exec', 'ask', true)).toBe('allow')
  })

  it('never lets an earlier "always" cover files that hold secrets', () => {
    expect(permissionFor('sensitive', 'ask', true)).toBe('ask')
    expect(permissionFor('sensitive', 'auto-edit', true)).toBe('ask')
  })
})

describe('tradução entre provedores', () => {
  it('maps tool ids deterministically to what each provider accepts', () => {
    expect(safeToolId('toolu_01abc')).toBe('toolu_01abc')
    const weird = safeToolId('fc.123:456/789')
    expect(weird).toMatch(/^[a-zA-Z0-9_-]{1,64}$/)
    expect(safeToolId('fc.123:456/789')).toBe(weird)
    expect(safeToolId('toolu_01abc', 'short')).toMatch(/^[a-zA-Z0-9]{9}$/)
    expect(safeToolId('x'.repeat(100))).toHaveLength(37)
  })

  it('reduces JSON Schema to the subset Gemini accepts', () => {
    expect(
      toGeminiSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        additionalProperties: false,
        properties: {
          a: { type: ['string', 'null'], default: 'x', description: 'd' },
          b: { type: 'array', items: { type: 'object', additionalProperties: true, properties: { c: { const: 1 } } } }
        },
        required: ['a']
      })
    ).toEqual({
      type: 'object',
      properties: {
        a: { type: 'string', nullable: true, description: 'd' },
        b: { type: 'array', items: { type: 'object', properties: { c: { enum: [1] } } } }
      },
      required: ['a']
    })
  })

  it('leaves a tool result in place when flattening', () => {
    const flat = flattenHistory([
      { id: '1', role: 'user', parts: [{ type: 'text', text: 'oi' }], createdAt: 1 },
      {
        id: '2',
        role: 'assistant',
        parts: [
          { type: 'reasoning', text: 'segredo do raciocínio' },
          { type: 'tool_call', id: 'c', name: 'read_file', input: { path: 'a' } }
        ],
        createdAt: 2,
        raw: { provider: 'p', model: 'm', data: [] }
      },
      { id: '3', role: 'tool', parts: [{ type: 'tool_result', callId: 'c', name: 'read_file', content: 'x'.repeat(5000) }], createdAt: 3 }
    ])
    expect(flat.map((message) => message.role)).toEqual(['user', 'assistant', 'user'])
    expect(JSON.stringify(flat)).not.toContain('segredo do raciocínio')
    expect(flat[1].raw).toBeUndefined()
    expect(JSON.stringify(flat[2])).toContain('omitidos')
  })

  it('removes refused turns from context', () => {
    const context = contextOf([
      { id: '1', role: 'user', parts: [{ type: 'text', text: 'oi' }], createdAt: 1 },
      { id: '2', role: 'assistant', parts: [{ type: 'text', text: 'não' }], createdAt: 2, excluded: true }
    ])
    expect(context).toHaveLength(1)
  })
})

describe('recursos da Anthropic', () => {
  const request = (model: Partial<ModelInfo> & { id: string }) =>
    ({
      model: { provider: 'anthropic', providerName: 'Anthropic', label: model.id, ...model },
      system: 's',
      messages: [],
      tools: [],
      replayRaw: true,
      signal
    }) as Parameters<typeof buildAnthropicRequest>[0]

  it('enables refusal fallback only for supported models on the official endpoint', () => {
    const official = buildAnthropicRequest(request({ id: 'claude-opus-5-5', thinking: true }), true) as any
    expect(official.fallbacks).toBe('default')
    expect(official.betas).toEqual(['thinking-binding-controls-2026-08-01', 'server-side-fallback-2026-07-01'])

    expect((buildAnthropicRequest(request({ id: 'claude-opus-5-5' }), false) as any).fallbacks).toBeUndefined()
    expect((buildAnthropicRequest(request({ id: 'claude-haiku-5-5' }), true) as any).fallbacks).toBeUndefined()
  })

  it('sends only what the model says it supports', () => {
    const plain = buildAnthropicRequest(request({ id: 'modelo-desconhecido' }), true) as any
    expect(plain.thinking).toBeUndefined()
    expect(plain.output_config).toBeUndefined()
    expect(plain.betas).toBeUndefined()
    expect(plain.max_tokens).toBe(8192)
    expect(buildAnthropicRequest(request({ id: 'x', maxOutput: 128000 }), true).max_tokens).toBe(64000)
  })
})

describe('recursos da OpenAI', () => {
  const request = {
    model: { provider: 'openai', providerName: 'OpenAI', label: 'g', id: 'gpt-6.2-sol' },
    system: 'instruções do sistema',
    messages: [{ id: '1', role: 'user' as const, parts: [{ type: 'text' as const, text: 'oi' }], createdAt: 1 }],
    tools: [],
    replayRaw: true,
    signal
  }

  it('sends the system prompt as the first developer message on OpenAI, where instructions would not be cached', () => {
    const official = buildResponsesRequest(request, true) as any
    expect(official.instructions).toBeUndefined()
    expect(official.input[0]).toEqual({ role: 'developer', content: 'instruções do sistema' })
    expect(official.input[1]).toMatchObject({ role: 'user', content: 'oi' })
  })

  it('keeps instructions on other servers that speak the protocol', () => {
    const other = buildResponsesRequest(request, false) as any
    expect(other.instructions).toBe('instruções do sistema')
    expect(other.input).toEqual([{ role: 'user', content: 'oi' }])
  })

  it('counts tokens written to the cache apart, since they cost more than plain input', () => {
    const usage = { input_tokens: 15_000, output_tokens: 50, total_tokens: 15_050, input_tokens_details: { cached_tokens: 12_000, cache_write_tokens: 3000 }, output_tokens_details: { reasoning_tokens: 0 } }
    expect(usageOf(usage)).toEqual({ input: 15_000, output: 50, cached: 12_000, cacheWrite: 3000, reasoning: 0 })
    // Older models and other servers leave the field out or at zero.
    expect(usageOf({ ...usage, input_tokens_details: { cached_tokens: 0 } } as any).cacheWrite).toBeUndefined()
  })
})

describe('descoberta de modelos', () => {
  it('reads each provider’s own list and keeps only text models', async () => {
    const llm = await startMockLlm()
    try {
      const base = { official: false, apiKey: 'k' }
      const list = async (id: string, protocol: Parameters<typeof createAdapter>[0]['protocol'], baseUrl: string) =>
        createAdapter({ id, name: id, protocol, baseUrl, ...base }).listModels()

      const anthropic = await list('a', 'anthropic', `${llm.url}/anthropic`)
      expect(anthropic[0]).toMatchObject({ id: 'claude-mock', label: 'Claude Simulado', thinking: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], maxOutput: 32000 })

      const openai = await list('o', 'openai-responses', `${llm.url}/openai/v1`)
      expect(openai.map((model) => model.id)).toEqual(['gpt-mock'])

      const gemini = await list('g', 'gemini', `${llm.url}/gemini`)
      expect(gemini[0]).toMatchObject({ id: 'gemini-mock', label: 'Gemini Simulado', maxOutput: 8000 })

      const compat = await list('c', 'openai-chat', `${llm.url}/compat/v1`)
      expect(compat.map((model) => model.id)).toContain('chat-mock')
    } finally {
      await llm.close()
    }
  })
})

describe('MCP', () => {
  const FIXTURE = path.resolve('tests/fixtures/mcp-server.mjs')

  it('parses the common config format', () => {
    const servers = parseMcpJson(
      JSON.stringify({
        mcpServers: {
          local: { command: 'npx', args: ['-y', 'x'], env: { TOKEN: 'abc' } },
          remoto: { url: 'https://exemplo.com/mcp', headers: { Authorization: 'Bearer y' } }
        }
      })
    )
    expect(servers[0]).toMatchObject({ name: 'local', transport: 'stdio', command: 'npx', env: { TOKEN: 'abc' } })
    expect(servers[1]).toMatchObject({ name: 'remoto', transport: 'http', url: 'https://exemplo.com/mcp' })
    expect(() => parseMcpJson('{')).toThrow('JSON inválido')
    expect(() => parseMcpJson('{}')).toThrow('mcpServers')
    expect(() => parseMcpJson('{"mcpServers":{"a":{}}}')).toThrow('command')
    expect(() => parseMcpJson('{"mcpServers":{"a":{"url":"file:///etc/passwd"}}}')).toThrow('command')
  })

  it('names tools within every provider’s limits', () => {
    expect(mcpToolName('git hub', 'criar.issue')).toBe('mcp__git_hub__criar_issue')
    const long = mcpToolName('s'.repeat(40), 't'.repeat(40))
    expect(long.length).toBeLessThanOrEqual(64)
    expect(long).not.toBe(mcpToolName('s'.repeat(40), `${'t'.repeat(39)}u`))
  })

  it('passes the images a model can read on, and says what became of the others', () => {
    const png = Buffer.from('89504e470d0a1a0a', 'hex')
    const block = (mimeType: string, data = png.toString('base64')) => ({ type: 'image', mimeType, data })
    const result = mcpResult({ content: [{ type: 'text', text: 'Captura da aba' }, block('image/png'), block('image/gif'), { type: 'audio', mimeType: 'audio/wav', data: 'AA==' }] })
    expect(result.content).toBe('Captura da aba\n[imagem 1]\n[imagem image/gif omitida: formato não suportado]\n[conteúdo audio omitido]')
    expect(result.images).toEqual([{ name: 'imagem-1.png', mediaType: 'image/png', data: png }])
    expect(mcpResult({ content: [block('image/jpeg', Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64'))] }).content).toBe('[imagem omitida: passa de 5 MB]')
    const many = mcpResult({ content: Array.from({ length: 5 }, () => block('image/webp')) })
    expect(many.images).toHaveLength(4)
    expect(many.content.split('\n').at(-1)).toBe('[imagem omitida: limite de 4 por resultado]')
    expect(mcpResult({ content: [{ type: 'text', text: 'só texto' }] })).toEqual({ content: 'só texto', isError: false })
  })

  it('connects to a real server over stdio, lists and calls its tools', async () => {
    const changes: string[] = []
    const manager = new McpManager((servers) => changes.push(servers[0]?.status ?? 'none'))
    manager.connect({ name: 'teste', transport: 'stdio', command: process.execPath, args: [FIXTURE] })
    await expect.poll(() => manager.status()[0].status, { timeout: 15_000 }).toBe('connected')

    const soma = manager.tools().find((entry) => entry.name === 'mcp__teste__somar')!
    expect(soma.risk({})).toBe('external')
    expect(soma.schema.type).toBe('object')
    expect(await soma.run({ a: 2, b: 3 }, signal)).toEqual({ content: '5', isError: false })

    const falha = manager.tools().find((entry) => entry.name === 'mcp__teste__falhar')!
    expect(await falha.run({}, signal)).toEqual({ content: 'falhou de propósito', isError: true })

    await manager.remove('teste')
    expect(manager.tools()).toEqual([])
    expect(changes).toContain('connected')
  }, 25_000)

  it('waits for servers still connecting, up to a limit, so a send gets their tools', async () => {
    const manager = new McpManager(() => undefined)
    await manager.settled(10) // nothing connecting: returns at once
    manager.connect({ name: 'teste', transport: 'stdio', command: process.execPath, args: [FIXTURE] })
    expect(manager.connecting()).toEqual(['teste'])
    await manager.settled(15_000)
    expect(manager.connecting()).toEqual([])
    expect(manager.tools().map((tool) => tool.name)).toContain('mcp__teste__somar')
    // A stop gives up waiting, and so does the limit.
    manager.connect({ name: 'teste', transport: 'stdio', command: process.execPath, args: [FIXTURE] })
    const stop = new AbortController()
    stop.abort()
    await manager.settled(15_000, stop.signal)
    const startedAt = Date.now()
    await manager.settled(1)
    expect(Date.now() - startedAt).toBeLessThan(1000)
    await manager.closeAll()
  })

  it('reports a server that cannot start, without affecting others', async () => {
    const manager = new McpManager(() => undefined)
    manager.connect({ name: 'quebrado', transport: 'stdio', command: 'comando-que-nao-existe-xyz', args: [] })
    await expect.poll(() => manager.status()[0].status, { timeout: 15_000 }).toBe('error')
    expect(manager.status()[0].error).toBeTruthy()
    expect(manager.tools()).toEqual([])
    await manager.closeAll()
  }, 25_000)

  it('does not expose secret values in its status', async () => {
    const manager = new McpManager(() => undefined)
    manager.connect({ name: 'x', transport: 'http', url: 'http://127.0.0.1:1/mcp', headers: { Authorization: 'Bearer segredo' } })
    const status = manager.status()[0]
    expect(JSON.stringify(status)).not.toContain('segredo')
    expect(status.secretNames).toEqual(['Authorization'])
    await manager.closeAll()
  })
})

describe('armazenamento', () => {
  const vault: Vault = {
    encrypt: async (text) => `cifrado:${Buffer.from(text).toString('base64')}`,
    decrypt: async (data) => Buffer.from(data.replace('cifrado:', ''), 'base64').toString()
  }

  it('defaults old preferences to the system theme and persists a manual choice', async () => {
    await writeFile(path.join(root, 'settings.json'), JSON.stringify({ prefs: { memory: 'old memory' } }))
    const store = new SettingsStore(root, vault, {})
    await store.load()
    expect(store.prefs().theme).toBe('system')
    expect(store.prefs().memory).toBe('old memory')
    expect(store.prefs().autoModel).toBe(true)
    expect(store.prefs().economyMode).toBe(true)
    expect(store.prefs().warnCostUsd).toBe(1)
    await store.setPrefs({ theme: 'dark' })
    const reopened = new SettingsStore(root, vault, {})
    await reopened.load()
    expect(reopened.prefs().theme).toBe('dark')
  })

  it('encrypts keys on disk and never lists them', async () => {
    const store = new SettingsStore(root, vault, {})
    await store.setKey('anthropic', 'sk-segredo')
    const disk = await readFile(path.join(root, 'settings.json'), 'utf8')
    expect(disk).not.toContain('sk-segredo')
    expect(JSON.stringify((await store.providers()))).not.toContain('sk-segredo')
    expect((await store.providers()).find((provider) => provider.id === 'anthropic')?.keySource).toBe('saved')

    const reopened = new SettingsStore(root, vault, {})
    await reopened.load()
    expect((await reopened.connection('anthropic'))?.apiKey).toBe('sk-segredo')
  })

  it('never sends an environment key to a custom endpoint', async () => {
    const store = new SettingsStore(root, vault, { OPENAI_API_KEY: 'do-ambiente' })
    expect((await store.connection('openai'))?.apiKey).toBe('do-ambiente')
    expect((await store.providers()).find((provider) => provider.id === 'openai')?.keySource).toBe('env')
    await store.setBaseUrl('openai', 'https://outro.exemplo.com/v1')
    expect((await store.connection('openai'))?.apiKey).toBeNull()
    expect((await store.connection('openai'))?.official).toBe(false)
  })

  it('stores MCP secrets encrypted', async () => {
    const store = new SettingsStore(root, vault, {})
    await store.setMcpServers(parseMcpJson('{"mcpServers":{"a":{"command":"x","env":{"TOKEN":"segredo-mcp"}}}}'))
    expect(await readFile(path.join(root, 'settings.json'), 'utf8')).not.toContain('segredo-mcp')
    expect((await store.mcpServers())[0].env).toEqual({ TOKEN: 'segredo-mcp' })
  })

  it('adds and removes custom providers', async () => {
    const store = new SettingsStore(root, vault, {})
    await expect(store.addCustom({ name: 'x', protocol: 'openai-chat', baseUrl: 'ftp://y' })).rejects.toThrow('http')
    await store.addCustom({ name: 'Meu', protocol: 'openai-chat', baseUrl: 'https://y.com/v1/', key: 'k' })
    const custom = (await store.providers()).find((provider) => provider.custom)!
    expect(custom.baseUrl).toBe('https://y.com/v1')
    expect((await store.connection(custom.id))?.apiKey).toBe('k')
    await store.removeCustom(custom.id)
    expect((await store.connection(custom.id))).toBeNull()
  })

  it('persists threads and refuses ids that could escape its folder', async () => {
    const store = new ThreadStore(root)
    await store.load()
    const thread = await store.create(null, null)
    thread.title = 'Título'
    await store.save(thread)

    const reopened = new ThreadStore(root)
    await reopened.load()
    expect(reopened.list()[0]).toMatchObject({ id: thread.id, title: 'Título' })
    expect((await reopened.get(thread.id))?.title).toBe('Título')

    await expect(reopened.get('../../settings')).rejects.toThrow('inválido')
    await reopened.remove(thread.id)
    expect(reopened.list()).toEqual([])
    expect(await reopened.get(thread.id)).toBeNull()
  })

  it('does not bring back a conversation deleted while a run was ending', async () => {
    const store = new ThreadStore(root)
    await store.load()
    const thread = await store.create(null, null)
    await store.remove(thread.id)
    await store.save(thread)
    const reopened = new ThreadStore(root)
    await reopened.load()
    expect(reopened.list()).toEqual([])
  })

  it('survives a corrupt thread file', async () => {
    const store = new ThreadStore(root)
    await store.load()
    await writeFile(path.join(root, 'threads', 'quebrado.json'), '{ nao é json')
    const reopened = new ThreadStore(root)
    await expect(reopened.load()).resolves.toBeUndefined()
    expect(reopened.list()).toEqual([])
  })
})
