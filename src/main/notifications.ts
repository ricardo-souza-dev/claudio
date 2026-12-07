import type { ThreadSummary, UniEvent } from '../shared/types'

export interface NotifierDeps {
  enabled(): boolean
  /** True when the app is in front, so the person already sees what happens. */
  focused(): boolean
  title(threadId: string): string
  show(notice: { title: string; body: string; threadId: string }): void
}

/**
 * Tells the person when a conversation needs them while they are somewhere else: an approval or
 * a question waits, or a run ended. Reads the same events the screen gets, so it adds no path
 * into the agent. It never sends conversation content: only the title and a fixed sentence.
 */
export class Notifier {
  constructor(private deps: NotifierDeps) {}

  observe(event: UniEvent): void {
    if (event.type === 'approval') this.notify(event.threadId, 'Precisa da sua aprovação para continuar.')
    else if (event.type === 'question') this.notify(event.threadId, 'O modelo fez uma pergunta e espera a sua resposta.')
    else if (event.type === 'run' && !event.running && event.outcome === 'completed') this.notify(event.threadId, 'Terminou.')
    else if (event.type === 'run' && !event.running && event.outcome === 'error') this.notify(event.threadId, 'Parou com um erro.')
  }

  private notify(threadId: string, body: string): void {
    if (!this.deps.enabled() || this.deps.focused()) return
    this.deps.show({ title: this.deps.title(threadId), body, threadId })
  }
}

export function titleOf(summaries: ThreadSummary[], threadId: string): string {
  return summaries.find((summary) => summary.id === threadId)?.title ?? 'Claudio'
}
