import type { Message } from '../../shared/types'

/** Words that tie a question to what came before: "E qual…?" still opens with "qual". */
const CONNECTIVE = /^(?:e|ou|mas|então|entao|agora|afinal|enfim|aí|and|or|but|so|then)(?![\p{L}\p{N}])[\s,]*/u
/** A condition or topic first: with a comma, the question is the clause after it ("Se quiser, posso…?"). */
const LEAD_IN = /^(?:se|caso|quando|como|onde|quanto\s+(?:a|ao|à|aos|às)|if|when|once|where|as\s+for)(?![\p{L}\p{N}])/u
/** Suggestions that open like an open question but take a yes or a no. */
const SUGGESTION = /^(?:(?:o\s+)?que\s+(?:tal|(?:vocês?\s+|vc\s+)?ach(?:a|as|am)\s+(?:de|se))|quem\s+sabe|por\s*que\s+não|how\s+about|what\s+about|why\s+not|why\s+don['’]t)(?![\p{L}\p{N}])/u
/** An interrogative word, maybe after a preposition ("Em qual pasta?"): the answer has to be written. */
const OPEN = /^(?:(?:de|em|com|para|pra|por|a|até|desde|no|na|nos|nas|do|da|dos|das|in|on|at|for|to|with|from|of|by)\s+)?(?:o\s+qu[eê]|qu[eê]|qual|quais|quem|quando|onde|aonde|como|quanto|quanta|quantos|quantas|porque|porquê|cadê|what|which|who|whom|whose|when|where|why|how)(?![\p{L}\p{N}])/u

function answerableWithYesOrNo(sentence: string): boolean {
  let words = sentence.normalize('NFC').toLowerCase().replace(/^[\s¿¡"'“‘«(\[]+/, '')
  if (!words) return false
  while (CONNECTIVE.test(words)) words = words.replace(CONNECTIVE, '')
  const comma = words.indexOf(',')
  if (LEAD_IN.test(words) && comma > 0 && words.slice(comma + 1).trim()) return answerableWithYesOrNo(words.slice(comma + 1))
  return SUGGESTION.test(words) || !OPEN.test(words)
}

/**
 * Whether the text ends asking something that "Sim" or "Não" answers, such as "Quer que eu rode os testes?".
 * Only the last sentence of the last line counts. A question that opens with an interrogative word
 * ("Qual…?", "Como…?", "Which…?") needs a written answer, so it doesn't. A guess from the wording,
 * on purpose: a wrong one costs two buttons nobody clicks, and typing still works.
 */
export function endsWithYesNoQuestion(markdown: string): boolean {
  const lines = markdown.trimEnd().split('\n')
  // A code block left open runs to the end: its last line is code, not a question to the person.
  if (lines.filter((line) => /^\s*(?:```|~~~)/.test(line)).length % 2 === 1) return false
  const last = (lines.at(-1) ?? '')
    .replace(/^\s*(?:[-*+]|\d+[.)]|#{1,6}|>)\s+/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .replace(/[\s"'”’»)\]\p{Extended_Pictographic}\uFE0F]+$/u, '')
  if (!last.endsWith('?')) return false
  const sentence = last.slice(0, -1).split(/(?<=[.!?…:;])\s+|\s+[—–-]\s+/).at(-1) ?? ''
  return answerableWithYesOrNo(sentence)
}

/** A finished reply whose closing text asks yes or no. Replies cut off, refused, interrupted or ending in a tool call don't ask. */
export function asksYesOrNo(message: Message): boolean {
  if (message.role !== 'assistant' || message.stop !== 'end' || message.excluded) return false
  const last = message.parts.filter((part) => part.type !== 'reasoning').at(-1)
  return last?.type === 'text' && endsWithYesNoQuestion(last.text)
}
