import { GripHorizontal, X } from 'lucide-react'
import { type CSSProperties, type FormEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { restoreFocus } from './restoreFocus'

export interface DragOffset { x: number; y: number }

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

/** Moves keyboard focus into a dialog when opened, traps Tab/Shift+Tab inside it, and restores focus when closed. */
export function useModalFocus(panelRef: RefObject<HTMLElement | null>, open: boolean): void {
  const fromRef = useRef<Element | null>(null)
  useEffect(() => {
    if (!open) return
    fromRef.current = document.activeElement
    const el = panelRef.current
    if (el && !el.contains(document.activeElement)) {
      const target = el.querySelector<HTMLElement>('[autofocus], input:not(:disabled), textarea:not(:disabled)')
        ?? el.querySelector<HTMLElement>(FOCUSABLE)
        ?? el
      target.focus()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return
      const box = panelRef.current
      if (!box) return
      const list = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(n => n.offsetParent !== null || n.getClientRects().length > 0)
      if (!list.length) return
      const first = list[0], last = list[list.length - 1]
      if (e.shiftKey) {
        if (document.activeElement === first || !box.contains(document.activeElement)) { e.preventDefault(); last.focus() }
      } else if (document.activeElement === last || !box.contains(document.activeElement)) {
        e.preventDefault(); first.focus()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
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
 */
export function useModalDrag(enabled = true, within: 'window' | 'parent' = 'window') {
  const panelRef = useRef<HTMLDivElement>(null)
  const [offset, setOffset] = useState<DragOffset>({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const drag = useRef<{ startX: number; startY: number; from: DragOffset; base: { left: number; top: number; width: number; height: number } } | null>(null)

  const boundsOf = useCallback((el: HTMLElement | null) => {
    if (within === 'parent' && el?.parentElement) {
      const pr = el.parentElement.getBoundingClientRect()
      if (pr.width > 0 && pr.height > 0) return { left: pr.left, top: pr.top, width: pr.width, height: pr.height }
    }
    return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }
  }, [within])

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
    window.addEventListener('resize', reclamp)
    let ro: ResizeObserver | null = null
    if (within === 'parent' && typeof ResizeObserver !== 'undefined') {
      const el = panelRef.current
      if (el) {
        ro = new ResizeObserver(reclamp)
        ro.observe(el)
        if (el.parentElement) ro.observe(el.parentElement)
      }
    }
    return () => { window.removeEventListener('resize', reclamp); ro?.disconnect() }
  }, [enabled, within, boundsOf, margin])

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
  }

  const onPointerEnd = (event: ReactPointerEvent<HTMLElement>) => {
    if (!drag.current) return
    drag.current = null
    setDragging(false)
    try { event.currentTarget.releasePointerCapture(event.pointerId) } catch { /* jsdom */ }
  }

  const style: CSSProperties | undefined = offset.x || offset.y ? { transform: `translate3d(${offset.x}px, ${offset.y}px, 0)` } : undefined

  return {
    panelRef,
    offset,
    dragging,
    style,
    reset,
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
  onSubmit?(e: FormEvent): void
  footer?: ReactNode
  dataAttr?: Record<string, string | boolean | undefined>
  children: ReactNode
}) {
  const drag = useModalDrag(true)
  useModalFocus(drag.panelRef, true)
  const scrimHandlers = useScrimClose(onClose, closeOnBackdrop && !closeDisabled)
  const content = (
    <>
      <div
        className={`modal-head ${drag.dragging ? 'cursor-grabbing' : 'cursor-grab'}`}
        title="Drag to move this dialog. Double-click to re-center."
        {...drag.handleProps}
      >
        {icon ? <span className={`modal-icon ${tone === 'danger' ? 'modal-icon-danger' : ''}`} aria-hidden="true">{icon}</span> : null}
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-semibold leading-5 text-tx">{title}</h2>
          {subtitle ? <p className="mt-0.5 truncate text-xs text-tx3">{subtitle}</p> : null}
        </div>
        <GripHorizontal size={14} strokeWidth={1.5} className="modal-grip shrink-0" aria-hidden="true" />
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
      <div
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
      </div>
    </div>
  )
  // Portal onto document.body so fixed dialogs escape ancestor stacking contexts (e.g. SessionTabs z-[11] / column overflow).
  return scrimClass.includes('fixed') && typeof document !== 'undefined' ? createPortal(dialog, document.body) : dialog
}
