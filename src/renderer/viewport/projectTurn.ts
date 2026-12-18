/** The commit HEAD pointed at when the latest turn began in a folder: what the Changes view's "Last turn" compares with.
 *  Kept per folder, the eight most recent, and only in this window's memory: a turn that began before the window opened has none. */
const bases = new Map<string, string>()
const MAX_BASES = 8
const key = (cwd: string): string => cwd.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

export const turnBase = (cwd: string | null | undefined): string | undefined => (cwd ? bases.get(key(cwd)) : undefined)
export const forgetTurnBases = (): void => bases.clear()

interface Turns { subscribe(listener: (state: { sessionId: string | null; turn: { busy: boolean } }, prev: { sessionId: string | null; turn: { busy: boolean } }) => void): () => void }

/** Notes HEAD when a turn starts in the open conversation: the turn's `busy` flag going up with the same conversation open.
 *  Opening a conversation that is already running changes the session first, so that is not taken for a start. Best effort,
 *  like Desktop's: HEAD is read just after the turn began, and a turn that commits at once is already in the baseline. */
export function watchTurns(chat: Turns, cwdOf: (sessionId: string) => string | undefined, head: (cwd: string) => Promise<string | null>): () => void {
  return chat.subscribe((state, prev) => {
    if (!state.turn.busy || prev.turn.busy || !state.sessionId || state.sessionId !== prev.sessionId) return
    const cwd = cwdOf(state.sessionId)
    if (!cwd) return
    void head(cwd).then(sha => {
      if (!sha) return
      const k = key(cwd)
      bases.delete(k)
      bases.set(k, sha)
      while (bases.size > MAX_BASES) bases.delete(bases.keys().next().value as string)
    }, () => {})
  })
}
