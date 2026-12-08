import { describe, expect, it } from 'vitest'
import { COLUMN_LIMITS, dragTarget, fitWidths, MIN_CONVERSATION_WIDTH, RAIL_WIDTH, resizedWidth, validWidths } from '../src/renderer/src/columns'

describe('column widths', () => {
  it('keeps a dragged width inside the column limits', () => {
    expect(resizedWidth('sidebar', 280, 60, 1000)).toBe(340)
    expect(resizedWidth('sidebar', 280, -500, 1000)).toBe(COLUMN_LIMITS.sidebar.min)
    expect(resizedWidth('terminal', 400, 5000, 5000)).toBe(COLUMN_LIMITS.terminal.max)
    expect(resizedWidth('panel', 360.4, 0.3, 1000)).toBe(361)
  })

  it('stops growing where the conversation would get narrower than its minimum', () => {
    // 50px of room above the minimum: the column may take those, not more.
    expect(resizedWidth('panel', 360, 200, 50)).toBe(410)
    // With no room left the column can only shrink.
    expect(resizedWidth('panel', 360, 40, -30)).toBe(360)
    expect(resizedWidth('panel', 360, -40, -30)).toBe(320)
  })

  it('collapses a column pulled to less than half its minimum, and opens it again when pulled back out', () => {
    const half = COLUMN_LIMITS.sidebar.min / 2
    // Between half the minimum and the minimum, the column just stays at its minimum.
    expect(dragTarget('sidebar', 280, half - 280, 1000, true)).toEqual({ collapsed: false, width: COLUMN_LIMITS.sidebar.min })
    expect(dragTarget('sidebar', 280, half - 281, 1000, true)).toEqual({ collapsed: true })
    // From the compact strip, crossing the same line opens it at its minimum, then it follows the pointer.
    expect(dragTarget('sidebar', RAIL_WIDTH, half - RAIL_WIDTH - 1, 1000, true)).toEqual({ collapsed: true })
    expect(dragTarget('sidebar', RAIL_WIDTH, half - RAIL_WIDTH, 1000, true)).toEqual({ collapsed: false, width: COLUMN_LIMITS.sidebar.min })
    expect(dragTarget('sidebar', RAIL_WIDTH, 250, 1000, true)).toEqual({ collapsed: false, width: RAIL_WIDTH + 250 })
    // A column that cannot collapse stops at its minimum however far it is pulled.
    expect(dragTarget('panel', 360, -1000, 1000, false)).toEqual({ collapsed: false, width: COLUMN_LIMITS.panel.min })
  })

  it('drops odd values read from the settings file and bounds the rest', () => {
    expect(validWidths(undefined)).toEqual({})
    expect(validWidths('wide')).toEqual({})
    expect(validWidths({ sidebar: 'x', panel: Number.NaN, terminal: 5000, other: 300 })).toEqual({ terminal: COLUMN_LIMITS.terminal.max })
    expect(validWidths({ sidebar: 10, panel: 300.6 })).toEqual({ sidebar: COLUMN_LIMITS.sidebar.min, panel: 301 })
  })

  it('leaves the widths alone while the conversation has its minimum', () => {
    const widths = { sidebar: 400, panel: 500 }
    expect(fitWidths(widths, ['sidebar', 'panel'], MIN_CONVERSATION_WIDTH)).toBe(widths)
  })

  it('narrows the widened columns in proportion to their spare width when the conversation gets too narrow', () => {
    // Sidebar has 240px above its minimum and the panel 260px: 100px missing splits 48/52.
    const fitted = fitWidths({ sidebar: 400, panel: 500 }, ['sidebar', 'panel'], MIN_CONVERSATION_WIDTH - 100)
    expect(fitted).toEqual({ sidebar: 352, panel: 448 })
    expect(400 + 500 - (fitted.sidebar! + fitted.panel!)).toBeGreaterThanOrEqual(100)
  })

  it('never goes below a minimum, and only touches columns that take room from the conversation', () => {
    expect(fitWidths({ sidebar: 200, terminal: 900 }, ['sidebar'], 0)).toEqual({ sidebar: COLUMN_LIMITS.sidebar.min, terminal: 900 })
    // A column at its layout's own width has nothing saved to give.
    const atMinimum = { sidebar: COLUMN_LIMITS.sidebar.min }
    expect(fitWidths(atMinimum, ['sidebar', 'panel'], 100)).toBe(atMinimum)
  })
})
