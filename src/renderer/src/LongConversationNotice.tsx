import { History, MessageSquarePlus, X } from 'lucide-react'
import type { LongConversation } from '../../shared/long-conversation'
import { formatEstimatedUsd, formatTokens } from './format'

interface LongConversationNoticeProps {
  info: LongConversation
  /** Why compacting can't be done now, or null when it can. */
  compactBlocked: string | null
  onNew(): void
  onCompact(): void
  onDismiss(): void
}

/** One sentence: what each answer pays for the size, compared with a fresh start when that is known. */
function costLine(info: LongConversation): string {
  const compared = info.times !== null ? `, ${info.times} vezes o que uma conversa nova lê` : ''
  const cost = info.rereadCost !== null ? ` (${formatEstimatedUsd(info.rereadCost)} por resposta)` : ''
  return `Cada resposta relê todo o histórico${compared}${cost}.`
}

/** Above the message box, between answers: what this conversation's size costs, and the two ways out. */
export function LongConversationNotice({ info, compactBlocked, onNew, onCompact, onDismiss }: LongConversationNoticeProps) {
  return (
    <section className="long-notice" aria-label="Conversa longa">
      <div className="long-notice-card">
        <span className="long-notice-icon" aria-hidden>
          <History size={14} />
        </span>
        <div className="long-notice-text">
          <p className="long-notice-title">
            Conversa longa <span className="long-notice-size">{formatTokens(info.context)} tokens</span>
          </p>
          <p>{costLine(info)}</p>
        </div>
        <div className="long-notice-actions">
          <button className="button primary" title="Para um assunto novo. Esta conversa continua na lista." onClick={onNew}>
            <MessageSquarePlus size={13} aria-hidden /> Nova conversa
          </button>
          <button className="button" disabled={compactBlocked !== null} title={compactBlocked ?? 'Para seguir neste assunto: resume o começo, e nada some da tela.'} onClick={onCompact}>
            Compactar
          </button>
        </div>
        <button className="icon-button long-notice-dismiss" aria-label="Dispensar aviso de conversa longa" title="Dispensar. Volta se a conversa crescer bem mais." onClick={onDismiss}>
          <X size={14} aria-hidden />
        </button>
      </div>
    </section>
  )
}
