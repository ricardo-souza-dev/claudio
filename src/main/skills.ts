import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'
import type { SkillCandidate, SkillInfo, SkillInspection, SkillSource } from '../shared/types'
import { cloneRepository } from './git'
import { SKIPPED_DIRS } from './tools/builtin'

/** Agent Skills (agentskills.io): a folder with a SKILL.md whose frontmatter names and describes it. */
export const SKILL_FILE = 'SKILL.md'
/** The spec's limit. Longer descriptions are cut where models read them, not refused. */
export const MAX_DESCRIPTION_CHARS = 1024
const MAX_SKILL_FILES = 1000
const MAX_SKILL_BYTES = 50 * 1024 * 1024
/** What one source (a repository, say) may offer at once. */
const MAX_CANDIDATES = 100
const MAX_SEARCH_DEPTH = 4
/** The SKILL.md shown before installing. */
const MAX_PREVIEW_CHARS = 20_000
const SCRIPT_FILE = /\.(py|sh|bash|zsh|js|mjs|cjs|ts|ps1|psm1|bat|cmd|rb|pl|php)$/i
/** A folder name that stays one folder on every system: no separators, no dots alone. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

export interface ParsedSkill {
  name: string
  description: string
  /** `disable-model-invocation: true` (Claude Code): only used when the person asks for it by name. */
  userOnly: boolean
  body: string
  problem?: string
}

/** A skill as models get it: listed in the system prompt and loaded by `use_skill`. */
export interface SkillEntry {
  name: string
  description: string
  userOnly: boolean
  source: SkillSource
  dir: string
}

function unquote(value: string): string {
  const text = value.trim()
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    return text.slice(1, -1).replace(/\\(["\\nt])/g, (_, char: string) => (char === 'n' ? '\n' : char === 't' ? '\t' : char))
  }
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1).replace(/''/g, "'")
  return text
}

/** `>` folds lines into one, keeping blank lines as breaks; `|` keeps them as written. */
function blockScalar(style: string, lines: string[]): string {
  const indents = lines.filter((line) => line.trim()).map((line) => line.length - line.trimStart().length)
  const indent = indents.length ? Math.min(...indents) : 0
  const content = lines.map((line) => line.slice(indent))
  if (style.startsWith('|')) return content.join('\n').trim()
  return content
    .join('\n')
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.split('\n').map((line) => line.trim()).join(' '))
    .join('\n')
    .trim()
}

/**
 * The top-level keys of a YAML frontmatter, as strings. Covers what SKILL.md files use: plain,
 * quoted and block (`>`, `|`) values, values that continue on indented lines, and nested maps or
 * lists, which are skipped. Not a YAML parser: anything else is read as plain text.
 */
export function frontmatterFields(yaml: string): Record<string, string> {
  const lines = yaml.split('\n')
  const fields: Record<string, string> = {}
  for (let i = 0; i < lines.length; i++) {
    const match = /^([A-Za-z_][\w-]*)\s*:(.*)$/.exec(lines[i])
    if (!match) continue
    const following: string[] = []
    while (i + 1 < lines.length && (lines[i + 1].trim() === '' || /^\s/.test(lines[i + 1]))) following.push(lines[++i])
    const value = match[2].trim()
    if (/^[>|][+-]?$/.test(value)) fields[match[1]] = blockScalar(value, following)
    else if (value) fields[match[1]] = unquote([value, ...following.map((line) => line.trim())].filter(Boolean).join(' '))
  }
  return fields
}

/** The first paragraph of prose, which Claude Code uses when a skill has no description. */
function firstParagraph(body: string): string {
  for (const block of body.split(/\n\s*\n/)) {
    const text = block.split('\n').filter((line) => !/^\s*(#|```|---|<!--)/.test(line)).join(' ').trim()
    if (text) return text
  }
  return ''
}

/** Reads a SKILL.md. `folder` is the skill's folder name, the name when the file doesn't give one. */
export function parseSkillFile(raw: string, folder: string): ParsedSkill {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const front = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text)
  const fields = front ? frontmatterFields(front[1]) : {}
  const body = front ? text.slice(front[0].length) : text
  const name = (fields.name ?? '').trim() || folder
  const description = (fields.description ?? '').replace(/\s+/g, ' ').trim() || firstParagraph(body).replace(/\s+/g, ' ')
  const parsed: ParsedSkill = { name, description, userOnly: /^true$/i.test(fields['disable-model-invocation'] ?? ''), body: body.trim() }
  if (!SAFE_NAME.test(name)) parsed.problem = `Nome inválido: “${name.slice(0, 80)}”. Use letras, números e hífens, até 64 caracteres.`
  else if (!description) parsed.problem = 'Falta a descrição (description) no SKILL.md.'
  return parsed
}

/**
 * Codex keeps per-skill settings in agents/openai.yaml. `policy.allow_implicit_invocation: false`
 * means the model only uses the skill when the person names it, like Claude Code's
 * `disable-model-invocation: true`.
 */
export async function codexImplicitAllowed(dir: string): Promise<boolean> {
  const raw = await readFile(path.join(dir, 'agents', 'openai.yaml'), 'utf8').catch(() => null)
  if (!raw) return true
  const policy = /^policy:[ \t]*\n((?:[ \t]+.*(?:\n|$)|[ \t]*\n)*)/m.exec(raw.replace(/\r\n?/g, '\n'))
  return !(policy && /^[ \t]+allow_implicit_invocation:[ \t]*["']?false["']?[ \t]*(#.*)?$/m.test(policy[1]))
}

async function skillFileIn(dir: string): Promise<string | null> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const found = entries.find((entry) => entry.isFile() && entry.name.toLowerCase() === SKILL_FILE.toLowerCase())
  return found ? path.join(dir, found.name) : null
}

/** Files of a skill besides SKILL.md, as paths relative to its folder, and whether any is code to run. */
export async function skillFiles(dir: string, limit = 200): Promise<{ files: string[]; total: number; scripts: boolean }> {
  const files: string[] = []
  let total = 0
  let scripts = false
  const visit = async (current: string): Promise<void> => {
    for (const entry of await readdir(current, { withFileTypes: true }).catch(() => [])) {
      if (entry.isSymbolicLink()) continue
      const full = path.join(current, entry.name)
      const relative = path.relative(dir, full).split(path.sep).join('/')
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name) && total < MAX_SKILL_FILES) await visit(full)
      } else if (entry.isFile() && relative.toLowerCase() !== SKILL_FILE.toLowerCase()) {
        total++
        if (relative.startsWith('scripts/') || SCRIPT_FILE.test(entry.name)) scripts = true
        if (files.length < limit) files.push(relative)
      }
    }
  }
  await visit(dir)
  return { files: files.sort(), total, scripts }
}

/** Skill folders right under a root such as ~/.claude/skills. A folder there may be a link to a skill elsewhere. */
async function skillsUnder(root: string, source: SkillSource): Promise<(ParsedSkill & { source: SkillSource; dir: string })[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  const found: (ParsedSkill & { source: SkillSource; dir: string })[] = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const dir = path.join(root, entry.name)
    if (!(await stat(dir).catch(() => null))?.isDirectory()) continue
    const file = await skillFileIn(dir)
    if (!file) continue
    const raw = await readFile(file, 'utf8').catch(() => null)
    if (raw === null) continue
    const parsed = parseSkillFile(raw, entry.name)
    if (!parsed.userOnly && !(await codexImplicitAllowed(dir))) parsed.userOnly = true
    found.push({ ...parsed, source, dir })
  }
  return found
}

/**
 * Folders holding a SKILL.md inside a source the person picked: the folder itself, or skills
 * further down (a repository's `skills/<name>`, `.claude/skills/<name>`). Links are not followed.
 */
export async function findSkillFolders(root: string): Promise<string[]> {
  const found: string[] = []
  const visit = async (dir: string, depth: number): Promise<void> => {
    if (found.length >= MAX_CANDIDATES) return
    if (await skillFileIn(dir)) {
      found.push(dir)
      return
    }
    if (depth >= MAX_SEARCH_DEPTH) return
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory() && !entry.isSymbolicLink() && !SKIPPED_DIRS.has(entry.name)) await visit(path.join(dir, entry.name), depth + 1)
    }
  }
  await visit(root, 0)
  return found
}

/** Keeps a zip from writing outside `dest` (`../`, absolute paths) or filling the disk. */
function zipEntryPath(name: string): string | null {
  const normalized = name.replace(/\\/g, '/')
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return null
  const parts = normalized.split('/').filter((part) => part && part !== '.')
  if (parts.some((part) => part === '..')) return null
  return parts.join('/')
}

/**
 * Extracts a .zip (or a .skill, which is a zip) with stored and deflated entries, the two methods
 * every zip tool writes. Encrypted entries, ZIP64 and links are refused or skipped.
 */
export async function extractZip(data: Buffer, dest: string): Promise<void> {
  let end = -1
  for (let i = data.length - 22; i >= Math.max(0, data.length - 22 - 0xffff); i--) {
    if (data.readUInt32LE(i) === 0x06054b50) {
      end = i
      break
    }
  }
  if (end < 0) throw new Error('O arquivo não é um .zip válido.')
  const count = data.readUInt16LE(end + 10)
  let offset = data.readUInt32LE(end + 16)
  if (count === 0xffff || offset === 0xffffffff) throw new Error('Este .zip usa o formato ZIP64, que não é aceito. Descompacte e instale a pasta.')
  if (count > MAX_SKILL_FILES * 2) throw new Error(`O .zip tem mais de ${MAX_SKILL_FILES * 2} itens.`)
  let written = 0
  for (let n = 0; n < count; n++) {
    if (offset + 46 > data.length || data.readUInt32LE(offset) !== 0x02014b50) throw new Error('O arquivo .zip está corrompido.')
    const flags = data.readUInt16LE(offset + 8)
    const method = data.readUInt16LE(offset + 10)
    const compressed = data.readUInt32LE(offset + 20)
    const size = data.readUInt32LE(offset + 24)
    const nameLength = data.readUInt16LE(offset + 28)
    const extraLength = data.readUInt16LE(offset + 30)
    const commentLength = data.readUInt16LE(offset + 32)
    const mode = data.readUInt32LE(offset + 38) >>> 16
    const local = data.readUInt32LE(offset + 42)
    const name = data.subarray(offset + 46, offset + 46 + nameLength).toString('utf8')
    offset += 46 + nameLength + extraLength + commentLength
    if (name.endsWith('/') || (mode & 0o170000) === 0o120000) continue
    const relative = zipEntryPath(name)
    if (relative === null) throw new Error(`O .zip tenta gravar fora da pasta: ${name.slice(0, 120)}`)
    if (!relative || relative.startsWith('__MACOSX/') || relative.split('/').pop() === '.DS_Store') continue
    if (flags & 1) throw new Error('O .zip está protegido por senha.')
    written += size
    if (written > MAX_SKILL_BYTES) throw new Error(`O conteúdo do .zip passa de ${MAX_SKILL_BYTES / 1024 / 1024} MB.`)
    if (local + 30 > data.length || data.readUInt32LE(local) !== 0x04034b50) throw new Error('O arquivo .zip está corrompido.')
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28)
    const raw = data.subarray(start, start + compressed)
    let bytes: Buffer
    if (method === 0) bytes = Buffer.from(raw)
    else if (method === 8) bytes = inflateRawSync(raw, { maxOutputLength: Math.max(1, size) })
    else throw new Error(`O .zip usa uma compressão que não é aceita (método ${method}).`)
    if (bytes.length !== size) throw new Error('O arquivo .zip está corrompido.')
    const target = path.join(dest, ...relative.split('/'))
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, bytes)
  }
}

/** Copies a skill folder without links, Git metadata or dependency folders, within the size limits. */
async function copySkill(from: string, to: string): Promise<void> {
  let files = 0
  let bytes = 0
  const visit = async (source: string, target: string): Promise<void> => {
    await mkdir(target, { recursive: true })
    for (const entry of await readdir(source, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue
      const sourcePath = path.join(source, entry.name)
      const targetPath = path.join(target, entry.name)
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) await visit(sourcePath, targetPath)
      } else if (entry.isFile()) {
        const content = await readFile(sourcePath)
        files++
        bytes += content.length
        if (files > MAX_SKILL_FILES) throw new Error(`A skill tem mais de ${MAX_SKILL_FILES} arquivos.`)
        if (bytes > MAX_SKILL_BYTES) throw new Error(`A skill passa de ${MAX_SKILL_BYTES / 1024 / 1024} MB.`)
        await writeFile(targetPath, content)
      }
    }
  }
  await visit(from, to)
}

export type SkillSourceRequest = { kind: 'folder'; path: string } | { kind: 'zip'; path: string } | { kind: 'git'; url: string }

interface Staged {
  /** Removed when the inspection ends, installed or not. */
  temp: string | null
  candidates: (SkillCandidate & { dir: string })[]
}

/**
 * Where skills come from, in the order a name is looked up: those installed in Claudio, the
 * person's Claude Code skills (~/.claude/skills) and Codex skills (~/.agents/skills), then the
 * project's (.claude/skills and .agents/skills). The first with a name wins, as in Claude Code,
 * where personal skills win over the project's.
 */
export class SkillLibrary {
  private readonly staged = new Map<string, Staged>()

  constructor(
    private readonly installedDir: string,
    private readonly disabled: () => string[],
    /** The person's home folder, where Claude Code and Codex keep their skills. Null reads neither. */
    private readonly home: string | null = homedir()
  ) {}

  private roots(workspace: string | null): { source: SkillSource; dir: string }[] {
    return [
      { source: 'claudio', dir: this.installedDir },
      ...(this.home
        ? [
            { source: 'claude-code' as const, dir: path.join(this.home, '.claude', 'skills') },
            { source: 'codex' as const, dir: path.join(this.home, '.agents', 'skills') }
          ]
        : []),
      ...(workspace
        ? [
            { source: 'project' as const, dir: path.join(workspace, '.claude', 'skills') },
            { source: 'project' as const, dir: path.join(workspace, '.agents', 'skills') }
          ]
        : [])
    ]
  }

  /** Every skill found, for Ajustes: also the ones turned off, with a problem or hidden by another of the same name. */
  async list(workspace: string | null): Promise<SkillInfo[]> {
    const off = new Set(this.disabled())
    const seen = new Map<string, SkillSource>()
    const result: SkillInfo[] = []
    for (const root of this.roots(workspace)) {
      for (const skill of await skillsUnder(root.dir, root.source)) {
        const { total, scripts } = await skillFiles(skill.dir, 0)
        const key = skill.name.toLowerCase()
        const info: SkillInfo = {
          name: skill.name,
          description: skill.description,
          source: skill.source,
          dir: skill.dir,
          enabled: !off.has(skillKey(skill.source, skill.name)),
          userOnly: skill.userOnly,
          files: total,
          scripts
        }
        if (skill.problem) info.problem = skill.problem
        else if (seen.has(key)) info.shadowedBy = seen.get(key)
        else seen.set(key, skill.source)
        result.push(info)
      }
    }
    return result
  }

  /** The skills models may use now: valid, on, and the first of each name. */
  async available(workspace: string | null): Promise<SkillEntry[]> {
    return (await this.list(workspace))
      .filter((skill) => skill.enabled && !skill.problem && !skill.shadowedBy)
      .map(({ name, description, userOnly, source, dir }) => ({ name, description, userOnly, source, dir }))
  }

  async find(workspace: string | null, name: string): Promise<SkillEntry | null> {
    const wanted = name.trim().toLowerCase()
    return (await this.available(workspace)).find((skill) => skill.name.toLowerCase() === wanted) ?? null
  }

  /**
   * Reads what a folder, zip or repository offers, without installing anything. The person sees
   * each skill's SKILL.md and chooses; `install` or `discard` ends the inspection.
   */
  async inspect(request: SkillSourceRequest): Promise<SkillInspection> {
    let temp: string | null = null
    let root: string
    let label: string
    try {
      if (request.kind === 'folder') {
        root = request.path
        label = request.path
      } else {
        temp = await mkdtemp(path.join(tmpdir(), 'claudio-skill-'))
        if (request.kind === 'zip') {
          root = path.join(temp, 'zip')
          await extractZip(await readFile(request.path), root)
          label = path.basename(request.path)
        } else {
          root = await cloneRepository(request.url, temp, { shallow: true })
          label = request.url.trim().replace(/\/\/[^/@\s]+@/, '//')
        }
      }
      const installed = new Set((await skillsUnder(this.installedDir, 'claudio')).map((skill) => skill.name.toLowerCase()))
      const candidates: Staged['candidates'] = []
      for (const dir of await findSkillFolders(root)) {
        const file = await skillFileIn(dir)
        const raw = file ? await readFile(file, 'utf8') : ''
        const parsed = parseSkillFile(raw, path.basename(dir))
        const { total, scripts } = await skillFiles(dir, 0)
        candidates.push({
          dir,
          path: path.relative(root, dir).split(path.sep).join('/'),
          name: parsed.name,
          description: parsed.description,
          files: total,
          scripts,
          preview: raw.length > MAX_PREVIEW_CHARS ? `${raw.slice(0, MAX_PREVIEW_CHARS)}\n[…]` : raw,
          replaces: installed.has(parsed.name.toLowerCase()),
          ...(parsed.problem ? { problem: parsed.problem } : {})
        })
      }
      // Two folders with the same skill name: only the first can be installed.
      const names = new Set<string>()
      for (const candidate of candidates) {
        const key = candidate.name.toLowerCase()
        if (!candidate.problem && names.has(key)) candidate.problem = 'Outra skill desta origem já tem este nome.'
        names.add(key)
      }
      if (candidates.length === 0) throw new Error(`Nenhum ${SKILL_FILE} encontrado em ${label}.`)
      const id = randomUUID()
      this.staged.set(id, { temp, candidates })
      return { id, source: label, skills: candidates.map(({ dir: _dir, ...candidate }) => candidate) }
    } catch (error) {
      if (temp) await rm(temp, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
  }

  /** Installs the chosen skills of an inspection, replacing installed ones with the same name. */
  async install(id: string, names: string[]): Promise<string[]> {
    const staged = this.staged.get(id)
    if (!staged) throw new Error('Esta prévia de instalação expirou. Escolha a origem de novo.')
    const wanted = new Set(names.map((name) => name.toLowerCase()))
    const installed: string[] = []
    try {
      await mkdir(this.installedDir, { recursive: true })
      for (const candidate of staged.candidates) {
        if (candidate.problem || !wanted.has(candidate.name.toLowerCase())) continue
        const target = path.join(this.installedDir, candidate.name)
        const incoming = path.join(this.installedDir, `.${candidate.name}.${randomUUID().slice(0, 8)}`)
        try {
          await copySkill(candidate.dir, incoming)
          await rm(target, { recursive: true, force: true })
          await rename(incoming, target)
        } catch (error) {
          await rm(incoming, { recursive: true, force: true }).catch(() => undefined)
          throw error
        }
        installed.push(candidate.name)
      }
    } finally {
      await this.discard(id)
    }
    return installed
  }

  async discard(id: string): Promise<void> {
    const staged = this.staged.get(id)
    this.staged.delete(id)
    if (staged?.temp) await rm(staged.temp, { recursive: true, force: true }).catch(() => undefined)
  }

  /** Removes a skill installed in Claudio. Claude Code's and the project's are theirs to manage. */
  async remove(name: string): Promise<void> {
    if (!SAFE_NAME.test(name)) throw new Error('Nome de skill inválido.')
    const target = path.join(this.installedDir, name)
    if (!(await lstat(target).catch(() => null))?.isDirectory()) throw new Error(`A skill “${name}” não está instalada no Claudio.`)
    await rm(target, { recursive: true, force: true })
  }
}

/** How a skill is turned off in `prefs.disabledSkills`. */
export function skillKey(source: SkillSource, name: string): string {
  return `${source}:${name.toLowerCase()}`
}
