import { readFile } from 'node:fs/promises'
import { isSensitivePath, resolveInside } from './builtin'
import type { Tool } from './types'
import { SKILL_FILE, skillFiles, type SkillEntry } from '../skills'

export const SKILL_TOOL = 'use_skill'
const DEFAULT_LINES = 500
const MAX_LINES = 1500
const MAX_CHARS = 40_000
const MAX_LISTED_FILES = 200

/** What the tool needs from the library: the skills models may use now, by name. */
export interface SkillFinder {
  find(workspace: string | null, name: string): Promise<SkillEntry | null>
  available(workspace: string | null): Promise<SkillEntry[]>
}

function text(input: Record<string, unknown>, key: string): string {
  return typeof input[key] === 'string' ? (input[key] as string).trim() : ''
}

function lines(content: string, offset: number, limit: number): string {
  const all = content.split(/\r?\n/)
  const slice = all.slice(offset - 1, offset - 1 + limit).join('\n')
  const clipped = slice.length > MAX_CHARS ? `${slice.slice(0, MAX_CHARS)}\n[… ${slice.length - MAX_CHARS} caracteres omitidos]` : slice
  const footer = offset - 1 + limit < all.length ? `\n[Mostrando linhas ${offset}-${Math.min(all.length, offset - 1 + limit)} de ${all.length}; use offset para continuar]` : ''
  return clipped + footer
}

/**
 * Always in the tool list, with or without skills, so installing the first one doesn't change the
 * tools mid-conversation. Only reads: running a skill's scripts goes through run_command.
 */
export function skillTools(workspace: string | null, skills: SkillFinder): Tool[] {
  return [
    {
      name: SKILL_TOOL,
      description:
        'Load a skill: a folder of instructions and files for a kind of task, installed by the user. Without file, returns its SKILL.md instructions, the absolute path of its folder and its other files. With file, returns one of those files (path relative to the skill folder). Skills available when the conversation began are listed in the system prompt; the user may also name one.',
      schema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'The skill name.' },
          file: { type: 'string', description: 'A file inside the skill folder, such as references/forms.md. Omit for SKILL.md.' },
          offset: { type: 'integer', minimum: 1, description: 'First line to read, starting at 1.' },
          limit: { type: 'integer', minimum: 1, description: 'Number of lines to read.' }
        },
        required: ['name']
      },
      risk: (input) => (isSensitivePath(text(input, 'file')) ? 'sensitive' : 'read'),
      preview: (input) => ({ kind: 'path', path: `${text(input, 'name')}${text(input, 'file') ? `/${text(input, 'file')}` : ''}` }),
      async run(input) {
        const name = text(input, 'name')
        const skill = await skills.find(workspace, name)
        if (!skill) {
          const names = (await skills.available(workspace)).map((entry) => entry.name)
          return { content: `Não há skill ativa chamada “${name}”.${names.length ? ` Disponíveis: ${names.join(', ')}.` : ' Nenhuma skill está instalada.'}`, isError: true }
        }
        const offset = Math.max(1, Number(input.offset) || 1)
        const limit = Math.min(MAX_LINES, Number(input.limit) || DEFAULT_LINES)
        const file = text(input, 'file')
        if (file) {
          const target = await resolveInside(skill.dir, file)
          const buffer = await readFile(target).catch(() => null)
          if (!buffer) return { content: `A skill ${skill.name} não tem o arquivo ${file}.`, isError: true }
          if (buffer.subarray(0, 8000).includes(0)) return { content: `${file} é binário. Use o caminho ${target} com run_command se a skill pedir.`, isError: true }
          return { content: lines(buffer.toString('utf8'), offset, limit) }
        }
        const main = await readFile(await resolveInside(skill.dir, SKILL_FILE), 'utf8')
        const { files, total } = await skillFiles(skill.dir, MAX_LISTED_FILES)
        const listed = files.length ? `\nOther files (read with file; run scripts with run_command from this folder):\n${files.join('\n')}${total > files.length ? `\n[… mais ${total - files.length}]` : ''}` : ''
        return { content: `Skill folder: ${skill.dir}${listed}\n\n${lines(main, offset, limit)}` }
      }
    }
  ]
}
