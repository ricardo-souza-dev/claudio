import { mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildSystemPrompt, PROTOTYPE_GUIDE } from '../src/main/agent/context'
import { allowedPreviewUrl, findPrototypeRoots, listPrototypes, PREVIEW_SCHEME, previewType, resolvePreviewRequest } from '../src/main/prototypes'
import { externalHosts, implementRequest, prototypeInner, prototypeName, prototypePath, prototypePlace, prototypeRoot } from '../src/shared/prototypes'
import { workspaceTools } from '../src/main/tools/builtin'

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

  it('accepts screens in subfolders of prototypes/, and names where they are', () => {
    expect(prototypePath('web/prototypes/fechamento/dre.html')).toBe('web/prototypes/fechamento/dre.html')
    expect(prototypeRoot('web/prototypes/fechamento/dre.html')).toBe('web')
    expect(prototypeInner('web/prototypes/fechamento/dre.html')).toBe('fechamento/dre.html')
    expect(prototypeInner('prototypes/login.html')).toBe('login.html')
    expect(prototypePlace('web/prototypes/fechamento/dre.html')).toBe('web/prototypes/fechamento')
    expect(prototypePlace('prototypes/login.html')).toBe('')
  })

  it('refuses anything else', () => {
    for (const value of ['login.html', 'prototypes/login.css', 'prototypes', 'prototypes/../x.html', 'web/../prototypes/a.html', 'prototypes/sub/../../a.html', '/prototypes/../../a.html', 'src/login.html', 42, null]) {
      expect(prototypePath(value)).toBeNull()
    }
  })

  it('names the screen without folder and extension', () => {
    expect(prototypeName('prototypes/tela-login.html')).toBe('tela-login')
    expect(prototypeName('web/prototypes/tela-login.html')).toBe('tela-login')
  })
})

describe('externalHosts', () => {
  it('finds what the page loads from the network, and not plain links or inline data', () => {
    const html = [
      '<script src="https://cdn.tailwindcss.com"></script>',
      '<link rel="preconnect" href="https://fonts.googleapis.com" />',
      "<link href='//fonts.gstatic.com/x.woff2' rel=preload>",
      '<img alt="" src=https://images.example.com/a.png>',
      '<style>@import "https://cdn.jsdelivr.net/npm/x.css"; .a { background: url(https://cdn.jsdelivr.net/b.png) }</style>',
      '<a href="https://oticket.com.br">site</a>',
      '<img src="data:image/png;base64,AAAA"> <img src="logo.svg"> <div style="background:url(data:image/svg+xml,abc)"></div>'
    ].join('\n')
    expect(externalHosts(html).sort()).toEqual(['cdn.jsdelivr.net', 'cdn.tailwindcss.com', 'fonts.googleapis.com', 'fonts.gstatic.com', 'images.example.com'])
    expect(externalHosts('<h1>Tudo no arquivo</h1><style>h1{color:red}</style>')).toEqual([])
  })

  it('warns the model when it writes or edits a prototype that needs the network, and only then', async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), 'claudio-prototype-tools-'))
    try {
      const tools = workspaceTools(workspace)
      const write = tools.find((tool) => tool.name === 'write_file')!
      const edit = tools.find((tool) => tool.name === 'edit_file')!
      const page = '<script src="https://cdn.tailwindcss.com"></script><h1 class="text-xl">Reembolso</h1>'
      const written = await write.run({ path: 'web/prototypes/reembolso.html', content: page }, new AbortController().signal)
      expect(written.content).toContain('cdn.tailwindcss.com will load')
      const fixed = await edit.run({ path: 'web/prototypes/reembolso.html', old_string: '<script src="https://cdn.tailwindcss.com"></script>', new_string: '<style>h1{font-size:20px}</style>' }, new AbortController().signal)
      expect(fixed.content).not.toContain('no network')
      const other = await write.run({ path: 'web/index.html', content: page }, new AbortController().signal)
      expect(other.content).not.toContain('no network')
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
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

  it('lists the screens of subfolders too, each with the DESIGN.md that applies', async () => {
    const screens: [string, number][] = [
      ['prototypes/raiz.html', 4_000_000],
      ['web/prototypes/caixa.html', 3_000_000],
      ['apps/admin/prototypes/painel.html', 2_000_000],
      ['web/prototypes/fechamento/dre.html', 1_500_000],
      ['web/prototypes/node_modules/lib/z.html', 1_000_000],
      // Out of reach: too deep, in a build folder, in a hidden one.
      ['a/b/c/d/prototypes/fundo.html', 1_000_000],
      ['node_modules/pacote/prototypes/x.html', 1_000_000],
      ['.cache-local/prototypes/y.html', 1_000_000]
    ]
    for (const [file, time] of screens) {
      await mkdir(path.dirname(path.join(workspace, file)), { recursive: true })
      await writeFile(path.join(workspace, file), '<p>tela</p>')
      await utimes(path.join(workspace, file), time, time)
    }
    await writeFile(path.join(workspace, 'web', 'DESIGN.md'), '# Web')
    await writeFile(path.join(workspace, 'DESIGN.md'), '# Projeto')
    expect((await findPrototypeRoots(workspace)).sort()).toEqual(['', 'apps/admin', 'web'])
    expect(await listPrototypes(workspace)).toEqual({
      screens: [
        { path: 'prototypes/raiz.html', modified: 4_000_000, design: 'DESIGN.md' },
        { path: 'web/prototypes/caixa.html', modified: 3_000_000, design: 'web/DESIGN.md' },
        { path: 'apps/admin/prototypes/painel.html', modified: 2_000_000, design: 'DESIGN.md' },
        { path: 'web/prototypes/fechamento/dre.html', modified: 1_500_000, design: 'web/DESIGN.md' }
      ],
      designMd: true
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
