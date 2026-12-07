import { describe, expect, it } from 'vitest'
import { Notifier, titleOf } from '../src/main/notifications'
import type { UniEvent } from '../src/shared/types'

function setup(options: { enabled?: boolean; focused?: boolean } = {}) {
  const shown: { title: string; body: string; threadId: string }[] = []
  const notifier = new Notifier({
    enabled: () => options.enabled ?? true,
    focused: () => options.focused ?? false,
    title: (id) => `Conversa ${id}`,
    show: (notice) => shown.push(notice)
  })
  return { notifier, shown }
}

const approval = { type: 'approval', threadId: 't1', approval: { id: 'a1' } } as unknown as UniEvent
const question = { type: 'question', threadId: 't1', request: { id: 'q1' } } as unknown as UniEvent
const ended = (outcome?: 'completed' | 'aborted' | 'error'): UniEvent => ({ type: 'run', threadId: 't1', running: false, outcome })

describe('notificações do sistema', () => {
  it('warns when something waits for the person or a run ends, with the title and a fixed sentence', () => {
    const { notifier, shown } = setup()
    for (const event of [approval, question, ended('completed'), ended('error')]) notifier.observe(event)
    expect(shown.map((notice) => notice.body)).toEqual([
      'Precisa da sua aprovação para continuar.',
      'O modelo fez uma pergunta e espera a sua resposta.',
      'Terminou.',
      'Parou com um erro.'
    ])
    expect(shown[0]).toMatchObject({ title: 'Conversa t1', threadId: 't1' })
  })

  it('stays quiet for interruptions, compaction, starts and streaming', () => {
    const { notifier, shown } = setup()
    for (const event of [ended('aborted'), ended(undefined), { type: 'run', threadId: 't1', running: true } as UniEvent, { type: 'delta', threadId: 't1', kind: 'text', text: 'oi' } as UniEvent]) notifier.observe(event)
    expect(shown).toEqual([])
  })

  it('stays quiet while the window is in front, or when turned off', () => {
    const focused = setup({ focused: true })
    focused.notifier.observe(approval)
    const off = setup({ enabled: false })
    off.notifier.observe(ended('completed'))
    expect(focused.shown).toEqual([])
    expect(off.shown).toEqual([])
  })

  it('finds the title of a conversation, with a fallback', () => {
    const summaries = [{ id: 'a', title: 'Refatorar login', updatedAt: 1, workspace: null }]
    expect(titleOf(summaries, 'a')).toBe('Refatorar login')
    expect(titleOf(summaries, 'b')).toBe('Claudio')
  })
})
