import { describe, expect, it } from 'vitest'
import { asksYesOrNo, endsWithYesNoQuestion } from '../src/renderer/src/yes-no'
import type { Message } from '../src/shared/types'

describe('closing yes-or-no questions', () => {
  it('finds offers and confirmations, in Portuguese and English', () => {
    for (const text of [
      'Quer que eu rode os testes?',
      'Posso seguir com o commit?',
      'Faz sentido?',
      'E aí, seguimos?',
      'Que tal eu já abrir o PR?',
      'O que acha de eu atualizar o README também?',
      'Se quiser, também atualizo o README. Quer?',
      'Se quiser, posso abrir o PR agora?',
      'Quanto ao README, quer que eu atualize?',
      'Want me to run the tests?',
      'If that works for you, shall I commit?'
    ]) expect(endsWithYesNoQuestion(text), text).toBe(true)
  })

  it('reads the last sentence of the last line, through markdown', () => {
    // The reply that asked for these buttons.
    expect(
      endsWithYesNoQuestion(
        '1. **A produção está no commit mais recente da `main`.**\n\nUma coisa que eu **não** verifiquei por aqui: a saúde da task dentro do ECS (logs de erro, `/health` por dentro) e a RDS. Quer que eu olhe os CloudWatch logs dos últimos dias pra ver se a task está lançando erro, ou o estado do RDS (item VULN-27, que está "não verificado" no relatório)?'
      )
    ).toBe(true)
    expect(endsWithYesNoQuestion('Pronto.\n\n**Quer que eu siga?**')).toBe(true)
    expect(endsWithYesNoQuestion('- Quer que eu abra [o PR](https://github.com/dono/projeto/pull/1)? 🚀')).toBe(true)
    expect(endsWithYesNoQuestion('Terminei a revisão — quer que eu rode o e2e também?\n')).toBe(true)
  })

  it('leaves open questions alone: they need a written answer', () => {
    for (const text of [
      'Qual dos dois você prefere?',
      'Como você quer seguir?',
      'E qual ambiente?',
      'Então, onde fica o arquivo de configuração?',
      'Em qual pasta devo criar o teste?',
      'Por que o build falhou na sua máquina?',
      'O que você acha?',
      'Fiz o ajuste — qual é o próximo passo?',
      'Se der erro, qual mensagem aparece?',
      'Which branch should I use?',
      'How should I name it?'
    ]) expect(endsWithYesNoQuestion(text), text).toBe(false)
  })

  it('needs the reply to end with the question', () => {
    expect(endsWithYesNoQuestion('Quer que eu rode os testes? Já rodei o build.')).toBe(false)
    expect(endsWithYesNoQuestion('Pronto, os testes passaram.')).toBe(false)
    expect(endsWithYesNoQuestion('Quer que eu rode isto?\n\n```bash\nnpm test\n```')).toBe(false)
    // A code block left open runs to the end of the reply.
    expect(endsWithYesNoQuestion('Rode:\n\n```bash\nread -p "Continuar?"')).toBe(false)
    expect(endsWithYesNoQuestion('')).toBe(false)
  })
})

describe('replies that ask yes or no', () => {
  const reply = (parts: Message['parts'], extra: Partial<Message> = {}): Message => ({ id: 'm1', role: 'assistant', parts, createdAt: 0, stop: 'end', ...extra })
  const question = { type: 'text' as const, text: 'Quer que eu rode os testes?' }

  it('counts a finished reply whose last text asks, after any reasoning', () => {
    expect(asksYesOrNo(reply([{ type: 'reasoning', text: 'pensando' }, question]))).toBe(true)
  })

  it('ignores replies cut off, interrupted, refused or ending in a tool call', () => {
    expect(asksYesOrNo(reply([question], { stop: 'length' }))).toBe(false)
    expect(asksYesOrNo(reply([question], { stop: 'aborted' }))).toBe(false)
    expect(asksYesOrNo(reply([question], { stop: 'refusal', excluded: true }))).toBe(false)
    expect(asksYesOrNo(reply([question, { type: 'tool_call', id: 'c1', name: 'read_file', input: {} }], { stop: 'tool_use' }))).toBe(false)
    expect(asksYesOrNo({ ...reply([question]), role: 'user' })).toBe(false)
  })
})
