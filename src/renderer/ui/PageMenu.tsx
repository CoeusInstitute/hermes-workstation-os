import { MessageSquarePlus, AppWindow, ArrowLeft, ArrowRight, BookPlus, ClipboardPaste, Copy, Download, ExternalLink, Image, Link, RotateCw, Scissors, Search, SpellCheck, TextCursorInput, TextSelect, Trash2, Type } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { type PageMenuPayload, pageMenuModel } from '../../shared/pageMenu'
import { focusWebviewByContentsId } from '../viewport/webviews'
import './appearance'
import { subscribeWindowFocus } from './windowFocus'

// Actions Chromium executes against the focused guest frame: real mouse clicks on a host-drawn menu move focus out of `<webview>`.
const NEEDS_GUEST_FOCUS = /^(?:spell-|edit-|selection-copy$)/

const ICONS: Record<string, typeof Copy> = {
  'spell-replace': SpellCheck, 'spell-learn': BookPlus,
  'link-open': ExternalLink, 'link-open-window': AppWindow, 'link-copy': Link, 'link-copy-text': Type, 'link-save': Download,
  'image-open': ExternalLink, 'image-save': Download, 'image-copy': Image, 'image-copy-address': Link,
  'media-open': ExternalLink, 'media-save': Download, 'media-copy-address': Link,
  'selection-copy': Copy, 'selection-search': Search,
  'edit-cut': Scissors, 'edit-copy': Copy, 'edit-paste': ClipboardPaste, 'edit-delete': Trash2, 'edit-select-all': TextSelect,
  'page-back': ArrowLeft, 'page-forward': ArrowRight, 'page-reload': RotateCw, 'page-copy-url': Link,
  'selection-ask': MessageSquarePlus, 'link-ask': MessageSquarePlus, 'image-ask': MessageSquarePlus, 'page-ask': MessageSquarePlus
}

/** The right-click menu of a page in a canvas browser tab (web and mail): spelling, link, image, media, selection, field and page rows, drawn here in the
 *  window's own style at the pointer. Main sends what the click was on and runs the chosen action from what it recorded (`main/pageMenu.ts`). */
export function PageMenu() {
  const [menu, setMenu] = useState<PageMenuPayload | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  const sections = useMemo(() => (menu ? pageMenuModel(menu) : []), [menu])
  useEffect(() => window.pageMenu.onMenu(next => setMenu(next)), [])
  // Clicking or scrolling anywhere in the host window dismisses the separate non-focus-stealing page menu popup.
  useEffect(() => {
    const dismiss = () => window.pageMenu.dismiss?.()
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') dismiss() }
    window.addEventListener('mousedown', dismiss, true)
    window.addEventListener('wheel', dismiss, { capture: true, passive: true })
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('mousedown', dismiss, true)
      window.removeEventListener('wheel', dismiss, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [])
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const onDown = (event: MouseEvent) => { if (!panel.current?.contains(event.target as Node)) close() }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); close() } }
    // Real OS-window focus, not DOM blur: a right-click inside a `<webview>` blurs the document without leaving the window.
    const offFocus = subscribeWindowFocus(focused => { if (!focused) close() })
    const offShortcut = window.viewportKeys?.onShortcut?.(key => { if (key === 'escape') close() }) ?? (() => {})
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', close)
    return () => { offFocus(); offShortcut(); window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey, true); window.removeEventListener('resize', close) }
  }, [menu])
  if (!menu || sections.length === 0) return null

  const rows = sections.reduce((n, section) => n + section.length, 0)
  const height = rows * 32 + (sections.length - 1) * 9 + 8 // rows, the dividers and the panel's padding
  const left = Math.max(4, Math.min(menu.x, window.innerWidth - 248 - 4))
  // Below and right of the pointer when there is room, otherwise above it; both axes stay inside the window.
  const top = menu.y + 14 + height <= window.innerHeight - 4
    ? Math.max(4, menu.y + 14)
    : Math.max(4, Math.min(menu.y - 14 - height, window.innerHeight - height - 4))
  const run = (id: string) => {
    const shown = menu
    setMenu(null)
    if (NEEDS_GUEST_FOCUS.test(id)) {
      focusWebviewByContentsId(shown.contentsId)
      requestAnimationFrame(() => {
        focusWebviewByContentsId(shown.contentsId)
        void window.pageMenu.act(shown.contentsId, id).catch(() => {})
      })
      return
    }
    void window.pageMenu.act(shown.contentsId, id).catch(() => {})
  }
  return (
    <>
      {/* Transparent catch-layer so a click back onto the out-of-process `<webview>` closes the menu without stealing focus. */}
      <div className="fixed inset-0 z-[99]" onMouseDown={e => { e.preventDefault(); setMenu(null) }} onContextMenu={e => { e.preventDefault(); setMenu(null) }} />
      {/* The panel never takes the keyboard (mousedown is refused): the page keeps its caret and its selection, which Cut, Copy and Paste act on. */}
      <div ref={panel} role="menu" aria-label="Page menu" data-page-menu className="menu-panel context-menu-panel fixed z-[100] w-[248px]" style={{ left, top }} onMouseDown={event => event.preventDefault()}>
        {sections.map((section, i) => (
          <div key={section[0].id}>
            {i > 0 ? <div className="divider my-1" /> : null}
            {section.map(item => {
              const Icon = ICONS[item.id.split(':')[0]] ?? TextCursorInput
              return (
                <button key={item.id} type="button" role="menuitem" className="menu-item" disabled={item.disabled} title={item.label} onClick={() => run(item.id)}>
                  <Icon size={14} strokeWidth={1.5} className="shrink-0 text-tx3" /><span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {item.hint ? <span className="num shrink-0 text-xs text-tx3">{item.hint}</span> : null}
                </button>
              )
            })}
          </div>
        ))}
      </div>
    </>
  )
}

/** Root component rendered inside the zero-blur `focusable: false` popup window (`?pageMenu=1`, main/pageMenuPopup.ts).
 *  Clicks here never steal OS or Chromium focus from the `<webview>` guest, so spellcheck, Copy, Cut, Paste, and Delete
 *  work reliably inside `<input>`, Draft.js/X.com `contenteditable`, and nested `<iframe>` fields. */
export function PageMenuPopup() {
  const [shown, setShown] = useState<{ token: number; payload: PageMenuPayload } | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  const sections = useMemo(() => (shown ? pageMenuModel(shown.payload) : []), [shown])
  useEffect(() => {
    const offShow = window.pageMenu.onPopupShow?.(next => setShown(next)) ?? (() => {})
    const offHide = window.pageMenu.onPopupHide?.(() => setShown(null)) ?? (() => {})
    window.pageMenu.popupReady?.()
    return () => { offShow(); offHide() }
  }, [])
  useLayoutEffect(() => {
    if (!shown || !panel.current) return
    const rect = panel.current.getBoundingClientRect()
    if (rect.height > 0) window.pageMenu.popupSize?.(shown.token, rect.height)
  }, [shown, sections])
  if (!shown || sections.length === 0) return null
  const pick = (id: string) => {
    const activeToken = shown.token
    setShown(null)
    void window.pageMenu.popupPick?.(activeToken, id).catch(() => {})
  }
  return (
    <div className="p-2.5">
      <div ref={panel} role="menu" aria-label="Page menu" data-page-menu className="menu-panel context-menu-panel w-[248px]" onMouseDown={event => event.preventDefault()}>
        {sections.map((section, i) => (
          <div key={section[0].id}>
            {i > 0 ? <div className="divider my-1" /> : null}
            {section.map(item => {
              const Icon = ICONS[item.id.split(':')[0]] ?? TextCursorInput
              return (
                <button key={item.id} type="button" role="menuitem" className="menu-item" disabled={item.disabled} title={item.label} onClick={() => pick(item.id)}>
                  <Icon size={14} strokeWidth={1.5} className="shrink-0 text-tx3" /><span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {item.hint ? <span className="num shrink-0 text-xs text-tx3">{item.hint}</span> : null}
                </button>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}
