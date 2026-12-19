import { BookmarkPlus, BookPlus, ClipboardPaste, Copy, CornerDownLeft, FilePlus2, Scissors, TextSelect, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { HostContextMenuPayload } from '../../shared/types'
import { usePromptLibrary } from '../chat/promptLibrary'
import { POPOUT_SLOT } from '../viewport/useTabs'
import { focusWebviewByContentsId } from '../viewport/webviews'
import { menuKeys } from './Menu'
import { subscribeWindowFocus } from './windowFocus'

const ICON = { size: 14, strokeWidth: 1.5, className: 'shrink-0 text-tx3' } as const
const toast = (text: string) => window.dispatchEvent(new CustomEvent('hw:toast', { detail: text }))

/** Host window right-click context menu: spelling corrections on misspelled words, Cut/Copy/Paste/Select all + Save prompt
 *  to library in the message box, and Copy / Copy & insert in chat / Add to Notes-Vault for highlighted text everywhere. */
export function SpellMenu() {
  const [menu, setMenu] = useState<HostContextMenuPayload | null>(null)
  const [inComposer, setInComposer] = useState(false)
  const [inTranscript, setInTranscript] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => window.shell.onSpellMenu(next => {
    const active = document.activeElement as HTMLElement | null
    setInComposer(Boolean(active && (active.hasAttribute('data-composer-input') || active.closest('[data-composer-input]'))))
    const selNode = window.getSelection()?.anchorNode
    const selEl = selNode?.nodeType === 1 ? selNode as HTMLElement : selNode?.parentElement
    setInTranscript(Boolean(selEl?.closest('[data-transcript]')))
    setMenu(next)
  }), [])
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const onDown = (event: MouseEvent) => { if (!panel.current?.contains(event.target as Node)) close() }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); close() } else if (event.key.length === 1 && menu.isEditable) close() }
    // Use real OS-window focus (not DOM `window.blur`) so right-clicking inside a `<webview>` does not dismiss the menu immediately.
    const offFocus = subscribeWindowFocus(focused => { if (!focused) close() })
    const offShortcut = window.viewportKeys?.onShortcut?.(key => { if (key === 'escape') close() }) ?? (() => {})
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', close)
    return () => { offFocus(); offShortcut(); window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey, true); window.removeEventListener('resize', close) }
  }, [menu])
  if (!menu) return null

  const hasSpell = Boolean(menu.word)
  const selectionText = menu.selectionText ?? ''
  const hasSelection = selectionText.trim().length > 0
  const isEditable = Boolean(menu.isEditable)
  const showInsertInChat = !isEditable && hasSelection && !POPOUT_SLOT
  const showClipToVault = !isEditable && hasSelection && typeof window.vaultClip?.save === 'function'
  const showSavePrompt = isEditable && hasSelection && !POPOUT_SLOT && inComposer
  if (!hasSpell && !isEditable && !hasSelection) return null

  const editFlags = menu.editFlags ?? {}
  const canCut = Boolean(editFlags.canCut && hasSelection)
  const canCopy = Boolean(editFlags.canCopy || hasSelection)
  const canPaste = Boolean(editFlags.canPaste)
  const canDelete = Boolean(editFlags.canDelete)
  const canSelectAll = Boolean(editFlags.canSelectAll)

  const spellRows = hasSpell ? Math.max(1, menu.suggestions.length) + 1 : 0
  const editRows = isEditable
    ? (canDelete ? 5 : 4) + (showSavePrompt ? 1 : 0)
    : hasSelection ? 1 + (showInsertInChat ? 1 : 0) + (showClipToVault ? 1 : 0) : 0
  const dividers = (hasSpell ? 1 : 0) + (hasSpell && editRows > 0 ? 1 : 0) + (showSavePrompt ? 1 : 0)
  const width = 250
  const height = (spellRows + editRows) * 32 + dividers * 9 + 14
  const left = Math.max(4, Math.min(menu.x, window.innerWidth - width - 8))
  // Under the pointer when there is room, otherwise above it, and never covering the target line.
  const top = menu.y + 14 + height <= window.innerHeight - 4
    ? Math.max(4, menu.y + 14)
    : Math.max(4, Math.min(menu.y - 14 - height, window.innerHeight - height - 4))

  const runOnTarget = (cid: number | undefined, fn: () => void) => {
    if (typeof cid === 'number') {
      focusWebviewByContentsId(cid)
      requestAnimationFrame(() => {
        focusWebviewByContentsId(cid)
        fn()
      })
      return
    }
    fn()
  }

  const pick = (word: string) => {
    const cid = menu.contentsId
    setMenu(null)
    runOnTarget(cid, () => { void window.shell.spellReplace(word, cid).catch(() => {}) })
  }
  const learn = () => {
    const { word, contentsId } = menu
    setMenu(null)
    focusWebviewByContentsId(contentsId)
    void window.shell.spellLearn(word, contentsId).catch(() => {})
  }
  const copySelection = () => {
    const { contentsId } = menu
    setMenu(null)
    if (selectionText) {
      void window.shell.copy(selectionText).then(ok => { if (ok) toast('Copied to clipboard') }).catch(() => {})
      return
    }
    runOnTarget(contentsId, () => { void window.shell.editAction?.('copy', contentsId).catch(() => {}) })
  }
  const copyAndInsert = () => {
    const text = selectionText
    setMenu(null)
    if (!text) return
    void window.shell.copy(text).catch(() => {})
    window.dispatchEvent(new CustomEvent('hw:compose', { detail: { text, append: true } }))
    toast('Copied & inserted in message box')
  }
  const clipToNotesVault = () => {
    const text = selectionText
    setMenu(null)
    if (!text.trim()) return
    void window.vaultClip.save({ kind: inTranscript ? 'chat' : 'selection', text }).catch(err => toast(`Could not clip: ${String((err as Error)?.message ?? err)}`))
  }
  const savePromptToLibrary = () => {
    const text = selectionText
    setMenu(null)
    const saved = usePromptLibrary.getState().save({ text })
    if (saved) toast(`Saved prompt to library · ${saved.title}`)
  }
  const editVerb = (action: 'cut' | 'copy' | 'paste' | 'delete' | 'selectAll') => {
    const cid = menu.contentsId
    setMenu(null)
    if (action === 'copy' && selectionText && typeof cid !== 'number') {
      void window.shell.copy(selectionText).then(ok => { if (ok) toast('Copied to clipboard') }).catch(() => {})
      return
    }
    runOnTarget(cid, () => { void window.shell.editAction?.(action, cid).catch(() => {}) })
  }

  const ariaLabel = hasSpell ? `Spelling of ${menu.word}` : isEditable ? 'Text actions' : 'Selection actions'

  return (
    <>
      {/* Transparent catch-layer so clicking back onto an out-of-process `<webview>` dismisses the menu cleanly without stealing focus. */}
      <div className="fixed inset-0 z-[119]" onMouseDown={e => { e.preventDefault(); setMenu(null) }} onContextMenu={e => { e.preventDefault(); setMenu(null) }} />
      {/* The panel never takes the keyboard on mousedown: the caret and text selection stay intact until the verb runs. */}
      <div ref={panel} role="menu" aria-label={ariaLabel} data-spell-menu className="menu-panel no-drag fixed z-[120]" style={{ left, top, width }}
        onMouseDown={event => event.preventDefault()} onKeyDown={event => menuKeys(event, () => setMenu(null))}>
        {hasSpell ? (
          <>
            {menu.suggestions.length
              ? menu.suggestions.map(word => <button key={word} type="button" role="menuitem" className="menu-item !text-tx" onClick={() => pick(word)}>{word}</button>)
              : <p className="px-2 py-1.5 text-sm text-tx3">No suggestion for this word</p>}
            <div className="divider my-1" />
            <button type="button" role="menuitem" className="menu-item" onClick={learn}>
              <BookPlus {...ICON} /><span className="min-w-0 truncate">Add &ldquo;{menu.word}&rdquo; to the dictionary</span>
            </button>
          </>
        ) : null}

        {hasSpell && (isEditable || hasSelection) ? <div className="divider my-1" /> : null}

        {isEditable ? (
          <>
            <button type="button" role="menuitem" className="menu-item" disabled={!canCut} onClick={() => editVerb('cut')}>
              <Scissors {...ICON} /><span className="flex-1">Cut</span><span className="num text-xs text-tx3">Ctrl+X</span>
            </button>
            <button type="button" role="menuitem" className="menu-item" disabled={!canCopy} onClick={() => editVerb('copy')}>
              <Copy {...ICON} /><span className="flex-1">Copy</span><span className="num text-xs text-tx3">Ctrl+C</span>
            </button>
            <button type="button" role="menuitem" className="menu-item" disabled={!canPaste} onClick={() => editVerb('paste')}>
              <ClipboardPaste {...ICON} /><span className="flex-1">Paste</span><span className="num text-xs text-tx3">Ctrl+V</span>
            </button>
            {canDelete ? (
              <button type="button" role="menuitem" className="menu-item" onClick={() => editVerb('delete')}>
                <Trash2 {...ICON} /><span className="flex-1">Delete</span><span className="num text-xs text-tx3">Del</span>
              </button>
            ) : null}
            <button type="button" role="menuitem" className="menu-item" disabled={!canSelectAll} onClick={() => editVerb('selectAll')}>
              <TextSelect {...ICON} /><span className="flex-1">Select all</span><span className="num text-xs text-tx3">Ctrl+A</span>
            </button>
            {showSavePrompt ? (
              <>
                <div className="divider my-1" />
                <button type="button" role="menuitem" className="menu-item" title="Save the selected text as a reusable prompt in your Prompt Library" onClick={savePromptToLibrary}>
                  <BookmarkPlus {...ICON} className="shrink-0 text-ac" /><span className="flex-1">Save prompt to library</span>
                </button>
              </>
            ) : null}
          </>
        ) : hasSelection ? (
          <>
            <button type="button" role="menuitem" className="menu-item" onClick={copySelection}>
              <Copy {...ICON} /><span className="flex-1">Copy</span><span className="num text-xs text-tx3">Ctrl+C</span>
            </button>
            {showInsertInChat ? (
              <button type="button" role="menuitem" className="menu-item" title="Copy the highlighted text and insert it into the message box" onClick={copyAndInsert}>
                <CornerDownLeft {...ICON} /><span className="flex-1">Copy &amp; insert in chat</span>
              </button>
            ) : null}
            {showClipToVault ? (
              <button type="button" role="menuitem" className="menu-item" title="Save the highlighted excerpt into your dynamic Notes-Vault" onClick={clipToNotesVault}>
                <FilePlus2 {...ICON} className="shrink-0 text-ac" /><span className="flex-1">Add to Notes-Vault</span>
              </button>
            ) : null}
          </>
        ) : null}
      </div>
    </>
  )
}
