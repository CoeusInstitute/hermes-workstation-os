import { focusedCompose } from '../chat/ChatContext'
import { useChat } from '../chat/useChat'
import { usePanelControl } from '../shell/panelControl'
import { frontName } from './host'

const POPOUT = typeof location !== 'undefined' && new URLSearchParams(location.search).has('popout')

/** Puts what was right-clicked into the message field and the keyboard behind it, so the question is typed or spoken (Left Alt) next.
 *  From a browser window or a popup in a window of its own, the Workstation comes to the front: that is where the field is. */
export function askInChat(text: string): void {
  if (POPOUT) { void window.shell.askInChat?.(text); return }
  if (frontName()) window.floats?.act('', 'raise')
  const put = () => window.dispatchEvent(new CustomEvent('hw:compose', { detail: { text, append: true } }))
  const panel = usePanelControl.getState()
  if (!panel.rightCollapsed || focusedCompose() !== useChat) { put(); return }
  panel.toggleRight() // the field cannot take the focus while its column is folded away
  requestAnimationFrame(() => requestAnimationFrame(put))
}
