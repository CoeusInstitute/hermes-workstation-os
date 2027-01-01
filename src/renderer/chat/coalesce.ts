import type { GwEvent } from '../../shared/types'

const STREAMED = new Set(['message.delta', 'reasoning.delta'])

/** Streamed text reaches the stores once per animation frame: a write for each delta parsed the whole reply's Markdown
 *  again (163 ms at 48k characters). Any other event of a session sends what is held for it first, so order never changes.
 *  A hidden window gets no frames, so nothing is held there. */
export function coalesceDeltas(deliver: (ev: GwEvent) => void): { push(ev: GwEvent): void; dispose(): void } {
  let held: GwEvent[] = []
  let frame = 0
  /** Sends what is held for one session, or for all of them. */
  const flush = (session?: string) => {
    const due = session ? held.filter(e => e.session_id === session) : held
    held = session ? held.filter(e => e.session_id !== session) : []
    if (!held.length && frame) { cancelAnimationFrame(frame); frame = 0 }
    for (const ev of due) deliver(ev)
  }
  const hidden = () => { if (document.hidden) flush() }
  document.addEventListener('visibilitychange', hidden)
  return {
    push(ev) {
      if (!STREAMED.has(ev.type) || !ev.session_id || document.hidden) { flush(ev.session_id); deliver(ev); return }
      let at = held.length - 1
      while (at >= 0 && held[at].session_id !== ev.session_id) at -= 1
      const last = held[at]
      // A run of one kind of text is one event; a change of kind starts the next, in the order they came.
      if (last?.type === ev.type) held[at] = { ...last, payload: { ...last.payload, text: String(last.payload?.text ?? '') + String(ev.payload?.text ?? '') } }
      else held.push(ev)
      frame ||= requestAnimationFrame(() => { frame = 0; flush() })
    },
    dispose() { document.removeEventListener('visibilitychange', hidden); flush() }
  }
}
