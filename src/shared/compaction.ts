import type { Compaction, Thread } from './types'

export const compactionOf = (thread: Pick<Thread, 'compactions'>): Compaction | undefined => thread.compactions?.at(-1)

export type CutResult = { upTo: number } | { reason: string }

/**
 * Where a new compaction would cut: at the start of the last user message, so the last exchange
 * stays exact and no tool call is separated from its result. Needs something new to summarize.
 */
export function chooseCut(thread: Pick<Thread, 'messages' | 'compactions'>): CutResult {
  const previous = compactionOf(thread)?.upTo ?? 0
  const lastUser = thread.messages.findLastIndex((message) => message.role === 'user' && !message.excluded)
  if (lastUser <= previous) {
    return { reason: previous > 0 ? 'Não há mais nada antigo para resumir: só resta a última rodada.' : 'A conversa ainda tem só uma rodada, então não há o que resumir. Compactar vale depois de várias.' }
  }
  return { upTo: lastUser }
}
