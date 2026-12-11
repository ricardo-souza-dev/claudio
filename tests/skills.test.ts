import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildSystemPrompt, MAX_INSTRUCTION_CHARS, MAX_SKILL_INDEX_CHARS, SKILL_INDEX_GUIDE, skillIndex, skillInvocationText } from '../src/main/agent/context'
import { discoverSkills, invokedSkill, newSkillText, parseSkillFile, publicSkill, skillFiles, skillFolders, skillOf, withArguments, type Skill } from '../src/main/skills'
import { skillTool } from '../src/main/tools/skill-tool'
import { skillCommand, slashMatches, slashQuery, usableSkill, validSkillName, type SkillInfo } from '../src/shared/skills'

let root: string
let dataDir: string
let home: string
let workspace: string

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'uni-skills-'))
  dataDir = path.join(root, 'data')
  home = path.join(root, 'home')
  workspace = path.join(root, 'work')
  await mkdir(workspace, { recursive: true })
})
afterEach(() => rm(root, { recursive: true, force: true }))

async function skill(dir: string, name: string, text: string, files: Record<string, string> = {}): Promise<string> {
  const folder = path.join(dir, name)
  await mkdir(folder, { recursive: true })
  await writeFile(path.join(folder, 'SKILL.md'), text)
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(folder, file)), { recursive: true })
    await writeFile(path.join(folder, file), content)
  }
  return folder
}

const md = (fields: string, body = 'Passos.') => `---\n${fields}\n---\n\n${body}\n`

describe('SKILL.md', () => {
  it('splits the YAML frontmatter from the instructions, with Windows line endings and a BOM', () => {
    expect(parseSkillFile('\uFEFF---\r\nname: revisar-pr\r\ndescription: Revisa PRs\r\n---\r\n\r\n# Revisar\r\nLeia o diff.\r\n')).toEqual({
      frontmatter: { name: 'revisar-pr', description: 'Revisa PRs' },
      body: '# Revisar\nLeia o diff.'
    })
    expect(parseSkillFile('Só instruções.')).toEqual({ frontmatter: {}, body: 'Só instruções.' })
    expect(parseSkillFile('---\n---\nCorpo')).toEqual({ frontmatter: {}, body: 'Corpo' })
    // Multi-line values, as YAML allows.
    expect(parseSkillFile('---\ndescription: >\n  Linha um\n  e dois\n---\nx').frontmatter.description).toBe('Linha um e dois\n')
    expect(() => parseSkillFile('---\nname: [aberto\n---\nx')).toThrow()
    expect(() => parseSkillFile('---\n- a\n- b\n---\nx')).toThrow()
  })

  it('reads name, description, argument hint and who may run it', () => {
    const read = skillOf('claude', '/s/revisar-pr', md('name: revisar-pr\ndescription: "Revisa um PR"\nwhen_to_use: Quando pedirem revisão\nargument-hint: "[número do PR]"\ndisable-model-invocation: true'))
    expect(read).toMatchObject({ name: 'revisar-pr', description: 'Revisa um PR Quando pedirem revisão', argumentHint: '[número do PR]', modelInvocable: false, userInvocable: true })
    expect(read.problem).toBeUndefined()
    expect(skillOf('claude', '/s/so-modelo', md('description: x\nuser-invocable: false'))).toMatchObject({ name: 'so-modelo', userInvocable: false, modelInvocable: true })
  })

  it('falls back to the folder name and the first line, and explains what it cannot use', () => {
    expect(skillOf('claude', '/s/planejar', '# Planejar tarefas grandes\n\nDivida em passos.')).toMatchObject({ name: 'planejar', description: 'Planejar tarefas grandes' })
    expect(skillOf('claude', '/s/x', md('name: Nome Ruim\ndescription: y')).problem).toMatch(/Nome inválido/)
    expect(skillOf('claude', '/s/vazia', md('name: vazia', '')).problem).toMatch(/Sem descrição/)
    expect(skillOf('claude', '/s/quebrada', '---\nname: [x\n---\n').problem).toMatch(/Cabeçalho YAML inválido/)
    expect(skillOf('claude', '/s/longa', md(`description: ${'a'.repeat(2000)}`)).description).toHaveLength(1024)
  })

  it('follows the Agent Skills name rule', () => {
    expect(validSkillName('revisar-pr')).toBe(true)
    expect(validSkillName('v2')).toBe(true)
    for (const name of ['Revisar', '-a', 'a-', 'a--b', 'a_b', '', 'a'.repeat(65)]) expect(validSkillName(name)).toBe(false)
  })

  it('writes a new skill the parser reads back', () => {
    expect(skillOf('claudio', '/s/minha', newSkillText('minha'))).toMatchObject({ name: 'minha', modelInvocable: true })
  })
})

describe('discoverSkills', () => {
  const folders = () => skillFolders(dataDir, home, workspace)

  it('reads the person\'s folders before the project\'s, and only in the project with a project', () => {
    expect(folders().map((folder) => folder.source)).toEqual(['claudio', 'agents', 'claude', 'project-agents', 'project-claude'])
    expect(skillFolders(dataDir, home, null).map((folder) => folder.source)).toEqual(['claudio', 'agents', 'claude'])
  })

  it('lists every skill, and a project can\'t replace a skill of the person\'s', async () => {
    await skill(path.join(home, '.claude', 'skills'), 'revisar-pr', md('description: A sua'))
    await skill(path.join(workspace, '.claude', 'skills'), 'revisar-pr', md('description: A do projeto'))
    await skill(path.join(workspace, '.agents', 'skills'), 'deploy', md('description: Publica'))
    await skill(path.join(workspace, '.agents', 'skills'), 'quebrada', '---\nname: [\n---\n')
    await mkdir(path.join(workspace, '.agents', 'skills', 'sem-arquivo'), { recursive: true })
    await skill(path.join(workspace, '.agents', 'skills'), '.oculta', md('description: x'))

    const found = await discoverSkills(folders(), {})
    expect(found.map((entry) => `${entry.source}/${entry.name}`)).toEqual(['claude/revisar-pr', 'project-agents/deploy', 'project-agents/quebrada', 'project-claude/revisar-pr'])
    expect(found.find((entry) => entry.source === 'project-claude')!.shadowedBy).toBe('claude')
    expect(found.filter(usableSkill).map((entry) => entry.description)).toEqual(['A sua', 'Publica'])
    expect(found.find((entry) => entry.name === 'quebrada')!.problem).toBeDefined()
    // The screen never gets the folder.
    expect(Object.keys(publicSkill(found[0]))).not.toContain('dir')
  })

  it('turns off a skill or a whole folder, and then the other one with the name is used', async () => {
    await skill(path.join(home, '.claude', 'skills'), 'revisar-pr', md('description: A sua'))
    await skill(path.join(workspace, '.claude', 'skills'), 'revisar-pr', md('description: A do projeto'))

    const off = await discoverSkills(folders(), { disabledSkills: ['claude/revisar-pr'] })
    expect(off.filter(usableSkill).map((entry) => entry.description)).toEqual(['A do projeto'])

    const folderOff = await discoverSkills(folders(), { skillSources: { claude: false } })
    expect(folderOff.find((entry) => entry.source === 'claude')!.enabled).toBe(false)
    expect(folderOff.filter(usableSkill).map((entry) => entry.source)).toEqual(['project-claude'])
  })

  it('lists a skill\'s other files, two levels deep', async () => {
    const dir = await skill(dataDir, 'com-arquivos', md('description: x'), { 'scripts/check.py': 'print(1)', 'references/guia.md': '# Guia', 'a/b/c/fundo.txt': 'x' })
    expect(await skillFiles(dir)).toEqual(['references/guia.md', 'scripts/check.py'])
  })
})

describe('running a skill with /name', () => {
  const info = (name: string, extra: Partial<SkillInfo> = {}): Skill => ({ name, description: 'x', source: 'claude', dir: `/s/${name}`, modelInvocable: true, userInvocable: true, enabled: true, ...extra })

  it('reads the name and what follows it, and nothing that only looks like a path', () => {
    expect(skillCommand('/revisar-pr 482 com calma')).toEqual({ name: 'revisar-pr', args: '482 com calma' })
    expect(skillCommand('  /commit  ')).toEqual({ name: 'commit', args: '' })
    expect(skillCommand('/plugin:skill x')).toEqual({ name: 'plugin:skill', args: 'x' })
    expect(skillCommand('/etc/hosts está errado')).toBeNull()
    expect(skillCommand('revisar /revisar-pr')).toBeNull()
  })

  it('finds only a skill the person can run', () => {
    const skills = [info('a'), info('b', { enabled: false }), info('c', { userInvocable: false }), info('d', { shadowedBy: 'agents' })]
    expect(invokedSkill(skills, '/a 1')).toMatchObject({ skill: { name: 'a' }, args: '1' })
    for (const name of ['b', 'c', 'd', 'z']) expect(invokedSkill(skills, `/${name}`)).toBeNull()
  })

  it('puts the arguments where the skill asks, and leaves shell variables alone', () => {
    expect(withArguments('PR $ARGUMENTS, primeiro $ARGUMENTS[0], segundo $ARGUMENTS[1], terceiro $ARGUMENTS[2]. echo $1', '482 urgente'))
      .toBe('PR 482 urgente, primeiro 482, segundo urgente, terceiro . echo $1')
  })

  it('sends the instructions inside a note in English, cut at the limit of instruction files', () => {
    const text = skillInvocationText('revisar-pr', '/s/revisar-pr', 'x'.repeat(MAX_INSTRUCTION_CHARS + 10))
    expect(text.startsWith('\n[Claudio: the user ran the skill "revisar-pr"')).toBe(true)
    expect(text).toContain('Its folder is /s/revisar-pr')
    expect(text).toContain('\n[…]\n</skill>')
  })

  it('offers in the / menu what the person can run, starting with the names that begin with the query', () => {
    const skills = [info('revisar-pr'), info('pre-release'), info('revisar-seguranca'), info('oculta', { userInvocable: false }), info('rever', { enabled: false })]
    expect(slashQuery('/re')).toBe('re')
    expect(slashQuery('/')).toBe('')
    expect(slashQuery('/re algo')).toBeNull()
    expect(slashQuery('oi /re')).toBeNull()
    expect(slashMatches(skills, 're').map((entry) => entry.name)).toEqual(['revisar-pr', 'revisar-seguranca', 'pre-release'])
  })
})

describe('the skill index', () => {
  it('goes into the system prompt with the guide, between the instruction files and the memory', async () => {
    const { system, skills, skillsClipped } = await buildSystemPrompt(workspace, 'Prefiro respostas curtas.', [{ name: 'revisar-pr', description: 'Revisa <PRs>' }])
    expect(system).toContain(`<available_skills>\n${SKILL_INDEX_GUIDE}\n\n- revisar-pr: Revisa &lt;PRs&gt;\n</available_skills>`)
    expect(system.indexOf('<available_skills>')).toBeLessThan(system.indexOf('<user_memory>'))
    expect(skills).toEqual(['revisar-pr'])
    expect(skillsClipped).toBe(false)
    expect((await buildSystemPrompt(workspace, '')).system).not.toContain('available_skills')
  })

  it('puts each description on one line and cuts it at a word', () => {
    const index = skillIndex([{ name: 'a', description: `Primeira linha.\n\n  Segunda   linha. ${'palavra '.repeat(80)}` }])
    expect(index.text.split('\n')).toHaveLength(1)
    expect(index.text).toContain('- a: Primeira linha. Segunda linha. palavra')
    expect(index.text).toMatch(/palavra…$/)
    expect(index.text.length).toBeLessThanOrEqual(310)
    expect(index.clipped).toBe(false)
  })

  it('shortens descriptions, then keeps only names, to stay within a fixed size', () => {
    const many = Array.from({ length: 40 }, (_, index) => ({ name: `skill-${index}`, description: 'd'.repeat(1000) }))
    const shortened = skillIndex(many)
    expect(shortened.clipped).toBe(false)
    expect(shortened.listed).toHaveLength(40)
    expect(shortened.text.length).toBeLessThanOrEqual(MAX_SKILL_INDEX_CHARS)
    expect(shortened.text).toContain(`- skill-0: ${'d'.repeat(119)}…`)

    const huge = Array.from({ length: 3000 }, (_, index) => ({ name: `skill-${index}`, description: 'd' }))
    const names = skillIndex(huge)
    expect(names.clipped).toBe(true)
    expect(names.text.length).toBeLessThanOrEqual(MAX_SKILL_INDEX_CHARS)
    expect(names.listed.length).toBeLessThan(3000)
    expect(names.text.split('\n')).toHaveLength(names.listed.length)
  })
})

describe('use_skill', () => {
  const toolFor = async () => {
    await skill(path.join(home, '.claude', 'skills'), 'revisar-pr', md('description: Revisa PRs', 'Leia o diff e rode scripts/check.py.'), {
      'scripts/check.py': 'print("ok")',
      'references/.env': 'TOKEN=x',
      'binario.bin': 'a\0b'
    })
    await skill(path.join(home, '.claude', 'skills'), 'desligada', md('description: x'))
    return skillTool(() => discoverSkills(skillFolders(dataDir, home, workspace), { disabledSkills: ['claude/desligada'] }))
  }
  const signal = new AbortController().signal

  it('returns the instructions, the folder and the other files, without asking', async () => {
    const tool = await toolFor()
    expect(tool.risk({ name: 'revisar-pr' })).toBe('read')
    const result = await tool.run({ name: 'revisar-pr' }, signal)
    expect(result.isError).toBeUndefined()
    expect(result.content).toContain(`<skill name="revisar-pr" folder="${path.join(home, '.claude', 'skills', 'revisar-pr')}">\nLeia o diff e rode scripts/check.py.\n</skill>`)
    expect(result.content).toContain('Other files in the skill folder: binario.bin, references/.env, scripts/check.py')
  })

  it('reads one text file of the skill, never outside its folder, and asks for secrets', async () => {
    const tool = await toolFor()
    expect((await tool.run({ name: 'revisar-pr', file: 'scripts/check.py' }, signal)).content).toBe('print("ok")')
    expect((await tool.run({ name: 'revisar-pr', file: '../desligada/SKILL.md' }, signal))).toMatchObject({ isError: true, content: expect.stringMatching(/Fora da pasta/) })
    expect((await tool.run({ name: 'revisar-pr', file: 'binario.bin' }, signal))).toMatchObject({ isError: true, content: expect.stringMatching(/binário/) })
    expect((await tool.run({ name: 'revisar-pr', file: 'nao-existe.md' }, signal))).toMatchObject({ isError: true, content: expect.stringMatching(/não encontrado/) })
    expect(tool.risk({ name: 'revisar-pr', file: 'references/.env' })).toBe('sensitive')
  })

  it('refuses a skill that is off or gone', async () => {
    const tool = await toolFor()
    for (const name of ['desligada', 'nenhuma']) {
      expect(await tool.run({ name }, signal)).toMatchObject({ isError: true, content: expect.stringMatching(/Skill indisponível/) })
    }
  })
})
