import { Copy, Minus, Square, X } from 'lucide-react'
import { useEffect, useState } from 'react'

// The window has no title bar, so its three buttons live at the end of the right column's header row, and in the shell's corner while that column is
// collapsed. A browser window of its own (`popout`) carries them at the end of its tab strip; main acts on the window that pressed them.
export function WindowButtons({ popout = false }: { /** In a browser window of its own: closing it closes its tabs, not the app. */ popout?: boolean }) {
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    let live = true
    let gotEvent = false
    const off = window.shell.onMaximized(v => { gotEvent = true; if (live) setMaximized(v) })
    void window.shell.isMaximized().then(v => { if (live && !gotEvent) setMaximized(v) }).catch(() => {})
    return () => { live = false; off() }
  }, [])
  return (
    <div className="no-drag flex items-center">
      <button type="button" className="icon-btn" aria-label="Minimise" title="Minimise the window to the taskbar" onClick={() => void window.shell.minimize()}><Minus size={14} strokeWidth={1.5} /></button>
      <button type="button" className="icon-btn" aria-label={maximized ? 'Restore window' : 'Maximise window'} title={maximized ? 'Restore the window to its earlier size' : 'Maximise the window to fill the screen'} onClick={() => void window.shell.toggleMaximize()}>
        {maximized ? <Copy size={11} strokeWidth={1.5} /> : <Square size={11} strokeWidth={1.5} />}
      </button>
      <button type="button" className="icon-btn icon-btn-close" aria-label="Close" title={popout ? 'Close this browser window. Its tabs close with it.' : 'Close the window and quit Hermes Workstation. It asks first if a file tab has unsaved edits.'} onClick={() => void window.shell.close()}><X size={15} strokeWidth={1.5} /></button>
    </div>
  )
}
