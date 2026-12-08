import { describe, expect, it } from 'vitest'
import { designSystemStarter, foldersToInspect, instructionFilesIn, toolCountLabel, welcomeStarters } from '../src/renderer/src/starters'

describe('ways to begin an empty conversation', () => {
  it('offers to review and test the changes only when Git sees some', () => {
    expect(welcomeStarters(3).map((starter) => starter.label)).toEqual([
      'Explique como o projeto está organizado',
      'Revise as 3 alterações não commitadas',
      'Encontre a causa de um erro',
      'Escreva testes para o que mudou'
    ])
    expect(welcomeStarters(1)[1].label).toBe('Revise a alteração não commitada')
    for (const changes of [0, null]) {
      const labels = welcomeStarters(changes).map((starter) => starter.label)
      expect(labels).toHaveLength(4)
      expect(labels.join(' ')).not.toMatch(/commitad|o que mudou/)
      expect(labels).toContain('Planeje uma nova funcionalidade')
    }
  })

  it('gives each one a fuller text than its label, ready to send or to complete', () => {
    for (const starter of [...welcomeStarters(2), ...welcomeStarters(null)]) {
      expect(starter.text.length).toBeGreaterThan(starter.label.length)
    }
    // Pointing at an error needs the error itself: the text ends where the person writes it.
    expect(welcomeStarters(null).find((starter) => starter.icon === 'bug')?.text).toMatch(/: $/)
  })

  it('offers to create the design system where an interface lives or is about to', () => {
    const offered = (entries: string[] | null, nested: string[] = []): boolean => designSystemStarter(entries, nested) !== null
    // A project that has nothing yet but a README, instructions and editor settings.
    expect(offered([])).toBe(true)
    expect(offered(['.github/', '.vscode/', 'docs/', '.gitignore', 'CLAUDE.md', 'LICENSE', 'README.md'])).toBe(true)
    // Web, mobile and desktop interfaces, told apart by what sits at the root.
    expect(offered(['src/', 'package.json', 'vite.config.ts'])).toBe(true)
    expect(offered(['app/', 'next.config.mjs', 'package.json'])).toBe(true)
    expect(offered(['src/', 'electron.vite.config.ts', 'package.json'])).toBe(true)
    expect(offered(['lib/', 'pubspec.yaml'])).toBe(true)
    expect(offered(['index.html', 'style.css'])).toBe(true)
    expect(offered(['public/', 'server.js', 'package.json'])).toBe(true)
    expect(offered(['App.xcodeproj/', 'App/'])).toBe(true)
    // A monorepo shows its apps one folder down.
    const monorepo = ['infra/', 'web-admin/', 'api/', '.gitmodules', 'package-lock.json', 'start.ps1']
    expect(offered(monorepo)).toBe(false)
    expect(offered(monorepo, ['api/go.mod', 'api/cmd/', 'web-admin/next.config.ts', 'web-admin/public/'])).toBe(true)
    expect(offered(monorepo, ['api/go.mod', 'api/templates/'])).toBe(false)
    // An API or a library has nothing to design.
    expect(offered(['cmd/', 'internal/', 'go.mod', 'README.md'])).toBe(false)
    expect(offered(['src/', 'package.json', 'tsconfig.json', 'vitest.config.ts'])).toBe(false)
    expect(offered(['app/', 'pyproject.toml', 'requirements.txt'])).toBe(false)
    // Already has one, in either case.
    expect(offered(['src/', 'vite.config.ts', 'DESIGN.md'])).toBe(false)
    expect(offered(['index.html', 'design.md'], ['web/next.config.ts'])).toBe(false)
    // While the folder is being read, nothing shows, so the card never appears and then vanishes.
    expect(offered(null)).toBe(false)
  })

  it('asks for both files, from what the project has, premium and touching nothing else', () => {
    const starter = designSystemStarter([])!
    expect(starter.label).toBe('Crie o design system do projeto')
    expect(starter.outputs).toEqual(['DESIGN.md', 'design-system.html'])
    expect(starter.text).toMatch(/^Crie o design system deste projeto\./)
    // Where to start, in order, and the questions when there is nothing to start from.
    expect(starter.text).toMatch(/código de interface que já existe.*depois os anexos/)
    expect(starter.text).toMatch(/me pergunte com opções/)
    expect(starter.text).toContain('Escreva DESIGN.md na raiz')
    expect(starter.text).toContain('prototypes/design-system.html')
    expect(starter.text).toMatch(/nada carregado da internet/)
    expect(starter.text).toMatch(/390, 768 e 1440 px/)
    expect(starter.text).toMatch(/O acabamento é premium/)
    expect(starter.text).toMatch(/Não altere nenhum outro arquivo\./)
  })

  it('opens the root folders that may hold an app, never dependencies, builds or settings', () => {
    expect(foldersToInspect(['web-admin/', 'api/', 'node_modules/', 'dist/', '.github/', 'docs/', 'scripts/', 'README.md'])).toEqual(['web-admin', 'api'])
    // A huge root costs a bounded number of reads.
    expect(foldersToInspect(Array.from({ length: 100 }, (_, index) => `app-${index}/`))).toHaveLength(40)
  })

  it('names the instruction files in the root, in the order models read them', () => {
    expect(instructionFilesIn(['src/', 'CLAUDE.md', 'README.md', 'AGENTS.md', '.cursorrules'])).toEqual(['AGENTS.md', 'CLAUDE.md', '.cursorrules'])
    // Folders come with a trailing slash, and nested files are not the project's instructions.
    expect(instructionFilesIn(['CLAUDE.md/', 'docs/AGENTS.md'])).toEqual([])
  })

  it('counts tools in Portuguese', () => {
    expect(toolCountLabel(1)).toBe('1 ferramenta')
    expect(toolCountLabel(8)).toBe('8 ferramentas')
  })
})
