import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import handler from '../api/marcas.js'
const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })
function response() {
  return { headers: {}, setHeader(k, v) { this.headers[k] = v }, status(n) { this.code = n; return this }, json(x) { this.data = x; return this } }
}
test('valida entradas e não consulta serviços para nomes inválidos', async () => {
  globalThis.fetch = () => { throw new Error('não deve chamar') }
  const res = response()
  await handler({ method: 'POST', body: { action: 'check', name: 'a' } }, res)
  assert.equal(res.code, 400)
})
test('normaliza e deduplica os nomes gerados', async () => {
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ nomes: [{ nome: 'Caféla', ideia: 'café', slogan: 'Seu café' }, { nome: 'cafela' }, { nome: 'sola' }] }) } }] }) })
  const res = response()
  await handler({ method: 'POST', body: { action: 'generate', key: 'sk-test', brief: 'Cafeteria moderna', exclude: ['sola'] } }, res)
  assert.deepEqual(res.data.names.map(x => x.name), ['cafela'])
  assert.equal(res.headers['Cache-Control'], 'no-store')
})
test('só classifica 404 como livre e 200 como ocupado', async () => {
  globalThis.fetch = async url => ({ status: url.includes('registro.br') ? 404 : url.includes('verisign') ? 200 : 429 })
  const res = response()
  await handler({ method: 'POST', body: { action: 'check', name: 'cafela' } }, res)
  assert.deepEqual(res.data.domains, { 'com.br': 'livre', com: 'ocupado', ai: 'indisponível' })
})
