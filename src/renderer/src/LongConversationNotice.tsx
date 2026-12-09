import { MessageSquarePlus, X } from 'lucide-react'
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

/** Above the message box, between answers: what this conversation's size costs, and the two ways out. */
export function LongConversationNotice({ info, compactBlocked, onNew, onCompact, onDismiss }: LongConversationNoticeProps) {
  const cost = info.rereadCost !== null ? `, cerca de ${formatEstimatedUsd(info.rereadCost)} só para isso` : ''
  const fresh = info.fresh !== null ? ` Uma conversa nova neste projeto começa com uns ${formatTokens(info.fresh)}.` : ''
  return (
    <section className="long-notice" aria-label="Conversa longa">
      <div className="long-notice-card">
        <div className="long-notice-text">
          <p className="long-notice-title">Conversa longa: {formatTokens(info.context)} tokens</p>
          <p>
            Cada resposta envia de novo todo o histórico{cost}.{fresh} Para um assunto novo, comece outra conversa. Para seguir neste, compactar resume o começo.
          </p>
        </div>
        <div className="long-notice-actions">
          <button className="button primary" onClick={onNew}>
            <MessageSquarePlus size={13} aria-hidden /> Nova conversa
          </button>
          <button className="button" disabled={compactBlocked !== null} title={compactBlocked ?? 'Resume o começo da conversa. Nada é apagado da tela.'} onClick={onCompact}>
            Compactar
          </button>
          <button className="icon-button" aria-label="Dispensar aviso de conversa longa" title="Dispensar. Volta se a conversa crescer bem mais." onClick={onDismiss}>
            <X size={14} aria-hidden />
          </button>
        </div>
      </div>
    </section>
  )
}
