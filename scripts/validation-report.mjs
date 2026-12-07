#!/usr/bin/env node
// Summarizes real-API validation runs without printing any conversation text, file content or
// keys. Usage: node scripts/validation-report.mjs [data dir]   (defaults to CLAUDIO_DATA_DIR)
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

const dir = process.argv[2] ?? process.env.CLAUDIO_DATA_DIR
if (!dir) {
  console.error('Informe a pasta de dados: node scripts/validation-report.mjs <pasta> (ou defina CLAUDIO_DATA_DIR).')
  process.exit(1)
}

const read = async (folder, extension) => {
  const names = await readdir(path.join(dir, folder)).catch(() => [])
  return Promise.all(names.filter((name) => name.endsWith(extension)).map(async (name) => [name.slice(0, -extension.length), await readFile(path.join(dir, folder, name), 'utf8')]))
}

const bump = (map, key, by = 1) => map.set(key, (map.get(key) ?? 0) + by)
const table = (map) => [...map.entries()].sort((a, b) => b[1] - a[1]).map(([key, count]) => `${key}: ${count}`).join(', ') || '—'

const threads = new Map()
for (const [id, text] of await read('threads', '.json')) {
  try { threads.set(id, JSON.parse(text)) } catch { console.log(`(conversa ${id.slice(0, 8)} ilegível)`) }
}

console.log(`Pasta de dados: ${path.basename(dir)}   Conversas: ${threads.size}\n`)

const models = new Map()
const stops = new Map()
for (const [id, thread] of threads) {
  const perTool = new Map()
  const calls = new Map()
  const results = { total: 0, errors: 0 }
  for (const message of thread.messages ?? []) {
    for (const part of message.parts ?? []) {
      if (part.type === 'tool_call') bump(calls, part.name)
      if (part.type === 'tool_result') { results.total++; if (part.isError) results.errors++ }
    }
    if (message.role !== 'assistant') continue
    const key = message.model ? `${message.model.provider}/${message.model.id}` : '(sem modelo)'
    const entry = models.get(key) ?? { responses: 0, input: 0, output: 0, cached: 0, cacheWrite: 0 }
    entry.responses++
    entry.input += message.usage?.input ?? 0
    entry.output += message.usage?.output ?? 0
    entry.cached += message.usage?.cached ?? 0
    entry.cacheWrite += message.usage?.cacheWrite ?? 0
    models.set(key, entry)
    bump(stops, `${key} → ${message.stop ?? '?'}`)
    if (message.excluded) bump(stops, `${key} → (turno excluído)`)
  }

  const log = (await read('activity', '.jsonl')).find(([name]) => name === id)
  const decisions = new Map()
  const changes = []
  const reverts = new Map()
  let tools = 0
  let toolErrors = 0
  for (const line of (log?.[1] ?? '').split('\n')) {
    if (!line) continue
    let entry
    try { entry = JSON.parse(line) } catch { continue }
    if (entry.type === 'tool') { tools++; bump(perTool, entry.tool); bump(decisions, entry.decision); if (entry.isError) toolErrors++ }
    if (entry.type === 'change') changes.push(entry)
    if (entry.type === 'revert') bump(reverts, entry.status)
  }

  console.log(`── Conversa ${id.slice(0, 8)}  (${thread.messages?.length ?? 0} mensagens, ${thread.compactions?.length ?? 0} compactações)`)
  console.log(`   Chamadas pedidas pelos modelos: ${table(calls)}`)
  console.log(`   Resultados: ${results.total}, com erro: ${results.errors}`)
  console.log(`   Ferramentas no registro: ${tools} (erros: ${toolErrors}); decisões: ${table(decisions)}`)
  console.log(`   Arquivos alterados: ${changes.length} (restauráveis: ${changes.filter((change) => change.restorable).length}); desfazer: ${table(reverts)}`)
  const orphan = [...calls.values()].reduce((a, b) => a + b, 0) - results.total
  if (orphan !== 0) console.log(`   ATENÇÃO: ${Math.abs(orphan)} chamada(s) sem resposta ou resposta sem chamada.`)
  console.log()
}

console.log('Uso por modelo (tokens; entrada inclui cache lido e escrito):')
for (const [key, entry] of models) {
  console.log(`   ${key}: ${entry.responses} respostas · entrada ${entry.input} · saída ${entry.output} · cache lido ${entry.cached} · cache escrito ${entry.cacheWrite}`)
}
console.log(`\nMotivos de parada: ${table(stops)}`)
