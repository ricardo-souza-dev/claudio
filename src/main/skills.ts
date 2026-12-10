import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { parse } from 'yaml'
import { SKILL_SOURCES, skillCommand, skillKey, usableSkill, validSkillName, type SkillInfo, type SkillSourceId } from '../shared/skills'
import type { Preferences } from '../shared/types'

/** Larger than any real SKILL.md; the instructions themselves are cut at MAX_INSTRUCTION_CHARS. */
const MAX_SKILL_FILE_BYTES = 256 * 1024
const MAX_SKILLS_PER_FOLDER = 200
/** The Agent Skills limit for `description`. */
export const MAX_SKILL_DESCRIPTION = 1024
const MAX_LISTED_FILES = 100

/** A skill with what only the main process knows: the folder it lives in. */
export interface Skill extends SkillInfo {
  dir: string
}

export interface SkillFolder {
  source: SkillSourceId
  dir: string
}

/** The folders skills are read from, in order of precedence. The project's only with a project. */
export function skillFolders(dataDir: string, home: string, workspace: string | null): SkillFolder[] {
  const dirs: Record<SkillSourceId, string | null> = {
    claudio: path.join(dataDir, 'skills'),
    agents: path.join(home, '.agents', 'skills'),
    claude: path.join(home, '.claude', 'skills'),
    'project-agents': workspace ? path.join(workspace, '.agents', 'skills') : null,
    'project-claude': workspace ? path.join(workspace, '.claude', 'skills') : null
  }
  return SKILL_SOURCES.flatMap((source) => {
    const dir = dirs[source]
    return dir ? [{ source, dir }] : []
  })
}

export interface SkillFile {
  frontmatter: Record<string, unknown>
  body: string
}

/** SKILL.md split into its YAML frontmatter and the instructions. Throws when the frontmatter can't be read. */
export function parseSkillFile(raw: string): SkillFile {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const match = /^---\n(?:([\s\S]*?)\n)?---[ \t]*(?:\n|$)/.exec(text)
  if (!match) return { frontmatter: {}, body: text.trim() }
  const data: unknown = parse(match[1] ?? '')
  if (data !== null && data !== undefined && (typeof data !== 'object' || Array.isArray(data))) throw new Error('o cabeçalho não é uma lista de campos')
  return { frontmatter: (data ?? {}) as Record<string, unknown>, body: text.slice(match[0].length).trim() }
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** Without a description, the first line of the instructions stands in, as in Claude Code. */
function firstLine(body: string): string {
  for (const line of body.split('\n')) {
    const text = line.replace(/^#+\s*/, '').trim()
    if (text) return text
  }
  return ''
}

/** What one SKILL.md says about itself. A skill with `problem` is listed but never used. */
export function skillOf(source: SkillSourceId, dir: string, raw: string): Skill {
  const folder = path.basename(dir)
  const base: Skill = { name: folder, description: '', source, dir, modelInvocable: true, userInvocable: true, enabled: true }
  let file: SkillFile
  try {
    file = parseSkillFile(raw)
  } catch (error) {
    return { ...base, problem: `Cabeçalho YAML inválido: ${String((error as Error).message).split('\n')[0]}` }
  }
  const fields = file.frontmatter
  const name = typeof fields.name === 'string' && fields.name.trim() ? fields.name.trim() : folder
  if (!validSkillName(name)) {
    return { ...base, name, problem: 'Nome inválido: use letras minúsculas, números e hífens, com até 64 caracteres.' }
  }
  const stated = [fields.description, fields.when_to_use].filter((value): value is string => typeof value === 'string').join(' ')
  const description = oneLine(stated) || firstLine(file.body)
  if (!description) return { ...base, name, problem: 'Sem descrição: escreva no cabeçalho o que a skill faz e quando usar.' }
  const hint = fields['argument-hint']
  return {
    ...base,
    name,
    description: description.length > MAX_SKILL_DESCRIPTION ? `${description.slice(0, MAX_SKILL_DESCRIPTION - 1)}…` : description,
    ...(typeof hint === 'string' && hint.trim() ? { argumentHint: oneLine(hint) } : {}),
    modelInvocable: fields['disable-model-invocation'] !== true,
    userInvocable: fields['user-invocable'] !== false
  }
}

/**
 * Every skill in the folders, turned-off ones included, so the screen can show them. With the same
 * name, the one from the earlier folder wins, so a cloned repository can't replace a skill of the
 * person's. Only a usable skill replaces another.
 */
export async function discoverSkills(folders: SkillFolder[], prefs: Pick<Preferences, 'skillSources' | 'disabledSkills'>): Promise<Skill[]> {
  const disabled = new Set(prefs.disabledSkills ?? [])
  const found: Skill[] = []
  for (const folder of folders) {
    const sourceOn = prefs.skillSources?.[folder.source] !== false
    const entries = await readdir(folder.dir, { withFileTypes: true }).catch(() => [])
    const names = entries
      .filter((entry) => (entry.isDirectory() || entry.isSymbolicLink()) && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort()
      .slice(0, MAX_SKILLS_PER_FOLDER)
    for (const name of names) {
      const dir = path.join(folder.dir, name)
      const file = path.join(dir, 'SKILL.md')
      const info = await stat(file).catch(() => null)
      if (!info?.isFile()) continue
      const skill = info.size > MAX_SKILL_FILE_BYTES
        ? { name, description: '', source: folder.source, dir, modelInvocable: true, userInvocable: true, enabled: true, problem: 'O SKILL.md passa de 256 KB.' }
        : skillOf(folder.source, dir, await readFile(file, 'utf8').catch(() => ''))
      skill.enabled = sourceOn && !disabled.has(skillKey(skill))
      found.push(skill)
    }
  }
  const winners = new Map<string, SkillSourceId>()
  for (const skill of found) {
    if (skill.problem) continue
    const winner = winners.get(skill.name)
    if (winner) skill.shadowedBy = winner
    else if (skill.enabled) winners.set(skill.name, skill.source)
  }
  return found
}

/** What "Nova skill" writes: the frontmatter filled in, for the person to finish in their editor. */
export function newSkillText(name: string): string {
  return `---\nname: ${name}\ndescription: O que esta skill faz e quando usar, com as palavras que você usaria ao pedir.\n---\n\n# ${name}\n\nEscreva aqui os passos que o modelo deve seguir.\n`
}

/** The skill as the screen gets it: without its folder. */
export function publicSkill({ dir: _dir, ...info }: Skill): SkillInfo {
  return info
}

/** The instructions of a skill, without the frontmatter, as they are on disk now. */
export async function skillInstructions(skill: Skill): Promise<string> {
  return parseSkillFile(await readFile(path.join(skill.dir, 'SKILL.md'), 'utf8')).body
}

/** The files of a skill's folder, two levels deep, so the model knows what it can read or run. */
export async function skillFiles(dir: string): Promise<string[]> {
  const files: string[] = []
  const visit = async (relative: string, depth: number): Promise<void> => {
    const entries = await readdir(path.join(dir, relative), { withFileTypes: true }).catch(() => [])
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (files.length >= MAX_LISTED_FILES) return
      const child = relative ? `${relative}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (depth < 2) await visit(child, depth + 1)
      } else if (child !== 'SKILL.md') {
        files.push(child)
      }
    }
  }
  await visit('', 1)
  return files
}

/** `$ARGUMENTS` and `$ARGUMENTS[N]` replaced, as in Claude Code. `$N` alone is left, because shell snippets use it. */
export function withArguments(body: string, args: string): string {
  const list = args ? args.split(/\s+/) : []
  return body.replace(/\$ARGUMENTS\[(\d+)\]/g, (_, index: string) => list[Number(index)] ?? '').replace(/\$ARGUMENTS\b/g, args)
}

/** The skill a message runs with /name, among the usable ones the person can run. Null otherwise. */
export function invokedSkill(skills: Skill[], text: string): { skill: Skill; args: string } | null {
  const command = skillCommand(text)
  if (!command) return null
  const skill = skills.find((entry) => entry.name === command.name && usableSkill(entry) && entry.userInvocable)
  return skill ? { skill, args: command.args } : null
}
