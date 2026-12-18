import { useEffect, useState } from 'react'

export interface ToastPayload { text: string; actionLabel?: string; onAction?: () => void }

/** A short confirmation at the bottom of the window ("12 messages copied"). Any part of the UI can raise one with an
 *  `hw:toast` event carrying either plain text or `{ text, actionLabel, onAction }`. */
export function Toast() {
  const [toast, setToast] = useState<ToastPayload | null>(null)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const on = (event: Event) => {
      const raw = (event as CustomEvent).detail
      const next: ToastPayload | null = typeof raw === 'string'
        ? (raw ? { text: raw } : null)
        : (raw && typeof raw === 'object' && typeof raw.text === 'string' && raw.text ? raw as ToastPayload : null)
      if (!next) return
      setToast(next)
      clearTimeout(timer)
      timer = setTimeout(() => setToast(null), next.onAction ? 6000 : 3000)
    }
    window.addEventListener('hw:toast', on)
    return () => { clearTimeout(timer); window.removeEventListener('hw:toast', on) }
  }, [])
  if (!toast) return null
  return (
    <div role="status" className={`${toast.onAction ? 'pointer-events-auto' : 'pointer-events-none'} fixed bottom-9 left-1/2 z-[110] glass-menu flex -translate-x-1/2 items-center gap-3 rounded-lg px-3 py-1.5 text-sm text-tx`}>
      <span>{toast.text}</span>
      {toast.actionLabel && toast.onAction ? (
        <button type="button" className="text-xs font-medium text-ac hover:underline" onClick={() => { toast.onAction?.(); setToast(null) }}>{toast.actionLabel}</button>
      ) : null}
    </div>
  )
}
