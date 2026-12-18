// The window's tooltips, apart from React: what a tooltip says in parts, where it goes, and how a control's `title` is held
// while its tooltip shows. `Tooltips.tsx` draws; this file decides, so it can be tested without a window.

/** A tooltip in parts: what the control does, anything more about it, and its keys as caps. */
export interface TipParts { lead: string; rest: string; keys: string[] }

const KEY = '(?:Ctrl|Alt|Shift|Win|Cmd|Esc|Enter|Space|Tab|Del|Delete|Backspace|Home|End|PgUp|PgDn|Up|Down|Left|Right|F\\d{1,2})'
// "(Ctrl+Shift+P)", "(Esc)", "(Alt+Up)", "(Ctrl+\)" at the very end, with or without a full stop after it.
const KEYS_AT_END = new RegExp(`\\s*\\((${KEY}(?:\\+[^\\s()+]+|\\+\\+)*)\\)\\s*\\.?\\s*$`)
// The end of the first sentence, not an abbreviation's dot ("e.g. a file").
const FIRST_SENTENCE = /^([\s\S]{3,140}?[.!?])\s+(?=[A-Z0-9"'(\[])/

/** Splits a control's tooltip text. The keys in brackets at its end become caps; the first sentence leads and the rest
 *  follows under it. A text in one piece is all lead. */
export function parseTip(text: string): TipParts {
  let body = text.replace(/[ \t]+/g, ' ').trim()
  let keys: string[] = []
  const found = KEYS_AT_END.exec(body)
  if (found) {
    keys = found[1].split('+').map(k => k || '+').filter((k, i, all) => !(k === '+' && all[i - 1] === '+'))
    body = body.slice(0, found.index).trim()
  }
  const line = body.indexOf('\n')
  if (line > 0) return { lead: body.slice(0, line).trim(), rest: body.slice(line + 1).replace(/\s*\n\s*/g, ' ').trim(), keys }
  const cut = FIRST_SENTENCE.exec(body)
  if (cut && !/\b(?:e\.g|i\.e|vs|etc|approx)\.$/i.test(cut[1])) return { lead: cut[1].replace(/\.$/, ''), rest: body.slice(cut[0].length).trim(), keys }
  // A long text in one piece (a card's whole description) is not a headline: it is shown as the body, where it is cut after ten rows.
  if (body.length > 160) return { lead: '', rest: body, keys }
  return { lead: body.replace(/([^.!?…])\.$/, '$1'), rest: '', keys }
}

export interface Box { left: number; top: number; right: number; bottom: number }
const GAP = 7
const EDGE = 8

/** Where the tooltip goes: above its control, below it when there is no room above (the top strip), centred on it and kept
 *  inside the window. A wide row is not a point: there the tooltip follows where the pointer came to rest. */
export function placeTip(anchor: Box, size: { width: number; height: number }, win: { width: number; height: number }, pointerX?: number): { left: number; top: number; side: 'above' | 'below' } {
  const roomAbove = anchor.top - GAP - EDGE
  const roomBelow = win.height - anchor.bottom - GAP - EDGE
  const side = roomAbove >= size.height || roomAbove >= roomBelow ? 'above' : 'below'
  const wide = anchor.right - anchor.left > 280
  const centre = wide && pointerX !== undefined ? Math.min(Math.max(pointerX, anchor.left), anchor.right) : (anchor.left + anchor.right) / 2
  const left = Math.round(Math.min(Math.max(centre - size.width / 2, EDGE), Math.max(EDGE, win.width - size.width - EDGE)))
  const top = Math.round(side === 'above' ? Math.max(EDGE, anchor.top - GAP - size.height) : Math.min(anchor.bottom + GAP, Math.max(EDGE, win.height - size.height - EDGE)))
  return { left, top, side }
}

const clean = (text: string | null | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim()
const CONTROL = 'button, [role="button"], a[href], [role="tab"], [role="switch"], [role="checkbox"], summary'

/** The control under the pointer that has something to say, and what: its `title` (or the one this layer is holding for it),
 *  or the name of a control that shows an icon only. Nothing for a text that only repeats what is already readable. */
export function tipTarget(from: Element | null): { el: HTMLElement; text: string } | null {
  if (from instanceof Element && from.closest('[data-no-tooltip]')) return null
  for (let el = from as HTMLElement | null; el && el !== document.body; el = el.parentElement) {
    if (el.nodeType !== 1 || typeof el.getAttribute !== 'function') continue
    let text = clean(el.getAttribute('title') ?? el.getAttribute('data-tip'))
    if (!text && el.matches(CONTROL) && !clean(el.innerText ?? el.textContent)) text = clean(el.getAttribute('aria-label'))
    if (!text) continue
    // What it would say is on the control in full already: a tooltip that repeats a readable label is noise (it still shows for a cut one).
    const shown = clean(el.innerText ?? el.textContent)
    if (shown && shown.toLowerCase() === text.toLowerCase() && !isCut(el)) {
      if (el.matches(CONTROL)) return null
      continue // a span that holds a name for when it is cut: the control around it speaks instead
    }
    return { el, text }
  }
  return null
}
const isCut = (el: HTMLElement): boolean => {
  // An inline box reports no width of its own: only a box that has one can be cut.
  // Cut at the side (an ellipsis) or below (a clamp to two rows): `innerText` gives the whole text either way.
  const cut = (box: HTMLElement) => box.clientWidth > 0 && (box.scrollWidth - box.clientWidth > 2 || box.scrollHeight - box.clientHeight > 2)
  if (cut(el)) return true
  for (const child of el.querySelectorAll<HTMLElement>('*')) if (cut(child)) return true
  return false
}

/** A control whose `title` this layer holds while its tooltip shows, so the system's own tooltip never appears beside it. */
export interface Held { el: HTMLElement; text: string; gone: boolean; watch: MutationObserver | null }

/** Takes the control's `title` out of the page for the time its tooltip shows. React still owns the attribute: a new value
 *  it writes meanwhile is taken too (`onText`), and a removal is remembered so that nothing stale is put back. */
export function holdTitle(el: HTMLElement, text: string, onText: (text: string) => void): Held {
  const held: Held = { el, text, gone: false, watch: null }
  if (el.hasAttribute('title')) { el.setAttribute('data-tip', text); el.removeAttribute('title') }
  // React removes a prop with removeAttribute, which changes nothing on an attribute already taken out: only this sees it.
  el.removeAttribute = function (name: string) { if (name === 'title') { held.gone = true; Element.prototype.removeAttribute.call(this, 'data-tip') } return Element.prototype.removeAttribute.call(this, name) }
  if (typeof MutationObserver !== 'undefined') {
    held.watch = new MutationObserver(() => {
      const fresh = el.getAttribute('title')
      if (fresh === null) return
      held.text = clean(fresh); held.gone = false
      el.setAttribute('data-tip', held.text); Element.prototype.removeAttribute.call(el, 'title')
      onText(held.text)
    })
    held.watch.observe(el, { attributes: true, attributeFilter: ['title'] })
  }
  return held
}

/** Gives the `title` back as React last set it, or leaves it away when React took it away meanwhile. */
export function releaseTitle(held: Held): void {
  held.watch?.disconnect(); held.watch = null
  const el = held.el
  delete (el as { removeAttribute?: unknown }).removeAttribute
  const kept = el.getAttribute('data-tip')
  if (kept !== null) { el.removeAttribute('data-tip'); if (!held.gone) el.setAttribute('title', kept) }
}
