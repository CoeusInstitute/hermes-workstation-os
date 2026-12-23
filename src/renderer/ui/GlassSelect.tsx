import { Check, ChevronDown } from 'lucide-react'
import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useHost } from './host'
import { menuKeys, panelPlace } from './Menu'

export interface GlassSelectOption {
  value: string
  label: string
  /** Optional muted right-aligned tag (e.g. "Ready · CUDA GPU", "Needs API key"). */
  badge?: string
  /** Optional status indicator dot color. */
  tone?: 'ready' | 'warn' | 'muted'
  /** Optional section header grouping consecutive options. */
  group?: string
}

const DOT: Record<NonNullable<GlassSelectOption['tone']>, string> = {
  ready: 'bg-ps',
  warn: 'bg-ng',
  muted: 'bg-tx3/55'
}

/** Workstation frosted-glass dropdown replacing native Chromium `<select>` popups across Settings.
 *  Uses the shared `.menu-panel` portal with rounded corners, translucent blur, status dots, and keyboard navigation. */
export function GlassSelect({
  value, options, onChange, disabled = false, label, placeholder = 'Select…', className = ''
}: {
  value: string
  options: readonly GlassSelectOption[]
  onChange(next: string): void
  disabled?: boolean
  label: string
  placeholder?: string
  className?: string
}) {
  const host = useHost()
  const [place, setPlace] = useState<CSSProperties | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const byKey = useRef(false)
  const open = place !== null

  const close = (returnFocus = false) => {
    const inside = Boolean(panelRef.current?.contains(host.document.activeElement))
    setPlace(null)
    if (returnFocus || inside) triggerRef.current?.focus()
  }
  const toggle = () => {
    if (disabled) return
    if (open || !triggerRef.current) return close()
    const rect = triggerRef.current.getBoundingClientRect()
    const view = { width: host.innerWidth, height: host.innerHeight }
    const estHeight = Math.min(480, options.length * 36 + 72)
    const openUp = rect.bottom + estHeight > view.height && rect.top > view.height - rect.bottom
    setPlace(panelPlace(rect, view, Math.max(rect.width, 280), openUp, 'left'))
  }

  useEffect(() => {
    if (!open) return
    const target = panelRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?? panelRef.current?.querySelector<HTMLElement>('[role=option]:not(:disabled)')
    if (byKey.current) target?.focus()
    byKey.current = false
    host.requestAnimationFrame(() => target?.scrollIntoView?.({ block: 'nearest' }))
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); close(true) } }
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (!triggerRef.current?.contains(t) && !panelRef.current?.contains(t)) close()
    }
    const onClose = () => close()
    host.addEventListener('keydown', onKey, true)
    host.addEventListener('mousedown', onDown)
    host.addEventListener('resize', onClose)
    host.addEventListener('blur', onClose)
    return () => {
      host.removeEventListener('keydown', onKey, true)
      host.removeEventListener('mousedown', onDown)
      host.removeEventListener('resize', onClose)
      host.removeEventListener('blur', onClose)
    }
  }, [open, host])

  const selected = useMemo(() => options.find(o => o.value === value), [options, value])

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        data-glass-select
        className={`input flex w-full items-center gap-2 !py-1.5 text-left text-sm disabled:opacity-60 ${className}`}
        onClick={e => { byKey.current = e.detail === 0; toggle() }}
        onKeyDown={e => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault()
            byKey.current = true
            toggle()
          }
        }}
      >
        {selected?.tone ? <span className={`h-2 w-2 shrink-0 rounded-full ${DOT[selected.tone]}`} /> : null}
        <span className={`min-w-0 flex-1 truncate ${selected ? 'text-tx' : 'text-tx3'}`}>
          {selected?.label ?? (value || placeholder)}
        </span>
        {selected?.badge ? (
          <span className={`shrink-0 text-xs ${selected.tone === 'ready' ? 'text-ps' : selected.tone === 'warn' ? 'text-ng' : 'text-tx3'}`}>
            {selected.badge}
          </span>
        ) : null}
        <ChevronDown size={14} strokeWidth={1.6} className={`shrink-0 text-tx3 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {place ? createPortal(
        <div
          ref={panelRef}
          role="listbox"
          aria-label={label}
          data-glass-select-menu
          className="menu-panel no-drag z-[110] max-h-[480px] overflow-y-auto p-1.5"
          style={place}
          onKeyDown={e => menuKeys(e, () => { close(); triggerRef.current?.focus() })}
        >
          {options.map((opt, idx) => {
            const active = opt.value === value
            const prevGroup = idx > 0 ? options[idx - 1].group : undefined
            const showGroup = Boolean(opt.group && opt.group !== prevGroup)
            return (
              <div key={`${opt.value}-${idx}`}>
                {showGroup ? (
                  <div className={`px-2 pb-1 text-xs font-medium uppercase tracking-wider text-tx2 ${idx > 0 ? 'mt-1.5 border-t border-ln-soft pt-2' : 'pt-0.5'}`}>
                    {opt.group}
                  </div>
                ) : null}
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={`menu-item ${active ? 'bg-tx/[0.08] text-tx' : ''}`}
                  onClick={() => { close(); if (opt.value !== value) onChange(opt.value) }}
                >
                  {opt.tone ? <span className={`h-2 w-2 shrink-0 rounded-full ${DOT[opt.tone]}`} /> : null}
                  <span className="min-w-0 flex-1 truncate">{opt.label}</span>
                  {opt.badge ? (
                    <span className={`shrink-0 text-xs ${opt.tone === 'ready' ? 'text-ps' : opt.tone === 'warn' ? 'text-ng' : 'text-tx3'}`}>
                      {opt.badge}
                    </span>
                  ) : null}
                  <span className="flex w-3.5 shrink-0 items-center justify-center">
                    {active ? <Check size={13} strokeWidth={1.8} className="text-ac" /> : null}
                  </span>
                </button>
              </div>
            )
          })}
        </div>,
        host.document.body
      ) : null}
    </>
  )
}
