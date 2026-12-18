import { useEffect, useState } from 'react'

/** A second click counts only after this long, so a double click on a bin cannot delete. */
export const ARM_MS = 600
/** An armed control goes back to rest after this long. */
export const EXPIRE_MS = 4000

export interface Armed { id: string; at: number }

/** One click on a destructive control: the first arms it, a second on the same one fires it, but only between
 *  ARM_MS and EXPIRE_MS after the first. Anything else arms afresh. */
export function twoClickStep(armed: Armed | null, id: string, now: number): { armed: Armed | null; fire: boolean } {
  if (armed?.id !== id || now - armed.at > EXPIRE_MS) return { armed: { id, at: now }, fire: false }
  if (now - armed.at < ARM_MS) return { armed, fire: false }
  return { armed: null, fire: true }
}

/** `armed` is the id waiting for its second click (draw the confirm label for it); `confirm(id)` answers true when the
 *  action should run now. */
export function useTwoClick(): { armed: string | null; confirm(id: string): boolean } {
  const [armed, setArmed] = useState<Armed | null>(null)
  useEffect(() => {
    if (!armed) return
    const timer = setTimeout(() => setArmed(null), EXPIRE_MS)
    return () => clearTimeout(timer)
  }, [armed])
  return {
    armed: armed?.id ?? null,
    confirm: id => {
      const next = twoClickStep(armed, id, Date.now())
      setArmed(next.armed)
      return next.fire
    }
  }
}
