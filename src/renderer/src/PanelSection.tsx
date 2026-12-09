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
