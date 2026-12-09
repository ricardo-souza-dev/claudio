import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Thread } from '../src/shared/types'
import { buildSystemPrompt, MAX_SKILL_LISTING_CHARS, skillsSection } from '../src/main/agent/context'
import { Runner } from '../src/main/agent/runner'
import { createAdapter } from '../src/main/providers/catalog'
import { codexImplicitAllowed, extractZip, findSkillFolders, frontmatterFields, parseSkillFile, SkillLibrary, skillKey } from '../src/main/skills'
import { SKILL_TOOL, skillTools } from '../src/main/tools/skill-tools'
import { startMockLlm, type MockLlm } from './fixtures/mock-llm'
import { makeZip } from './fixtures/zip'

let root: string

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'claudio-skills-'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

const skillMd = (name: string, description: string, body = 'Siga estes passos.') => `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\n${body}\n`

async function writeSkill(dir: string, text: string, extra: Record<string, string> = {}): Promise<void> {
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'SKILL.md'), text)
  for (const [file, content] of Object.entries(extra)) {
    await mkdir(path.dirname(path.join(dir, file)), { recursive: true })
    await writeFile(path.join(dir, file), content)
  }
}

/** A library over folders under the test root, like the app's installed, home (~/.claude, ~/.agents) and project ones. */
function library(disabled: string[] = []) {
  const installed = path.join(root, 'installed')
  const home = path.join(root, 'home')
  const workspace = path.join(root, 'project')
  return {
    lib: new SkillLibrary(installed, () => disabled, home),
    installed,
    personal: path.join(home, '.claude', 'skills'),
    codex: path.join(home, '.agents', 'skills'),
    workspace,
    projectSkills: path.join(workspace, '.claude', 'skills'),
    projectAgents: path.join(workspace, '.agents', 'skills')
  }
}

describe('SKILL.md', () => {
  it('reads name and description from the frontmatter and keeps the body', () => {
    const parsed = parseSkillFile(skillMd('pdf', 'Lê e preenche formulários PDF.', 'Use pdfplumber.'), 'outra-pasta')
    expect(parsed).toMatchObject({ name: 'pdf', description: 'Lê e preenche formulários PDF.', userOnly: false })
    expect(parsed.body).toBe('# pdf\n\nUse pdfplumber.')
    expect(parsed.problem).toBeUndefined()
  })

  it('understands folded, literal, quoted and continued values, and skips nested maps', () => {
    const fields = frontmatterFields(
      [
        'name: "relatorios"',
        'description: >-',
        '  Gera relatórios',
        '  trimestrais.',
        'license: |',
        '  Linha 1',
        '  Linha 2',
        'metadata:',
        '  author: alguém',
        '  version: "1.0"',
        "compatibility: 'Precisa de ''python3'''",
        'allowed-tools: Read Grep',
        'when_to_use: quando pedirem',
        '  um relatório anual'
      ].join('\n')
    )
    expect(fields).toEqual({
      name: 'relatorios',
      description: 'Gera relatórios trimestrais.',
      license: 'Linha 1\nLinha 2',
      compatibility: "Precisa de 'python3'",
      'allowed-tools': 'Read Grep',
      when_to_use: 'quando pedirem um relatório anual'
    })
  })

  it('falls back to the folder name and the first paragraph, as Claude Code does', () => {
    const parsed = parseSkillFile('\uFEFF# Título\r\n\r\nRevisa contratos com cuidado.\r\nSegunda linha.\r\n\r\nResto.', 'contratos')
    expect(parsed).toMatchObject({ name: 'contratos', description: 'Revisa contratos com cuidado. Segunda linha.' })
    expect(parseSkillFile('---\ndescription: Só a descrição.\n---\nCorpo', 'da-pasta').name).toBe('da-pasta')
  })

  it('marks skills a model cannot use, and the ones only the person calls', () => {
    expect(parseSkillFile('---\nname: ../fora\ndescription: x\n---\n', 'p').problem).toMatch(/Nome inválido/)
    expect(parseSkillFile('---\nname: vazia\n---\n# Só título\n', 'p').problem).toMatch(/Falta a descrição/)
    expect(parseSkillFile('---\nname: deploy\ndescription: Publica.\ndisable-model-invocation: true\n---\n', 'p').userOnly).toBe(true)
  })
})

describe('onde as skills ficam', () => {
  it('looks up Claudio, then Claude Code, then the project, and the first of a name wins', async () => {
    const { lib, installed, personal, projectSkills, workspace } = library()
    await writeSkill(path.join(installed, 'pdf'), skillMd('pdf', 'PDF do Claudio.'))
    await writeSkill(path.join(personal, 'pdf'), skillMd('pdf', 'PDF do Claude Code.'))
    await writeSkill(path.join(personal, 'docx'), skillMd('docx', 'Documentos Word.'), { 'scripts/build.py': 'print(1)', 'README.txt': 'x' })
    await writeSkill(path.join(projectSkills, 'release'), skillMd('release', 'Publica uma versão.'))
    await writeSkill(path.join(projectSkills, 'quebrada'), '---\nname: quebrada\n---\n')
    await mkdir(path.join(projectSkills, 'sem-skill'), { recursive: true })

    const all = await lib.list(workspace)
    expect(all.map((skill) => [skill.source, skill.name, skill.shadowedBy ?? null, skill.problem ? 'problema' : null])).toEqual([
      ['claudio', 'pdf', null, null],
      ['claude-code', 'docx', null, null],
      ['claude-code', 'pdf', 'claudio', null],
      ['project', 'quebrada', null, 'problema'],
      ['project', 'release', null, null]
    ])
    expect(all.find((skill) => skill.name === 'docx')).toMatchObject({ files: 2, scripts: true, enabled: true })

    const available = await lib.available(workspace)
    expect(available.map((skill) => `${skill.source}:${skill.name}`)).toEqual(['claudio:pdf', 'claude-code:docx', 'project:release'])
    expect((await lib.find(workspace, 'PDF'))?.description).toBe('PDF do Claudio.')
    // Without a project, its skills are not there.
    expect((await lib.available(null)).map((skill) => skill.name)).toEqual(['pdf', 'docx'])
  })

  it('reads Codex skills from ~/.agents/skills and the project\'s .agents/skills, after Claude Code\'s', async () => {
    const { lib, personal, codex, projectSkills, projectAgents, workspace } = library()
    await writeSkill(path.join(personal, 'figma'), skillMd('figma', 'Figma do Claude Code.'))
    await writeSkill(path.join(codex, 'figma'), skillMd('figma', 'Figma do Codex.'))
    await writeSkill(path.join(codex, 'linear'), skillMd('linear', 'Issues no Linear.'), { 'agents/openai.yaml': 'interface:\n  display_name: "Linear"\n' })
    await writeSkill(path.join(projectSkills, 'release'), skillMd('release', 'Release do .claude.'))
    await writeSkill(path.join(projectAgents, 'release'), skillMd('release', 'Release do .agents.'))
    await writeSkill(path.join(projectAgents, 'migrar'), skillMd('migrar', 'Migra o banco.'))
    const all = await lib.list(workspace)
    expect(all.map((skill) => [skill.source, skill.name, skill.shadowedBy ?? null])).toEqual([
      ['claude-code', 'figma', null],
      ['codex', 'figma', 'claude-code'],
      ['codex', 'linear', null],
      ['project', 'release', null],
      ['project', 'migrar', null],
      ['project', 'release', 'project']
    ])
    expect(all.find((skill) => skill.description === 'Release do .agents.')?.dir).toBe(path.join(projectAgents, 'release'))
    expect((await lib.available(workspace)).map((skill) => skill.description)).toEqual(['Figma do Claude Code.', 'Issues no Linear.', 'Release do .claude.', 'Migra o banco.'])
  })

  it('honors Codex\'s agents/openai.yaml: no implicit use means only when the person asks', async () => {
    const { lib, codex } = library()
    await writeSkill(path.join(codex, 'deploy'), skillMd('deploy', 'Publica.'), { 'agents/openai.yaml': 'interface:\n  display_name: "Deploy"\npolicy:\n  allow_implicit_invocation: false\n' })
    await writeSkill(path.join(codex, 'apps'), skillMd('apps', 'Apps.'), { 'agents/openai.yaml': 'policy:\r\n  allow_implicit_invocation: true\r\n' })
    // The key elsewhere in the file is not the policy.
    await writeSkill(path.join(codex, 'outra'), skillMd('outra', 'Outra.'), { 'agents/openai.yaml': 'interface:\n  allow_implicit_invocation: false\n' })
    expect((await lib.list(null)).map((skill) => [skill.name, skill.userOnly])).toEqual([
      ['apps', false],
      ['deploy', true],
      ['outra', false]
    ])
    expect(await codexImplicitAllowed(path.join(root, 'nao-existe'))).toBe(true)
  })

  it('leaves out skills turned off, which then let the next one of the same name through', async () => {
    const { installed, personal } = library()
    await writeSkill(path.join(installed, 'pdf'), skillMd('pdf', 'PDF do Claudio.'))
    await writeSkill(path.join(personal, 'pdf'), skillMd('pdf', 'PDF do Claude Code.'))
    const { lib } = library([skillKey('claudio', 'PDF')])
    const all = await lib.list(null)
    expect(all.map((skill) => [skill.source, skill.enabled, skill.shadowedBy ?? null])).toEqual([
      ['claudio', false, null],
      ['claude-code', true, 'claudio']
    ])
    // Turned off still holds the name: turning one off doesn't quietly swap in another.
    expect(await lib.available(null)).toEqual([])
  })

  it('follows a linked skill folder in ~/.claude/skills, as people link skills from a repository', async () => {
    const { lib, personal } = library()
    const elsewhere = path.join(root, 'repo', 'minha-skill')
    await writeSkill(elsewhere, skillMd('minha-skill', 'Vinda de outro lugar.'))
    await mkdir(personal, { recursive: true })
    try {
      await symlink(elsewhere, path.join(personal, 'minha-skill'), 'junction')
    } catch {
      return // Creating links needs extra rights on some Windows machines.
    }
    expect((await lib.available(null)).map((skill) => skill.name)).toEqual(['minha-skill'])
  })
})

describe('instalar', () => {
  it('finds every skill in a repository-like folder and installs only the chosen ones', async () => {
    const { lib, installed } = library()
    const source = path.join(root, 'fonte')
    await writeSkill(path.join(source, 'skills', 'pdf'), skillMd('pdf', 'PDF.'), { 'scripts/fill.py': 'print(1)', 'node_modules/x/index.js': 'x' })
    await writeSkill(path.join(source, 'skills', 'xlsx'), skillMd('xlsx', 'Planilhas.'))
    await writeSkill(path.join(source, '.claude', 'skills', 'interna'), skillMd('interna', 'Do repositório.'))
    await writeSkill(path.join(source, 'skills', 'xlsx', 'nested'), skillMd('nested', 'Dentro de outra skill: não conta.'))
    await mkdir(path.join(source, '.git'), { recursive: true })
    await writeSkill(path.join(source, '.git', 'skill-falsa'), skillMd('falsa', 'Dentro do .git.'))

    expect((await findSkillFolders(source)).map((dir) => path.relative(source, dir).split(path.sep).join('/'))).toEqual(['.claude/skills/interna', 'skills/pdf', 'skills/xlsx'])

    const inspection = await lib.inspect({ kind: 'folder', path: source })
    expect(inspection.source).toBe(source)
    expect(inspection.skills.map((skill) => [skill.name, skill.path, skill.scripts, skill.replaces])).toEqual([
      ['interna', '.claude/skills/interna', false, false],
      ['pdf', 'skills/pdf', true, false],
      ['xlsx', 'skills/xlsx', false, false]
    ])
    expect(inspection.skills[1].preview).toContain('description: PDF.')

    expect(await lib.install(inspection.id, ['pdf', 'xlsx'])).toEqual(['pdf', 'xlsx'])
    expect((await readdir(installed)).sort()).toEqual(['pdf', 'xlsx'])
    expect(await readFile(path.join(installed, 'pdf', 'scripts', 'fill.py'), 'utf8')).toBe('print(1)')
    // Dependency folders are not copied.
    expect((await readdir(path.join(installed, 'pdf'))).sort()).toEqual(['SKILL.md', 'scripts'])
    // The inspection ends with the installation.
    await expect(lib.install(inspection.id, ['interna'])).rejects.toThrow(/expirou/)
  })

  it('replaces a skill installed with the same name and says so first', async () => {
    const { lib, installed } = library()
    await writeSkill(path.join(installed, 'pdf'), skillMd('pdf', 'Versão antiga.'), { 'velho.txt': 'x' })
    const source = path.join(root, 'nova')
    await writeSkill(source, skillMd('pdf', 'Versão nova.'))
    const inspection = await lib.inspect({ kind: 'folder', path: source })
    expect(inspection.skills[0].replaces).toBe(true)
    await lib.install(inspection.id, ['pdf'])
    expect(await readdir(path.join(installed, 'pdf'))).toEqual(['SKILL.md'])
    expect((await lib.find(null, 'pdf'))?.description).toBe('Versão nova.')
  })

  it('refuses a source without skills and skills that cannot be used', async () => {
    const { lib } = library()
    await mkdir(path.join(root, 'vazia'))
    await expect(lib.inspect({ kind: 'folder', path: path.join(root, 'vazia') })).rejects.toThrow(/Nenhum SKILL.md/)
    const source = path.join(root, 'ruins')
    await writeSkill(path.join(source, 'a'), skillMd('mesmo', 'A.'))
    await writeSkill(path.join(source, 'b'), skillMd('mesmo', 'B.'))
    await writeSkill(path.join(source, 'c'), '---\nname: sem-descricao\n---\n')
    const inspection = await lib.inspect({ kind: 'folder', path: source })
    expect(inspection.skills.map((skill) => skill.problem ?? null)).toEqual([null, expect.stringMatching(/já tem este nome/), expect.stringMatching(/Falta a descrição/)])
    expect(await lib.install(inspection.id, ['mesmo', 'sem-descricao'])).toEqual(['mesmo'])
  })

  it('removes only skills installed in Claudio', async () => {
    const { lib, installed, personal } = library()
    await writeSkill(path.join(installed, 'pdf'), skillMd('pdf', 'PDF.'))
    await writeSkill(path.join(personal, 'docx'), skillMd('docx', 'Word.'))
    await lib.remove('pdf')
    expect(await readdir(installed)).toEqual([])
    await expect(lib.remove('docx')).rejects.toThrow(/não está instalada no Claudio/)
    await expect(lib.remove('../home')).rejects.toThrow(/inválido/)
  })

  it('installs from a .zip or .skill file, like the ones claude.ai downloads', async () => {
    const { lib, installed } = library()
    const file = path.join(root, 'relatorio.skill')
    await writeFile(
      file,
      makeZip([
        { name: 'relatorio/', method: 0 },
        { name: 'relatorio/SKILL.md', data: skillMd('relatorio', 'Relatórios mensais.') },
        { name: 'relatorio/templates/base.md', data: '# Modelo', method: 0 },
        { name: '__MACOSX/relatorio/._SKILL.md', data: 'lixo' },
        { name: 'relatorio/.DS_Store', data: 'lixo' }
      ])
    )
    const inspection = await lib.inspect({ kind: 'zip', path: file })
    expect(inspection.source).toBe('relatorio.skill')
    expect(inspection.skills.map((skill) => [skill.name, skill.files])).toEqual([['relatorio', 1]])
    await lib.install(inspection.id, ['relatorio'])
    expect(await readFile(path.join(installed, 'relatorio', 'templates', 'base.md'), 'utf8')).toBe('# Modelo')
  })

  it('installs from a Git repository, with only the last commit', async () => {
    const { lib, installed } = library()
    const repo = path.join(root, 'skills-repo')
    await writeSkill(path.join(repo, 'skills', 'changelog'), skillMd('changelog', 'Escreve o changelog.'))
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' })
    git('init', '-q')
    git('add', '.')
    git('-c', 'user.name=Teste', '-c', 'user.email=teste@example.com', 'commit', '-q', '-m', 'skills')
    const inspection = await lib.inspect({ kind: 'git', url: pathToFileURL(repo).href })
    expect(inspection.skills.map((skill) => skill.name)).toEqual(['changelog'])
    await lib.install(inspection.id, ['changelog'])
    expect(await readdir(path.join(installed, 'changelog'))).toEqual(['SKILL.md'])
    await expect(lib.inspect({ kind: 'git', url: 'ext::sh -c touch% /tmp/x' })).rejects.toThrow(/HTTPS ou SSH/)
  })

  it('discarding an inspection removes what it downloaded', async () => {
    const { lib } = library()
    const file = path.join(root, 's.zip')
    await writeFile(file, makeZip([{ name: 's/SKILL.md', data: skillMd('s', 'S.') }]))
    const before = (await readdir(tmpdir())).filter((name) => name.startsWith('claudio-skill-')).length
    const inspection = await lib.inspect({ kind: 'zip', path: file })
    expect((await readdir(tmpdir())).filter((name) => name.startsWith('claudio-skill-')).length).toBe(before + 1)
    await lib.discard(inspection.id)
    expect((await readdir(tmpdir())).filter((name) => name.startsWith('claudio-skill-')).length).toBe(before)
  })
})

describe('zip', () => {
  it('never writes outside the folder', async () => {
    const dest = path.join(root, 'dest')
    await expect(extractZip(makeZip([{ name: '../fora.txt', data: 'x' }]), dest)).rejects.toThrow(/fora da pasta/)
    await expect(extractZip(makeZip([{ name: 'a/../../fora.txt', data: 'x' }]), dest)).rejects.toThrow(/fora da pasta/)
    await expect(extractZip(makeZip([{ name: '/etc/fora.txt', data: 'x' }]), dest)).rejects.toThrow(/fora da pasta/)
    await expect(extractZip(makeZip([{ name: 'C:\\fora.txt', data: 'x' }]), dest)).rejects.toThrow(/fora da pasta/)
    await expect(readdir(root)).resolves.toEqual([])
  })

  it('skips links and refuses encrypted entries and files that are not zips', async () => {
    const dest = path.join(root, 'dest')
    await extractZip(makeZip([{ name: 'link', data: '/etc/passwd', mode: 0o120777, method: 0 }, { name: 'ok.txt', data: 'ok' }]), dest)
    expect(await readdir(dest)).toEqual(['ok.txt'])
    await expect(extractZip(makeZip([{ name: 'segredo.txt', data: 'x', encrypted: true }]), path.join(root, 'b'))).rejects.toThrow(/senha/)
    await expect(extractZip(Buffer.from('não é zip'), path.join(root, 'c'))).rejects.toThrow(/não é um .zip/)
  })
})

describe('para os modelos', () => {
  it('lists names and descriptions in a stable order, within a size limit', () => {
    expect(skillsSection([])).toBeNull()
    const section = skillsSection([
      { name: 'xlsx', description: 'Planilhas.' },
      { name: 'docx', description: 'D'.repeat(1500) }
    ])!
    expect(section.startsWith('<skills>')).toBe(true)
    expect(section).toContain('call use_skill with its name')
    expect(section.indexOf('- docx:')).toBeLessThan(section.indexOf('- xlsx:'))
    expect(section).toContain(`- docx: ${'D'.repeat(1024)}…\n`)
    const many = Array.from({ length: 40 }, (_, i) => ({ name: `skill-${String(i).padStart(2, '0')}`, description: 'x'.repeat(900) }))
    const clipped = skillsSection(many)!
    expect(clipped.length).toBeLessThan(MAX_SKILL_LISTING_CHARS + 1500)
    expect(clipped).toMatch(/\[\d+ more skills are installed but not listed/)
  })

  it('goes into the system prompt only when there are skills', async () => {
    expect((await buildSystemPrompt(root, '', [{ name: 'pdf', description: 'PDF.' }])).system).toContain('- pdf: PDF.')
    expect((await buildSystemPrompt(root, '')).system).not.toContain('<skills>')
  })

  it('use_skill gives the instructions, the folder and its files, and reads files only inside it', async () => {
    const { lib, installed, workspace } = library()
    await writeSkill(path.join(installed, 'pdf'), skillMd('pdf', 'PDF.', 'Leia references/forms.md.'), { 'references/forms.md': 'Campos do formulário.', 'scripts/fill.py': 'print(1)', 'bin.dat': '\0\0\0' })
    await writeFile(path.join(root, 'fora.txt'), 'segredo')
    const [tool] = skillTools(workspace, lib)
    expect(tool.name).toBe(SKILL_TOOL)
    const signal = new AbortController().signal

    const main = await tool.run({ name: 'pdf' }, signal)
    expect(main.isError).toBeUndefined()
    expect(main.content).toContain(`Skill folder: ${path.join(installed, 'pdf')}`)
    expect(main.content).toContain('references/forms.md\nscripts/fill.py')
    expect(main.content).toContain('Leia references/forms.md.')

    expect((await tool.run({ name: 'pdf', file: 'references/forms.md' }, signal)).content).toBe('Campos do formulário.')
    await expect(tool.run({ name: 'pdf', file: '../../fora.txt' }, signal)).rejects.toThrow(/Fora da pasta/)
    expect((await tool.run({ name: 'pdf', file: 'bin.dat' }, signal)).isError).toBe(true)
    expect((await tool.run({ name: 'pdf', file: 'nao-existe.md' }, signal)).content).toMatch(/não tem o arquivo/)

    const unknown = await tool.run({ name: 'docx' }, signal)
    expect(unknown).toMatchObject({ isError: true })
    expect(unknown.content).toContain('Disponíveis: pdf.')

    expect(tool.risk({ name: 'pdf' })).toBe('read')
    expect(tool.risk({ name: 'pdf', file: '.env' })).toBe('sensitive')
  })
})

describe('no Runner', () => {
  let llm: MockLlm
  beforeAll(async () => {
    llm = await startMockLlm()
  })
  afterAll(() => llm.close())

  it('lists the skills in a new conversation and lets use_skill run in Plan mode, which only reads', async () => {
    const { lib, installed, workspace } = library()
    await mkdir(workspace, { recursive: true })
    await writeSkill(path.join(installed, 'pdf'), skillMd('pdf', 'Formulários PDF.', 'Passo único: conferir os campos.'))
    const events: string[] = []
    const runner = new Runner({
      resolveModel: async (ref) => ({
        adapter: createAdapter({ id: 'anthropic', official: false, apiKey: 'k', protocol: 'anthropic', baseUrl: `${llm.url}/anthropic`, name: 'Anthropic' }),
        info: { ...ref, label: ref.id, providerName: 'Anthropic' }
      }),
      toolsFor: (folder) => skillTools(folder, lib),
      memory: () => '',
      skills: (folder) => lib.available(folder),
      emit: (event) => {
        if (event.type === 'error') events.push(event.text)
      },
      save: async () => undefined,
      requestApproval: async () => 'deny'
    })
    const now = Date.now()
    const thread: Thread = { id: '00000000-0000-4000-8000-0000000000aa', title: 'x', createdAt: now, updatedAt: now, workspace, model: null, system: null, contextFiles: [], allowedTools: [], messages: [] }
    await runner.send(thread, { threadId: thread.id, text: 'ferramenta: use_skill {"name":"pdf"}', model: { provider: 'anthropic', id: 'claude-mock' }, permissionMode: 'plan' })
    expect(events).toEqual([])
    expect(thread.system).toContain('<skills>')
    expect(thread.system).toContain('- pdf: Formulários PDF.')
    const result = thread.messages.flatMap((message) => message.parts).find((part) => part.type === 'tool_result')
    expect(result).toMatchObject({ name: 'use_skill' })
    expect(result).not.toMatchObject({ isError: true })
    expect(result).not.toMatchObject({ denied: true })
    expect(JSON.stringify(result)).toContain('Passo único: conferir os campos.')
  })
})
