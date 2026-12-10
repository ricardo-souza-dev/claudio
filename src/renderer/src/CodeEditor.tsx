import { useMemo, useRef, useState, type KeyboardEvent } from 'react'

/**
 * The indentation the file already uses: a tab, or its smallest run of spaces (two to eight).
 * Single spaces are left out, since comment blocks (` * text`) start with one.
 */
export function indentUnit(text: string): string {
  let tabs = 0
  let spaced = 0
  let smallest = 8
  for (const line of text.split('\n', 2000)) {
    if (line.startsWith('\t')) tabs++
    const spaces = /^ +/.exec(line)?.[0].length ?? 0
    if (spaces >= 2) {
      spaced++
      smallest = Math.min(smallest, spaces)
    }
  }
  if (tabs > spaced) return '\t'
  return ' '.repeat(spaced > 0 ? smallest : 2)
}

/** Removes one level of indentation from the start of a line. */
function dedent(line: string, unit: string): string {
  if (line.startsWith('\t')) return line.slice(1)
  const width = unit === '\t' ? 4 : unit.length
  return line.replace(new RegExp(`^ {1,${width}}`), '')
}

/**
 * A plain code editor: monospace, no wrapping, line numbers. Tab indents, Shift+Tab takes it
 * back, Enter keeps the line's indentation. Changes go through the browser's own text insertion,
 * so Ctrl+Z still undoes them one by one.
 */
export function CodeEditor({ value, label, onChange }: { value: string; label: string; onChange(value: string): void }) {
  const gutter = useRef<HTMLPreElement>(null)
  // From the text as opened: what the person types next shouldn't change the unit under them.
  const [unit] = useState(() => indentUnit(value))
  const lines = useMemo(() => {
    let count = 1
    for (let index = value.indexOf('\n'); index !== -1; index = value.indexOf('\n', index + 1)) count++
    return Array.from({ length: count }, (_, index) => index + 1).join('\n')
  }, [value])

  const insert = (text: string): void => {
    document.execCommand('insertText', false, text)
  }

  /** Replaces the whole lines the selection touches, and keeps them selected. */
  const editLines = (element: HTMLTextAreaElement, transform: (line: string) => string): void => {
    const { selectionStart: start, selectionEnd: end, value: text } = element
    const from = text.lastIndexOf('\n', start - 1) + 1
    // A selection that ends right after a newline doesn't take in the next line.
    const last = end > start && text[end - 1] === '\n' ? end - 1 : end
    const newline = text.indexOf('\n', last)
    const to = newline === -1 ? text.length : newline
    const block = text.slice(from, to)
    const changed = block.split('\n').map(transform).join('\n')
    if (changed === block) return
    element.setSelectionRange(from, to)
    insert(changed)
    element.setSelectionRange(from, from + changed.length)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return
    const element = event.currentTarget
    const { selectionStart: start, selectionEnd: end, value: text } = element
    if (event.key === 'Tab') {
      event.preventDefault()
      if (event.shiftKey) editLines(element, (line) => dedent(line, unit))
      else if (text.slice(start, end).includes('\n')) editLines(element, (line) => (line ? unit + line : line))
      else insert(unit)
    } else if (event.key === 'Enter' && !event.shiftKey) {
      const from = text.lastIndexOf('\n', start - 1) + 1
      const indent = /^[\t ]*/.exec(text.slice(from, start))?.[0] ?? ''
      if (!indent) return
      event.preventDefault()
      insert(`\n${indent}`)
    }
  }

  return (
    <div className="code-editor">
      <pre className="code-gutter" ref={gutter} aria-hidden>
        {lines}
      </pre>
      <textarea
        className="code-area"
        aria-label={label}
        autoFocus
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        wrap="off"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        onScroll={(event) => {
          if (gutter.current) gutter.current.scrollTop = event.currentTarget.scrollTop
        }}
      />
    </div>
  )
}
