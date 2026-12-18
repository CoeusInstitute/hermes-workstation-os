import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import './styles/tokens.css'
import './styles/shell-tokens.css'
import './styles/base.css'
import { Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import { WindowButtons } from './shell/WindowButtons'
import { POPOUT_SLOT } from './viewport/useTabs'
import { ErrorBoundary } from './ui/ErrorBoundary'
import { initialWindowFocus, subscribeWindowFocus } from './ui/windowFocus'

const IS_PAGE_MENU_POPUP = new URLSearchParams(location.search).get('pageMenu') === '1'
if (IS_PAGE_MENU_POPUP) {
  document.documentElement.style.background = 'transparent'
  document.body.style.background = 'transparent'
}

// Load only the window kind being rendered so browser popout windows do not parse chat, Three.js, CodeMirror, xterm or settings.
const App = lazy(() => import('./App').then(m => ({ default: m.App })))
const PopoutApp = lazy(() => import('./PopoutApp').then(m => ({ default: m.PopoutApp })))
const PageMenuPopup = lazy(() => import('./ui/PageMenu').then(m => ({ default: m.PageMenuPopup })))

// The window has no title bar: if App itself fails, this still offers the three window buttons and a Reload.
const rootFailed = (error: Error) => (
  <div role="alert" className="flex h-full flex-col bg-bg">
    <div className="drag-region flex h-[37px] shrink-0 items-center justify-end"><WindowButtons popout={Boolean(POPOUT_SLOT)} /></div>
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <p className="text-sm font-medium text-rk">Hermes Workstation ran into an error</p>
      <p className="num max-w-md break-words rounded bg-sf2 px-3 py-2 text-xs text-tx2">{error.message}</p>
      <button type="button" className="btn" onClick={() => window.location.reload()}>Reload</button>
    </div>
  </div>
)
// One bundle, three kinds of window: the Workstation, a browser window of its own (`?popout=<slot>`), or the zero-blur page menu popup (`?pageMenu=1`).
createRoot(document.getElementById('root')!).render(
  IS_PAGE_MENU_POPUP ? (
    <Suspense fallback={null}><PageMenuPopup /></Suspense>
  ) : (
    <ErrorBoundary name="Window" fallback={rootFailed}>
      <Suspense fallback={null}>{POPOUT_SLOT ? <PopoutApp /> : <App />}</Suspense>
    </ErrorBoundary>
  )
)
window.addEventListener('unhandledrejection', event => console.error('[unhandledrejection]', event.reason))

// E1: one listener tells the stylesheet whether the OS window has focus, so looping CSS motion rests when away without pausing while clicking in a canvas <webview>.
const syncFocus = (focused: boolean) => { document.documentElement.dataset.focus = String(focused) }
syncFocus(initialWindowFocus())
subscribeWindowFocus(syncFocus)
