import { INSTRUCTION_FILES } from '../../shared/instructions'

export type StarterIcon = 'map' | 'changes' | 'bug' | 'tests' | 'plan'

/** A way to begin. The text only fills the message box: the person reviews it and sends. */
export interface Starter {
  icon: StarterIcon
  label: string
  text: string
}

const EXPLAIN: Starter = {
  icon: 'map',
  label: 'Explique como o projeto está organizado',
  text: 'Explique como este projeto está organizado: as pastas principais, onde fica cada parte e como elas se conectam.'
}

const FIND_BUG: Starter = {
  icon: 'bug',
  label: 'Encontre a causa de um erro',
  text: 'Encontre a causa deste erro no código antes de propor uma correção. O erro: '
}

/**
 * Four ways to start, shaped by the project's state. `changes` is how many files Git sees
 * changed, or null outside a repository. Reviewing and testing what changed only make
 * sense when something did.
 */
export function welcomeStarters(changes: number | null): Starter[] {
  if (changes && changes > 0) {
    return [
      EXPLAIN,
      {
        icon: 'changes',
        label: changes === 1 ? 'Revise a alteração não commitada' : `Revise as ${changes} alterações não commitadas`,
        text: 'Revise as alterações ainda não commitadas: aponte erros, riscos e o que falta antes do commit.'
      },
      FIND_BUG,
      {
        icon: 'tests',
        label: 'Escreva testes para o que mudou',
        text: 'Escreva testes para as alterações ainda não commitadas, seguindo o padrão de testes do projeto.'
      }
    ]
  }
  return [
    EXPLAIN,
    {
      icon: 'plan',
      label: 'Planeje uma nova funcionalidade',
      text: 'Quero planejar uma nova funcionalidade. Antes de escrever código, faça as perguntas que faltarem e proponha um plano. A funcionalidade: '
    },
    FIND_BUG,
    {
      icon: 'tests',
      label: 'Encontre o que falta testar',
      text: 'Veja quais partes do projeto não têm testes e sugira por onde começar.'
    }
  ]
}

/** The instruction files among the entries of the project's root, in the order models read them. */
export function instructionFilesIn(entries: string[]): string[] {
  const present = new Set(entries)
  return INSTRUCTION_FILES.filter((name) => present.has(name))
}

export function toolCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'ferramenta' : 'ferramentas'}`
}
