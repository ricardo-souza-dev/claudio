import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { appliedWidths, applyWidths, COLUMN_LIMITS, columnElement, conversationElement, DRAGGING_CLASS, dragTarget, MIN_CONVERSATION_WIDTH, RAIL_WIDTH, resizedWidth, type Column, type ColumnWidths } from './columns'

const LABELS: Record<Column, string> = {
  sidebar: 'Largura da barra lateral',
  panel: 'Largura do painel do projeto',
  terminal: 'Largura do terminal'
}
const KEY_STEP = 16
/** On a panel dragged far enough to close when released. */
const CLOSING_CLASS = 'closing'

interface Layout {
  app: HTMLElement
  /** Every width on screen now. While dragging, the other columns hold these, so the edge follows the pointer. */
  base: ColumnWidths
  /** This column's width now, in whole pixels. */
  start: number
  /** How much wider than its minimum the conversation is now. */
  room: number
}

interface Props {
  column: Column
  /** The saved widths. */
  widths: ColumnWidths
  onChange(next: ColumnWidths): void
  /** The sidebar stays on screen compacted, so it switches as soon as the drag crosses the line. */
  compact?: { on: boolean; onChange(on: boolean): void }
  /** A panel closes instead. That waits for the release, because closing takes its edge away. */
  onClose?(): void
  /** Names the edge when the column holds something other than its usual content (the preview, in the terminal's column). */
  label?: string
}

/**
 * The edge of a side column, dragged to change its width. The sidebar's edge lives at the start of the
 * conversation column; the panels have theirs on their own left side. Dragging writes the layout directly and
 * saves once, on release, so a long drag neither re-renders the app nor writes the settings file at every step.
 */
export function ColumnResizer({ column, widths, onChange, compact, onClose, label }: Props) {
  const self = useRef<HTMLDivElement>(null)
  const drag = useRef<(Layout & { pointerX: number; width: number; collapsed: boolean; wasCompact: boolean }) | null>(null)
  const [dragging, setDragging] = useState(false)
  const [now, setNow] = useState<number>()
  // The sidebar grows to the right; the panels on the right grow to the left.
  const direction = column === 'sidebar' ? 1 : -1
  const { min, max } = COLUMN_LIMITS[column]

  const measure = (inside: HTMLElement): Layout | null => {
    const app = inside.closest<HTMLElement>('.app')
    const element = app && columnElement(app, column)
    const main = app && conversationElement(app)
    if (!app || !element || !main) return null
    return { app, base: appliedWidths(app), start: Math.round(element.getBoundingClientRect().width), room: main.getBoundingClientRect().width - MIN_CONVERSATION_WIDTH }
  }

  useLayoutEffect(() => {
    if (self.current) setNow(measure(self.current)?.start)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // Closing a panel in the middle of a drag must not leave the whole window with the resize cursor.
  useEffect(() => () => document.documentElement.classList.remove(DRAGGING_CLASS), [])

  /**
   * Saves the width, or goes back to the layout's own width when there is none. The screen changes only this
   * column at once; the others keep what they show (a compact sidebar stays compact) until the app applies the
   * saved widths. Those are saved as they were, not narrowed: they come back when there is room again.
   */
  const commit = (layout: Layout, width: number | undefined): void => {
    const set = (values: ColumnWidths): ColumnWidths => {
      const { [column]: _previous, ...others } = values
      return width === undefined ? others : { ...others, [column]: width }
    }
    applyWidths(layout.app, set(layout.base))
    setNow(measure(layout.app)?.start)
    onChange(set(widths))
  }

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    const layout = measure(event.currentTarget)
    if (!layout) return
    // Keeps the drag from selecting text on the way.
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    const wasCompact = compact?.on === true
    drag.current = { ...layout, pointerX: event.clientX, width: layout.start, collapsed: wasCompact, wasCompact }
    document.documentElement.classList.add(DRAGGING_CLASS)
    setDragging(true)
  }

  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const state = drag.current
    if (!state) return
    const target = dragTarget(column, state.start, (event.clientX - state.pointerX) * direction, state.room, Boolean(compact || onClose))
    if (target.collapsed !== state.collapsed) {
      state.collapsed = target.collapsed
      if (compact) compact.onChange(target.collapsed)
      else columnElement(state.app, column)?.classList.toggle(CLOSING_CLASS, target.collapsed)
    }
    // A closing panel holds its minimum, faded, until the release.
    const width = target.collapsed ? (compact ? RAIL_WIDTH : min) : target.width
    if (width === state.width) return
    state.width = width
    applyWidths(state.app, { ...state.base, [column]: width })
  }

  // Fires after pointerup and also when the system takes the pointer away, so every drag ends here.
  const onLostPointerCapture = (): void => {
    const state = drag.current
    drag.current = null
    document.documentElement.classList.remove(DRAGGING_CLASS)
    setDragging(false)
    if (!state) return
    // Collapsed, the saved width stays for when the column opens again.
    if (state.collapsed && onClose) {
      columnElement(state.app, column)?.classList.remove(CLOSING_CLASS)
      applyWidths(state.app, state.base)
      onClose()
      return
    }
    if (state.collapsed) {
      // The app skipped its own layout during the drag, so the other columns get their saved widths here.
      applyWidths(state.app, { ...widths, [column]: RAIL_WIDTH })
      return
    }
    if (state.width !== state.start || state.wasCompact) commit(state, state.width)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    // Enter compacts the sidebar and opens it again, as in the ARIA window splitter pattern.
    if (compact && (event.key === 'Enter' || (compact.on && event.key === 'ArrowRight'))) {
      event.preventDefault()
      compact.onChange(!compact.on)
      return
    }
    if (compact?.on) return
    let growth: number
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') growth = (event.key === 'ArrowRight' ? KEY_STEP : -KEY_STEP) * (event.shiftKey ? 4 : 1) * direction
    else if (event.key === 'Home') growth = -Infinity
    else if (event.key === 'End') growth = Infinity
    else return
    const layout = measure(event.currentTarget)
    if (!layout) return
    event.preventDefault()
    // One more step down from the minimum compacts the sidebar.
    if (compact && event.key === 'ArrowLeft' && layout.start <= min) compact.onChange(true)
    else commit(layout, resizedWidth(column, layout.start, growth, layout.room))
  }

  return (
    <div
      ref={self}
      className={`column-resizer${dragging ? ' dragging' : ''}`}
      data-column={column}
      role="separator"
      aria-orientation="vertical"
      aria-label={label ?? LABELS[column]}
      aria-valuemin={compact ? RAIL_WIDTH : min}
      aria-valuemax={max}
      aria-valuenow={compact?.on ? RAIL_WIDTH : now}
      tabIndex={0}
      title={compact
        ? 'Arraste para mudar a largura. Arraste até quase fechar para compactar. Clique duas vezes para voltar ao tamanho padrão.'
        : 'Arraste para mudar a largura. Arraste até quase fechar para fechar o painel. Clique duas vezes para voltar ao tamanho padrão.'}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onLostPointerCapture={onLostPointerCapture}
      onDoubleClick={(event) => {
        const layout = measure(event.currentTarget)
        if (!layout) return
        if (compact?.on) compact.onChange(false)
        commit(layout, undefined)
      }}
      onFocus={(event) => setNow(measure(event.currentTarget)?.start)}
      onKeyDown={onKeyDown}
    />
  )
}
