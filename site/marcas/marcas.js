const $ = (selector) => document.querySelector(selector)
const storageKey = 'claudio-brand-generator-v1'
let stored = { saved: [], seen: [] }
try {
  const value = JSON.parse(localStorage.getItem(storageKey) || '{}')
  if (Array.isArray(value.saved)) stored.saved = value.saved.filter(x => x && typeof x.name === 'string')
  if (Array.isArray(value.seen)) stored.seen = value.seen.filter(x => typeof x === 'string')
} catch { /* Navegação privada ou armazenamento indisponível. */ }
const TARGET = 200
const MAX_ATTEMPTS = 8
let rows = []
let stopping = false
let running = false
const status = $('#status')
// The round lists only names whose .com and .com.br were both confirmed free. Names still being
// checked, taken or with a failed lookup stay out; the failed ones are counted in the status.
const requiredFree = ['com', 'com.br']
const isFree = item => requiredFree.every(tld => item.domains?.[tld] === 'livre')
const isUnconfirmed = item => Boolean(item.domains) && !isFree(item) && !requiredFree.some(tld => item.domains[tld] === 'ocupado')
const persist = () => {
  try { localStorage.setItem(storageKey, JSON.stringify(stored)) }
  catch { status.textContent = 'Não foi possível salvar neste navegador. Sua seleção pode ser perdida.' }
}
const el = (tag, className, text) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}
async function request(data) {
  const response = await fetch('/api/marcas', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(result.error || 'Não foi possível concluir a solicitação.')
  return result
}
function renderRow(item, saved) {
  const card = el('article', 'name-row')
  const heading = el('div', 'name-heading')
  heading.append(el('h3', '', item.name))
  card.append(heading)
  if (item.slogan) card.append(el('p', 'slogan', `“${item.slogan}”`))
  if (item.idea) card.append(el('p', '', item.idea))
  const domains = el('div', 'domains')
  if (item.domains) {
    for (const tld of ['com.br', 'com', 'ai']) {
      const value = item.domains[tld] || 'indisponível'
      domains.append(el('span', `domain ${value === 'livre' ? 'free' : value === 'ocupado' ? 'busy' : ''}`, `.${tld} · ${value}`))
    }
  } else domains.append(el('span', 'domain', item.checking ? 'Consultando domínios…' : 'Domínios não consultados'))
  card.append(domains)
  if (item.checkedAt) card.append(el('p', '', `Consultado em ${new Date(item.checkedAt).toLocaleString('pt-BR')}. Pode mudar.`))
  const actions = el('div', 'row-actions')
  const button = el('button', 'text-button', saved ? 'Remover da seleção' : stored.saved.some(x => x.name === item.name) ? 'Salvo na seleção' : 'Salvar nome')
  button.type = 'button'
  if (!saved && stored.saved.some(x => x.name === item.name)) button.disabled = true
  button.addEventListener('click', () => {
    if (saved) stored.saved = stored.saved.filter(x => x.name !== item.name)
    else stored.saved.push({ ...item, checking: false })
    persist(); render()
  })
  actions.append(button)
  const inpi = el('a', 'text-button', 'Consultar INPI ↗')
  inpi.href = 'https://busca.inpi.gov.br/pePI/'; inpi.target = '_blank'; inpi.rel = 'noopener noreferrer'
  actions.append(inpi)
  card.append(actions)
  return card
}
function render() {
  const results = $('#results'); results.replaceChildren()
  const free = rows.filter(isFree)
  if (free.length) free.forEach(item => results.append(renderRow(item, false)))
  else results.append(el('div', 'empty', !rows.length ? 'Suas sugestões aparecem aqui depois da geração.' : running ? 'Procurando nomes com .com e .com.br livres…' : 'Nenhum nome consultado tem .com e .com.br livres. Gere de novo para ver outras opções.'))
  $('#count').textContent = `${free.length} ${free.length === 1 ? 'nome' : 'nomes'}`
  const saved = $('#saved'); saved.replaceChildren()
  if (!stored.saved.length) saved.append(el('div', 'empty', 'Nenhum nome salvo por enquanto.'))
  else stored.saved.forEach(item => saved.append(renderRow(item, true)))
  $('#saved-count').textContent = `${stored.saved.length} ${stored.saved.length === 1 ? 'nome' : 'nomes'}`
}
$('#generator').addEventListener('submit', async (event) => {
  event.preventDefault()
  if (running) return
  running = true; stopping = false
  $('#generate').disabled = true; $('#stop').hidden = false
  status.textContent = 'Criando sugestões com a OpenAI…'
  try {
    // Each request returns up to 40 names; repeat until the round reaches TARGET or the AI stops
    // bringing new ones. Earlier names go in "exclude" so every batch is new.
    rows = []
    let attempts = 0
    while (!stopping && rows.length < TARGET && attempts < MAX_ATTEMPTS) {
      attempts++
      const response = await request({ action: 'generate', key: $('#key').value, brief: $('#brief').value, exclude: [...stored.seen, ...rows.map(x => x.name)] })
      const known = new Set(rows.map(x => x.name))
      const batch = (Array.isArray(response.names) ? response.names : []).filter(x => !known.has(x.name))
      if (!batch.length) break
      rows.push(...batch.slice(0, TARGET - rows.length))
      status.textContent = `Criando sugestões com a OpenAI: ${rows.length} de ${TARGET}.`
      render()
    }
    if (!rows.length) { status.textContent = 'A IA não trouxe nomes novos. Ajuste a descrição e tente novamente.'; return }
    stored.seen = [...new Set([...stored.seen, ...rows.map(x => x.name)])].slice(-1500)
    persist(); render()
    status.textContent = `Consultando domínios: 0 de ${rows.length}.`
    let next = 0; let done = 0
    const worker = async () => {
      while (!stopping && next < rows.length) {
        const item = rows[next++]
        item.checking = true; render()
        try {
          const result = await request({ action: 'check', name: item.name })
          item.domains = result.domains; item.checkedAt = result.checkedAt
          const saved = stored.saved.find(x => x.name === item.name)
          if (saved) { saved.domains = item.domains; saved.checkedAt = item.checkedAt; persist() }
        } catch { item.domains = { 'com.br': 'indisponível', com: 'indisponível', ai: 'indisponível' } }
        item.checking = false; done++; status.textContent = `Consultando domínios: ${done} de ${rows.length}.`; render()
      }
    }
    await Promise.all(Array.from({ length: 5 }, worker))
    const free = rows.filter(isFree).length
    const unconfirmed = rows.filter(isUnconfirmed).length
    const missing = unconfirmed ? ` Não foi possível confirmar os domínios de ${unconfirmed} ${unconfirmed === 1 ? 'nome' : 'nomes'}.` : ''
    status.textContent = stopping
      ? `Pesquisa interrompida. ${done} de ${rows.length} nomes consultados, ${free} com .com e .com.br livres.${missing}`
      : `Pesquisa concluída. ${free} de ${rows.length} nomes com .com e .com.br livres.${missing} Confira também o INPI antes de escolher.`
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : 'Não foi possível gerar nomes agora.'
  } finally {
    running = false; $('#generate').disabled = false; $('#stop').hidden = true; render()
  }
})
$('#stop').addEventListener('click', () => { stopping = true; status.textContent = 'Parando após as consultas em andamento…' })
render()
