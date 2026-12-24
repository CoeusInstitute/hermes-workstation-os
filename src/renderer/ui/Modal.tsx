import { GripHorizontal, X } from 'lucide-react'
import { type CSSProperties, type FormEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject, useCallback, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { FloatSpec } from '../../shared/float'
import { FloatButtons, useFloat } from './floatWindow'
import { hostOf, keysOf, useHost } from './host'
import { restoreFocus } from './restoreFocus'

export interface DragOffset { x: number; y: number }

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

/** Moves keyboard focus into a dialog when opened, traps Tab/Shift+Tab inside it, and restores focus when closed. */
export function useModalFocus(panelRef: RefObject<HTMLElement | null>, open: boolean, /** It came up by itself: the keyboard stays where it is until the user clicks in it. */ quiet = false): void {
  const fromRef = useRef<Element | null>(null)
  useEffect(() => {
    if (!open) return
    const el = panelRef.current
    fromRef.current = hostOf(el).document.activeElement
    if (el && !quiet && !el.contains(fromRef.current)) {
      const target = el.querySelector<HTMLElement>('[autofocus], input:not(:disabled), textarea:not(:disabled)')
        ?? [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].find(b => !b.hasAttribute('data-float-button')) // Enter on a dialog that just opened never moves it
        ?? el
      target.focus()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return
      const box = panelRef.current
      if (!box) return
      const now = box.ownerDocument.activeElement
      if (now && !box.contains(now) && (quiet || now.closest?.('[aria-modal="true"]'))) return // a dialog opened over this one, or what the user was typing in, has the keyboard
      const list = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(n => n.offsetParent !== null || n.getClientRects().length > 0)
      if (!list.length) return
      const first = list[0], last = list[list.length - 1]
      if (e.shiftKey) {
        if (now === first || !box.contains(now)) { e.preventDefault(); last.focus() }
      } else if (now === last || !box.contains(now)) {
        e.preventDefault(); first.focus()
      }
    }
    const off = keysOf(panelRef, onKey)
    return () => {
      off()
      restoreFocus(fromRef.current)
      fromRef.current = null
    }
  }, [open, panelRef])
}

/** Closes a modal on backdrop click only when the press both started AND ended on the scrim (dragging a text selection out never closes it). */
export function useScrimClose(onClose: () => void, enabled = true) {
  const downOnScrim = useRef(false)
  return {
    onMouseDown: (e: React.MouseEvent<HTMLElement>) => { downOnScrim.current = enabled && e.target === e.currentTarget },
    onClick: (e: React.MouseEvent<HTMLElement>) => {
      const ok = downOnScrim.current
      downOnScrim.current = false
      if (ok && enabled && e.target === e.currentTarget) onClose()
    }
  }
}

/**
 * Pure clamp for a modal's drag offset relative to its natural rect so its header
 * can never be dragged outside its bounding area (window or offset parent) where it would become unreachable.
 */
export function clampDragOffset(
  base: { left: number; top: number; width: number; height: number },
  next: DragOffset,
  view: { left?: number; top?: number; width: number; height: number },
  margin = 16
): DragOffset {
  const vLeft = view.left ?? 0
  const vTop = view.top ?? 0
  const minX = vLeft + margin - base.left
  const maxX = Math.max(minX, vLeft + view.width - margin - base.width - base.left)
  const minY = vTop + margin - base.top
  const maxY = Math.max(minY, vTop + view.height - 56 - base.top)
  return {
    x: Math.round(Math.max(minX, Math.min(maxX, next.x))),
    y: Math.round(Math.max(minY, Math.min(maxY, next.y)))
  }
}

/**
 * Adds smooth pointer-capture dragging to any modal or floating popup (excluding dropdown menus).
 * Attach `panelRef` to the floating card and spread `handleProps` onto its header / drag bar.
 * Pass `within: 'parent'` for an element positioned inside an `overflow-hidden` column so it never drags out of view.
 * Double-clicking the header resets the modal back to its starting position.
 * With `out` it can also leave for a window of its own, on any screen: draw the card through `wrap`, with `<FloatButtons>` in its header.
 */
export function useModalDrag(enabled = true, within: 'window' | 'parent' = 'window', out?: { title: string; /** For one that is opened from several places, to bring it up again (`raiseFloat`). */ name?: string; onClose(): void; /** It waits for an answer. */ holds?: boolean; /** Opens in a window of its own, there. */ place?: FloatSpec; /** Its own window must not take the keyboard. */ quiet?(): boolean }) {
  const ownName = useId().replace(/\W/g, '')
  const float = useFloat({ name: out?.name ?? `dialog${ownName}`, title: out?.title ?? '', open: enabled && Boolean(out), min: { w: 320, h: 160 }, onClose: () => out?.onClose(), holds: out?.holds, place: out?.place, quiet: out?.quiet })
  const host = useHost()
  const panelRef = useRef<HTMLDivElement>(null)
  const [offset, setOffset] = useState<DragOffset>({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const drag = useRef<{ startX: number; startY: number; from: DragOffset; base: { left: number; top: number; width: number; height: number } } | null>(null)

  const boundsOf = useCallback((el: HTMLElement | null) => {
    if (within === 'parent' && el?.parentElement) {
      const pr = el.parentElement.getBoundingClientRect()
      if (pr.width > 0 && pr.height > 0) return { left: pr.left, top: pr.top, width: pr.width, height: pr.height }
    }
    return { left: 0, top: 0, width: host.innerWidth, height: host.innerHeight }
  }, [within, host])

  const margin = within === 'parent' ? 8 : 16
  const reset = useCallback(() => setOffset({ x: 0, y: 0 }), [])

  useEffect(() => {
    if (!enabled) return
    const reclamp = () => {
      const el = panelRef.current
      if (!el) return
      const r = el.getBoundingClientRect()
      setOffset(cur => {
        if (cur.x === 0 && cur.y === 0) return cur
        const base = { left: r.left - cur.x, top: r.top - cur.y, width: r.width, height: r.height }
        return clampDragOffset(base, cur, boundsOf(el), margin)
      })
    }
    host.addEventListener('resize', reclamp)
    let ro: ResizeObserver | null = null
    if (within === 'parent' && typeof ResizeObserver !== 'undefined') {
      const el = panelRef.current
      if (el) {
        ro = new ResizeObserver(reclamp)
        ro.observe(el)
        if (el.parentElement) ro.observe(el.parentElement)
      }
    }
    return () => { host.removeEventListener('resize', reclamp); ro?.disconnect() }
  }, [enabled, within, boundsOf, margin, host])

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (!enabled || event.button !== 0) return
    if ((event.target as HTMLElement).closest('button, input, textarea, select, a, [data-no-drag]')) return
    const el = panelRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const base = { left: r.left - offset.x, top: r.top - offset.y, width: r.width, height: r.height }
    drag.current = { startX: event.clientX, startY: event.clientY, from: offset, base }
    setDragging(true)
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* jsdom */ }
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current
    if (!d) return
    const raw = { x: d.from.x + event.clientX - d.startX, y: d.from.y + event.clientY - d.startY }
    setOffset(clampDragOffset(d.base, raw, boundsOf(panelRef.current), margin))
    if (out) float.dragged(event)
  }

  const onPointerEnd = (event: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current
    if (!d) return
    drag.current = null
    setDragging(false)
    try { event.currentTarget.releasePointerCapture(event.pointerId) } catch { /* jsdom */ }
    if (out && float.dropped(event, { x: d.startX - d.base.left - d.from.x, y: d.startY - d.base.top - d.from.y })) reset() // back in the Workstation it opens where dialogs open
  }

  const style: CSSProperties | undefined = offset.x || offset.y ? { transform: `translate3d(${offset.x}px, ${offset.y}px, 0)` } : undefined

  return {
    panelRef,
    offset,
    dragging,
    style,
    reset,
    wrap: (node: ReactNode): ReactNode => (out ? float.wrap(node) : node),
    handleProps: {
      'data-modal-drag': 'true',
      onPointerDown,
      onPointerMove,
      onPointerUp: onPointerEnd,
      onPointerCancel: onPointerEnd,
      onDoubleClick: (e: React.MouseEvent<HTMLElement>) => {
        if ((e.target as HTMLElement).closest('button, input, textarea, select, a')) return
        reset()
      }
    }
  }
}

/**
 * Universal movable dialog shell for Hermes Workstation:
 * unified Workstation glass material, crisp header with drag grip and close control, readable typography,
 * balanced action footer, Escape dismissal, and viewport-clamped dragging.
 */
export function Modal({
  title,
  subtitle,
  icon,
  ariaLabel,
  tone = 'default',
  widthClass = 'w-[min(420px,92vw)]',
  scrimClass = 'fixed inset-0 z-50',
  closeDisabled = false,
  closeOnBackdrop = false,
  onClose,
  asForm = false,
  away,
  quiet = false,
  onSubmit,
  footer,
  dataAttr,
  children
}: {
  title: string
  subtitle?: string
  icon?: ReactNode
  ariaLabel?: string
  tone?: 'default' | 'danger'
  widthClass?: string
  scrimClass?: string
  closeDisabled?: boolean
  closeOnBackdrop?: boolean
  onClose(): void
  asForm?: boolean
  /** Asked for from elsewhere: it opens in a window of its own, there, and does not hold the Workstation. */
  away?: FloatSpec
  /** It came up by itself: it takes no keyboard until the user clicks in it. */
  quiet?: boolean
  onSubmit?(e: FormEvent): void
  footer?: ReactNode
  dataAttr?: Record<string, string | boolean | undefined>
  children: ReactNode
}) {
  const host = useHost() // opened from a popup's own window, it stands there
  const free = closeOnBackdrop && !closeDisabled
  const drag = useModalDrag(true, 'window', { title, onClose: () => { if (!closeDisabled) onClose() }, holds: !free && !away, place: away, quiet: () => quiet })
  useModalFocus(drag.panelRef, true, quiet)
  const scrimHandlers = useScrimClose(onClose, free)
  const content = (
    <>
      <div
        className={`modal-head ${drag.dragging ? 'cursor-grabbing' : 'cursor-grab'}`}
        title="Drag to move this dialog, also out to another screen. Double-click to re-center."
        {...drag.handleProps}
      >
        {icon ? <span className={`modal-icon ${tone === 'danger' ? 'modal-icon-danger' : ''}`} aria-hidden="true">{icon}</span> : null}
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-semibold leading-5 text-tx">{title}</h2>
          {subtitle ? <p className="mt-0.5 truncate text-xs text-tx3">{subtitle}</p> : null}
        </div>
        <GripHorizontal size={14} strokeWidth={1.5} className="modal-grip shrink-0" aria-hidden="true" />
        <FloatButtons />
        <button
          type="button"
          className="icon-btn !h-7 !w-7 shrink-0"
          aria-label="Close"
          title="Close this dialog (Esc)"
          disabled={closeDisabled}
          onClick={onClose}
        >
          <X size={14} strokeWidth={1.5} />
        </button>
      </div>
      <div className="modal-body">{children}</div>
      {footer ? <div className="modal-foot">{footer}</div> : null}
    </>
  )

  const dialog = (
    <div
      className={`scrim ${scrimClass} flex items-center justify-center p-4`}
      {...scrimHandlers}
      onKeyDown={e => {
        if (e.key === 'Escape' && !closeDisabled) {
          e.preventDefault()
          e.stopPropagation()
          onClose()
        }
      }}
    >
      {drag.wrap(<div
        ref={drag.panelRef}
        tabIndex={-1}
        style={drag.style}
        className={`modal-card glass no-drag outline-none ${widthClass}`}
        data-modal-tone={tone}
        {...(dataAttr ?? {})}
      >
        {asForm ? (
          <form
            role="dialog"
            aria-modal="true"
            aria-label={ariaLabel ?? title}
            className="flex flex-col"
            onSubmit={e => { e.preventDefault(); onSubmit?.(e) }}
          >
            {content}
          </form>
        ) : (
          <div role="dialog" aria-modal="true" aria-label={ariaLabel ?? title} className="flex flex-col">
            {content}
          </div>
        )}
      </div>)}
    </div>
  )
  // Portal onto document.body so fixed dialogs escape ancestor stacking contexts (e.g. SessionTabs z-[11] / column overflow).
  return scrimClass.includes('fixed') && typeof document !== 'undefined' ? createPortal(dialog, host.document.body) : dialog
}
