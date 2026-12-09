import { FileArchive, FolderOpen, GitBranch, GraduationCap, Plus, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { SkillInfo, SkillInspection, SkillSource } from '../../shared/types'
import { remoteErrorMessage } from './format'
import { api } from './store'

const GROUPS: { source: SkillSource; title: string; hint: string }[] = [
  { source: 'claudio', title: 'Instaladas no Claudio', hint: 'Valem em todos os projetos.' },
  { source: 'claude-code', title: 'Do Claude Code', hint: 'Lidas de ~/.claude/skills, sem copiar: o que você instalar lá aparece aqui.' },
  { source: 'codex', title: 'Do Codex', hint: 'Lidas de ~/.agents/skills, onde o Codex guarda as suas, sem copiar.' },
  { source: 'project', title: 'Deste projeto', hint: 'Lidas de .claude/skills e .agents/skills na pasta do projeto aberto.' }
]

const SOURCE_NAMES: Record<SkillSource, string> = { claudio: 'Claudio', 'claude-code': 'Claude Code', codex: 'Codex', project: 'projeto' }

/** Public catalogs whose layout the installer was checked against (2026-12-09). */
const CATALOGS = [
  { label: 'Skills da Anthropic', url: 'https://github.com/anthropics/skills.git' },
  { label: 'Skills da OpenAI (Codex)', url: 'https://github.com/openai/skills.git' }
]
/** A source offering more than this starts with nothing chosen: each installed skill goes into every conversation's list. */
const PRESELECT_UP_TO = 3
/** A list longer than this gets a filter. */
const FILTER_FROM = 8

function count(files: number): string {
  return files === 1 ? '1 arquivo' : `${files} arquivos`
}

function SkillRow({ skill, onChanged }: { skill: SkillInfo; onChanged(): void }) {
  const [confirming, setConfirming] = useState(false)
  // Moves on click; the list read again afterwards confirms it.
  const [enabled, setEnabled] = useState(skill.enabled)
  useEffect(() => setEnabled(skill.enabled), [skill.enabled])
  const usable = !skill.problem && !skill.shadowedBy
  return (
    <div className={`skill-row ${usable && enabled ? '' : 'off'}`}>
      <div className="skill-head">
        <span className="provider-name">{skill.name}</span>
        <span className="skill-tags">
          {skill.scripts && <span className="skill-tag" title="Traz código para rodar. Rodar passa pelo run_command, com as regras de aprovação de qualquer comando.">scripts</span>}
          {skill.userOnly && <span className="skill-tag" title="O modelo só usa quando você pede pelo nome.">só quando pedida</span>}
          {skill.files > 0 && <span className="skill-meta">{count(skill.files)}</span>}
        </span>
        {skill.source === 'claudio' && (confirming ? (
          <button className="git-confirm" aria-label={`Confirmar remoção de ${skill.name}`} onBlur={() => setConfirming(false)} onClick={() => void api.skills.remove(skill.name).then(onChanged)} autoFocus>
            Remover
          </button>
        ) : (
          <button className="icon-button" aria-label={`Remover ${skill.name}`} title="Remover" onClick={() => setConfirming(true)}>
            <Trash2 size={13} />
          </button>
        ))}
        {usable && (
          <input
            className="switch"
            type="checkbox"
            role="switch"
            aria-label={`Ativar ${skill.name}`}
            checked={enabled}
            onChange={(event) => {
              setEnabled(event.target.checked)
              void api.skills.setEnabled(skill.source, skill.name, event.target.checked).then(onChanged)
            }}
          />
        )}
      </div>
      <p className="skill-description">{skill.description || 'Sem descrição.'}</p>
      {skill.problem && <p className="result failed">{skill.problem}</p>}
      {skill.shadowedBy && <p className="hint skill-note">Não é usada: a skill de mesmo nome do {SOURCE_NAMES[skill.shadowedBy]} vem antes.</p>}
    </div>
  )
}

function Inspection({ inspection, onDone }: { inspection: SkillInspection; onDone(installed: string[] | null): void }) {
  const installable = inspection.skills.filter((skill) => !skill.problem)
  const [chosen, setChosen] = useState(() => new Set(installable.length <= PRESELECT_UP_TO ? installable.map((skill) => skill.name) : []))
  const [filter, setFilter] = useState('')
  const wanted = filter.trim().toLowerCase()
  const shown = inspection.skills.filter((skill) => !wanted || `${skill.name} ${skill.description} ${skill.path}`.toLowerCase().includes(wanted))
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const toggle = (name: string, on: boolean): void => {
    const next = new Set(chosen)
    if (on) next.add(name)
    else next.delete(name)
    setChosen(next)
  }
  const install = async (): Promise<void> => {
    setBusy(true)
    setProblem(null)
    try {
      onDone(await api.skills.install(inspection.id, [...chosen]))
    } catch (failure) {
      setProblem(remoteErrorMessage(failure))
      setBusy(false)
    }
  }
  return (
    <div className="skill-inspection" aria-label="Skills encontradas">
      <p className="hint">
        {inspection.skills.length === 1 ? 'Encontrada' : `${inspection.skills.length} encontradas`} em <code>{inspection.source}</code>. Leia o que cada uma pede antes de instalar.
        {installable.length > PRESELECT_UP_TO && ' Marque só as que vai usar: cada skill instalada entra na lista de todas as conversas.'}
      </p>
      {inspection.skills.length > FILTER_FROM && (
        <input className="skill-filter" type="search" aria-label="Filtrar skills encontradas" placeholder="Filtrar por nome, descrição ou pasta" value={filter} onChange={(event) => setFilter(event.target.value)} />
      )}
      <div className="provider-list">
        {shown.map((skill) => (
          <div className="skill-row" key={`${skill.path}:${skill.name}`}>
            <label className="skill-head">
              <input type="checkbox" disabled={!!skill.problem} checked={!skill.problem && chosen.has(skill.name)} onChange={(event) => toggle(skill.name, event.target.checked)} aria-label={`Instalar ${skill.name}`} />
              <span className="provider-name">{skill.name}</span>
              <span className="skill-tags">
                {skill.scripts && <span className="skill-tag">scripts</span>}
                {skill.replaces && <span className="skill-tag warn">substitui a instalada</span>}
                {skill.files > 0 && <span className="skill-meta">{count(skill.files)}</span>}
                {skill.path && <span className="skill-meta" title="Pasta na origem">{skill.path}</span>}
              </span>
            </label>
            <p className="skill-description">{skill.description || 'Sem descrição.'}</p>
            {skill.problem && <p className="result failed">{skill.problem}</p>}
            <details className="skill-preview">
              <summary>Ver SKILL.md</summary>
              <pre>{skill.preview}</pre>
            </details>
          </div>
        ))}
      </div>
      {installable.some((skill) => skill.scripts) && (
        <p className="settings-caution">Algumas trazem scripts. Eles rodam no seu computador, pelo run_command, com as mesmas regras de aprovação de qualquer comando. Instale só o que vem de quem você confia.</p>
      )}
      <div className="row-actions">
        <button className="button primary" disabled={busy || chosen.size === 0} onClick={() => void install()}>
          {chosen.size > 1 ? `Instalar ${chosen.size} skills` : 'Instalar'}
        </button>
        <button className="button" disabled={busy} onClick={() => onDone(null)}>Cancelar</button>
        {problem && <span className="result failed">{problem}</span>}
      </div>
    </div>
  )
}

/** Ajustes → Skills: what models can load, where each came from, and installing more. */
export function SkillsTab({ threadId }: { threadId: string | null }) {
  const [skills, setSkills] = useState<SkillInfo[] | null>(null)
  const [inspection, setInspection] = useState<SkillInspection | null>(null)
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [installed, setInstalled] = useState<string[]>([])

  const refresh = useCallback(() => void api.skills.list(threadId).then(setSkills), [threadId])
  useEffect(refresh, [refresh])
  // An inspection left open keeps a clone or an extracted zip in a temporary folder.
  useEffect(() => () => {
    if (inspection) void api.skills.discard(inspection.id)
  }, [inspection])

  const inspect = async (source: Parameters<typeof api.skills.inspect>[0]): Promise<void> => {
    setBusy(true)
    setProblem(null)
    setInstalled([])
    try {
      const found = await api.skills.inspect(source)
      if (found) setInspection(found)
    } catch (failure) {
      setProblem(remoteErrorMessage(failure))
    } finally {
      setBusy(false)
    }
  }

  const finish = (names: string[] | null): void => {
    setInspection(null)
    if (names) {
      setInstalled(names)
      setUrl('')
      refresh()
    }
  }

  const groups = GROUPS.map((group) => ({ ...group, skills: (skills ?? []).filter((skill) => skill.source === group.source) })).filter(
    (group) => group.skills.length > 0 || group.source === 'claudio'
  )

  return (
    <>
      <h2>Skills</h2>
      <p className="lede">
        Uma skill ensina um tipo de tarefa: instruções num <code>SKILL.md</code> e, às vezes, scripts e modelos de arquivo. Funcionam com qualquer modelo, que vê só o nome e a descrição e lê o resto quando a tarefa pede.
      </p>
      {skills !== null && skills.length === 0 && (
        <div className="settings-empty">
          <span className="cost-card-icon"><GraduationCap size={16} aria-hidden /></span>
          <span><strong>Nenhuma skill encontrada</strong><small>Instale uma abaixo. As que você já usa no Claude Code (~/.claude/skills) e no Codex (~/.agents/skills) aparecem aqui sozinhas.</small></span>
        </div>
      )}
      {skills !== null && skills.length > 0 && groups.map((group) => (
        <section className="settings-section" key={group.source} aria-label={group.title}>
          <h3>{group.title}</h3>
          <p className="hint">{group.hint}</p>
          {group.skills.length === 0 ? (
            <p className="hint skill-note">Nenhuma ainda.</p>
          ) : (
            <div className="provider-list">
              {group.skills.map((skill) => <SkillRow key={`${skill.source}:${skill.name}:${skill.dir}`} skill={skill} onChanged={refresh} />)}
            </div>
          )}
        </section>
      ))}

      <div className="settings-card skill-add">
        <div className="settings-card-head">
          <span className="cost-card-icon"><Plus size={16} aria-hidden /></span>
          <div>
            <h3>Instalar skill</h3>
            <p className="hint">Skills do Claude e do Codex usam o mesmo formato. Instale de uma pasta com <code>SKILL.md</code>, de um arquivo <code>.zip</code> ou <code>.skill</code> (o formato que o claude.ai baixa) ou de um repositório Git com várias skills. Você escolhe quais instalar.</p>
          </div>
        </div>
        {inspection ? (
          <Inspection inspection={inspection} onDone={finish} />
        ) : (
          <>
            <div className="row-actions">
              <button className="button" disabled={busy} onClick={() => void inspect({ kind: 'folder' })}><FolderOpen size={14} aria-hidden /> Escolher pasta</button>
              <button className="button" disabled={busy} onClick={() => void inspect({ kind: 'zip' })}><FileArchive size={14} aria-hidden /> Escolher .zip ou .skill</button>
            </div>
            <div className="preset-row skill-catalogs" role="group" aria-label="Catálogos de skills">
              {CATALOGS.map((catalog) => (
                <button className="chip" key={catalog.url} title={catalog.url} disabled={busy} onClick={() => { setUrl(catalog.url); void inspect({ kind: 'git', url: catalog.url }) }}>
                  {catalog.label}
                </button>
              ))}
            </div>
            <form
              className="skill-git"
              onSubmit={(event) => {
                event.preventDefault()
                if (url.trim()) void inspect({ kind: 'git', url })
              }}
            >
              <GitBranch size={14} aria-hidden className="skill-git-icon" />
              <input aria-label="Endereço do repositório de skills" placeholder="https://github.com/dono/skills.git" value={url} spellCheck={false} onChange={(event) => setUrl(event.target.value)} />
              <button className="button" type="submit" disabled={busy || !url.trim()}>{busy ? 'Buscando…' : 'Buscar skills'}</button>
            </form>
          </>
        )}
        {problem && <p className="result failed">{problem}</p>}
        {installed.length > 0 && (
          <p className="result ok">
            {installed.length === 1 ? `Instalada: ${installed[0]}.` : `Instaladas: ${installed.join(', ')}.`} As conversas novas já sabem dela{installed.length === 1 ? '' : 's'}; nas atuais, peça pelo nome.
          </p>
        )}
      </div>
    </>
  )
}
