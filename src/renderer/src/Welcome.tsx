import { Bug, ChevronRight, FlaskConical, Folder, FolderTree, GitBranch, GitCompare, Lightbulb, Palette } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import type { GitStatus } from '../../shared/types'
import { folderName } from './format'
import { api } from './store'
import { designSystemStarter, foldersToInspect, instructionFilesIn, toolCountLabel, welcomeStarters, type StarterIcon } from './starters'

/** The app icon, sitting on the conversation's line: the thread starts here. Decorative. */
export function ThreadMark() {
  return (
    <div className="welcome-mark" aria-hidden>
      <svg width="40" height="40" viewBox="0 0 40 40">
        <circle cx="20" cy="20" r="18" fill="var(--bg)" stroke="var(--thread)" strokeWidth="4" />
        <circle cx="20" cy="20" r="11.5" fill="var(--thread)" />
      </svg>
    </div>
  )
}

/** Opens with the mark, and carries the line down from it to whatever comes next. */
export function WelcomeLayout({ className = '', children }: { className?: string; children: ReactNode }) {
  return (
    <div className={`welcome${className ? ` ${className}` : ''}`}>
      <ThreadMark />
      <div className="welcome-body">{children}</div>
    </div>
  )
}

const STARTER_ICONS: Record<StarterIcon, ReactNode> = {
  map: <FolderTree size={15} aria-hidden />,
  changes: <GitCompare size={15} aria-hidden />,
  bug: <Bug size={15} aria-hidden />,
  tests: <FlaskConical size={15} aria-hidden />,
  plan: <Lightbulb size={15} aria-hidden />,
  design: <Palette size={18} aria-hidden />
}

/** The empty conversation: where it starts, in which project, and a few ways to begin. */
export function Welcome({ threadId, workspace, toolCount, canStart, children, onStarter }: {
  threadId: string
  workspace: string
  toolCount: number
  /** A model is available, so a starter can become a message. */
  canStart: boolean
  /** Errors and the button to connect a provider, under the text. */
  children?: ReactNode
  /** Fills the message box. Never sends. */
  onStarter(text: string): void
}) {
  const [git, setGit] = useState<GitStatus | null>(null)
  // The root's entries, null until they arrive, and those one folder down.
  const [entries, setEntries] = useState<string[] | null>(null)
  const [nested, setNested] = useState<string[]>([])

  useEffect(() => {
    let cancelled = false
    // The folders are opened once per project; the root is read again on focus.
    let inspected = false
    setGit(null)
    setEntries(null)
    setNested([])
    const inspect = (list: string[]): void => {
      inspected = true
      const folders = foldersToInspect(list)
      void Promise.all(folders.map((folder) => api.project.directory(threadId, folder).catch(() => [] as string[])))
        .then((lists) => !cancelled && setNested(lists.flat()))
    }
    const load = (): void => {
      void api.project.git(threadId, '').then((status) => !cancelled && setGit(status)).catch(() => undefined)
      void api.project.directory(threadId, '')
        .then((list) => {
          if (cancelled) return
          setEntries(list)
          if (!inspected) inspect(list)
        })
        .catch(() => undefined)
    }
    load()
    // Coming back from an editor or a terminal, the changes may be different.
    window.addEventListener('focus', load)
    return () => {
      cancelled = true
      window.removeEventListener('focus', load)
    }
  }, [threadId, workspace])

  const branch = git?.isRepo ? git.branch : null
  const changes = git?.isRepo ? git.files.length : null
  const starters = welcomeStarters(changes)
  const instructions = entries ? instructionFilesIn(entries) : []
  const design = designSystemStarter(entries, nested)

  return (
    <WelcomeLayout>
      <div className="welcome-context">
        <span title={workspace}>
          <Folder size={12} aria-hidden /> {folderName(workspace)}
        </span>
        {branch && (
          <span title="Branch atual">
            <GitBranch size={12} aria-hidden /> {branch}
          </span>
        )}
        {instructions.length > 0 && <span title="Instruções do projeto, lidas por qualquer modelo">{instructions.join(' · ')}</span>}
        {toolCount > 0 && <span>{toolCountLabel(toolCount)}</span>}
      </div>
      <h1>Claudio, o queridinho dos devs.</h1>
      <p>Uma conversa, qualquer modelo. Comece com um e troque quando quiser: a conversa, a memória e as ferramentas continuam as mesmas.</p>
      {children}
      {canStart && (
        <div className="welcome-starters" role="group" aria-label="Sugestões para começar">
          {starters.map((starter) => (
            <button key={starter.label} className="welcome-starter" title={starter.text} onClick={() => onStarter(starter.text)}>
              {STARTER_ICONS[starter.icon]}
              <span className="welcome-starter-label">{starter.label}</span>
              <ChevronRight size={14} className="welcome-starter-go" aria-hidden />
            </button>
          ))}
          {design && (
            <button className="welcome-starter welcome-feature" onClick={() => onStarter(design.text)}>
              <span className="welcome-feature-tile">{STARTER_ICONS[design.icon]}</span>
              <span className="welcome-feature-text">
                <span className="welcome-feature-title">{design.label}</span>
                <span className="welcome-feature-description">{design.description}</span>
              </span>
              <span className="welcome-feature-outputs" aria-hidden>
                {design.outputs.map((name) => <code key={name}>{name}</code>)}
              </span>
              <ChevronRight size={14} className="welcome-starter-go" aria-hidden />
            </button>
          )}
        </div>
      )}
    </WelcomeLayout>
  )
}
