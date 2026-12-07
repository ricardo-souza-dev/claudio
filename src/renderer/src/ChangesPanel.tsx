import { ChevronDown, ChevronRight, Undo2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChangeRecord, RevertResult } from '../../shared/types'
import { api } from './store'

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

interface Props {
  threadId: string
  running: boolean
  /** Changes whenever the conversation moves, so the list is read again. */
  version: number
}

/** The files the agent changed in this conversation, with a way back. Commands are not covered. */
export function ChangesPanel({ threadId, running, version }: Props) {
  const [changes, setChanges] = useState<ChangeRecord[]>([])
  const [open, setOpen] = useState(false)
  const [armed, setArmed] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const current = useRef(threadId)
  current.current = threadId

  const refresh = useCallback(async () => {
    const list = await api.restore.list(threadId).catch(() => [])
    if (current.current === threadId) setChanges(list)
  }, [threadId])

  useEffect(() => {
    setOpen(false)
    setArmed(null)
    setMessage(null)
    setChanges([])
  }, [threadId])
  useEffect(() => { void refresh() }, [refresh, running, version])

  const groups = groupChanges(changes)
  if (groups.length === 0 && !message) return null

  const undo = async (changeIds?: string[]): Promise<void> => {
    setBusy(true)
    setArmed(null)
    try {
      setMessage(describeResults(await api.restore.revert(threadId, changeIds)))
    } catch (error) {
      setMessage((error as Error).message)
    } finally {
      setBusy(false)
      void refresh()
    }
  }

  const blocked = running || busy
  const confirm = (key: string, label: string, ids: string[] | undefined, text: string) =>
    armed === key ? (
      <button className="git-confirm" aria-label={`Confirmar: ${label}`} disabled={blocked} onBlur={() => setArmed(null)} onClick={() => void undo(ids)}>
        Confirmar?
      </button>
    ) : (
      <button className="changes-undo" aria-label={label} title={running ? 'Pare a execução antes de desfazer' : label} disabled={blocked} onClick={() => setArmed(key)}>
        <Undo2 size={12} aria-hidden /> {text}
      </button>
    )

  return (
    <section className="changes-panel" aria-label="Alterações do agente">
      <div className="changes-head">
        {groups.length > 0 ? (
          <button className="changes-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
            {groups.length} {groups.length === 1 ? 'arquivo alterado' : 'arquivos alterados'} pelo agente
          </button>
        ) : (
          <span className="changes-toggle">Alterações do agente</span>
        )}
        {groups.length > 0 && confirm('all', 'Desfazer todas as alterações do agente', undefined, 'Desfazer tudo')}
      </div>
      {message && <div className="changes-message" role="status">{message}</div>}
      {open && groups.length > 0 && (
        <>
          <ul className="changes-list">
            {groups.map((group) => (
              <li key={group.path} className="changes-item">
                <span className="changes-tag">{group.created ? 'novo' : 'editado'}</span>
                <span className="changes-path" title={group.path}>{group.path}</span>
                {group.restorable
                  ? confirm(`f:${group.path}`, `Desfazer alterações em ${group.path}`, group.ids, 'Desfazer')
                  : <span className="changes-note" title="Arquivos que costumam guardar segredos não são copiados">sem como desfazer</span>}
              </li>
            ))}
          </ul>
          <div className="changes-foot">Comandos executados não são desfeitos. Arquivos editados por você depois do agente são preservados.</div>
        </>
      )}
    </section>
  )
}
