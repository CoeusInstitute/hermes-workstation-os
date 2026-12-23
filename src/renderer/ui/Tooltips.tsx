import { Ban } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useHost } from './host'
import { type Held, holdTitle, parseTip, placeTip, releaseTitle, tipTarget } from './tipLogic'

/** How long the pointer rests on a control before its tooltip shows. Desktop uses 200 ms; a little longer here keeps a sweep
 *  across a toolbar quiet. */
const REST_MS = 320
/** After a tooltip closes the next control answers at once for this long, so reading along a row of controls is not a wait each time. */
const WARM_MS = 400
const FOCUS_MS = 250

interface Showing { text: string; anchor: DOMRect; x: number; off: boolean }

/** The window's one tooltip. Every control keeps its plain `title` (and an icon-only control its `aria-label`): this layer
 *  shows that text as glass in the window's own type, with its keys as caps, and holds the `title` meanwhile so the system's
 *  grey box never appears. Mounted once in `App`. A page in a browser tab draws its own. */
export function Tooltips() {
  const host = useHost()
  const [showing, setShowing] = useState<Showing | null>(null)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  const pop = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const { document } = host
    let held: Held | null = null
    let timer = 0
    let frame = 0
    let closedAt = 0
    let quiet: Element | null = null // the control the user pressed: it says nothing more until the pointer has left it
    let keyboard = false
    let last = { x: 0, y: 0 }
    let described = false // this layer set aria-describedby on the control (one of its own is left alone)
    let at: DOMRect | null = null
    // The control went away or out of sight under a pointer that did not move (a reply ended, a list reloaded): so does its tooltip.
    const sight = typeof host.IntersectionObserver === 'undefined' ? null : new host.IntersectionObserver(entries => { if (entries.some(e => !e.isIntersecting)) drop() })

    const show = (x: number) => {
      if (!held || !held.el.isConnected) return
      at = held.el.getBoundingClientRect()
      if (!held.el.hasAttribute('aria-describedby')) { held.el.setAttribute('aria-describedby', 'hw-tip'); described = true }
      setShowing({ text: held.text, anchor: at, x, off: held.el.matches(':disabled, [aria-disabled="true"]') })
    }
    function drop() {
      window.clearTimeout(timer)
      if (!held) return
      sight?.unobserve(held.el)
      if (described) held.el.removeAttribute('aria-describedby')
      described = false; at = null
      releaseTitle(held)
      held = null
      closedAt = performance.now()
      setShowing(null); setPlace(null)
    }
    const take = (el: HTMLElement, text: string, wait: number, x: number) => {
      drop()
      held = holdTitle(el, text, fresh => setShowing(now => (now ? { ...now, text: fresh } : now)))
      sight?.observe(el)
      timer = window.setTimeout(() => show(x), wait)
    }
    const look = () => {
      frame = 0
      // A hover preview is the tooltip of what it previews: never two floats for one thing.
      const hit = document.querySelector('[data-hover-preview]') ? null : tipTarget(document.elementFromPoint(last.x, last.y))
      if (quiet && hit?.el !== quiet) quiet = null
      if (!hit || hit.el === quiet) { drop(); return }
      if (held?.el === hit.el) return
      // Warm: a tooltip is open now, or closed a moment ago. Read before `take`, which closes the open one.
      const warm = Boolean(held && at) || performance.now() - closedAt < WARM_MS
      take(hit.el, hit.text, warm ? 0 : REST_MS, last.x)
    }
    const move = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      keyboard = false
      last = { x: event.clientX, y: event.clientY }
      if (!frame) frame = host.requestAnimationFrame(look)
    }
    // Pressing a control is acting on it, not reading about it.
    const press = () => { keyboard = false; quiet = held?.el ?? tipTarget(document.elementFromPoint(last.x, last.y))?.el ?? null; drop() }
    const key = (event: KeyboardEvent) => { keyboard = true; if (event.key !== 'Shift' && event.key !== 'Control' && event.key !== 'Alt') drop() }
    // Keyboard focus shows it too; a click's focus, or the focus a closing menu gives back, does not.
    const focus = (event: FocusEvent) => {
      const el = event.target as HTMLElement | null
      if (!keyboard || !el?.matches?.(':focus-visible')) return
      const hit = tipTarget(el)
      if (!hit || hit.el !== el) return
      const box = el.getBoundingClientRect()
      take(el, hit.text, FOCUS_MS, (box.left + box.right) / 2)
    }
    const away = () => { quiet = null; drop() }
    // A page in a browser tab takes the pointer without a word to this window: leaving for it, or for nothing, ends the tooltip.
    const out = (event: PointerEvent) => { const to = event.relatedTarget as Element | null; if (!to || to.tagName === 'WEBVIEW') away() }
    // Scrolling moves things under a pointer at rest (a reply being written scrolls all the time): only a control that moved loses its tooltip.
    const scrolled = () => { if (!held || !at) return; const now = held.el.getBoundingClientRect(); if (Math.abs(now.top - at.top) > 1 || Math.abs(now.left - at.left) > 1) drop() }

    host.addEventListener('pointermove', move, { capture: true, passive: true })
    host.addEventListener('pointerdown', press, true)
    host.addEventListener('keydown', key, true)
    host.addEventListener('focusin', focus, true)
    host.addEventListener('focusout', drop, true)
    host.addEventListener('pointerout', out, true)
    host.addEventListener('scroll', scrolled, true)
    host.addEventListener('blur', away)
    return () => {
      drop(); host.cancelAnimationFrame(frame); sight?.disconnect()
      host.removeEventListener('pointermove', move, true)
      host.removeEventListener('pointerdown', press, true)
      host.removeEventListener('keydown', key, true)
      host.removeEventListener('focusin', focus, true)
      host.removeEventListener('focusout', drop, true)
      host.removeEventListener('pointerout', out, true)
      host.removeEventListener('scroll', scrolled, true)
      host.removeEventListener('blur', away)
    }
  }, [host])

  // Measured once it is drawn, then placed: its size depends on its words.
  useLayoutEffect(() => {
    const box = pop.current
    if (!showing || !box) return
    const at = placeTip(showing.anchor, { width: box.offsetWidth, height: box.offsetHeight }, { width: host.innerWidth, height: host.innerHeight }, showing.x)
    setPlace({ left: at.left, top: at.top })
  }, [showing, host])

  if (!showing) return null
  const { lead, rest, keys } = parseTip(showing.text)
  return createPortal(
    <div ref={pop} id="hw-tip" role="tooltip" className="glass-menu tip-pop" data-shown={place ? 'true' : 'false'} data-long={showing.text.length > 200 ? 'true' : undefined} style={{ left: place?.left ?? 0, top: place?.top ?? 0 }}>
      {lead || showing.off || keys.length ? (
        <div className="tip-lead">
          {showing.off ? <Ban size={12} strokeWidth={1.6} className="tip-off" aria-hidden /> : null}
          <span>{lead}</span>
          {keys.length ? <span className="tip-keys">{keys.map((k, i) => <kbd key={i} className="kbd">{k}</kbd>)}</span> : null}
        </div>
      ) : null}
      {rest ? <div className="tip-rest">{rest}</div> : null}
    </div>,
    host.document.body
  )
}
