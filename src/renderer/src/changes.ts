import type { ChangeRecord, RevertResult } from '../../shared/types'

const WHY: Record<string, string> = {
  'changed-since': 'mudou depois do agente',
  'no-backup': 'a cópia anterior não existe mais',
  unrestorable: 'não dá para desfazer',
  error: 'erro ao desfazer'
}

export interface FileGroup {
  path: string
  ids: string[]
  /** Created by the agent: undoing removes the file. */
  created: boolean
  restorable: boolean
}

/** One row per file, so a file edited five times is one thing to undo, not five. */
export function groupChanges(changes: ChangeRecord[]): FileGroup[] {
  const groups = new Map<string, FileGroup>()
  for (const change of changes) {
    if (change.reverted) continue
    const group = groups.get(change.path) ?? { path: change.path, ids: [], created: false, restorable: true }
    group.ids.push(change.id)
    // The oldest change decides whether the file existed before the agent touched it.
    if (group.ids.length === 1) group.created = change.before === null
    group.restorable &&= change.restorable
    groups.set(change.path, group)
  }
  return [...groups.values()]
}

/** A message the person sent: everything the agent did until the next one is that task. */
export interface TaskMark {
  at: number
  text: string
}

export interface TaskChanges {
  /** Position of the message among the person's messages, oldest first. */
  index: number
  text: string
  files: FileGroup[]
  /** Every change of the task not undone yet, for one undo. */
  ids: string[]
}

/**
 * Splits the changes by the message that started them, newest task first. Matched by time:
 * call ids can repeat between turns, but each change is recorded after the message that led to it.
 */
export function groupByTask(changes: ChangeRecord[], tasks: TaskMark[]): TaskChanges[] {
  const byTask = new Map<number, ChangeRecord[]>()
  for (const change of changes) {
    if (change.reverted) continue
    let index = 0
    for (let i = 0; i < tasks.length; i++) if (tasks[i].at <= change.at) index = i
    byTask.set(index, [...(byTask.get(index) ?? []), change])
  }
  return [...byTask.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([index, list]) => ({ index, text: tasks[index]?.text ?? '', files: groupChanges(list), ids: list.map((change) => change.id) }))
}

/** Summary of what an undo did, in words for the person. */
export function describeResults(results: RevertResult[]): string {
  const done = results.filter((result) => result.status === 'restored' || result.status === 'removed').length
  const left = results.filter((result) => result.status !== 'restored' && result.status !== 'removed' && result.status !== 'already')
  const parts: string[] = []
  if (done > 0) parts.push(`${done} ${done === 1 ? 'alteração desfeita' : 'alterações desfeitas'}.`)
  const files = [...new Set(left.map((result) => `${result.path} (${WHY[result.status] ?? result.status})`))]
  if (files.length > 0) parts.push(`Não desfeito: ${files.join('; ')}.`)
  return parts.join(' ') || 'Nada a desfazer.'
}
