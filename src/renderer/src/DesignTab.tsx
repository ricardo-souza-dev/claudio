import { FolderOpen, Hammer, Palette } from 'lucide-react'
import { useEffect, useState } from 'react'
import { implementRequest, prototypeName, prototypePlace, type PrototypeListing } from '../../shared/prototypes'
import { FileIcon } from './FileIcon'
import { remoteErrorMessage, timeAgo } from './format'
import type { Viewing } from './ProjectPanel'
import { DESIGN_SYSTEM_REQUEST } from './starters'
import { api } from './store'

/** The project's screen prototypes and its design system. See docs/adr-0004-prototipos-de-tela.md. */
export function DesignTab({ threadId, refreshKey, onView, onAskAgent }: { threadId: string; refreshKey: number; onView(viewing: Viewing): void; onAskAgent?(text: string): void }) {
  const [listing, setListing] = useState<PrototypeListing | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setProblem(null)
    void api.project.prototypes(threadId)
      .then((next) => !cancelled && setListing(next))
      .catch((error) => !cancelled && setProblem(remoteErrorMessage(error)))
    return () => {
      cancelled = true
    }
  }, [threadId, refreshKey])

  const act = (work: Promise<void>): void => {
    setProblem(null)
    work.catch((error) => setProblem(remoteErrorMessage(error)))
  }

  if (!listing) return problem ? <p className="result failed" role="alert">{problem}</p> : null
  const { screens, designMd } = listing
  return (
    <>
      {problem && <p className="result failed" role="alert">{problem}</p>}
      <section className="design-section" aria-label="Protótipos de tela">
        <div className="panel-section-head">
          <h3>
            Protótipos
            {screens.length > 0 && <span className="section-count">{screens.length}</span>}
          </h3>
        </div>
        {screens.length === 0 ? (
          <p className="panel-empty">
            Nenhuma tela em <code>prototypes/</code> ainda. Peça na conversa, por exemplo: “Crie um protótipo da tela de login”.
          </p>
        ) : (
          <ul className="design-list">
            {screens.map((screen) => (
              <li key={screen.path} className="design-row">
                <button className="design-open" title={`Abrir ${screen.path} na prévia`} onClick={() => act(api.project.openPrototype(threadId, screen.path))}>
                  <FileIcon path={screen.path} />
                  <span className="design-name">{prototypeName(screen.path)}</span>
                  {prototypePlace(screen.path) && <span className="design-repo" title={screen.path}>{prototypePlace(screen.path)}</span>}
                  <span className="design-time">{timeAgo(screen.modified)}</span>
                </button>
                <button className="icon-button" aria-label={`Mostrar ${screen.path} na pasta`} title="Mostrar na pasta" onClick={() => act(api.project.open(threadId, screen.path, 'folder'))}>
                  <FolderOpen size={13} />
                </button>
                {onAskAgent && (
                  <button className="icon-button" aria-label={`Implementar ${prototypeName(screen.path)} no projeto`} title="Implementar no projeto: deixa o pedido na caixa de mensagem" onClick={() => onAskAgent(implementRequest(screen.path, screen.design))}>
                    <Hammer size={13} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="design-section" aria-label="Design system">
        <div className="panel-section-head">
          <h3>Design system</h3>
        </div>
        {designMd ? (
          <button className="design-open" title="Ver DESIGN.md" onClick={() => onView({ kind: 'file', path: 'DESIGN.md' })}>
            <FileIcon path="DESIGN.md" />
            <span className="design-name">DESIGN.md</span>
          </button>
        ) : (
          <>
            <p className="panel-empty">Sem <code>DESIGN.md</code>, cada protótipo parte de uma base neutra.</p>
            {onAskAgent && (
              <button className="git-button design-create" onClick={() => onAskAgent(DESIGN_SYSTEM_REQUEST)}>
                <Palette size={13} aria-hidden />
                Criar design system
              </button>
            )}
          </>
        )}
      </section>
    </>
  )
}
