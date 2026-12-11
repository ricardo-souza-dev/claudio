// Função Vercel: a chave é usada somente nesta requisição e nunca é persistida.
const MAX_BODY = 40000
const BATCH = 40

async function bodyOf(req) {
  if (req.body && typeof req.body === 'object') return req.body
  let text = ''
  for await (const chunk of req) {
    text += chunk
    if (text.length > MAX_BODY) throw new Error('Requisição grande demais.')
  }
  return JSON.parse(text || '{}')
}

function cleanName(value) {
  return typeof value === 'string' ? value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 30) : ''
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método não permitido.' })
  try {
    const body = await bodyOf(req)
    if (body.action === 'generate') {
      const key = typeof body.key === 'string' ? body.key.trim() : ''
      const brief = typeof body.brief === 'string' ? body.brief.trim().slice(0, 1500) : ''
      const exclude = Array.isArray(body.exclude) ? body.exclude.map(cleanName).filter(Boolean).slice(-1500) : []
      if (!key || key.length > 300 || brief.length < 10) return res.status(400).json({ error: 'Informe a chave OpenAI e descreva o negócio com pelo menos 10 caracteres.' })
      const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model: 'gpt-4o-mini', temperature: 1, response_format: { type: 'json_object' }, messages: [
          { role: 'system', content: `Você cria nomes de marca em português brasileiro. Gere ${BATCH} opções originais e variadas, curtas, fáceis de pronunciar e escrever, sem espaços, acentos, números ou hífens. Misture palavras inventadas, combinações e variações pouco comuns, porque palavras de dicionário quase nunca têm domínio livre. Para cada uma, crie uma ideia breve (uma frase) e um slogan curto. Não afirme disponibilidade de marca ou domínio. Retorne JSON com nomes: [{nome, ideia, slogan}].` },
          { role: 'user', content: JSON.stringify({ negocio: brief, evitar: exclude }) }
        ] }), signal: AbortSignal.timeout(30000)
      })
      if (!response.ok) return res.status(502).json({ error: 'A OpenAI recusou a solicitação. Confira sua chave, saldo e limites.' })
      const data = await response.json()
      let parsed
      try { parsed = JSON.parse(data.choices?.[0]?.message?.content || '{}') } catch { parsed = {} }
      const seen = new Set(exclude)
      const names = (Array.isArray(parsed.nomes) ? parsed.nomes : []).slice(0, BATCH * 2).flatMap(item => {
        const name = cleanName(item?.nome)
        if (!/^[a-z]{4,20}$/.test(name) || seen.has(name)) return []
        seen.add(name)
        return [{ name, idea: String(item.ideia || '').slice(0, 200), slogan: String(item.slogan || '').slice(0, 90) }]
      }).slice(0, BATCH)
      return res.status(200).json({ names })
    }
    if (body.action === 'check') {
      const name = cleanName(body.name)
      if (!/^[a-z]{4,20}$/.test(name)) return res.status(400).json({ error: 'Nome inválido.' })
      const hosts = { 'com.br': `https://rdap.registro.br/domain/${name}.com.br`, com: `https://rdap.verisign.com/com/v1/domain/${name}.com`, ai: `https://rdap.identitydigital.services/rdap/domain/${name}.ai` }
      const entries = await Promise.all(Object.entries(hosts).map(async ([tld, url]) => {
        try {
          const response = await fetch(url, { headers: { Accept: 'application/rdap+json' }, signal: AbortSignal.timeout(7000) })
          return [tld, response.status === 404 ? 'livre' : response.status === 200 ? 'ocupado' : 'indisponível']
        } catch { return [tld, 'indisponível'] }
      }))
      return res.status(200).json({ domains: Object.fromEntries(entries), checkedAt: new Date().toISOString() })
    }
    return res.status(400).json({ error: 'Ação inválida.' })
  } catch {
    return res.status(500).json({ error: 'Não foi possível concluir. Tente novamente.' })
  }
}
