import { ChevronDown, ChevronRight, Undo2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChangeRecord } from '../../shared/types'
import { describeResults, groupByTask, groupChanges, type TaskMark } from './changes'
import { api } from './store'

interface Props {
  threadId: string
  running: boolean
  /** Changes whenever the conversation moves, so the list is read again. */
  version: number
  /** The person's messages, oldest first, to split the changes by task. */
  tasks: TaskMark[]
}

const brief = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > 70 ? `${line.slice(0, 69)}…` : line || 'Mensagem sem texto'
}

/** The files the agent changed in this conversation, with a way back. Commands are not covered. */
export function ChangesPanel({ threadId, running, version, tasks }: Props) {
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
  const byTask = groupByTask(changes, tasks)
  if (groups.length === 0 && !message) return null
  // With one task, "the last task" and "everything" are the same thing: one button says it.
  const latest = byTask.length > 1 ? byTask[0] : undefined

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
        {groups.length > 0 && (
          <span className="changes-actions">
            {latest && confirm('latest', `Desfazer a última tarefa: ${brief(latest.text)}`, latest.ids, 'Desfazer última tarefa')}
            {confirm('all', 'Desfazer todas as alterações do agente', undefined, 'Desfazer tudo')}
          </span>
        )}
      </div>
      {message && <div className="changes-message" role="status">{message}</div>}
      {open && groups.length > 0 && (
        <>
          <div className="changes-list">
            {byTask.map((task) => (
              <section key={task.index} className="changes-task" aria-label={`Tarefa: ${brief(task.text)}`}>
                {byTask.length > 1 && (
                  <div className="changes-task-head">
                    <span className="changes-task-text" title={task.text}>“{brief(task.text)}”</span>
                    {confirm(`t:${task.index}`, `Desfazer a tarefa: ${brief(task.text)}`, task.ids, 'Desfazer tarefa')}
                  </div>
                )}
                <ul className="changes-files">
                  {task.files.map((group) => (
                    <li key={group.path} className="changes-item">
                      <span className="changes-tag">{group.created ? 'novo' : 'editado'}</span>
                      <span className="changes-path" title={group.path}>{group.path}</span>
                      {group.restorable
                        ? confirm(`f:${task.index}:${group.path}`, `Desfazer alterações em ${group.path}`, group.ids, 'Desfazer')
                        : <span className="changes-note" title="Arquivos que costumam guardar segredos não são copiados">sem como desfazer</span>}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
          <div className="changes-foot">Comandos executados não são desfeitos. Arquivos editados por você depois do agente são preservados.</div>
        </>
      )}
    </section>
  )
}
