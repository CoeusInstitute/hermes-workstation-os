/** A message waiting behind the running turn. `id` is the `submission_id` it was sent under (else its admission id) and holds
 *  until the entry is replaced. `sending` is a message this window has sent and Hermes has not answered yet. `held` is one
 *  Stop took back from Hermes's queue: it is only here, and goes nowhere until it is resumed. */
export interface QueueEntry {
  id: string; text: string; status: 'sending' | 'queued' | 'unknown' | 'held'
  /** A skill command of this window: shown under this, while `text` is the expanded body Hermes runs. */
  label?: string
  /** The images a message of this window carried: Hermes's list does not say, and a held message is sent again with them. */
  images?: Array<{ path: string; mime: string }>
  /** Staged audio/video clip paths (`media.attach`) carried by this queued message so `textOnly` blocks plain steer and Resume re-stages them. */
  media?: string[]
  /** The file references (`refText`) a message of this window carried: they ride in the text sent, but a held message is sent again from its own text. */
  refs?: string[]
  /** What Hermes calls it: needed to cancel, replace or steer it. Absent while `sending`. */
  admissionId?: string
  /** The execution generation Hermes lists the row under: a lost turn (`unknown`) is acknowledged with its own, not the live one. */
  generation?: number
  canSteer: boolean; canReplace: boolean
  /** Hermes lists `send_next` for it (`prompt.send_queued_next`); absent from an older gateway. */
  canSendNext?: boolean
  /** Sent from this window, so a held message of the live turn stands for it; the rest come from Hermes's list. */
  local: boolean
}

/** Hermes's pending list (`pending` on a resume snapshot and on `session.info`, always the whole list) folded into the queue.
 *  Hermes lists a running turn as `started` and a steer in transfer as `started` + `steering`: neither waits any more.
 *  `started` is the entries that began running: a waiting message is shown in the queue only, and gets its place in
 *  the conversation when its turn starts. */
/** What this window sent behind a reply, by submission id (kept per conversation outside the store: `sentIn` below). */
export type Sent = ReadonlyMap<string, { images?: QueueEntry['images']; media?: string[]; refs?: string[]; label?: string }>
export function applyPending(queue: QueueEntry[], pending: unknown, shown: ReadonlySet<string> = new Set(), sent: Sent = new Map()): { queue: QueueEntry[]; started: QueueEntry[] } {
  if (!Array.isArray(pending)) return { queue, started: [] }
  const idOf = (row: any): string => String(row.input_id ?? row.admission_id)
  const listed: QueueEntry[] = []
  const running = new Set<string>()
  for (const row of pending) {
    if (!row || typeof row !== 'object' || typeof row.admission_id !== 'string') continue
    // Hermes queued it itself (a finished process or sub-agent), or no person may see it: not a message of the user's, waiting or started.
    if (row.automation === true || row.display_kind) continue
    // A message sent while nothing ran is on screen at once (`shown`: the ids of the messages drawn), and Hermes still
    // lists it as queued for an instant before it starts: it never waited, so it is not an entry.
    if (shown.has(idOf(row)) && !queue.some(e => e.id === idOf(row))) continue
    if (row.status === 'started' && row.steering !== true) running.add(idOf(row))
    if (row.status !== 'queued' && row.status !== 'unknown') continue
    const controls: unknown[] = Array.isArray(row.controls) ? row.controls : []
    // A conversation left and opened again has an empty queue: what this window sent is known from `sent`.
    const mine = queue.find(e => e.id === idOf(row)), own = sent.get(idOf(row))
    const images = mine?.images ?? own?.images, media = mine?.media ?? own?.media, refs = mine?.refs ?? own?.refs, label = mine?.label ?? own?.label
    listed.push({ id: idOf(row), text: String(row.text ?? row.user ?? ''), ...(label ? { label } : {}), status: row.status, admissionId: row.admission_id, ...(typeof row.execution_generation === 'number' ? { generation: row.execution_generation } : {}), canSteer: controls.includes('steer'), canReplace: controls.includes('replace'), ...(controls.includes('send_next') ? { canSendNext: true } : {}), local: Boolean(mine?.local || own), ...(images ? { images } : {}), ...(media ? { media } : {}), ...(refs ? { refs } : {}) })
  }
  // An answer to a send can still be on its way: that entry is not in the list yet.
  const waiting = queue.filter(e => e.status === 'sending' && !listed.some(l => l.id === e.id))
  // A held message is not Hermes's to list. One it does list (the take-back failed) is Hermes's again: its list is the truth.
  const held = queue.filter(e => e.status === 'held' && !listed.some(l => l.id === e.id) && !running.has(e.id))
  return { queue: [...held, ...listed, ...waiting], started: queue.filter(e => running.has(e.id)) }
}

const SENT_KEY = 'hermes-workstation:v1:sent'
const SENT_SESSIONS = 50
export type Carried = { images?: QueueEntry['images']; media?: string[]; refs?: string[]; label?: string }
const carried = (c: any): Carried => {
  const images = Array.isArray(c?.images) ? c.images.filter((i: any) => i && typeof i.path === 'string' && typeof i.mime === 'string').map((i: any) => ({ path: i.path, mime: i.mime })) : []
  const media = Array.isArray(c?.media) ? c.media.filter((m: unknown) => typeof m === 'string') : []
  const refs = Array.isArray(c?.refs) ? c.refs.filter((r: unknown) => typeof r === 'string') : []
  return { ...(images.length ? { images } : {}), ...(media.length ? { media } : {}), ...(refs.length ? { refs } : {}), ...(typeof c?.label === 'string' ? { label: c.label } : {}) }
}
/** What this window sent behind a reply and Hermes may still hold waiting, per conversation and submission id: what each
 *  carried, never its text. Stored so a restart of the window (a release does one) still knows them as its own: Stop holds
 *  them and Send next accepts them. Hermes's list says nothing of who queued a message. */
export function readSent(): Map<string, Map<string, Carried>> {
  const out = new Map<string, Map<string, Carried>>()
  try {
    const all = JSON.parse(localStorage.getItem(SENT_KEY) ?? '{}')
    if (!all || typeof all !== 'object' || Array.isArray(all)) return out
    for (const [session, ids] of Object.entries(all)) {
      if (!ids || typeof ids !== 'object' || Array.isArray(ids)) continue
      const mine = new Map(Object.entries(ids as Record<string, unknown>).map(([id, c]) => [id, carried(c)]))
      if (mine.size) out.set(session, mine)
    }
  } catch { /* a broken or blocked store: nothing is known, as before a first send */ }
  return out
}
/** Conversations with nothing waiting are left out; only the newest ones are kept, so a deleted session's entry cannot stay for good. */
export function writeSent(all: ReadonlyMap<string, ReadonlyMap<string, Carried>>): void {
  try {
    const live = [...all].filter(([, ids]) => ids.size).slice(-SENT_SESSIONS)
    if (live.length) localStorage.setItem(SENT_KEY, JSON.stringify(Object.fromEntries(live.map(([session, ids]) => [session, Object.fromEntries(ids)]))))
    else localStorage.removeItem(SENT_KEY)
  } catch { /* a blocked store loses them only at a reload */ }
}

// Read from the window's store at first use and written back on every change. Module level, so a pane's store and the right
// column's share it, and the list load can drop the conversations that are gone.
let ownSent: Map<string, Map<string, Carried>> | null = null
/** What this window sent behind a reply in this conversation, by submission id. Change it, then call `saveSent`. */
export const sentIn = (sessionId: string): Map<string, Carried> => { ownSent ??= readSent(); let m = ownSent.get(sessionId); if (!m) { m = new Map(); ownSent.set(sessionId, m) } return m }
export const saveSent = (): void => { if (ownSent) writeSent(ownSent) }

/** Whether the entry's own text carries everything it holds: false when an image, or a file reference its text does not already hold,
 *  would be lost by sending the text alone (Hermes's list gives the whole body back, references included, so those are not lost). */
export const textOnly = (e: QueueEntry): boolean => !e.images?.length && !e.media?.length && (e.refs ?? []).every(ref => e.text.includes(ref))

/** Whether anything waits at Hermes. A held message does not: it is only in this window, so the conversation can be edited, rewound or compressed. */
export const waitsAtHermes = (queue: QueueEntry[]): boolean => queue.some(e => e.status !== 'held')

const HELD_KEY = 'hermes-workstation:v1:held'
const readHeld = (): Record<string, unknown> => { try { const all = JSON.parse(localStorage.getItem(HELD_KEY) ?? '{}'); return all && typeof all === 'object' && !Array.isArray(all) ? all : {} } catch { return {} } }
/** The messages Stop held in a conversation. They exist nowhere else, so they are kept across a reload and a change of conversation. */
export function heldFor(sessionId: string): QueueEntry[] {
  const list = readHeld()[sessionId]
  if (!Array.isArray(list)) return []
  return list.filter(e => e && typeof e.id === 'string' && typeof e.text === 'string').map(e => {
    const images = Array.isArray(e.images) ? e.images.filter((i: any) => i && typeof i.path === 'string' && typeof i.mime === 'string').map((i: any) => ({ path: i.path, mime: i.mime })) : []
    const media = Array.isArray(e.media) ? e.media.filter((m: unknown) => typeof m === 'string') : []
    const refs = Array.isArray(e.refs) ? e.refs.filter((r: unknown) => typeof r === 'string') : []
    return { id: e.id, text: e.text, ...(typeof e.label === 'string' ? { label: e.label } : {}), status: 'held' as const, canSteer: false, canReplace: false, local: true, ...(images.length ? { images } : {}), ...(media.length ? { media } : {}), ...(refs.length ? { refs } : {}) }
  })
}
export function keepHeld(sessionId: string, queue: QueueEntry[]): void {
  try {
    const all = readHeld()
    const held = queue.filter(e => e.status === 'held').map(({ id, text, label, images, refs }) => ({ id, text, ...(label ? { label } : {}), ...(images?.length ? { images } : {}), ...(refs?.length ? { refs } : {}) }))
    if (held.length) all[sessionId] = held; else delete all[sessionId]
    localStorage.setItem(HELD_KEY, JSON.stringify(all))
  } catch { /* a blocked store loses them only at a reload */ }
}

/** The session list is two lists of at most this many rows: a session missing from a list this long may only be beyond the cap. */
export const LIST_LIMIT = 200
/** Forgets the held messages of sessions Hermes no longer lists. A capped list proves nothing, so then nothing is dropped:
 *  held messages exist nowhere else. Call it with the ids of a freshly loaded session list. */
export function pruneHeld(ids: Iterable<string>): void {
  try {
    const live = new Set(ids)
    // An empty list (transient disconnect/race) or a capped list proves nothing — never wipe held messages irreversibly.
    if (live.size === 0 || live.size >= LIST_LIMIT) return
    const all = readHeld()
    const gone = Object.keys(all).filter(id => !live.has(id))
    for (const id of gone) delete all[id]
    if (gone.length) localStorage.setItem(HELD_KEY, JSON.stringify(all))
    // And what this window sent into them: nothing waits in a conversation that is gone.
    ownSent ??= readSent()
    const left = [...ownSent.keys()].filter(id => !live.has(id))
    for (const id of left) ownSent.delete(id)
    if (left.length) saveSent()
  } catch { /* a blocked store keeps them until a reload */ }
}
