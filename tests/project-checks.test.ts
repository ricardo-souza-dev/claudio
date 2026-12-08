import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { suggestChecks } from '../src/main/project'

let root: string
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'uni-checks-'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

describe('project check suggestions', () => {
  it('offers the scripts that check code, in a useful order, with the project’s package manager', async () => {
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { dev: 'vite', build: 'vite build', lint: 'eslint .', typecheck: 'tsc --noEmit', test: 'vitest run' } }))
    expect(await suggestChecks(root)).toEqual(['npm run typecheck', 'npm run lint', 'npm run test', 'npm run build'])
    await writeFile(path.join(root, 'pnpm-lock.yaml'), '')
    expect((await suggestChecks(root))[0]).toBe('pnpm typecheck')
  })

  it('skips a test script that watches, since it would never end', async () => {
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: 'vitest --watch' } }))
    expect(await suggestChecks(root)).toEqual([])
  })

  it('falls back to tsc for TypeScript without scripts, and knows other ecosystems', async () => {
    await writeFile(path.join(root, 'package.json'), '{}')
    await writeFile(path.join(root, 'tsconfig.json'), '{}')
    await writeFile(path.join(root, 'go.mod'), 'module x')
    expect(await suggestChecks(root)).toEqual(['npx tsc --noEmit', 'go vet ./...'])
  })

  it('suggests nothing for a folder it does not recognize, and survives a broken package.json', async () => {
    expect(await suggestChecks(root)).toEqual([])
    await writeFile(path.join(root, 'package.json'), '{ não é json')
    expect(await suggestChecks(root)).toEqual([])
  })
})
