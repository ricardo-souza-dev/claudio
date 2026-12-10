// Skills: folders with a SKILL.md (the open Agent Skills format) that any model can load.
// What both processes need to agree on. Reading the folders is in src/main/skills.ts.

/** Where skills are read from, in order of precedence: the person's folders win over the project's. */
export const SKILL_SOURCES = ['claudio', 'agents', 'claude', 'project-agents', 'project-claude'] as const
export type SkillSourceId = (typeof SKILL_SOURCES)[number]

export type SkillOrigin = 'user' | 'project'

/** How each folder is named on screen, and whose it is. */
export const SKILL_SOURCE_INFO: Record<SkillSourceId, { origin: SkillOrigin; label: string }> = {
  claudio: { origin: 'user', label: 'Claudio' },
  agents: { origin: 'user', label: '~/.agents/skills' },
  claude: { origin: 'user', label: '~/.claude/skills' },
  'project-agents': { origin: 'project', label: '.agents/skills' },
  'project-claude': { origin: 'project', label: '.claude/skills' }
}

/** A skill as the screen sees it: never its instructions, never its folder. */
export interface SkillInfo {
  name: string
  description: string
  source: SkillSourceId
  /** Hint for the arguments after /name, such as "[número do PR]". */
  argumentHint?: string
  /** False with `disable-model-invocation: true`: only the person runs it, with /name. */
  modelInvocable: boolean
  /** False with `user-invocable: false`: only the model loads it, so it stays out of the / menu. */
  userInvocable: boolean
  /** Neither the skill nor its folder were turned off. */
  enabled: boolean
  /** Another skill with the same name, from a folder that comes first, is used instead. */
  shadowedBy?: SkillSourceId
  /** Why the folder could not be read as a skill. Such a skill is never used. */
  problem?: string
}

/** The name rule of the Agent Skills format: lowercase letters, digits and single hyphens, up to 64. */
export const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const MAX_SKILL_NAME = 64

export function validSkillName(name: string): boolean {
  return name.length <= MAX_SKILL_NAME && SKILL_NAME.test(name)
}

/** How a skill is turned off in `Preferences.disabledSkills`. */
export function skillKey(skill: Pick<SkillInfo, 'source' | 'name'>): string {
  return `${skill.source}/${skill.name}`
}

/** A skill that runs: readable, turned on, and not replaced by another with its name. */
export function usableSkill(skill: SkillInfo): boolean {
  return skill.enabled && !skill.shadowedBy && !skill.problem
}

/** The /name a message starts with, and what follows it. Null when it doesn't start with one. */
export function skillCommand(text: string): { name: string; args: string } | null {
  const match = /^\/([a-z0-9][a-z0-9:-]*)(?:\s+([\s\S]*))?$/.exec(text.trim())
  return match ? { name: match[1], args: (match[2] ?? '').trim() } : null
}

/** The query being typed when the message box holds only `/` and part of a name. */
export function slashQuery(text: string): string | null {
  const match = /^\/([a-z0-9:-]*)$/i.exec(text)
  return match ? match[1].toLowerCase() : null
}

/** What the / menu offers for a query: names that start with it first, then names that contain it. */
export function slashMatches(skills: SkillInfo[], query: string): SkillInfo[] {
  const offered = skills.filter((skill) => usableSkill(skill) && skill.userInvocable)
  const starts = offered.filter((skill) => skill.name.startsWith(query))
  const contains = offered.filter((skill) => !skill.name.startsWith(query) && skill.name.includes(query))
  return [...starts, ...contains]
}
