import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { usableSkill } from '../../shared/skills'
import { clipSkillText } from '../agent/context'
import { skillFiles, skillInstructions, type Skill } from '../skills'
import { isSensitivePath, resolveInside } from './builtin'
import { SKILL_TOOL, type Tool, type ToolResult } from './types'

/** The limit of text attachments. */
const MAX_SKILL_FILE_BYTES = 1024 * 1024
const MAX_RESULT_CHARS = 30_000

const text = (input: Record<string, unknown>, key: string): string => (typeof input[key] === 'string' ? (input[key] as string).trim() : '')

/**
 * Loads a skill's instructions or one of its files. Always on the list, with or without skills, so
 * the definitions sent never change. `find` reads the folders when called, so a skill removed or
 * turned off after the conversation began is unavailable.
 */
export function skillTool(find: () => Promise<Skill[]>): Tool {
  return {
    name: SKILL_TOOL,
    description:
      'Load a skill from <available_skills>: returns its instructions, its folder and the other files in it. Call it with the skill name before a task the skill covers, then follow what it says. With file, returns one text file of the skill instead, by its path inside the skill folder, as the instructions name it. Run a skill\'s scripts with run_command, from the folder this returns.',
    schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The skill name, as listed.' },
        file: { type: 'string', description: 'A file of the skill to read, relative to its folder, such as references/guide.md.' }
      },
      required: ['name']
    },
    risk: (input) => (isSensitivePath(text(input, 'file')) ? 'sensitive' : 'read'),
    preview: (input) => ({ kind: 'path', path: `${text(input, 'name')}/${text(input, 'file') || 'SKILL.md'}` }),
    async run(input): Promise<ToolResult> {
      const name = text(input, 'name')
      const skill = (await find()).find((entry) => entry.name === name && usableSkill(entry))
      if (!skill) return { content: `Skill indisponível: ${name}. Ela pode ter sido removida ou desligada.`, isError: true }
      const file = text(input, 'file')
      try {
        return file ? await readSkillFile(skill, file) : await loadSkill(skill)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        return { content: code === 'ENOENT' ? `Arquivo não encontrado na skill ${name}: ${file || 'SKILL.md'}` : (error as Error).message, isError: true }
      }
    }
  }
}

async function loadSkill(skill: Skill): Promise<ToolResult> {
  const [body, files] = await Promise.all([skillInstructions(skill), skillFiles(skill.dir)])
  const list = files.length > 0 ? `Other files in the skill folder: ${files.join(', ')}` : 'The skill folder has no other files.'
  return { content: `<skill name="${skill.name}" folder="${skill.dir}">\n${clipSkillText(body)}\n</skill>\n${list}` }
}

async function readSkillFile(skill: Skill, file: string): Promise<ToolResult> {
  const target = await resolveInside(skill.dir, file)
  const info = await stat(target)
  if (!info.isFile()) return { content: `Não é um arquivo: ${file}`, isError: true }
  if (info.size > MAX_SKILL_FILE_BYTES) return { content: `${file} passa de 1 MB.`, isError: true }
  const bytes = await readFile(target)
  if (bytes.subarray(0, 8000).includes(0)) return { content: `${file} é binário: não é possível ler como texto. Use-o pela pasta ${path.dirname(target)}.`, isError: true }
  const content = bytes.toString('utf8')
  return { content: content.length > MAX_RESULT_CHARS ? `${content.slice(0, MAX_RESULT_CHARS)}\n[… ${content.length - MAX_RESULT_CHARS} caracteres omitidos]` : content }
}
