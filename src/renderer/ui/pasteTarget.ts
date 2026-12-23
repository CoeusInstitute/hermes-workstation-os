import { focusedCompose } from '../chat/ChatContext'
import { terminalFor } from '../viewport/terminalRegistry'
import { useTabs } from '../viewport/useTabs'
import { focusWebviewByContentsId } from '../viewport/webviews'
import { floatNameOf, inEveryWindow } from './host'

export type PasteTarget =
  | { kind: 'input'; el: HTMLInputElement | HTMLTextAreaElement | HTMLElement }
  | { kind: 'terminal'; tabId: string }
  | { kind: 'webview'; contentsId: number; el: HTMLElement }

let lastTarget: PasteTarget | null = null

const isTextInput = (el: Element): el is HTMLInputElement =>
  el.tagName === 'INPUT' && !/^(button|checkbox|color|file|hidden|image|radio|range|reset|submit)$/i.test((el as HTMLInputElement).type || 'text')

const isEditableHost = (el: Element): el is HTMLInputElement | HTMLTextAreaElement | HTMLElement =>
  el.tagName === 'TEXTAREA' || isTextInput(el) || (el as HTMLElement).isContentEditable === true

/** Tracks the last editable input, terminal, or browser webview focused before clicking a toolbar/status-bar button. */
export function watchPasteTarget(): () => void {
  const onFocus = (event: FocusEvent) => {
    const el = event.target as Element | null
    if (el?.nodeType !== 1) return // (an element of a popup's own window is no instance of this window's classes)
    if (el.closest('[data-statusbar], [data-clipboard-panel], [data-statusbar-menu], .menu-panel')) return
    const termHost = el.closest<HTMLElement>('.term-host[data-terminal]')
    if (termHost) {
      const tabId = termHost.getAttribute('data-terminal')
      if (tabId) lastTarget = { kind: 'terminal', tabId }
      return
    }
    if (el.tagName === 'WEBVIEW') {
      try {
        const cid = (el as unknown as { getWebContentsId(): number }).getWebContentsId()
        if (typeof cid === 'number' && cid > 0) lastTarget = { kind: 'webview', contentsId: cid, el: el as HTMLElement }
      } catch { /* webview not attached yet */ }
      return
    }
    if (isEditableHost(el)) lastTarget = { kind: 'input', el }
  }
  const off = inEveryWindow(host => { host.addEventListener('focusin', onFocus, true); return () => host.removeEventListener('focusin', onFocus, true) })
  return () => { off(); lastTarget = null }
}

export const resetPasteTarget = () => { lastTarget = null }

const isVisible = (el: HTMLElement): boolean => {
  if (!el.isConnected) return false
  if (el.closest('[hidden]')) return false
  const box = el.getBoundingClientRect()
  return box.width > 0 && box.height > 0
}

/** Pastes a clipboard history item into whichever input, visible browser page, or active terminal was last focused, falling back to the Composer. */
export async function pasteClipboardEntry(id: string): Promise<{ ok: boolean; label: string }> {
  const api = window.shell?.clipboardHistory
  if (!api) return { ok: false, label: 'Clipboard history unavailable' }
  const data = await api.readEntry(id)
  if (!data) return { ok: false, label: 'Item is no longer in clipboard history' }

  const target = lastTarget
  const activeTab = useTabs.getState().active

  if (data.kind === 'image') {
    if (target?.kind === 'webview' && isVisible(target.el)) {
      const focused = focusWebviewByContentsId(target.contentsId)
      if (focused && window.shell?.editAction) {
        await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)))
        focusWebviewByContentsId(target.contentsId)
        await window.shell.editAction('paste', target.contentsId)
        return { ok: true, label: 'Pasted image into page' }
      }
    }
    // Default for images: attach directly into the focused conversation's Composer.
    void focusedCompose().getState().attachBlob('clipboard-image.png', data.base64, data.bytes)
    return { ok: true, label: 'Attached image to message box' }
  }

  if (target?.kind === 'terminal' && target.tabId === activeTab) {
    // Reuse xterm's own paste path so line endings and bracketed paste match Ctrl+V.
    const live = terminalFor(target.tabId)
    if (live) {
      live.focus()
      live.paste()
      return { ok: true, label: 'Pasted into terminal' }
    }
  }

  if (target?.kind === 'webview' && isVisible(target.el)) {
    const focused = focusWebviewByContentsId(target.contentsId)
    if (focused && window.shell?.editAction) {
      await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)))
      focusWebviewByContentsId(target.contentsId)
      await window.shell.editAction('paste', target.contentsId)
      return { ok: true, label: 'Pasted into page' }
    }
  }

  if (target?.kind === 'input' && isVisible(target.el)) {
    target.el.focus()
    if (window.shell?.editAction) {
      await window.shell.editAction('paste', floatNameOf(target.el))
      return { ok: true, label: target.el.getAttribute('aria-label') === 'Message' ? 'Pasted into message box' : 'Pasted' }
    }
  }

  // Fallback when no editable target was active: insert cleanly into the focused Composer.
  window.dispatchEvent(new CustomEvent('hw:compose', { detail: { text: data.text, append: true } }))
  return { ok: true, label: 'Pasted into message box' }
}
