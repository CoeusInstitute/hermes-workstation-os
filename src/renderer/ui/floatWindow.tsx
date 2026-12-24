import { Minus, Square, SquareArrowOutDownLeft, SquareArrowOutUpRight } from 'lucide-react'
import { type ReactNode, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { type FloatEvent, type FloatPlace, type FloatSpec, writeSpec } from '../../shared/float'
import { Toast } from '../shell/Toast'
import { rim } from './frame'
import { addHost, Here, type Host, removeHost, setFront } from './host'
import { SpellMenu } from './SpellMenu'
import { Tooltips } from './Tooltips'

/**
 * A popup that can leave the Workstation window: dragged over its edge, or by its button, it goes into a window of its own that can stand
 * on any screen (main's half is `src/main/floats.ts`). The new window is an empty page this one draws into: the popup's element is carried
 * over with everything in it, so nothing typed, streaming or scrolled is lost and every store stays the one there is.
 */
export interface Float {
  host: Host; isOut: boolean
  /** Counts up when the new window has its style sheets: what was measured or scrolled to its end before is done again on it. */
  ready: number
  /** True for the moment of the move: a `<webview>` cannot be carried between windows and is drawn again after it. */
  moving: boolean
  moveOut(): void; dock(): void
  /** Called while the popup is dragged: past the window's edge it shows that letting go moves it out. */
  dragged(e: { clientX: number; clientY: number }): void
  /** A drag of the popup ended: let go outside the window, it goes there. `grab`: the point of the popup that was held. */
  dropped(e: { clientX: number; clientY: number }, grab: { x: number; y: number }, /** It goes there from inside the window too. */ anywhere?: boolean): boolean
  wrap(node: ReactNode): ReactNode
}

const handlers = new Map<string, (event: FloatEvent) => void>()
let wired = false
function wire(): void {
  if (wired) return
  wired = true
  window.floats!.onEvent(event => { if (event.type === 'focus' || event.type === 'blur') setFront(event.name, event.type === 'focus'); handlers.get(event.name)?.(event) })
}
const canFloat = () => Boolean(window.floats) && !new URLSearchParams(location.search).has('popout')
/** The look of this page in another one: its style sheets and the theme on its root, now and as they change. Resolves when it can be shown. */
function dress(host: Host, title: string): { ready: Promise<unknown>; stop(): void } {
  const doc = host.document, root = document.documentElement, waits: Promise<unknown>[] = []
  doc.title = title
  doc.body.dataset.float = ''
  const copies = new Map<Node, HTMLElement>()
  const add = (node: Node) => {
    if (!(node instanceof HTMLStyleElement || (node instanceof HTMLLinkElement && node.rel === 'stylesheet'))) return
    const copy = node.cloneNode(true) as HTMLElement
    if (copy instanceof HTMLLinkElement) { copy.href = (node as HTMLLinkElement).href; waits.push(new Promise(done => { copy.onload = copy.onerror = done })) }
    copies.set(node, copy)
    doc.head.append(copy)
  }
  document.head.childNodes.forEach(add)
  // A sheet that grows after it was made (the text editor's) is written again.
  const sheet = (m: MutationRecord) => {
    if (m.target === document.head) { m.addedNodes.forEach(add); m.removedNodes.forEach(n => { copies.get(n)?.remove(); copies.delete(n) }); return }
    const from = m.target instanceof HTMLStyleElement ? m.target : m.target.parentNode, copy = from && copies.get(from)
    if (copy) copy.textContent = from.textContent
  }
  const theme = () => { for (const a of root.attributes) if (a.name !== 'data-focus') doc.documentElement.setAttribute(a.name, a.value); for (const a of [...doc.documentElement.attributes]) if (a.name !== 'data-focus' && !root.hasAttribute(a.name)) doc.documentElement.removeAttribute(a.name) }
  theme()
  const edge = () => { const r = rim(host.devicePixelRatio || 1); doc.body.style.setProperty('--rim-top', `${r.top}px`); doc.body.style.setProperty('--rim-far', `${r.far}px`) }
  edge()
  host.addEventListener('resize', edge) // also when it goes to a screen with another scale
  const themes = new MutationObserver(theme), sheets = new MutationObserver(list => list.forEach(sheet))
  themes.observe(root, { attributes: true })
  sheets.observe(document.head, { childList: true, subtree: true, characterData: true })
  return { ready: Promise.race([Promise.all(waits), new Promise(done => setTimeout(done, 1500))]), stop: () => { themes.disconnect(); sheets.disconnect() } }
}

/** Puts an element, with all it holds, into another place or window. What was scrolled and what had the focus stay so. Answers how to scroll it again. */
function carry(box: HTMLElement, into: HTMLElement): () => void {
  const scrolled = [...box.querySelectorAll('*')].filter(e => e.scrollTop || e.scrollLeft).map(e => [e, e.scrollTop, e.scrollLeft] as const)
  const active = box.ownerDocument.activeElement as HTMLElement | null, focus = active && box.contains(active) ? active : null
  const settle = () => { for (const [e, top, left] of scrolled) { e.scrollTop = top; e.scrollLeft = left } }
  into.append(box)
  settle()
  focus?.focus({ preventScroll: true })
  return settle
}

let serial = 0 // no two windows share a name: one that is still closing would be answered instead of a new one
interface Own { id: string; host: Host; stop(): void }
const newBox = () => { const el = document.createElement('div'); el.style.display = 'contents'; el.dataset.floatBox = ''; return el }

export function useFloat(options: {
  /** Its own for as long as it is open: letters, digits, `:` and `-`. */ name: string; title: string; open: boolean; min?: { w: number; h: number }
  /** Where it stood in a window of its own when it was last seen, or where it is to open in one; null or none: in the Workstation window. */ place?: FloatPlace | FloatSpec | null
  onPlace?(place: FloatPlace | null): void
  /** The window's own close was used. */ onClose(): void
  /** A dialog that waits for an answer: the Workstation stays held while it stands elsewhere. */ holds?: boolean
  onFocus?(): void
  /** Asked when it opens: Hermes opened it, so it must not take the keyboard. */ quiet?(): boolean
  /** The size of its own window, from the room it takes now (nothing while it is out of sight). None: as large as it is. */ size?(now: DOMRect): { width: number; height: number }
}): Float {
  const { open, title } = options
  const now = useRef(options)
  now.current = options
  const outer = useContext(Here)
  const parent = outer.host
  const [can] = useState(canFloat)
  const [child, setChild] = useState<Own | null>(null)
  const [moving, setMoving] = useState(false)
  const [ready, setReady] = useState(0)
  const [box, setBox] = useState(newBox)
  const slot = useRef<HTMLDivElement | null>(null)
  const own = useRef<Own | null>(null)

  const leave = useCallback(() => {
    const o = own.current
    if (!o) return
    own.current = null
    // Out of the window before it closes: what is still in it then loses its listeners, React's own among them, and is dead when it opens again.
    if (box.ownerDocument === o.host.document) document.adoptNode(box)
    o.stop(); handlers.delete(o.id); removeHost(o.id)
    window.floats!.act(o.id, 'close')
  }, [box])
  const dock = useCallback(() => {
    if (!own.current) return
    flushSync(() => setMoving(true))
    if (slot.current) carry(box, slot.current)
    leave()
    flushSync(() => { setChild(null); setMoving(false) })
    now.current.onPlace?.(null)
  }, [box, leave])
  /** `shown`: the popup is on screen and moves; else it opens there. */
  const start = useCallback((spec: FloatSpec, shown: boolean): boolean => {
    if (own.current) return true
    wire()
    const { min, name, quiet } = now.current
    const id = `hw-float:${name}:${++serial}`
    const host = window.open('about:blank', id, writeSpec({ ...spec, minw: min?.w, minh: min?.h })) as Host | null
    if (!host) return false
    const look = dress(host, now.current.title)
    const made = own.current = { id, host, stop: look.stop }
    handlers.set(id, event => {
      const root = host.document.documentElement
      if (event.type === 'place' && event.place) { host.document.body.toggleAttribute('data-square', Boolean(event.place.max)); now.current.onPlace?.(event.place) }
      else if (event.type === 'close') {
        setFront(id, true) // what it says to this is said here, and if it stays (unsaved edits) it comes up
        now.current.onClose()
        setTimeout(() => { if (own.current === made) window.floats!.act(id, 'raise') }, 60)
      }
      else if (event.type === 'gone') { leave(); setBox(newBox()); setChild(null); now.current.onPlace?.(null) } // the window died with the popup in it: drawn anew in the Workstation
      else if (event.type === 'focus') { root.dataset.focus = 'true'; now.current.onFocus?.() }
      else if (event.type === 'blur') root.dataset.focus = 'false'
    })
    addHost(id, host)
    if (shown) flushSync(() => setMoving(true))
    const settle = carry(box, host.document.body)
    const done = () => { setChild(made); setMoving(false) }
    if (shown) flushSync(done); else done()
    const silent = quiet?.() ?? false
    void look.ready.then(() => {
      if (own.current !== made) return
      settle() // sizes are right only now that the style sheets are there
      flushSync(() => setReady(n => n + 1))
      window.floats!.act(id, silent ? 'show-quiet' : 'show')
    })
    return true
  }, [box, leave])

  // Open: back in the window it stood in. Closed or gone: that window goes too, and its place is kept by whoever keeps it.
  useLayoutEffect(() => {
    if (!open) return
    const { place, quiet } = now.current
    // Filling the screen would take the keyboard: not when Hermes opened it.
    if (can && place) start({ ...place, max: place.max && !quiet?.() ? 1 : undefined }, false)
    return () => { leave(); setChild(null) }
  }, [open, can, start, leave])
  useEffect(() => { if (child) child.host.document.title = title }, [child, title])
  // A dialog that waits for an answer still holds the Workstation while it stands elsewhere: a click there brings it up, as Windows' own dialogs do.
  useEffect(() => {
    const scrim = child && slot.current?.parentElement?.closest<HTMLElement>('.scrim')
    if (!scrim) return
    const up = (e: Event) => { e.stopPropagation(); e.preventDefault(); if (e.type === 'mousedown') window.floats!.act(child.id, 'raise') }
    scrim.addEventListener('mousedown', up); scrim.addEventListener('click', up)
    return () => { scrim.removeEventListener('mousedown', up); scrim.removeEventListener('click', up) }
  }, [child])

  const size = () => { const r = (box.firstElementChild ?? box).getBoundingClientRect(), as = now.current.size?.(r); return as ? { left: r.width ? r.left : 80, top: r.width ? r.top : 80, ...as } : r }
  const outside = (e: { clientX: number; clientY: number }) => can && !own.current && (e.clientX < 0 || e.clientY < 0 || e.clientX > parent.innerWidth || e.clientY > parent.innerHeight)
  const moveOut = () => { const r = size(); start({ w: r.width, h: r.height, ...(outer.name ? { x: parent.screenX + r.left, y: parent.screenY + r.top } : { dx: r.left, dy: r.top }) }, true) }
  const dragged = (e: { clientX: number; clientY: number }) => { box.toggleAttribute('data-leaving', outside(e)) }
  const dropped = (e: { clientX: number; clientY: number }, grab: { x: number; y: number }, anywhere = false) => {
    box.removeAttribute('data-leaving')
    if (!outside(e) && !(anywhere && can && !own.current)) return false
    const r = size()
    return start({ w: r.width, h: r.height, gx: grab.x, gy: grab.y }, true)
  }
  const latest = useRef(moveOut)
  latest.current = moveOut
  const here = useMemo(() => ({
    host: child?.host ?? parent, name: child?.id ?? outer.name,
    float: can ? { isOut: Boolean(child), moveOut: () => latest.current(), dock, act: (verb: 'minimize' | 'maximize') => { if (child) window.floats!.act(child.id, verb) } } : null
  }), [child, parent, outer.name, can, dock])
  const put = useCallback((el: HTMLDivElement | null) => { slot.current = el; if (el && !own.current) el.append(box) }, [box])
  const wrap = (node: ReactNode) => (
    <>
      {/* Before the portal: the popup must stand in the page when its own parts first measure themselves. */}
      <div ref={put} style={{ display: 'contents' }} data-float-away={child ? (options.holds ? 'held' : 'free') : undefined} />
      {createPortal(<Here.Provider value={here}>{node}{child ? <><SpellMenu /><Tooltips /><Toast /></> : null}</Here.Provider>, box)}
    </>
  )
  return { host: here.host, isOut: Boolean(child), ready, moving, moveOut, dock, dragged, dropped, wrap }
}

const ICON = { size: 14, strokeWidth: 1.5 }
/** For a popup's header: into a window of its own, and there back again, minimise and maximise. */
export function FloatButtons({ small = false }: { small?: boolean }) {
  const float = useContext(Here).float
  if (!float) return null
  const button = (label: string, tip: string, icon: ReactNode, act: () => void) => <button type="button" data-float-button className={`icon-btn shrink-0 ${small ? '!h-6 !w-6' : '!h-7 !w-7'}`} aria-label={label} title={tip} onClick={act}>{icon}</button>
  return float.isOut ? (
    <>
      {button('Move back into the Workstation', 'Move back into the Workstation window', <SquareArrowOutDownLeft {...ICON} />, float.dock)}
      {button('Minimise', 'Minimise to the taskbar', <Minus {...ICON} />, () => float.act('minimize'))}
      {button('Maximise', 'Fill the screen, or back to the earlier size', <Square size={11} strokeWidth={1.5} />, () => float.act('maximize'))}
    </>
  ) : button('Move to its own window', 'Move to its own window, for any screen. Dragging it out of the Workstation does the same.', <SquareArrowOutUpRight {...ICON} />, float.moveOut)
}
