import { describe, expect, it } from 'vitest'
import { groupByTask } from '../src/renderer/src/changes'
import type { ChangeRecord } from '../src/shared/types'

const change = (id: string, at: number, path: string, extra: Partial<ChangeRecord> = {}): ChangeRecord => ({
  id, callId: 'call_1', tool: 'write_file', at, path, before: 'a'.repeat(64), after: 'b'.repeat(64), restorable: true, reverted: false, ...extra
})

describe('changes by task', () => {
  const tasks = [{ at: 100, text: 'primeira tarefa' }, { at: 200, text: 'segunda tarefa' }, { at: 300, text: 'só uma pergunta' }]

  it('gives each change to the message that came before it, newest task first', () => {
    const groups = groupByTask([change('c1', 110, 'a.txt'), change('c2', 120, 'b.txt'), change('c3', 210, 'a.txt')], tasks)
    expect(groups.map((group) => [group.text, group.ids])).toEqual([
      ['segunda tarefa', ['c3']],
      ['primeira tarefa', ['c1', 'c2']]
    ])
    // A task that changed nothing has no entry.
    expect(groups.some((group) => group.text === 'só uma pergunta')).toBe(false)
  })

  it('matches by time, not by call id, because ids repeat between turns', () => {
    const groups = groupByTask([change('c1', 110, 'a.txt', { callId: 'same' }), change('c2', 250, 'b.txt', { callId: 'same' })], tasks)
    expect(groups.map((group) => group.ids)).toEqual([['c2'], ['c1']])
  })

  it('leaves out what was already undone, and one file edited twice in a task is one row', () => {
    const groups = groupByTask([change('c1', 110, 'a.txt', { before: null }), change('c2', 130, 'a.txt'), change('c3', 140, 'b.txt', { reverted: true })], tasks)
    expect(groups).toHaveLength(1)
    expect(groups[0].ids).toEqual(['c1', 'c2'])
    expect(groups[0].files).toEqual([{ path: 'a.txt', ids: ['c1', 'c2'], created: true, restorable: true }])
  })

  it('puts changes from before the first message in the first task', () => {
    expect(groupByTask([change('c1', 50, 'a.txt')], tasks)[0].text).toBe('primeira tarefa')
  })
})
