import { mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildSystemPrompt, PROTOTYPE_GUIDE } from '../src/main/agent/context'
import { allowedPreviewUrl, listPrototypes, PREVIEW_SCHEME, previewType, prototypeRoots, resolvePreviewRequest } from '../src/main/prototypes'
import { implementRequest, prototypeName, prototypePath, prototypeRoot } from '../src/shared/prototypes'

describe('prototypePath', () => {
  it('accepts the shapes models write for a screen in prototypes/', () => {
    expect(prototypePath('prototypes/login.html')).toBe('prototypes/login.html')
    expect(prototypePath('./prototypes/login.html')).toBe('prototypes/login.html')
    expect(prototypePath('prototypes\\Painel.HTM')).toBe('prototypes/Painel.HTM')
  })

  it('accepts prototypes/ of a repository inside the project, and says which folder holds it', () => {
    expect(prototypePath('web/prototypes/login.html')).toBe('web/prototypes/login.html')
    expect(prototypePath('.\\apps\\web\\prototypes\\login.html')).toBe('apps/web/prototypes/login.html')
    expect(prototypeRoot('apps/web/prototypes/login.html')).toBe('apps/web')
    expect(prototypeRoot('prototypes/login.html')).toBe('')
  })

  it('refuses anything else', () => {
    for (const value of ['login.html', 'prototypes/login.css', 'prototypes/sub/login.html', 'prototypes/../x.html', 'web/../prototypes/a.html', '/prototypes/../../a.html', 42, null]) {
      expect(prototypePath(value)).toBeNull()
    }
  })

  it('names the screen without folder and extension', () => {
    expect(prototypeName('prototypes/tela-login.html')).toBe('tela-login')
    expect(prototypeName('web/prototypes/tela-login.html')).toBe('tela-login')
  })
})

describe('implementRequest', () => {
  it('mentions the DESIGN.md that applies, only when there is one', () => {
    expect(implementRequest('prototypes/a.html', 'DESIGN.md')).toContain('prototypes/a.html e o DESIGN.md')
    expect(implementRequest('web/prototypes/a.html', 'web/DESIGN.md')).toContain('web/prototypes/a.html e o web/DESIGN.md')
    expect(implementRequest('prototypes/a.html', null)).not.toContain('DESIGN.md')
  })
})

describe('preview rules', () => {
  it('lets only its own scheme and inline data through', () => {
    expect(allowedPreviewUrl(`${PREVIEW_SCHEME}://abc/login.html`)).toBe(true)
    expect(allowedPreviewUrl('data:image/png;base64,AAAA')).toBe(true)
    expect(allowedPreviewUrl('blob:claudio-prototype://abc/1')).toBe(true)
    for (const url of ['https://example.com/x.png', 'http://127.0.0.1:3000/', 'ws://localhost:1234', 'wss://example.com', 'file:///C:/Windows/win.ini', 'ftp://x']) {
      expect(allowedPreviewUrl(url)).toBe(false)
    }
  })

  it('serves only web file types', () => {
    expect(previewType('a.html')).toMatch(/^text\/html/)
    expect(previewType('logo.svg')).toBe('image/svg+xml')
    expect(previewType('.env')).toBeNull()
    expect(previewType('notes.md')).toBeNull()
  })
})

describe('prototype files', () => {
  let workspace: string
  beforeEach(async () => {
    workspace = await mkdtemp(path.join(tmpdir(), 'claudio-prototypes-'))
  })
  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true })
  })

  it('lists screens newest first and says whether DESIGN.md exists', async () => {
    expect(await listPrototypes(workspace)).toEqual({ screens: [], designMd: false })
    const folder = path.join(workspace, 'prototypes')
    await mkdir(path.join(folder, 'sub'), { recursive: true })
    await writeFile(path.join(folder, 'antiga.html'), '<p>1</p>')
    await writeFile(path.join(folder, 'nova.html'), '<p>2</p>')
    await writeFile(path.join(folder, 'estilo.css'), 'p{}')
    await utimes(path.join(folder, 'antiga.html'), 1_000_000, 1_000_000)
    await utimes(path.join(folder, 'nova.html'), 2_000_000, 2_000_000)
    await writeFile(path.join(workspace, 'DESIGN.md'), '# Design')
    expect(await listPrototypes(workspace)).toEqual({
      screens: [
        { path: 'prototypes/nova.html', modified: 2_000_000, design: 'DESIGN.md' },
        { path: 'prototypes/antiga.html', modified: 1_000_000, design: 'DESIGN.md' }
      ],
      designMd: true
    })
  })

  it('lists the screens of repositories inside the project, each with the DESIGN.md that applies', async () => {
    for (const folder of ['prototypes', 'web/prototypes', 'api/prototypes', 'web-wt/prototypes']) await mkdir(path.join(workspace, folder), { recursive: true })
    await writeFile(path.join(workspace, 'prototypes', 'raiz.html'), '<p>raiz</p>')
    await writeFile(path.join(workspace, 'web', 'prototypes', 'caixa.html'), '<p>web</p>')
    await writeFile(path.join(workspace, 'api', 'prototypes', 'painel.html'), '<p>api</p>')
    await writeFile(path.join(workspace, 'web-wt', 'prototypes', 'caixa.html'), '<p>cópia</p>')
    await writeFile(path.join(workspace, 'web', 'DESIGN.md'), '# Web')
    await utimes(path.join(workspace, 'prototypes', 'raiz.html'), 3_000_000, 3_000_000)
    await utimes(path.join(workspace, 'web', 'prototypes', 'caixa.html'), 2_000_000, 2_000_000)
    await utimes(path.join(workspace, 'api', 'prototypes', 'painel.html'), 1_000_000, 1_000_000)
    const roots = prototypeRoots([
      { path: '', name: 'raiz', kind: 'root' },
      { path: 'web', name: 'web', kind: 'submodule' },
      { path: 'api', name: 'api', kind: 'nested' },
      { path: 'web-wt', name: 'web-wt', kind: 'nested', worktree: true, worktreeOf: 'web' }
    ])
    expect(roots).toEqual(['', 'web', 'api'])
    expect(await listPrototypes(workspace, roots)).toEqual({
      screens: [
        { path: 'prototypes/raiz.html', modified: 3_000_000, design: null },
        { path: 'web/prototypes/caixa.html', modified: 2_000_000, design: 'web/DESIGN.md' },
        { path: 'api/prototypes/painel.html', modified: 1_000_000, design: null }
      ],
      designMd: false
    })
  })

  it('resolves requests only inside prototypes/', async () => {
    const folder = path.join(workspace, 'prototypes')
    await mkdir(folder)
    await writeFile(path.join(folder, 'tela de login.html'), '<p>ok</p>')
    await writeFile(path.join(folder, '.env'), 'KEY=1')
    await writeFile(path.join(workspace, 'segredo.html'), '<p>fora</p>')
    // The answer is the real path: a temp folder can be a short 8.3 name (RUNNER~1) on Windows.
    expect(await resolvePreviewRequest(folder, '/tela%20de%20login.html')).toBe(await realpath(path.join(folder, 'tela de login.html')))
    expect(await resolvePreviewRequest(folder, '/.env')).toBeNull()
    expect(await resolvePreviewRequest(folder, '/../segredo.html')).toBeNull()
    expect(await resolvePreviewRequest(folder, '/%2e%2e/segredo.html')).toBeNull()
    expect(await resolvePreviewRequest(folder, '/%E0%A4%A')).toBeNull()
    expect(await resolvePreviewRequest(folder, '/falta.html')).toBeNull()
  })

  it('does not follow a link out of prototypes/', async () => {
    const folder = path.join(workspace, 'prototypes')
    await mkdir(folder)
    await writeFile(path.join(workspace, 'fora.html'), '<p>fora</p>')
    const linked = await symlink(path.join(workspace, 'fora.html'), path.join(folder, 'link.html')).then(() => true, () => false)
    // Creating links needs extra rights on Windows; without them there is nothing to check.
    if (!linked) return
    expect(await resolvePreviewRequest(folder, '/link.html')).toBeNull()
  })

  it('puts the prototype guide in the system prompt of a project conversation', async () => {
    const { system } = await buildSystemPrompt(workspace, '')
    expect(system).toContain(PROTOTYPE_GUIDE)
    expect((await buildSystemPrompt(null, '')).system).not.toContain(PROTOTYPE_GUIDE)
  })
})
