import { describe, expect, it } from 'vitest'
import { instructionFilesIn, toolCountLabel, welcomeStarters } from '../src/renderer/src/starters'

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
