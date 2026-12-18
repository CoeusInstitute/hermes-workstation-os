/**
 * True OS-window focus tracker for Electron windows containing `<webview>` guests.
 *
 * Clicking inside a `<webview>` blurs the host DOM `window` and flips `document.hasFocus()`
 * to `false` even though the Workstation OS window is still active in front of the user.
 * Subscribing to Electron's `BrowserWindow` `focus`/`blur` events keeps the Thinking Orb,
 * Globe, and CSS pulse states alive while browsing inside the canvas, and still pauses them
 * immediately when switching to another app or minimizing the window (G1 / E1).
 */

export function initialWindowFocus(): boolean {
  if (typeof document === 'undefined') return true
  return !document.hidden && (document.hasFocus() || document.activeElement?.tagName === 'WEBVIEW')
}

const listeners = new Set<(focused: boolean) => void>()
let osState = true
let stopSource: (() => void) | null = null

/** One source (one IPC listener, one `isFocused` call) however many orbs, globes and voice loops subscribe: the rest are fanned out from it. */
export function subscribeWindowFocus(onChange: (focused: boolean) => void): () => void {
  listeners.add(onChange)
  if (listeners.size === 1) stopSource = startSource()
  else onChange(!document.hidden && osState)
  return () => { listeners.delete(onChange); if (!listeners.size) { stopSource?.(); stopSource = null } }
}

function startSource(): () => void {
  osState = initialWindowFocus()
  const emit = () => { const focused = !document.hidden && osState; for (const listener of [...listeners]) listener(focused) }
  const onVis = () => emit()
  document.addEventListener('visibilitychange', onVis)

  const shell = typeof window !== 'undefined' ? window.shell : undefined
  if (shell?.onFocus && shell?.isFocused) {
    let alive = true
    const offIpc = shell.onFocus(f => { osState = Boolean(f); emit() })
    void shell.isFocused().then(f => { if (alive) { osState = Boolean(f); emit() } }).catch(() => {})
    return () => {
      alive = false
      if (typeof offIpc === 'function') offIpc()
      document.removeEventListener('visibilitychange', onVis)
    }
  }

  // Fallback for non-Electron / test environments.
  const syncDom = () => { osState = document.hasFocus() || document.activeElement?.tagName === 'WEBVIEW'; emit() }
  window.addEventListener('focus', syncDom)
  window.addEventListener('blur', syncDom)
  return () => {
    window.removeEventListener('focus', syncDom)
    window.removeEventListener('blur', syncDom)
    document.removeEventListener('visibilitychange', onVis)
  }
}
