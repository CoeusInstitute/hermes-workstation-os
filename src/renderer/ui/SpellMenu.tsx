import { BookmarkPlus, BookPlus, ClipboardPaste, Copy, CornerDownLeft, FilePlus2, Scissors, Search, TextSelect, Trash2 } from 'lucide-react'
import { useContext, useEffect, useRef, useState } from 'react'
import { askAbout, askQuote } from '../../shared/askText'
import { searchUrl } from '../../shared/pageMenu'
import type { HostContextMenuPayload } from '../../shared/types'
import { usePromptLibrary } from '../chat/promptLibrary'
import { openWeb, POPOUT_SLOT } from '../viewport/useTabs'
import { focusWebviewByContentsId, webviewByContentsId } from '../viewport/webviews'
import { referenceFor } from '../viewport/projectLogic'
import { AskRow } from './ContextMenu'
import { Here } from './host'
import { menuKeys } from './Menu'
import { subscribeWindowFocus } from './windowFocus'

const ICON = { size: 14, strokeWidth: 1.5, className: 'shrink-0 text-tx3' } as const
const toast = (text: string) => window.dispatchEvent(new CustomEvent('hw:toast', { detail: text }))

type EditableField = HTMLTextAreaElement | HTMLInputElement

const isEditableField = (node: Element | null): node is EditableField =>
  Boolean(node && (node.tagName === 'TEXTAREA' || (node.tagName === 'INPUT' && !/^(button|checkbox|radio|submit|reset|file|image|range|color|hidden)$/i.test((node as HTMLInputElement).type))))

const isWordChar = (ch: string | undefined) => Boolean(ch && /[\p{L}\p{N}_'-]/u.test(ch))

/** Resolves the exact `[start, end]` range of a misspelled word in a host `<textarea>`/`<input>` using the right-click caret
 *  so replacements stay deterministic even when focus shifts, keyboard nav runs, or Chromium's `replaceMisspelling` no-ops. */
export function findMisspelledRange(
  text: string,
  word: string,
  caretStart: number,
  caretEnd: number
): { start: number; end: number } | null {
  if (!text || !word) return null
  const matches: Array<{ start: number; end: number }> = []
  let pos = 0
  while (pos <= text.length - word.length) {
    const idx = text.indexOf(word, pos)
    if (idx < 0) break
    const end = idx + word.length
    const leftOk = idx === 0 || !isWordChar(text[idx - 1])
    const rightOk = end === text.length || !isWordChar(text[end])
    if (leftOk && rightOk) matches.push({ start: idx, end })
    pos = idx + 1
  }
  if (matches.length === 0) return null
  const lo = Math.min(caretStart, caretEnd)
  const hi = Math.max(caretStart, caretEnd)
  // Exact hit: caret/selection sits inside or touches the right-clicked word.
  const touching = matches.find(m => m.start <= hi && m.end >= lo)
  if (touching) return touching
  // Single unambiguous match in the field (e.g. right-clicked while field was unfocused).
  if (matches.length === 1) return matches[0]
  // Nearest match only when immediately adjacent to the caret so we never overwrite a distant duplicate.
  let nearest: { start: number; end: number } | null = null
  let bestDist = Infinity
  for (const m of matches) {
    const dist = hi < m.start ? m.start - hi : lo > m.end ? lo - m.end : 0
    if (dist < bestDist) { bestDist = dist; nearest = m }
  }
  return bestDist <= 2 ? nearest : null
}

/** Synchronously replaces `[start, end]` inside a React-controlled host `<textarea>` or `<input>`, preserving native
 *  `Ctrl+Z` undo via `execCommand('insertText')` and falling back to the native value setter + `input` event. */
export function replaceHostTextRange(
  el: EditableField,
  start: number,
  end: number,
  replacement: string
): boolean {
  if (!el.isConnected) return false
  const before = el.value
  if (start < 0 || end < start || end > before.length) return false
  const expected = before.slice(0, start) + replacement + before.slice(end)
  const nextCaret = start + replacement.length
  el.focus({ preventScroll: true })
  el.setSelectionRange(start, end)
  try {
    const doc = el.ownerDocument // its own: it may stand in a popup's window
    if (typeof doc.execCommand === 'function') {
      doc.execCommand('insertText', false, replacement)
    }
  } catch { /* fall back to native setter below */ }
  if (el.value === expected) {
    try { el.setSelectionRange(nextCaret, nextCaret) } catch { /* ignore */ }
    return true
  }
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set
  if (setter) setter.call(el, expected)
  else el.value = expected
  try { el.setSelectionRange(nextCaret, nextCaret) } catch { /* ignore */ }
  el.dispatchEvent(new Event('input', { bubbles: true }))
  return el.value === expected
}

interface HostSpellTarget {
  el: EditableField
  caretStart: number
  caretEnd: number
  range: { start: number; end: number } | null
}

/** Host window right-click context menu: spelling corrections on misspelled words, Cut/Copy/Paste/Select all + Save prompt
 *  to library in the message box, and Copy / Copy & insert in chat / Add to Notes-Vault for highlighted text everywhere. */
export function SpellMenu() {
  const { host, name } = useContext(Here) // one of these stands in every window; each answers for its own
  const [menu, setMenu] = useState<HostContextMenuPayload | null>(null)
  const [inComposer, setInComposer] = useState(false)
  const [inTranscript, setInTranscript] = useState(false)
  const [file, setFile] = useState<string | undefined>() // the file the selected text is from
  const [label, setLabel] = useState('') // what the field calls itself
  const panel = useRef<HTMLDivElement>(null)
  const lastContextField = useRef<{ el: EditableField; caretStart: number; caretEnd: number; at: number } | null>(null)
  const hostTarget = useRef<HostSpellTarget | null>(null)

  useEffect(() => {
    const onContext = (event: MouseEvent) => {
      const node = (event.target as Node | null)?.nodeType === 1 ? event.target as Element : null
      const field = node?.closest('textarea, input') ?? null
      if (isEditableField(field)) {
        lastContextField.current = {
          el: field,
          caretStart: field.selectionStart ?? 0,
          caretEnd: field.selectionEnd ?? 0,
          at: Date.now()
        }
      } else {
        lastContextField.current = null
      }
    }
    host.addEventListener('contextmenu', onContext, true)
    return () => host.removeEventListener('contextmenu', onContext, true)
  }, [host])

  useEffect(() => window.shell.onSpellMenu(next => {
    if ((next.float ?? '') !== name) return
    const { document } = host
    // A right-click on a file's page with nothing selected: whoever shows that page may have a menu for the file.
    if (!next.word && !next.isEditable && !next.selectionText?.trim()) {
      webviewByContentsId(next.contentsId)?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: next.x, clientY: next.y }))
      return
    }
    let field: EditableField | null = null
    let caretStart = 0
    let caretEnd = 0
    if (typeof next.contentsId !== 'number') {
      const recent = lastContextField.current
      if (recent && Date.now() - recent.at < 1500 && recent.el.isConnected) {
        field = recent.el
        caretStart = field.selectionStart ?? recent.caretStart
        caretEnd = field.selectionEnd ?? recent.caretEnd
      } else {
        const hit = typeof document.elementFromPoint === 'function' ? document.elementFromPoint(next.x, next.y) : null
        const candidate = hit?.closest('textarea, input') ?? document.activeElement
        if (isEditableField(candidate)) {
          field = candidate
          caretStart = candidate.selectionStart ?? 0
          caretEnd = candidate.selectionEnd ?? 0
        }
      }
    }
    hostTarget.current = field
      ? {
          el: field,
          caretStart,
          caretEnd,
          range: next.word ? findMisspelledRange(field.value, next.word, caretStart, caretEnd) : null
        }
      : null

    const active = (field ?? document.activeElement) as HTMLElement | null
    setInComposer(Boolean(active && (active.hasAttribute('data-composer-input') || active.closest('[data-composer-input]'))))
    const selNode = host.getSelection()?.anchorNode
    const selEl = selNode?.nodeType === 1 ? selNode as HTMLElement : selNode?.parentElement
    setInTranscript(Boolean(selEl?.closest('[data-transcript]')))
    setFile((webviewByContentsId(next.contentsId) ?? field ?? selEl)?.closest<HTMLElement>('[data-source-file]')?.dataset.sourceFile)
    setLabel(field?.getAttribute('aria-label') || field?.getAttribute('placeholder') || '')
    setMenu(next)
  }), [host, name])

  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const onDown = (event: MouseEvent) => { if (!panel.current?.contains(event.target as Node)) close() }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); close() } else if (event.key.length === 1 && menu.isEditable) close() }
    // Use real OS-window focus (not DOM `window.blur`) so right-clicking inside a `<webview>` does not dismiss the menu immediately.
    // A popup's window has no such page of its own losing it the focus unseen: its own blur will do.
    const offFocus = name ? (() => { const gone = () => { if (host.document.activeElement?.tagName !== 'WEBVIEW') close() }; host.addEventListener('blur', gone); return () => host.removeEventListener('blur', gone) })() : subscribeWindowFocus(focused => { if (!focused) close() })
    const offShortcut = (name ? window.floats : window.viewportKeys)?.onShortcut?.((key: unknown) => { if (key === 'escape') close() }) ?? (() => {})
    host.addEventListener('mousedown', onDown)
    host.addEventListener('keydown', onKey, true)
    host.addEventListener('resize', close)
    return () => { offFocus(); offShortcut(); host.removeEventListener('mousedown', onDown); host.removeEventListener('keydown', onKey, true); host.removeEventListener('resize', close) }
  }, [menu, host, name])
  if (!menu) return null

  const hasSpell = Boolean(menu.word)
  const selectionText = menu.selectionText ?? ''
  const hasSelection = selectionText.trim().length > 0
  const isEditable = Boolean(menu.isEditable)
  const showInsertInChat = !isEditable && hasSelection && !POPOUT_SLOT
  // In a field too, so text in an open file can be looked up or kept; what may not be copied (a password) is offered neither.
  const showSearch = hasSelection && (!isEditable || Boolean(menu.editFlags?.canCopy))
  const showClipToVault = showSearch && typeof window.vaultClip?.save === 'function'
  const showSavePrompt = isEditable && hasSelection && !POPOUT_SLOT && inComposer
  if (!hasSpell && !isEditable && !hasSelection) return null

  // Nothing selected (or a password): the file the field shows, else the field by its name. The message field itself has nothing to ask about.
  const about = showSearch ? askQuote(selectionText, file) : file ? referenceFor(file, false) : label && !inComposer ? askAbout(`the "${label}" field`) : ''

  const editFlags = menu.editFlags ?? {}
  const canCut = Boolean(editFlags.canCut && hasSelection)
  const canCopy = Boolean(editFlags.canCopy || hasSelection)
  const canPaste = Boolean(editFlags.canPaste)
  const canDelete = Boolean(editFlags.canDelete)
  const canSelectAll = Boolean(editFlags.canSelectAll)

  const spellRows = hasSpell ? Math.max(1, menu.suggestions.length) + 1 : 0
  const editRows = isEditable
    ? (canDelete ? 5 : 4) + (showSavePrompt ? 1 : 0) + (about ? 1 : 0) + (showSearch ? 1 : 0) + (showClipToVault ? 1 : 0)
    : hasSelection ? 1 + (showInsertInChat ? 1 : 0) + (showSearch ? 2 : 0) + (showClipToVault ? 1 : 0) : 0
  const dividers = (hasSpell ? 1 : 0) + (hasSpell && editRows > 0 ? 1 : 0) + (showSavePrompt ? 1 : 0) + (isEditable && about ? 1 : 0)
  const width = 250
  const height = (spellRows + editRows) * 32 + dividers * 9 + 14
  const left = Math.max(4, Math.min(menu.x, host.innerWidth - width - 8))
  // Under the pointer when there is room, otherwise above it, and never covering the target line.
  const top = menu.y + 14 + height <= host.innerHeight - 4
    ? Math.max(4, menu.y + 14)
    : Math.max(4, Math.min(menu.y - 14 - height, host.innerHeight - height - 4))

  const inFloat = name || undefined // main acts on this window's page, not on the Workstation's
  const runOnTarget = (cid: number | undefined, fn: () => void) => {
    if (typeof cid === 'number') {
      focusWebviewByContentsId(cid)
      requestAnimationFrame(() => {
        focusWebviewByContentsId(cid)
        fn()
      })
      return
    }
    const target = hostTarget.current
    if (target?.el?.isConnected) target.el.focus({ preventScroll: true })
    fn()
  }

  const pick = (word: string) => {
    const cid = menu.contentsId
    const origWord = menu.word
    const target = typeof cid !== 'number' ? hostTarget.current : null
    setMenu(null)
    if (target?.el?.isConnected && origWord) {
      const range = target.range && target.el.value.slice(target.range.start, target.range.end) === origWord
        ? target.range
        : findMisspelledRange(target.el.value, origWord, target.caretStart, target.caretEnd)
      if (range && replaceHostTextRange(target.el, range.start, range.end, word)) {
        return
      }
    }
    runOnTarget(cid, () => { void window.shell.spellReplace(word, cid ?? inFloat).catch(() => {}) })
  }
  const learn = () => {
    const { word, contentsId } = menu
    const target = typeof contentsId !== 'number' ? hostTarget.current : null
    setMenu(null)
    focusWebviewByContentsId(contentsId)
    if (target?.el?.isConnected) target.el.focus({ preventScroll: true })
    void window.shell.spellLearn(word, contentsId ?? inFloat).catch(() => {})
  }
  const copySelection = () => {
    const { contentsId } = menu
    setMenu(null)
    if (selectionText) {
      void window.shell.copy(selectionText).then(ok => { if (ok) toast('Copied to clipboard') }).catch(() => {})
      return
    }
    runOnTarget(contentsId, () => { void window.shell.editAction?.('copy', contentsId ?? inFloat).catch(() => {}) })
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
    void window.vaultClip.save({ kind: inTranscript ? 'chat' : 'selection', text, ...(file ? { file } : {}) }).catch(err => toast(`Could not clip: ${String((err as Error)?.message ?? err)}`))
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
    runOnTarget(cid, () => { void window.shell.editAction?.(action, cid ?? inFloat).catch(() => {}) })
  }

  const searchWeb = () => { const text = selectionText; setMenu(null); openWeb(searchUrl(text)) }
  const shown = selectionText.trim().replace(/\s+/g, ' ')
  const lookUp = (
    <>
      {about ? <AskRow text={about} onClose={() => setMenu(null)} /> : null}
      {showSearch ? (
        <button type="button" role="menuitem" className="menu-item" title="Open a web search for the highlighted text in a canvas tab" onClick={searchWeb}>
          <Search {...ICON} /><span className="min-w-0 flex-1 truncate">Search the web for &ldquo;{shown.length > 40 ? `${shown.slice(0, 40)}\u2026` : shown}&rdquo;</span>
        </button>
      ) : null}
      {showClipToVault ? (
        <button type="button" role="menuitem" className="menu-item" title="Save the highlighted excerpt into your dynamic Notes-Vault" onClick={clipToNotesVault}>
          <FilePlus2 {...ICON} className="shrink-0 text-ac" /><span className="flex-1">Add to Notes-Vault</span>
        </button>
      ) : null}
    </>
  )

  const ariaLabel = hasSpell ? `Spelling of ${menu.word}` : isEditable ? 'Text actions' : 'Selection actions'

  return (
    <>
      {/* Transparent catch-layer so clicking back onto an out-of-process `<webview>` dismisses the menu cleanly without stealing focus. */}
      <div className="fixed inset-0 z-[119]" onMouseDown={e => { e.preventDefault(); setMenu(null) }} onContextMenu={e => { e.preventDefault(); setMenu(null) }} />
      {/* The panel never takes the keyboard on mousedown: the caret and text selection stay intact until the verb runs. */}
      <div ref={panel} role="menu" aria-label={ariaLabel} data-spell-menu className="menu-panel context-menu-panel no-drag fixed z-[120]" style={{ left, top, width }}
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
            {about ? <><div className="divider my-1" />{lookUp}</> : null}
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
            {lookUp}
          </>
        ) : null}
      </div>
    </>
  )
}
