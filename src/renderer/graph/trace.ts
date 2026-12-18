import type { EdgeSpan } from './geometry'
import type { Vec3 } from './layout'

/** What one turn touched on the globe, and how each mark moves. Bookkeeping and timing only; the canvas draws it.
 *  A turn's trace stays lit until the next turn is submitted, so it can be read back after the answer arrives. */
export type TraceKind = 'read' | 'write' | 'linked'

export interface TraceEntry {
  /** First touch this turn: the path to the node draws in from here. */
  at: number
  /** Latest touch: the flare and the ring replay from here. */
  last: number
  /** 'linked' is the far end of a connection made this turn: lit, but not itself opened. */
  kind: TraceKind
  count: number
  /** The node did not exist before this turn. */
  fresh?: boolean
  /** Touched on its own, so it gets a ring. A node lit as one of a group gets none: thirty rings read as thirty bullseyes. */
  solo: boolean
}
export type Trace = Record<string, TraceEntry>

/** Milliseconds. */
export const T = { flareIn: 120, flareOut: 780, ringIn: 320, ringHold: 1800, ringOut: 500, draw: 600, hop: 70, birth: 700, lit: 160, exit: 700, dim: 450, wave: 1600 }
/** The longest thing one touch sets moving; after this a touched node is at rest. */
export const SETTLE = T.ringIn + T.ringHold + T.ringOut

const clamp01 = (x: number) => Math.max(0, Math.min(1, x))
const easeOut = (t: number) => 1 - (1 - t) ** 3
export const edgeKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`)

/** A write outranks a read, and either outranks being merely linked to. */
const RANK: Record<TraceKind, number> = { linked: 0, read: 1, write: 2 }
export function mark(prev: TraceEntry | undefined, kind: TraceKind, now: number, solo: boolean): TraceEntry {
  if (!prev) return { at: now, last: now, kind, count: 1, solo }
  return { ...prev, last: now, count: prev.count + 1, kind: RANK[kind] > RANK[prev.kind] ? kind : prev.kind, solo: prev.solo || solo }
}

/** The flare: bright within 120 ms, then quickly down to nothing, leaving the node in its highlight colour. 0 to 1. */
export function flare(age: number): number {
  if (age < 0 || age >= T.flareIn + T.flareOut) return 0
  if (age < T.flareIn) return age / T.flareIn
  return (1 - (age - T.flareIn) / T.flareOut) ** 3
}

/** The ring closes in on the node, holds while the touch is news, then opens out and goes. Null when there is none. */
export function ring(age: number): { scale: number; level: number } | null {
  if (age < 0 || age >= SETTLE) return null
  if (age < T.ringIn) { const e = easeOut(age / T.ringIn); return { scale: 2.4 - 1.4 * e, level: e } }
  if (age < T.ringIn + T.ringHold) return { scale: 1, level: 1 }
  const t = (age - T.ringIn - T.ringHold) / T.ringOut
  return { scale: 1 + 0.7 * easeOut(t), level: 1 - t }
}

/** The share of a path that is drawn `age` ms after it appeared. */
export const reveal = (age: number) => easeOut(clamp01(age / T.draw))
/** How far a node has taken its highlight colour. */
export const lit = (age: number) => clamp01(age / T.lit)
/** The share of the exit that has played `age` ms after the next turn began. */
export const exit = (age: number) => easeOut(clamp01(age / T.exit))

/** How much of its extra size a touched node has taken on, 0 to 1. The extra is a fixed amount, not a share of the node's
 *  size: a small node needs it to be found, a hub is big enough already and only turned into a blob. */
export const grow = (e: TraceEntry, now: number) => easeOut(clamp01((now - e.at) / 200))
/** A node that is new this turn grows from nothing and overshoots once; any other node is simply there. */
export function birth(e: TraceEntry, now: number): number {
  if (!e.fresh) return 1
  const t = clamp01((now - e.at) / T.birth) - 1
  return 1 + 2.70158 * t ** 3 + 1.70158 * t ** 2
}

/** Brightness at `s` along a path (0 where the signal starts, 1 where it arrives). While the turn runs a crest travels with
 *  the signal; once the turn is over the path holds steady, which is how a finished turn is told from a running one. */
export function wave(s: number, now: number, phase: number, running: boolean): number {
  if (!running) return 0.6
  return 0.34 + 0.66 * (0.5 + 0.5 * Math.cos(2 * Math.PI * (s * 1.25 - now / T.wave + phase))) ** 4
}

export interface TracePath { pts: Vec3[]; at: number; fresh: boolean; phase: number; /** Strength against a path of its own: a group's lines are drawn softer. */ gain: number }

const SPOKE_PARTS = 14
/** shortcut: one buffer of 4096 segments (about 290 spokes), paths beyond it are not drawn; raise it if a turn ever needs more. */
export const MAX_SEGMENTS = 4096
const CORE: Vec3 = [0, 0, 0]
const gap = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
/** A path from the core leaves in a shallow bow, every one turning the same way round the axis: a dozen straight spokes read
 *  as a rake of rulers, a dozen bowed ones as one figure. The bow means nothing; a node on the axis gets a straight line. */
function spoke(p: Vec3, parts = SPOKE_PARTS): Vec3[] {
  const flat = Math.hypot(p[0], p[2])
  const side: Vec3 = flat < 1e-6 ? [0, 0, 0] : [-p[2] / flat, 0, p[0] / flat]
  const bow = 0.1 * Math.hypot(p[0], p[1], p[2])
  return Array.from({ length: parts + 1 }, (_, k) => { const t = k / parts; const s = bow * 4 * t * (1 - t); return [p[0] * t + side[0] * s, p[1] * t + side[1] * s, p[2] * t + side[2] * s] as Vec3 })
}
const line = (a: Vec3, b: Vec3, parts: number): Vec3[] => Array.from({ length: parts + 1 }, (_, k) => { const t = k / parts; return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t] as Vec3 })

/** The lines a trace draws, each ordered the way its signal travels: a read flows in to the core, a write flows out from it.
 *  - A node touched on its own gets a spoke to the core. That is what makes the touched nodes one figure instead of scattered marks.
 *  - Nodes lit together by one call (a memory file, a folder, a Honcho recall) are joined as one tree that grows from the core:
 *    the nearest node joins the core and every other joins its nearest neighbour already in the tree. Forty nodes are then one
 *    stroke at the core that branches among them, not forty strokes; nodes far from each other still each reach the core.
 *    The tree says "lit together", not "linked": it is drawn softer than a spoke or a real link.
 *  - A real link whose two ends were both touched is lit from the end touched first; a link made this turn is marked fresh. */
export function tracePaths(trace: Trace, links: Record<string, number>,
  ctx: { ids: string[]; shown(id: string): boolean; positions: Map<string, Vec3>; spans: EdgeSpan[]; points: Float32Array }): TracePath[] {
  const out: TracePath[] = []
  let used = 0
  const push = (pts: Vec3[], at: number, fresh: boolean, gain: number) => {
    if (used + pts.length - 1 > MAX_SEGMENTS) return
    used += pts.length - 1
    out.push({ pts, at, fresh, gain, phase: (out.length * 0.381966) % 1 })
  }
  // `outward` is a write: from the core to the node. A read runs the other way.
  const flow = (pts: Vec3[], outward: boolean) => (outward ? pts : pts.reverse())
  const groups = new Map<string, Array<{ p: Vec3; e: TraceEntry }>>()
  for (const [id, e] of Object.entries(trace)) {
    const p = ctx.positions.get(id)
    if (id === 'core' || e.kind === 'linked' || !p || !ctx.shown(id)) continue
    if (e.solo) push(flow(spoke(p), e.kind === 'write'), e.at, e.kind === 'write', 1)
    else { const key = `${e.at}:${e.kind}`; (groups.get(key) ?? groups.set(key, []).get(key)!).push({ p, e }) } // one call's nodes share its time
  }
  for (const members of groups.values()) {
    const { at, kind } = members[0].e
    const outward = kind === 'write'
    // Prim's tree over the core and the group's nodes, rooted at the core.
    const v: Vec3[] = [CORE, ...members.map(m => m.p)]
    const reach = v.map(() => Infinity)
    const parent = v.map(() => 0)
    const depth = v.map(() => 0)
    const joined = v.map(() => false)
    const branches: Array<[number, number]> = []
    reach[0] = 0
    for (let step = 0; step < v.length; step += 1) {
      let u = -1
      for (let i = 0; i < v.length; i += 1) if (!joined[i] && (u < 0 || reach[i] < reach[u])) u = i
      joined[u] = true
      if (u) { depth[u] = depth[parent[u]] + 1; branches.push([parent[u], u]) }
      for (let i = 0; i < v.length; i += 1) { const d = joined[i] ? Infinity : gap(v[u], v[i]); if (d < reach[i]) { reach[i] = d; parent[i] = u } }
    }
    // The signal crosses the tree one branch after another, in the order it travels: out from the core, or in from the tips.
    const deepest = Math.max(...depth)
    for (const [a, b] of branches) {
      const parts = Math.max(2, Math.min(SPOKE_PARTS, Math.ceil(gap(v[a], v[b]) / 0.07)))
      push(flow(a ? line(v[a], v[b], parts) : spoke(v[b], parts), outward), at + T.hop * (outward ? depth[b] - 1 : deepest - depth[b]), outward, 0.7)
    }
  }
  for (const span of ctx.spans) {
    const a = ctx.ids[span.a]
    const b = ctx.ids[span.b]
    const ea = trace[a]
    const eb = trace[b]
    if (!ea || !eb || a === 'core' || b === 'core') continue
    const at = (v: number): Vec3 => [ctx.points[v * 3], ctx.points[v * 3 + 1], ctx.points[v * 3 + 2]]
    const pts: Vec3[] = [at(span.start)]
    for (let v = span.start + 1; v < span.start + span.count; v += 2) pts.push(at(v))
    const made = links[edgeKey(a, b)]
    push(ea.at > eb.at ? pts.reverse() : pts, made ?? Math.max(ea.at, eb.at), made !== undefined, 1)
  }
  return out
}

/** One ripple for every call that landed after `since`: where it starts (the node, or the middle of the nodes lit together),
 *  whether it wrote, and when. The room behind the globe answers each one. */
export function ripples(marks: Array<{ p: Vec3; e: TraceEntry }>, since: number): Array<{ origin: Vec3; write: boolean; at: number }> {
  const calls = new Map<string, { sum: Vec3; n: number; write: boolean; at: number }>()
  for (const { p, e } of marks) {
    if (e.last <= since) continue
    const key = `${e.last}:${e.kind === 'read'}`
    const c = calls.get(key) ?? { sum: [0, 0, 0] as Vec3, n: 0, write: e.kind !== 'read', at: e.last }
    calls.set(key, { ...c, sum: [c.sum[0] + p[0], c.sum[1] + p[1], c.sum[2] + p[2]], n: c.n + 1 })
  }
  return [...calls.values()].map(c => ({ origin: [c.sum[0] / c.n, c.sum[1] / c.n, c.sum[2] / c.n] as Vec3, write: c.write, at: c.at }))
}

/** How far a direction turned between two readings of its angle, taking the short way round: an angle that steps from just
 *  under pi to just over minus pi has moved a little, not a whole turn. */
export const turned = (from: number, to: number) => to - from - Math.round((to - from) / (2 * Math.PI)) * 2 * Math.PI

/** The counts the globe prints for a turn: how many times knowledge was opened and changed, and what is new. */
export function tally(trace: Trace, links: Record<string, number>, items: Array<{ kind: 'read' | 'write' }>) {
  return { reads: items.filter(i => i.kind === 'read').length, writes: items.filter(i => i.kind === 'write').length,
    fresh: Object.values(trace).filter(e => e.fresh).length, links: Object.keys(links).length, nodes: Object.keys(trace).length }
}
