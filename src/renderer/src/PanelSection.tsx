import type { ReactNode } from 'react'

/** A titled block of the project panel, with its actions on the right of the title. */
export function Section({ title, count, note, actions, children }: { title: string; count?: number; note?: string; actions?: ReactNode; children?: ReactNode }) {
  return (
    <section className="panel-section">
      <header className="panel-section-head">
        <h3 aria-label={count === undefined ? undefined : `${title} (${count})`}>
          {title}
          {count !== undefined && count > 0 && <span className="section-count" aria-hidden>{count}</span>}
          {note && <span className="section-note">· {note}</span>}
        </h3>
        {actions}
      </header>
      {children}
    </section>
  )
}

/** The first line of an item opened from a repository's row: what there is to say, and its actions. */
export function ExtraHead({ note, children }: { note?: string; children?: ReactNode }) {
  return (
    <div className="repo-extra-head">
      <span className="repo-extra-note">{note}</span>
      <span className="panel-section-actions">{children}</span>
    </div>
  )
}
