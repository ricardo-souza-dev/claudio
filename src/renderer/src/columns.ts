import type { Preferences } from '../../shared/types'

export type ColumnWidths = NonNullable<Preferences['columnWidths']>
/** The side columns the person can widen or narrow by dragging their edge. */
export type Column = keyof ColumnWidths

export const COLUMNS: readonly Column[] = ['sidebar', 'panel', 'terminal']

export const COLUMN_LIMITS: Record<Column, { min: number; max: number }> = {
  sidebar: { min: 160, max: 480 },
  panel: { min: 240, max: 640 },
  terminal: { min: 240, max: 1600 }
}

/** A column the person widened never leaves the conversation narrower than this. */
export const MIN_CONVERSATION_WIDTH = 400

/** The sidebar compacted to a strip of buttons. */
export const RAIL_WIDTH = 52

/** On the root element while an edge is dragged. The drag owns the layout until it ends. */
export const DRAGGING_CLASS = 'resizing-columns'

export function isDragging(): boolean {
  return document.documentElement.classList.contains(DRAGGING_CLASS)
}

/**
 * Where a drag ends up. Pulling a column to less than half its minimum collapses it: the sidebar becomes
 * a strip of buttons and a panel closes. Pulled back out, it opens at its minimum or wider.
 */
export function dragTarget(column: Column, start: number, growth: number, room: number, collapsible: boolean): { collapsed: true } | { collapsed: false; width: number } {
  if (collapsible && start + growth < COLUMN_LIMITS[column].min / 2) return { collapsed: true }
  return { collapsed: false, width: resizedWidth(column, start, growth, room) }
}

// The terminal's column also holds the preview: whichever is on screen.
const ELEMENTS: Record<Column, string> = { sidebar: '.sidebar', panel: '.project-panel', terminal: '.terminal-panel:not([hidden])' }

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max)

/** Widths read back from the preferences file, which a person may have edited by hand: odd values are dropped, the rest kept in bounds. */
export function validWidths(value: unknown): ColumnWidths {
  if (!value || typeof value !== 'object') return {}
  const widths: ColumnWidths = {}
  for (const column of COLUMNS) {
    const width = (value as Record<string, unknown>)[column]
    if (typeof width === 'number' && Number.isFinite(width)) widths[column] = Math.round(clamp(width, COLUMN_LIMITS[column].min, COLUMN_LIMITS[column].max))
  }
  return widths
}

/**
 * The width a column takes after growing by `growth` pixels (negative shrinks) from `start`.
 * `room` is how much wider than its minimum the conversation is now: growing past it would squeeze the conversation.
 */
export function resizedWidth(column: Column, start: number, growth: number, room: number): number {
  const { min, max } = COLUMN_LIMITS[column]
  const upper = Math.max(min, Math.min(max, start + Math.max(0, room)))
  return Math.round(clamp(start + growth, min, upper))
}

/**
 * When the conversation ends up narrower than its minimum (a smaller window, another column opened),
 * the columns the person widened give way, each in proportion to how far it is above its own minimum.
 * Only `docked` columns take room from the conversation. The saved widths stay as they were.
 */
export function fitWidths(widths: ColumnWidths, docked: readonly Column[], conversation: number): ColumnWidths {
  const deficit = MIN_CONVERSATION_WIDTH - conversation
  if (deficit <= 0) return widths
  const spare = docked.flatMap((column) => {
    const width = widths[column]
    return width !== undefined && width > COLUMN_LIMITS[column].min ? [{ column, width, room: width - COLUMN_LIMITS[column].min }] : []
  })
  const total = spare.reduce((sum, entry) => sum + entry.room, 0)
  if (total === 0) return widths
  const taken = Math.min(deficit, total)
  const fitted = { ...widths }
  for (const entry of spare) fitted[entry.column] = Math.floor(entry.width - (taken * entry.room) / total)
  return fitted
}

export function columnElement(app: HTMLElement, column: Column): HTMLElement | null {
  return app.querySelector<HTMLElement>(`:scope > ${ELEMENTS[column]}`)
}

export function conversationElement(app: HTMLElement): HTMLElement | null {
  return app.querySelector<HTMLElement>(':scope > .main')
}

/** Whether the column takes room from the conversation, rather than floating over it or being hidden. */
function isDocked(element: HTMLElement | null): boolean {
  if (!element) return false
  const style = getComputedStyle(element)
  return style.display !== 'none' && style.position !== 'fixed'
}

/**
 * The widths on screen right now, as `applyWidths` last wrote them: after fitting, so a column that gave way
 * shows its narrower width. A drag starts from these, so that releasing it saves exactly what the person sees.
 */
export function appliedWidths(app: HTMLElement): ColumnWidths {
  const widths: ColumnWidths = {}
  for (const column of COLUMNS) {
    const width = Number.parseFloat(app.style.getPropertyValue(`--${column}-size`))
    if (Number.isFinite(width)) widths[column] = width
  }
  return widths
}

/**
 * Puts the widths into the layout as `--sidebar-size`, `--panel-size` and `--terminal-size`, which the grid in
 * styles.css reads with the layout's own width as fallback. Then makes them fit, if the conversation got too narrow.
 */
export function applyWidths(app: HTMLElement, widths: ColumnWidths): void {
  const write = (values: ColumnWidths): void => {
    for (const column of COLUMNS) {
      const width = values[column]
      if (width === undefined) app.style.removeProperty(`--${column}-size`)
      else app.style.setProperty(`--${column}-size`, `${width}px`)
    }
  }
  write(widths)
  const main = conversationElement(app)
  if (!main) return
  const docked = COLUMNS.filter((column) => isDocked(columnElement(app, column)))
  const fitted = fitWidths(widths, docked, main.getBoundingClientRect().width)
  if (fitted !== widths) write(fitted)
}
