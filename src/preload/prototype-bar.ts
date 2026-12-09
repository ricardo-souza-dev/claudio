import { contextBridge, ipcRenderer } from 'electron'

// The prototype window's toolbar. It can only ask for these few things, for its own window;
// it never sees the app's API (window.uni) nor the prototype, which runs in a separate view.
type BarAction = { type: 'width'; width: number } | { type: 'reload' } | { type: 'implement' } | { type: 'export'; format: 'pdf' | 'jpg' }
interface BarState {
  width: number
  zoom: number
  /** Hosts the prototype tried to load from, all refused. */
  blocked: string[]
  /** A download being written: its buttons wait. */
  exporting: 'pdf' | 'jpg' | null
  /** How the last download went, for a few seconds. */
  notice: string
}

contextBridge.exposeInMainWorld('bar', {
  act: (action: BarAction): void => ipcRenderer.send('prototype-bar:act', action),
  onState: (listener: (state: BarState) => void): void => {
    ipcRenderer.on('prototype-bar:state', (_event, state: BarState) => listener(state))
  }
})
