import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { screen, type BrowserWindow, type Rectangle } from 'electron'

/** How the window was left: its normal size and place, and whether it filled the screen. */
export interface WindowState {
  bounds?: Rectangle
  maximized: boolean
  fullScreen?: boolean
}

const FILE = 'window-state.json'
const SAVE_DELAY_MS = 400

function isRectangle(value: unknown): value is Rectangle {
  const r = value as Rectangle | null
  return !!r && [r.x, r.y, r.width, r.height].every((n) => typeof n === 'number' && Number.isFinite(n)) && r.width > 0 && r.height > 0
}

/** True when enough of the window lands on a screen that exists now (a monitor may have been unplugged). */
function visible(bounds: Rectangle): boolean {
  return screen.getAllDisplays().some(({ workArea: area }) => {
    const width = Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x)
    const height = Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y)
    return width >= 100 && height >= 50
  })
}

/**
 * The saved state, or `fallback` on the first run. Read synchronously: the window is
 * created once, before anything is shown, and must open in its final shape.
 */
export function loadWindowState(dataDir: string, fallback: WindowState): WindowState {
  try {
    const saved = JSON.parse(readFileSync(join(dataDir, FILE), 'utf8')) as Partial<WindowState>
    const bounds = isRectangle(saved.bounds) && visible(saved.bounds) ? saved.bounds : undefined
    return { bounds, maximized: saved.maximized === true, fullScreen: saved.fullScreen === true }
  } catch {
    return fallback
  }
}

/** Saves the state while the window moves or resizes, and once more when it closes. */
export function trackWindowState(window: BrowserWindow, dataDir: string): void {
  let timer: NodeJS.Timeout | undefined
  const snapshot = (): WindowState => ({
    // The normal bounds, so restoring from maximized goes back to the size the person chose.
    bounds: window.getNormalBounds(),
    maximized: window.isMaximized(),
    fullScreen: window.isFullScreen()
  })
  const save = (state: WindowState): void => {
    void writeFile(join(dataDir, FILE), JSON.stringify(state), 'utf8').catch(() => undefined)
  }
  const later = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => !window.isDestroyed() && save(snapshot()), SAVE_DELAY_MS)
  }
  for (const event of ['resize', 'move', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'] as const) window.on(event as 'resize', later)
  window.on('close', () => {
    clearTimeout(timer)
    save(snapshot())
  })
}
