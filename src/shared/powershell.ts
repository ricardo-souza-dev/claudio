/**
 * Models write bash out of habit, and on Windows commands run in Windows PowerShell 5.1, which has no
 * `&&` or `||` (only PowerShell 7 does). This translates what has one unmistakable meaning:
 * - `a && b` and `a || b` at the top level, with bash's rule: left to right, each one looking at the
 *   status of the last command that ran (`|| true` included);
 * - redirections to /dev/null (`2>/dev/null`, `&>/dev/null`), which become $null;
 * - a backslash ending a line after a space, bash's line continuation.
 * Quotes, comments and blocks are respected, and everything else stays as written. So does the whole
 * command when it can't be read with certainty (an unclosed quote, a here-string, an empty side of
 * `&&`): PowerShell's own error is then the honest answer.
 */

/** Holds the status of the last command a translated chain ran. */
export const STATUS_VARIABLE = '$claudioOk'

export interface PowerShellTranslation {
  script: string
  /** Whether the script ends with STATUS_VARIABLE holding the status of its last command. */
  setsStatus: boolean
  changed: boolean
}

type Operator = '&&' | '||'
type Frame = 'paren' | 'brace' | 'bracket' | 'sub' | 'dq' | 'sq'

interface CommandList {
  segments: string[]
  operators: Operator[]
  separator: string
}

interface Parsed {
  lists: CommandList[]
  changed: boolean
  comments: boolean
}

// What may come right before a token: the start, a space or something that ends the previous one.
const BOUNDARY = /[\s;|&(){}]/
const REDIRECT_TO_NULL = /^(&>|\*>|\d?>>?)[ \t]*\/dev\/null(?=$|[\s;|&)])/
const CONTINUATION = /^\\[ \t]*\n/

function atBoundary(text: string, index: number): boolean {
  return index === 0 || BOUNDARY.test(text[index - 1])
}

function parse(command: string): Parsed | null {
  // Here-strings end only at a line that starts with their quote: too easy to misread.
  if (/@["'][ \t]*\r?\n/.test(command)) return null
  const text = command.replace(/\r\n?/g, '\n')
  const lists: CommandList[] = []
  let list: CommandList = { segments: [], operators: [], separator: '' }
  let out = ''
  let changed = false
  let comments = false
  const stack: Frame[] = []
  const close = { ')': ['paren', 'sub'], '}': ['brace'], ']': ['bracket'] } as const
  let i = 0
  while (i < text.length) {
    const c = text[i]
    const next = text[i + 1]
    const top = stack.at(-1)
    if (top === 'sq') {
      // '' is a quote inside single quotes.
      if (c === "'" && next === "'") { out += "''"; i += 2; continue }
      if (c === "'") stack.pop()
      out += c
      i++
      continue
    }
    if (top === 'dq') {
      if (c === '`') { out += c + (next ?? ''); i += 2; continue }
      if (c === '"' && next === '"') { out += '""'; i += 2; continue }
      if (c === '"') stack.pop()
      else if (c === '$' && next === '(') { stack.push('sub'); out += '$('; i += 2; continue }
      out += c
      i++
      continue
    }
    if (c === '`') { out += c + (next ?? ''); i += 2; continue }
    if (c === "'" || c === '"') { stack.push(c === "'" ? 'sq' : 'dq'); out += c; i++; continue }
    if (c === '<' && next === '#') {
      const end = text.indexOf('#>', i + 2)
      if (end < 0) return null
      out += text.slice(i, end + 2)
      comments = true
      i = end + 2
      continue
    }
    if (c === '#' && atBoundary(text, i)) {
      const end = text.indexOf('\n', i)
      const stop = end < 0 ? text.length : end
      out += text.slice(i, stop)
      comments = true
      i = stop
      continue
    }
    if (c === '(' || c === '{' || c === '[') {
      stack.push(c === '(' ? 'paren' : c === '{' ? 'brace' : 'bracket')
      out += c
      i++
      continue
    }
    if (c === ')' || c === '}' || c === ']') {
      if (!top || !(close[c] as readonly Frame[]).includes(top)) return null
      stack.pop()
      out += c
      i++
      continue
    }
    const redirect = REDIRECT_TO_NULL.exec(text.slice(i, i + 24))
    if (redirect && (c === '>' || atBoundary(text, i))) {
      out += `${redirect[1] === '&>' ? '*>' : redirect[1]}$null`
      changed = true
      i += redirect[0].length
      continue
    }
    if (stack.length === 0) {
      if ((c === '&' && next === '&') || (c === '|' && next === '|')) {
        list.segments.push(out)
        list.operators.push(c === '&' ? '&&' : '||')
        out = ''
        i += 2
        // bash lets the next command start on the following line.
        while (i < text.length && /\s/.test(text[i])) i++
        continue
      }
      if (c === ';' || c === '\n') {
        list.segments.push(out)
        list.separator = c
        lists.push(list)
        list = { segments: [], operators: [], separator: '' }
        out = ''
        i++
        continue
      }
      if (c === '\\' && i > 0 && /[ \t]/.test(text[i - 1])) {
        const continuation = CONTINUATION.exec(text.slice(i))
        if (continuation) { changed = true; i += continuation[0].length; continue }
      }
    }
    out += c
    i++
  }
  if (stack.length) return null
  list.segments.push(out)
  lists.push(list)
  // Each side of && and || has to be a command.
  if (lists.some((entry) => entry.operators.length && entry.segments.some((segment) => !segment.trim()))) return null
  return { lists, changed: changed || lists.some((entry) => entry.operators.length > 0), comments }
}

// Stream 2 (or all of them) sent somewhere: `2>$null`, `2>&1`, `*>`.
const STDERR_REDIRECT = /(?:^|[\s(;|&])(?:2|\*)>/

/**
 * Reads how a command went into STATUS_VARIABLE, right after it. Windows PowerShell turns each line
 * a program writes to a redirected stderr into an error and sets $? to false even when the program
 * exits 0 (git and npm write progress and warnings there). With such a redirection, the exit code of
 * the program decides, when one ran: the exit code is cleared to $null before the command for that.
 */
export function statusLines(command: string): string[] {
  const read = `${STATUS_VARIABLE} = $?`
  return STDERR_REDIRECT.test(command) ? [read, `if ($null -ne $LASTEXITCODE) { ${STATUS_VARIABLE} = $LASTEXITCODE -eq 0 }`] : [read]
}

/** bash's no-ops at the end of a chain, `|| true` above all. */
function noOp(segment: string): boolean | undefined {
  const word = segment.trim()
  return word === 'true' || word === ':' ? true : word === 'false' ? false : undefined
}

/** For a script that reports how it ended (run_command, processes). */
export function translateForPowerShell(command: string): PowerShellTranslation {
  const parsed = parse(command)
  if (!parsed?.changed) return { script: command, setsStatus: false, changed: false }
  const parts: string[] = []
  let setsStatus = false
  for (const list of parsed.lists) {
    if (!list.operators.length) {
      parts.push(list.segments[0] + list.separator)
      if (list.segments[0].trim()) setsStatus = false
      continue
    }
    const lines: string[] = []
    list.segments.forEach((segment, index) => {
      const fixed = noOp(segment)
      // The exit code is cleared first, so the one read and reported is from this command.
      const body = fixed === undefined ? ['$global:LASTEXITCODE = $null', segment.trim(), ...statusLines(segment)] : [`${STATUS_VARIABLE} = $${fixed}`]
      if (index === 0) lines.push(...body)
      else lines.push(list.operators[index - 1] === '&&' ? `if (${STATUS_VARIABLE}) {` : `if (-not ${STATUS_VARIABLE}) {`, ...body, '}')
    })
    // The block ends its own line, which stands in for the separator.
    parts.push(`${parts.length ? '\n' : ''}${lines.join('\n')}\n`)
    setsStatus = true
  }
  return { script: parts.join('').replace(/\n+$/, ''), setsStatus, changed: true }
}

/**
 * For a person's interactive terminal, where every line shows: `a && b` becomes `a; if ($?) { b }`.
 * Chains that mix && with ||, carry a comment that would swallow the rest of a line, or redirect
 * stderr where $? can't be trusted fall back to the script form.
 */
export function translateForTerminal(command: string): string {
  const parsed = parse(command)
  if (!parsed?.changed) return command
  const compact =
    !parsed.comments &&
    parsed.lists.every((list) => new Set(list.operators).size <= 1 && list.segments.slice(0, -1).every((segment) => !STDERR_REDIRECT.test(segment)))
  if (!compact) return translateForPowerShell(command).script
  return parsed.lists
    .map((list) => {
      if (!list.operators.length) return list.segments[0] + list.separator
      const test = list.operators[0] === '&&' ? 'if ($?) { ' : 'if (-not $?) { '
      const [first, ...rest] = list.segments.map((segment) => (noOp(segment) === undefined ? segment.trim() : '$null'))
      return `${first}${rest.map((segment) => `; ${test}${segment}`).join('')}${' }'.repeat(rest.length)}${list.separator}`
    })
    .join('')
}
