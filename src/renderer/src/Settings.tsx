import { ArrowLeft, BellRing, Blocks, BookOpen, Brain, ChevronDown, CircleCheck, Cloud, ExternalLink, Laptop, Leaf, Monitor, Moon, Plus, RefreshCw, Search, SlidersHorizontal, Sun, Trash2, Wallet, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { modelKey, type McpStatus, type ModelInfo, type ModelPricing, type Preferences, type Protocol, type ProviderTest, type ProviderView } from '../../shared/types'
import { SKILL_SOURCE_INFO, SKILL_SOURCES, skillKey, usableSkill, validSkillName, type SkillInfo, type SkillOrigin } from '../../shared/skills'
import { formatUsd, remoteErrorMessage } from './format'
import { api } from './store'

import { SpendingTab } from './SpendingTab'
import { Updates } from './Updates'

export type SettingsTab = 'general' | 'providers' | 'plugins' | 'memory' | 'costs'
type Tab = SettingsTab

interface SettingsProps {
  /** The tab it opens on. Providers, by default. */
  initialTab?: SettingsTab
  providers: ProviderView[]
  models: ModelInfo[]
  errors: Record<string, string>
  mcp: McpStatus[]
  prefs: Preferences
  /** The conversation on screen: its project's skills are listed with the person's own. */
  threadId: string | null
  onProviders(providers: ProviderView[]): void
  onMcp(servers: McpStatus[]): void
  onPrefs(patch: Partial<Preferences>): Promise<void>
  onClose(): void
}

const PROTOCOL_NAMES: Record<Protocol, string> = {
  anthropic: 'Anthropic Messages',
  'openai-responses': 'OpenAI Responses',
  'openai-chat': 'Compatível com OpenAI',
  gemini: 'Google Gemini'
}

const MCP_PRESETS: { label: string; note: string; json: unknown }[] = [
  {
    label: 'Chrome (perfil separado)',
    note: 'Abre um Chrome próprio, sem os seus logins. É o jeito mais seguro de começar.',
    json: { mcpServers: { chrome: { command: 'npx', args: ['-y', '@playwright/mcp@latest', '--browser', 'chrome'] } } }
  },
  {
    label: 'Chrome (seus logins)',
    note: 'Usa as abas e os logins do seu Chrome. Instale antes a extensão Playwright MCP Bridge e só permita o que precisar: o modelo agirá nas suas contas.',
    json: { mcpServers: { 'chrome-logado': { command: 'npx', args: ['-y', '@playwright/mcp@latest', '--extension'] } } }
  },
  {
    label: 'Chrome DevTools',
    note: 'Conecta ao Chrome aberto para inspecionar páginas, rede, console e desempenho. Requer uma versão recente do Chrome.',
    json: { mcpServers: { 'chrome-devtools': { command: 'npx', args: ['-y', 'chrome-devtools-mcp@latest', '--autoConnect'] } } }
  },
  { label: 'Claude Code', note: 'Requer o CLI claude instalado', json: { mcpServers: { 'claude-code': { command: 'claude', args: ['mcp', 'serve'] } } } },
  { label: 'Codex', note: 'Requer o CLI codex instalado', json: { mcpServers: { codex: { command: 'codex', args: ['mcp-server'] } } } },
  { label: 'Sistema de arquivos', note: 'Troque o caminho no final', json: { mcpServers: { arquivos: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', 'C:/caminho/da/pasta'] } } } }
]

function firstLine(text: string): string {
  return text.split('\n')[0]
}

function ProviderRow({ provider, models, error, onProviders, onDone }: { provider: ProviderView; models: ModelInfo[]; error?: string; onProviders(list: ProviderView[]): void; onDone(): void }) {
  const count = models.filter((model) => model.provider === provider.id).length
  const [open, setOpen] = useState(false)
  const [key, setKey] = useState('')
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl)
  const [busy, setBusy] = useState(false)
  const [test, setTest] = useState<ProviderTest | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => setBaseUrl(provider.baseUrl), [provider.baseUrl])

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setProblem(null)
    try {
      await work()
    } catch (failure) {
      setProblem(remoteErrorMessage(failure))
    } finally {
      setBusy(false)
    }
  }

  const connected = count > 0
  const state = error ? 'error' : connected ? 'connected' : provider.keySource ? 'idle' : 'off'
  const stateText = error
    ? 'Com erro'
    : connected
      ? `${count} ${count === 1 ? 'modelo' : 'modelos'}`
      : provider.local
        ? 'Não detectado'
        : provider.keySource
          ? 'Chave salva'
          : 'Sem chave'

  const saveAndTest = () =>
    run(async () => {
      if (key.trim()) {
        onProviders(await api.providers.setKey(provider.id, key))
        setKey('')
      }
      if (baseUrl.trim() !== provider.baseUrl) onProviders(await api.providers.setBaseUrl(provider.id, baseUrl))
      setTest(await api.providers.test(provider.id))
      onProviders(await api.providers.list())
    })

  return (
    <div className={`provider${open ? ' open' : ''}`}>
      <button className="provider-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={`provider-mark ${state}`} aria-hidden>
          {provider.local ? <Laptop size={14} /> : provider.name.trim().charAt(0).toUpperCase()}
          <span className={`status-dot ${state}`} />
        </span>
        <span className="provider-name">{provider.name}</span>
        <span className="provider-state">{stateText}</span>
        <ChevronDown size={14} className="provider-chevron" aria-hidden />
      </button>
      {open && (
        <div className="provider-body">
          {provider.keySource === 'env' && <p className="hint">Usando {provider.envKey} do seu ambiente. Uma chave salva aqui tem prioridade.</p>}
          {!provider.local && (
            <label className="field">
              <span>
                Chave de API
                {provider.keyUrl && (
                  <a
                    className="field-link"
                    href={provider.keyUrl}
                    onClick={(event) => {
                      event.preventDefault()
                      void api.system.openExternal(provider.keyUrl!)
                    }}
                  >
                    Obter uma chave <ExternalLink size={11} aria-hidden />
                  </a>
                )}
              </span>
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={key}
                placeholder={provider.keySource === 'saved' ? '•••••••• salva e criptografada' : 'Cole sua chave'}
                onChange={(event) => setKey(event.target.value)}
              />
            </label>
          )}
          <label className="field">
            <span>Endereço</span>
            <input spellCheck={false} value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} />
          </label>
          <div className="row-actions">
            <button className="button primary" disabled={busy} onClick={() => void saveAndTest()}>
              {busy ? 'Conectando…' : key.trim() ? 'Salvar e conectar' : 'Testar conexão'}
            </button>
            {provider.keySource === 'saved' && (
              <button className="button quiet" disabled={busy} onClick={() => void run(async () => onProviders(await api.providers.setKey(provider.id, null)))}>
                Remover chave
              </button>
            )}
            {provider.custom && (
              <button className="button quiet" disabled={busy} onClick={() => void run(async () => onProviders(await api.providers.removeCustom(provider.id)))}>
                Remover provedor
              </button>
            )}
            {test?.ok && <span className="result ok">Conectado: {test.count} modelos</span>}
          </div>
          {test?.ok && (
            <button className="button start-chat" onClick={onDone}>
              Começar a conversar
            </button>
          )}
          {(test?.error || problem || error) && <p className="result failed">{firstLine(problem ?? test?.error ?? error ?? '')}</p>}
        </div>
      )}
    </div>
  )
}

function CustomProviderForm({ onProviders }: { onProviders(list: ProviderView[]): void }) {
  const [name, setName] = useState('')
  const [protocol, setProtocol] = useState<Protocol>('openai-chat')
  const [baseUrl, setBaseUrl] = useState('')
  const [key, setKey] = useState('')
  const [problem, setProblem] = useState<string | null>(null)

  const add = async (): Promise<void> => {
    setProblem(null)
    try {
      onProviders(await api.providers.addCustom({ name, protocol, baseUrl, key }))
      setName('')
      setBaseUrl('')
      setKey('')
    } catch (failure) {
      setProblem(remoteErrorMessage(failure))
    }
  }

  return (
    <div className="custom-form settings-card">
      <div className="settings-card-head">
        <span className="cost-card-icon"><Plus size={16} aria-hidden /></span>
        <div>
          <h3>Adicionar outro provedor</h3>
          <p className="hint">Qualquer serviço que fale um destes protocolos funciona aqui, inclusive gateways da sua empresa.</p>
        </div>
      </div>
      <div className="form-grid">
        <label className="field">
          <span>Nome</span>
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Meu gateway" />
        </label>
        <label className="field">
          <span>Protocolo</span>
          <select value={protocol} onChange={(event) => setProtocol(event.target.value as Protocol)}>
            {Object.entries(PROTOCOL_NAMES).map(([value, label]) => (
              <option value={value} key={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Endereço</span>
          <input spellCheck={false} value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://exemplo.com/v1" />
        </label>
        <label className="field">
          <span>Chave de API (opcional)</span>
          <input type="password" autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} />
        </label>
      </div>
      <div className="row-actions">
        <button className="button" disabled={!name.trim() || !baseUrl.trim()} onClick={() => void add()}>
          Adicionar
        </button>
        {problem && <span className="result failed">{problem}</span>}
      </div>
    </div>
  )
}

function ProvidersTab({ providers, models, errors, onProviders, onClose }: Pick<SettingsProps, 'providers' | 'models' | 'errors' | 'onProviders' | 'onClose'>) {
  const row = (provider: ProviderView) => <ProviderRow key={provider.id} provider={provider} models={models} error={errors[provider.id]} onProviders={onProviders} onDone={onClose} />
  const cloud = providers.filter((provider) => !provider.local && !provider.custom)
  const local = providers.filter((provider) => provider.local)
  const custom = providers.filter((provider) => provider.custom)
  const connected = providers.filter((provider) => models.some((model) => model.provider === provider.id)).length
  const failing = providers.filter((provider) => errors[provider.id]).length
  return (
    <>
      <h2>Provedores</h2>
      <p className="lede">Cada modelo vem direto da API do provedor, então a lista se atualiza sozinha. As chaves ficam criptografadas neste computador e só vão para o provedor delas.</p>
      <dl className="settings-stats" aria-label="Resumo dos provedores">
        <div><dt>Conectados</dt><dd>{connected}<small> de {providers.length}</small></dd></div>
        <div><dt>Modelos disponíveis</dt><dd>{models.length}</dd></div>
        <div className={failing > 0 ? 'bad' : ''}><dt>Com erro</dt><dd>{failing}</dd></div>
      </dl>
      <section className="settings-section">
        <h3>Na nuvem</h3>
        <div className="provider-list">{cloud.map(row)}</div>
      </section>
      <section className="settings-section">
        <h3>Na sua máquina</h3>
        <div className="provider-list">{local.map(row)}</div>
      </section>
      {custom.length > 0 && (
        <section className="settings-section">
          <h3>Seus provedores</h3>
          <div className="provider-list">{custom.map(row)}</div>
        </section>
      )}
      <CustomProviderForm onProviders={onProviders} />
    </>
  )
}

type PluginFilter = 'all' | 'connectors' | 'skills'

/**
 * Ajustes → Plugins: connectors (MCP servers) and skills, as in ADR 0007. The catalog, the login
 * and installed plugins come in later phases; for now a connector is added by its JSON.
 */
function PluginsTab({ mcp, onMcp, prefs, onPrefs, threadId }: Pick<SettingsProps, 'mcp' | 'onMcp' | 'prefs' | 'onPrefs' | 'threadId'>) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<PluginFilter>('all')
  const [adding, setAdding] = useState<'mcp' | 'skill' | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [skills, setSkills] = useState<SkillInfo[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  const reload = useCallback(async (): Promise<void> => {
    try {
      setSkills(await api.skills.list(threadId))
    } catch (failure) {
      setProblem(remoteErrorMessage(failure))
    }
  }, [threadId])
  useEffect(() => {
    void reload()
  }, [reload, prefs.disabledSkills, prefs.skillSources])

  const wanted = query.trim().toLowerCase()
  const matches = (...texts: string[]): boolean => !wanted || texts.some((text) => text.toLowerCase().includes(wanted))
  const servers = mcp.filter((server) => matches(server.name, server.target))
  const shownSkills = (skills ?? []).filter((skill) => matches(skill.name, skill.description))
  const add = (what: 'mcp' | 'skill'): void => {
    setAdding(what)
    setMenuOpen(false)
  }

  return (
    <>
      <h2>Plugins</h2>
      <p className="lede">Conectores dão aos modelos as ferramentas dos seus serviços, e skills ensinam como você faz uma tarefa. Tudo aqui vale para qualquer modelo, mesmo os que não têm MCP nem skills próprios.</p>
      <div className="plugins-toolbar">
        <label className="plugins-search">
          <Search size={13} aria-hidden />
          <input aria-label="Procurar" placeholder="Procurar" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <div className="segmented" role="group" aria-label="Mostrar">
          {([['all', 'Todos', null], ['connectors', 'Conectores', mcp.length], ['skills', 'Skills', skills?.length ?? 0]] as const).map(([id, label, count]) => (
            <button key={id} className={filter === id ? 'on' : ''} aria-pressed={filter === id} onClick={() => setFilter(id)}>
              {label}{count !== null && <span className="segmented-count">{count}</span>}
            </button>
          ))}
        </div>
        <div
          className="plugins-add"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setMenuOpen(false)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && menuOpen) {
              event.stopPropagation()
              setMenuOpen(false)
            }
          }}
        >
          <button className="button" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
            Adicionar <ChevronDown size={13} aria-hidden />
          </button>
          {menuOpen && (
            <div className="plugins-add-menu" role="menu">
              <button role="menuitem" onClick={() => add('mcp')}>
                <Blocks size={15} aria-hidden />
                <span><strong>Servidor MCP</strong><small>Um atalho pronto, ou o JSON de outro cliente MCP</small></span>
              </button>
              <button role="menuitem" onClick={() => add('skill')}>
                <BookOpen size={15} aria-hidden />
                <span><strong>Nova skill</strong><small>Um SKILL.md na pasta do Claudio, aberto no seu editor</small></span>
              </button>
            </div>
          )}
        </div>
      </div>

      {adding === 'mcp' && <McpAddCard onMcp={onMcp} onClose={() => setAdding(null)} />}
      {adding === 'skill' && (
        <NewSkillCard
          onClose={() => setAdding(null)}
          onCreated={() => {
            setAdding(null)
            void reload()
          }}
        />
      )}
      {problem && <p className="result failed">{problem}</p>}

      {filter !== 'skills' && (
        <section className="plugins-group" aria-label="Conectores">
          <div className="plugins-group-label">Conectores <span className="count">{mcp.length}</span></div>
          <ConnectorList servers={servers} total={mcp.length} onMcp={onMcp} onAdd={() => add('mcp')} />
        </section>
      )}
      {filter !== 'connectors' && (
        <section className="plugins-group" aria-label="Skills">
          <div className="plugins-group-label">
            Skills <span className="count">{skills?.length ?? 0}</span>
            <span className="aside">O índice entra nas conversas novas; pelo menu /, a skill vale na hora</span>
          </div>
          <SkillList skills={skills} shown={shownSkills} prefs={prefs} onPrefs={onPrefs} threadId={threadId} onProblem={setProblem} onAdd={() => add('skill')} />
          <SkillFolders skills={skills ?? []} prefs={prefs} onPrefs={onPrefs} />
        </section>
      )}
    </>
  )
}

function ConnectorList({ servers, total, onMcp, onAdd }: { servers: McpStatus[]; total: number; onMcp(servers: McpStatus[]): void; onAdd(): void }) {
  if (total === 0) {
    return (
      <div className="settings-empty">
        <span className="cost-card-icon"><Blocks size={16} aria-hidden /></span>
        <span><strong>Nenhum conector</strong><small>Um servidor MCP conectado aqui fica disponível para todos os modelos. Cada uso pede a sua confirmação.</small></span>
        <button className="button" onClick={onAdd}>Adicionar servidor MCP</button>
      </div>
    )
  }
  if (servers.length === 0) return <p className="hint">Nenhum conector com esse nome.</p>
  return (
        <div className="provider-list">
          {servers.map((server) => (
            <div className="mcp-server" key={server.name}>
              <div className="mcp-head">
                <span className={`status-dot ${server.status === 'connected' ? 'connected' : server.status === 'error' ? 'error' : 'idle'}`} aria-hidden />
                <span className="provider-name">{server.name}</span>
                <span className="provider-state">
                  {server.status === 'connected' ? `${server.tools.length} ${server.tools.length === 1 ? 'ferramenta' : 'ferramentas'}` : server.status === 'connecting' ? 'Conectando…' : 'Com erro'}
                </span>
                <button className="icon-button" aria-label={`Reconectar ${server.name}`} title="Reconectar" onClick={() => void api.mcp.reconnect(server.name).then(onMcp)}>
                  <RefreshCw size={13} />
                </button>
                <button className="icon-button" aria-label={`Remover ${server.name}`} title="Remover" onClick={() => void api.mcp.remove(server.name).then(onMcp)}>
                  <Trash2 size={13} />
                </button>
              </div>
              <code className="mcp-target">{server.target}</code>
              {server.secretNames.length > 0 && <p className="hint">Segredos guardados: {server.secretNames.join(', ')}</p>}
              {server.error && <p className="result failed">{server.error}</p>}
            </div>
          ))}
        </div>
  )
}

function McpAddCard({ onMcp, onClose }: { onMcp(servers: McpStatus[]): void; onClose(): void }) {
  const [json, setJson] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [presetNote, setPresetNote] = useState<string | null>(null)

  const add = async (): Promise<void> => {
    setProblem(null)
    try {
      onMcp(await api.mcp.add(json))
      setJson('')
    } catch (failure) {
      setProblem(remoteErrorMessage(failure))
    }
  }

  return (
      <div className="settings-card mcp-add">
      <div className="settings-card-head">
        <span className="cost-card-icon"><Plus size={16} aria-hidden /></span>
        <div>
          <h3>Adicionar servidor MCP</h3>
          <p className="hint">Cole o mesmo JSON que você usaria em outros clientes MCP. Só adicione servidores em que confia: eles rodam com as suas permissões.</p>
        </div>
        <button className="icon-button card-close" aria-label="Fechar" title="Fechar" onClick={onClose}><X size={14} /></button>
      </div>
      <div className="preset-row">
        {MCP_PRESETS.map((preset) => (
          <button
            className="chip"
            key={preset.label}
            title={preset.note}
            onClick={() => {
              setJson(JSON.stringify(preset.json, null, 2))
              setPresetNote(preset.note)
            }}
          >
            {preset.label}
          </button>
        ))}
      </div>
      {presetNote && <p className="hint preset-note">{presetNote}</p>}
      <p className="settings-caution">No navegador, uma página pode tentar dar ordens ao modelo. Por isso, cada ação pede a sua confirmação.</p>
      <textarea
        className="json-input"
        aria-label="Configuração MCP em JSON"
        spellCheck={false}
        rows={7}
        value={json}
        placeholder={'{\n  "mcpServers": {\n    "meu-servidor": { "command": "npx", "args": ["-y", "pacote"] }\n  }\n}'}
        onChange={(event) => setJson(event.target.value)}
      />
      <div className="row-actions">
        <button className="button primary" disabled={!json.trim()} onClick={() => void add()}>
          Conectar
        </button>
        {problem && <span className="result failed">{problem}</span>}
      </div>
      </div>
  )
}

function NewSkillCard({ onCreated, onClose }: { onCreated(): void; onClose(): void }) {
  const [name, setName] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const valid = validSkillName(name)
  const create = async (): Promise<void> => {
    setBusy(true)
    setProblem(null)
    try {
      await api.skills.create(name)
      onCreated()
    } catch (failure) {
      setProblem(remoteErrorMessage(failure))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="settings-card new-skill">
      <div className="settings-card-head">
        <span className="cost-card-icon"><BookOpen size={16} aria-hidden /></span>
        <div>
          <h3>Nova skill</h3>
          <p className="hint">O Claudio cria <code>{name || 'nome'}/SKILL.md</code> na pasta dele e abre no seu editor. Descreva o que a skill faz e quando usar: é isso que os modelos leem para decidir.</p>
        </div>
        <button className="icon-button card-close" aria-label="Fechar" title="Fechar" onClick={onClose}><X size={14} /></button>
      </div>
      <form className="row-actions" onSubmit={(event) => {
        event.preventDefault()
        if (valid && !busy) void create()
      }}>
        <input className="skill-name-input" aria-label="Nome da skill" placeholder="revisar-pr" spellCheck={false} value={name} onChange={(event) => setName(event.target.value.toLowerCase())} />
        <button className="button primary" type="submit" disabled={!valid || busy}>Criar e abrir</button>
        {name && !valid && <span className="hint">Use letras minúsculas, números e hífens.</span>}
        {problem && <span className="result failed">{problem}</span>}
      </form>
    </div>
  )
}

const ORIGIN_LABELS: Record<SkillOrigin, string> = { user: 'Você', project: 'Projeto' }

function SkillList({ skills, shown, prefs, onPrefs, threadId, onProblem, onAdd }: {
  skills: SkillInfo[] | null
  shown: SkillInfo[]
  prefs: Preferences
  onPrefs(patch: Partial<Preferences>): Promise<void>
  threadId: string | null
  onProblem(problem: string | null): void
  onAdd(): void
}) {
  // The switch moves on the click; the saved preference follows a moment later.
  const [disabled, setDisabled] = useState(prefs.disabledSkills ?? [])
  useEffect(() => setDisabled(prefs.disabledSkills ?? []), [prefs.disabledSkills])
  if (skills === null) return <p className="hint">Procurando skills…</p>
  if (skills.length === 0) {
    return (
      <div className="settings-empty">
        <span className="cost-card-icon"><BookOpen size={16} aria-hidden /></span>
        <span><strong>Nenhuma skill</strong><small>O Claudio lê as skills do Claude Code e do Codex, e as da pasta <code>.claude/skills</code> ou <code>.agents/skills</code> do projeto.</small></span>
        <button className="button" onClick={onAdd}>Nova skill</button>
      </div>
    )
  }
  if (shown.length === 0) return <p className="hint">Nenhuma skill com esse nome.</p>
  const toggle = (skill: SkillInfo, on: boolean): void => {
    const key = skillKey(skill)
    const next = on ? disabled.filter((entry) => entry !== key) : [...disabled, key]
    setDisabled(next)
    void onPrefs({ disabledSkills: next })
  }
  const open = (skill: SkillInfo): void => {
    onProblem(null)
    api.skills.open(threadId, skill.source, skill.name).catch((failure: unknown) => onProblem(remoteErrorMessage(failure)))
  }
  return (
    <div className="provider-list skill-list">
      {shown.map((skill) => {
        const folderOn = prefs.skillSources?.[skill.source] !== false
        const { origin, label } = SKILL_SOURCE_INFO[skill.source]
        return (
          <div className={`skill-row${usableSkill(skill) ? '' : ' muted'}`} key={skillKey(skill)}>
            <span className="skill-mark" aria-hidden><BookOpen size={15} /></span>
            <div className="skill-body">
              <div className="skill-name">
                <code>{skill.name}</code>
                {skill.problem && <span className="skill-tag warn">Com problema</span>}
                {skill.shadowedBy && <span className="skill-tag">Substituída: {SKILL_SOURCE_INFO[skill.shadowedBy].label}</span>}
                {!skill.modelInvocable && <span className="skill-tag">Só pelo menu /</span>}
                {!skill.userInvocable && <span className="skill-tag">Só o modelo usa</span>}
              </div>
              <div className="skill-desc" title={skill.problem ?? skill.description}>{skill.problem ?? skill.description}</div>
              <div className="skill-meta">
                Skill · {ORIGIN_LABELS[origin]} · <code>{label}</code>
                {skill.argumentHint && <> · <code>/{skill.name} {skill.argumentHint}</code></>}
              </div>
            </div>
            <button className="icon-button" aria-label={`Abrir ${skill.name}`} title="Abrir o SKILL.md no seu editor" onClick={() => open(skill)}>
              <ExternalLink size={13} />
            </button>
            <input
              type="checkbox"
              className="switch"
              aria-label={`Usar ${skill.name}`}
              title={folderOn ? undefined : `A pasta ${label} está desligada`}
              checked={!disabled.includes(skillKey(skill)) && folderOn}
              disabled={!folderOn || !!skill.problem}
              onChange={(event) => toggle(skill, event.target.checked)}
            />
          </div>
        )
      })}
    </div>
  )
}

/** Which folders are read. All of them, unless turned off here. */
function SkillFolders({ skills, prefs, onPrefs }: { skills: SkillInfo[]; prefs: Preferences; onPrefs(patch: Partial<Preferences>): Promise<void> }) {
  const [sources, setSources] = useState(prefs.skillSources ?? {})
  useEffect(() => setSources(prefs.skillSources ?? {}), [prefs.skillSources])
  return (
    <details className="skill-folders">
      <summary>Pastas onde o Claudio procura skills</summary>
      <ul>
        {SKILL_SOURCES.map((source) => {
          const { origin, label } = SKILL_SOURCE_INFO[source]
          const count = skills.filter((skill) => skill.source === source).length
          const on = sources[source] !== false
          return (
            <li key={source}>
              <span>
                <code>{source === 'claudio' ? 'Pasta do Claudio' : label}</code>
                <small>{origin === 'user' ? 'Suas, em todo projeto' : 'Do projeto aberto'} · {count} {count === 1 ? 'skill' : 'skills'}</small>
              </span>
              <input
                type="checkbox"
                className="switch"
                aria-label={`Ler ${source === 'claudio' ? 'a pasta do Claudio' : label}`}
                checked={on}
                onChange={(event) => {
                  const next = { ...sources, [source]: event.target.checked }
                  setSources(next)
                  void onPrefs({ skillSources: next })
                }}
              />
            </li>
          )
        })}
      </ul>
    </details>
  )
}

const MAX_PRICE_ROWS = 40

/** One click for the common limits; 0 turns the warning off. */
const WARN_PRESETS = [0.25, 0.5, 1, 2, 5, 0]

const parsePrice = (text: string): number | null => {
  if (text.trim() === '') return null
  const value = Number(text.replace(',', '.'))
  return Number.isFinite(value) && value >= 0 ? value : Number.NaN
}

function PriceRow({ model, typed, onSave, onRemove }: { model: ModelInfo; typed: ModelPricing | undefined; onSave(pricing: ModelPricing): void; onRemove(): void }) {
  const [input, setInput] = useState(typed ? String(typed.input) : '')
  const [output, setOutput] = useState(typed ? String(typed.output) : '')
  const [cacheRead, setCacheRead] = useState(typed?.cacheRead !== undefined ? String(typed.cacheRead) : '')
  const [problem, setProblem] = useState<string | null>(null)
  const label = `${model.providerName} · ${model.label}`
  const dirty = input !== (typed ? String(typed.input) : '') || output !== (typed ? String(typed.output) : '') || cacheRead !== (typed?.cacheRead !== undefined ? String(typed.cacheRead) : '')
  const save = (): void => {
    const [i, o, c] = [parsePrice(input), parsePrice(output), parsePrice(cacheRead)]
    if (i === null || o === null || Number.isNaN(i) || Number.isNaN(o) || Number.isNaN(c)) {
      setProblem('Informe entrada e saída, com números a partir de zero.')
      return
    }
    setProblem(null)
    onSave({ input: i, output: o, ...(c !== null ? { cacheRead: c } : {}) })
  }
  return (
    <li className={`price-row ${typed ? 'typed' : ''}`}>
      <div className="price-head">
        <span className="price-model" title={model.id}>
          <span className="price-provider">{model.providerName}</span>
          <span className="price-name">{model.label}</span>
        </span>
        <span className={`price-state ${typed ? 'ok' : 'missing'}`}>{typed ? 'Preço digitado' : 'Sem preço'}</span>
      </div>
      <div className="price-fields">
        {([['Entrada', input, setInput, undefined], ['Saída', output, setOutput, undefined], ['Cache lido', cacheRead, setCacheRead, 'opcional']] as const).map(([name, value, setValue, placeholder]) => (
          <label key={name}>
            {name}
            <span className="money-input">
              <span aria-hidden>$</span>
              <input aria-label={`${name} de ${label}`} inputMode="decimal" placeholder={placeholder ?? '0,00'} value={value} onChange={(event) => setValue(event.target.value)} />
            </span>
          </label>
        ))}
        <div className="price-actions">
          <button className={`button ${dirty ? 'primary' : ''}`} aria-label={`Salvar preço de ${label}`} onClick={save}>Salvar</button>
          {typed && <button className="button quiet" aria-label={`Remover preço de ${label}`} onClick={onRemove}>Remover</button>}
        </div>
      </div>
      {problem && <span className="result failed price-problem">{problem}</span>}
    </li>
  )
}

/** Prices typed by hand, for models the public catalog doesn't know (many COM4 and custom-provider models). */
function PriceEditor({ models, prefs, onPrefs }: Pick<SettingsProps, 'models' | 'prefs' | 'onPrefs'>) {
  const [filter, setFilter] = useState('')
  const overrides = prefs.priceOverrides ?? {}
  const needle = filter.trim().toLowerCase()
  const candidates = models
    .filter((model) => !model.pricing || overrides[modelKey(model)])
    .filter((model) => !needle || `${model.providerName} ${model.label} ${model.id}`.toLowerCase().includes(needle))
  const shown = candidates.slice(0, MAX_PRICE_ROWS)
  const set = (model: ModelInfo, pricing: ModelPricing | null): void => {
    const next = { ...overrides }
    if (pricing) next[modelKey(model)] = pricing
    else delete next[modelKey(model)]
    void onPrefs({ priceOverrides: next })
  }
  const missing = models.filter((model) => !model.pricing).length
  const typedCount = models.filter((model) => overrides[modelKey(model)]).length
  return (
    <section className="cost-section">
      <div className="cost-section-head">
        <div>
          <h3>Preços dos modelos</h3>
          <p className="hint">Em dólares por milhão de tokens, como o provedor publica. O preço digitado vale mais que o do catálogo.</p>
        </div>
        <div className="price-counts">
          {missing > 0 && <span className="price-state missing">{missing} sem preço</span>}
          {typedCount > 0 && <span className="price-state ok">{typedCount} {typedCount === 1 ? 'digitado' : 'digitados'}</span>}
        </div>
      </div>
      <p className="cost-why">
        O catálogo público não conhece todos os modelos, como boa parte dos do COM4. Sem preço, o custo da conversa fica parcial e o Automático não considera o modelo.
      </p>
      {candidates.length === 0 && !needle ? (
        <p className="price-done"><CircleCheck size={15} aria-hidden />Todos os modelos conectados já têm preço.</p>
      ) : (
        <>
          <label className="price-search">
            <Search size={14} aria-hidden />
            <input aria-label="Filtrar modelos" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Filtrar por modelo ou provedor" />
          </label>
          {shown.length === 0 ? (
            <p className="hint">Nenhum modelo sem preço com esse nome.</p>
          ) : (
            <ul className="price-list">
              {shown.map((model) => (
                <PriceRow key={modelKey(model)} model={model} typed={overrides[modelKey(model)]} onSave={(pricing) => set(model, pricing)} onRemove={() => set(model, null)} />
              ))}
            </ul>
          )}
          {candidates.length > shown.length && <p className="hint">Mostrando {shown.length} de {candidates.length}. Use o filtro para achar os outros.</p>}
        </>
      )}
    </section>
  )
}

function CostsTab({ models, prefs, onPrefs }: Pick<SettingsProps, 'models' | 'prefs' | 'onPrefs'>) {
  const [warn, setWarn] = useState(String(prefs.warnCostUsd))
  const parsed = Number(warn.replace(',', '.'))
  const valid = warn.trim() !== '' && Number.isFinite(parsed) && parsed >= 0
  const economy = (prefs.performanceProfile ?? (prefs.economyMode ? 'economy' : 'balanced')) === 'economy'
  const choose = (value: number): void => {
    setWarn(String(value))
    void onPrefs({ warnCostUsd: value })
  }
  return (
    <>
      <h2>Custos</h2>
      <p className="lede">Quanto você gastou, e logo abaixo o que controla esse gasto.</p>
      <SpendingTab models={models} prefs={prefs} onPrefs={onPrefs} />
      <section className="cost-section">
        <div className="cost-section-head">
          <div>
            <h3>Controles</h3>
            <p className="hint">Para evitar sustos de crédito. As estimativas usam o contexto atual, o preço do catálogo e um tamanho provável de resposta.</p>
          </div>
        </div>
      <div className="cost-cards">
        <label className={`cost-card toggle ${economy ? 'on' : ''}`}>
          <span className="cost-card-icon"><Leaf size={16} aria-hidden /></span>
          <span className="cost-card-body">
            <strong>Modo econômico</strong>
            <small>Prefere modelos baratos no Automático. Você também pode escolher o perfil Equilibrado ou Desempenho na conversa, sem alterar a força manual.</small>
          </span>
          <input className="switch" type="checkbox" role="switch" checked={economy} onChange={(event) => void onPrefs({ economyMode: event.target.checked, performanceProfile: event.target.checked ? 'economy' : 'balanced' })} />
        </label>

        <div className="cost-card">
          <span className="cost-card-icon"><BellRing size={16} aria-hidden /></span>
          <div className="cost-card-body">
            <strong>Aviso antes de mensagens caras</strong>
            <small>{prefs.warnCostUsd > 0 ? `Pergunta antes de enviar quando a estimativa passar de ${formatUsd(prefs.warnCostUsd)}.` : 'Desligado: nenhuma mensagem pede confirmação pelo custo.'}</small>
            <div className="warn-controls">
              <label className="money-input large">
                <span aria-hidden>US$</span>
                <input
                  aria-label="Avisar antes de uma mensagem estimada acima de"
                  inputMode="decimal"
                  value={warn}
                  onChange={(event) => setWarn(event.target.value)}
                  onBlur={() => {
                    if (valid && parsed !== prefs.warnCostUsd) void onPrefs({ warnCostUsd: parsed })
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && valid) void onPrefs({ warnCostUsd: parsed })
                  }}
                />
              </label>
              <div className="warn-presets" role="group" aria-label="Valores comuns">
                {WARN_PRESETS.map((value) => (
                  <button key={value} className={prefs.warnCostUsd === value ? 'on' : ''} aria-pressed={prefs.warnCostUsd === value} onClick={() => choose(value)}>
                    {value === 0 ? 'Desligado' : formatUsd(value)}
                  </button>
                ))}
              </div>
              <button className="button" disabled={!valid || parsed === prefs.warnCostUsd} onClick={() => void onPrefs({ warnCostUsd: parsed })}>
                Salvar limite
              </button>
            </div>
            {!valid && <p className="result failed">Informe um valor maior ou igual a zero.</p>}
            <small className="cost-note">O padrão recomendado é US$ 1 por mensagem.</small>
          </div>
        </div>
      </div>
      </section>
      <PriceEditor models={models} prefs={prefs} onPrefs={onPrefs} />
    </>
  )
}

const THEMES = [
  { value: 'light', label: 'Claro', Icon: Sun },
  { value: 'dark', label: 'Escuro', Icon: Moon },
  { value: 'system', label: 'Sistema', Icon: Monitor }
] as const

function GeneralTab({ prefs, onPrefs }: Pick<SettingsProps, 'prefs' | 'onPrefs'>) {
  return (
    <>
      <h2>Geral</h2>
      <p className="lede">Aparência, avisos e a versão do Claudio neste computador.</p>

      <section className="settings-section">
        <h3>Aparência</h3>
        <div className="theme-choices" role="group" aria-label="Tema">
          {THEMES.map(({ value, label, Icon }) => (
            <button key={value} className={`theme-choice ${value} ${prefs.theme === value ? 'on' : ''}`} aria-pressed={prefs.theme === value} onClick={() => void onPrefs({ theme: value })}>
              <span className="theme-preview" aria-hidden>
                <span className="theme-preview-side" />
                <span className="theme-preview-main"><span /><span /><span /></span>
              </span>
              <span className="theme-choice-label"><Icon size={14} aria-hidden />{label}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="settings-section">
        <h3>Notificações</h3>
        <label className={`cost-card toggle ${prefs.notifications !== false ? 'on' : ''}`}>
          <span className="cost-card-icon"><BellRing size={16} aria-hidden /></span>
          <span className="cost-card-body">
            <strong>Avisar quando eu precisar voltar</strong>
            <small>Mostra uma notificação do sistema quando uma conversa pede aprovação, faz uma pergunta, termina ou para com erro, e só se a janela do Claudio não estiver na frente. A notificação traz o título da conversa e uma frase fixa, nunca o conteúdo.</small>
          </span>
          <input className="switch" type="checkbox" role="switch" checked={prefs.notifications !== false} onChange={(event) => void onPrefs({ notifications: event.target.checked })} />
        </label>
      </section>

      <section className="settings-section">
        <Updates embedded />
      </section>
    </>
  )
}

function MemoryTab({ prefs, onPrefs }: Pick<SettingsProps, 'prefs' | 'onPrefs'>) {
  const [memory, setMemory] = useState(prefs.memory)
  const [saved, setSaved] = useState(false)
  const dirty = memory !== prefs.memory
  return (
    <>
      <h2>Memória</h2>
      <p className="lede">O que você escrever aqui vai para todos os modelos, em toda conversa nova.</p>
      <div className="settings-card memory-card">
      <div className="memory-head">
        <span className="memory-label"><Brain size={14} aria-hidden />Memória global</span>
        <span className="memory-count">{memory.length.toLocaleString('pt-BR')} caracteres</span>
      </div>
      <textarea
        className="memory-input"
        aria-label="Memória global"
        rows={12}
        value={memory}
        placeholder="Ex.: Trabalho com TypeScript. Prefiro respostas curtas, em português."
        onChange={(event) => {
          setMemory(event.target.value)
          setSaved(false)
        }}
      />
      <div className="row-actions">
        <button
          className="button primary"
          disabled={!dirty}
          onClick={() =>
            void onPrefs({ memory }).then(() => {
              setSaved(true)
            })
          }
        >
          Salvar
        </button>
        {saved && !dirty && <span className="result ok">Salvo. Vale a partir da próxima conversa.</span>}
        {dirty && <span className="memory-dirty">Alterações não salvas</span>}
      </div>
      </div>
      <section className="settings-section">
        <h3>Também entram junto</h3>
        <p className="hint">Estes arquivos da pasta do projeto vão no início de cada conversa, então instruções escritas para uma ferramenta passam a valer para todos os modelos.</p>
        <ul className="memory-files">
          {['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', '.cursorrules'].map((name) => <li key={name}><code>{name}</code></li>)}
        </ul>
      </section>
    </>
  )
}

export function Settings(props: SettingsProps) {
  const [tab, setTab] = useState<Tab>(props.initialTab ?? 'providers')
  const { onClose } = props
  const unpriced = props.models.filter((model) => !model.pricing && !props.prefs.priceOverrides?.[modelKey(model)]).length
  const failing = Object.keys(props.errors).length
  const failingServers = props.mcp.filter((server) => server.status === 'error').length

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const tabs: [Tab, string, typeof Cloud][] = [
    ['general', 'Geral', SlidersHorizontal],
    ['providers', 'Provedores', Cloud],
    ['plugins', 'Plugins', Blocks],
    ['memory', 'Memória', Brain],
    ['costs', 'Custos', Wallet]
  ]
  // A small mark where something waits: a provider or server failing, models without a price.
  const marks: Partial<Record<Tab, string>> = {
    ...(failing > 0 ? { providers: 'Com erro' } : {}),
    ...(failingServers > 0 ? { plugins: 'Conector com erro' } : {}),
    ...(unpriced > 0 ? { costs: `${unpriced} sem preço` } : {})
  }

  return (
    <div className="settings" role="dialog" aria-modal="true" aria-label="Ajustes">
      <nav className="settings-nav">
        <div className="settings-top">
          <button className="settings-back" onClick={onClose} title="Voltar (Esc)">
            <ArrowLeft size={14} aria-hidden /> Voltar à conversa
          </button>
        </div>
        <div className="settings-title">Ajustes</div>
        {tabs.map(([id, label, Icon]) => (
          <button key={id} className={tab === id ? 'on' : ''} aria-current={tab === id} onClick={() => setTab(id)}>
            <Icon size={15} className="settings-nav-icon" aria-hidden />
            {label}
            {marks[id] && <span className={`settings-nav-mark ${id === 'providers' || id === 'plugins' ? 'error' : ''}`} title={marks[id]} aria-hidden />}
          </button>
        ))}
      </nav>
      <div className="settings-content">
        <div className="settings-page">
          {tab === 'general' && <GeneralTab prefs={props.prefs} onPrefs={props.onPrefs} />}
          {tab === 'providers' && <ProvidersTab providers={props.providers} models={props.models} errors={props.errors} onProviders={props.onProviders} onClose={onClose} />}
          {tab === 'plugins' && <PluginsTab mcp={props.mcp} onMcp={props.onMcp} prefs={props.prefs} onPrefs={props.onPrefs} threadId={props.threadId} />}
          {tab === 'memory' && <MemoryTab prefs={props.prefs} onPrefs={props.onPrefs} />}
          {tab === 'costs' && <CostsTab models={props.models} prefs={props.prefs} onPrefs={props.onPrefs} />}
        </div>
      </div>
    </div>
  )
}
