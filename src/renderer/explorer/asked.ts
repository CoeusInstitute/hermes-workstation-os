import { useEffect, useReducer, useSyncExternalStore } from 'react'

/** Answers a tile needs that take a moment (what a folder holds, a file's first page), kept so scrolling back shows them at
 *  once. Newest first, a few at a time; what was scrolled past before its turn is not asked at all. */

const MOST = 1500, AT_ONCE = 4, RETRY_MS = 5_000
const kept = new Map<string, unknown>() // oldest first; null: nothing to show
const failed = new Set<string>() // asked and rejected: draw the fallback icon, and ask again later
const retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
const waiting: Array<{ key: string; ask(): Promise<unknown>; done(): void }> = []
const asking = new Map<string, Array<() => void>>()

let round = 0 // counts the times all of it was forgotten
const watching = new Set<() => void>()
const watch = (tell: () => void) => { watching.add(tell); return () => { watching.delete(tell) } }
const tellAll = () => { for (const tell of watching) tell() }
const clearRetry = (key: string) => { const timer = retryTimers.get(key); if (timer) { clearTimeout(timer); retryTimers.delete(key) } }
function scheduleRetry(key: string): void {
  if (retryTimers.has(key)) return
  retryTimers.set(key, setTimeout(() => {
    retryTimers.delete(key)
    if (kept.has(key) || !failed.has(key) || !watching.size) return
    round += 1
    tellAll()
    scheduleRetry(key)
  }, RETRY_MS))
}

function next(): void {
  while (asking.size < AT_ONCE && waiting.length) {
    // A folder is looked into before any file is drawn: it is quick, and every folder on screen would else wait for the pages of the first.
    const at = waiting.map(job => job.key.startsWith('peek')).lastIndexOf(true)
    const { key, ask, done } = at < 0 ? waiting.pop()! : waiting.splice(at, 1)[0]
    const others = asking.get(key)
    if (kept.has(key)) { done(); continue }
    if (others) { others.push(done); continue }
    const told = [done]
    asking.set(key, told)
    void ask().then(
      answer => {
        kept.set(key, answer ?? null)
        failed.delete(key)
        clearRetry(key)
        if (kept.size > MOST) kept.delete(kept.keys().next().value!)
      },
      () => { failed.add(key); scheduleRetry(key) }
    ).then(() => {
      asking.delete(key)
      for (const tell of told) tell()
      next()
    })
  }
}
/** Undefined while it is not known yet, null when there is nothing. `key` null asks nothing. */
export function useAsked<T>(key: string | null, ask: () => Promise<T | null>): T | null | undefined {
  const [, draw] = useReducer((n: number) => n + 1, 0)
  const now = useSyncExternalStore(watch, () => round)
  useEffect(() => {
    if (!key || kept.has(key)) return
    let on = true
    const job = { key, ask, done: () => { if (on) draw() } }
    waiting.push(job)
    next()
    return () => { on = false; const at = waiting.indexOf(job); if (at >= 0) waiting.splice(at, 1) }
  }, [key, now, key !== null && kept.has(key)]) // eslint-disable-line react-hooks/exhaustive-deps -- the key says what is asked; an answer let go is asked for again
  if (!key) return null
  if (kept.has(key)) return kept.get(key) as T | null | undefined
  return failed.has(key) ? null : undefined
}
/** After F5: a file inside a folder can change without the folder's own date moving. */
export const forgetAsked = (): void => {
  kept.clear()
  failed.clear()
  for (const timer of retryTimers.values()) clearTimeout(timer)
  retryTimers.clear()
  round += 1
  tellAll()
}
