import type { GNode, GraphData } from '../../shared/graph-types'

export type Vec3 = [number, number, number]
const GOLDEN = Math.PI * (3 - Math.sqrt(5))
const clamp = (x: number) => Math.max(-1, Math.min(1, x))
export const norm = (v: Vec3): Vec3 => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l] }
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export const angle = (a: Vec3, b: Vec3) => Math.acos(clamp(dot(a, b)))

/** Angular radius of a cap covering `share` of the sphere's area: share = (1 - cos θ) / 2. */
export const capAngle = (share: number) => Math.acos(1 - 2 * Math.max(0, Math.min(1, share)))

/** n evenly spread unit vectors (Fibonacci sphere). */
export function fibonacciSphere(n: number): Vec3[] {
  return Array.from({ length: n }, (_, k) => {
    const y = 1 - (2 * (k + 0.5)) / n
    const r = Math.sqrt(1 - y * y)
    return [r * Math.cos(k * GOLDEN), y, r * Math.sin(k * GOLDEN)] as Vec3
  })
}

/** Cap centres for sources with the given node counts, pushed apart until no two caps overlap.
 *  Caps cannot tile a sphere, so they cover `coverage` of it; if they still collide, all caps shrink 5% and it retries. */
export function placeCaps(counts: number[], coverage = 0.72, gap = 0.05): { anchors: Vec3[]; thetas: number[] } {
  const total = counts.reduce((a, b) => a + b, 0) || 1
  let thetas = counts.map(c => capAngle((coverage * c) / total))
  if (counts.length === 1) return { anchors: [[0, 0, 1]], thetas: [Math.PI] }
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const anchors = fibonacciSphere(counts.length)
    for (let iter = 0; iter < 400; iter += 1) {
      let moved = false
      for (let i = 0; i < anchors.length; i += 1) {
        for (let j = i + 1; j < anchors.length; j += 1) {
          const short = thetas[i] + thetas[j] + gap - angle(anchors[i], anchors[j])
          if (short <= 0) continue
          moved = true
          const a = anchors[i]
          const b = anchors[j]
          anchors[i] = norm([a[0] + (a[0] - b[0]) * short * 0.5, a[1] + (a[1] - b[1]) * short * 0.5, a[2] + (a[2] - b[2]) * short * 0.5])
          anchors[j] = norm([b[0] + (b[0] - a[0]) * short * 0.5, b[1] + (b[1] - a[1]) * short * 0.5, b[2] + (b[2] - a[2]) * short * 0.5])
        }
      }
      if (!moved) break
    }
    const clear = anchors.every((a, i) => anchors.every((b, j) => j <= i || angle(a, b) >= thetas[i] + thetas[j]))
    if (clear) return { anchors, thetas }
    thetas = thetas.map(t => t * 0.95)
  }
  throw new Error('placeCaps: could not separate the caps')
}

export interface LatticePoint { p: Vec3; azimuth: number; polar: number }

/** n points spread evenly (equal area) over the cap of angular radius theta around `anchor`. */
export function capLattice(anchor: Vec3, theta: number, n: number): LatticePoint[] {
  const a = norm(anchor)
  const ref: Vec3 = Math.abs(a[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
  const u = norm(cross(ref, a))
  const v = cross(a, u)
  return Array.from({ length: n }, (_, k) => {
    const polar = Math.acos(clamp(1 - ((1 - Math.cos(theta)) * (k + 0.5)) / n))
    const azimuth = (k * GOLDEN) % (2 * Math.PI)
    const s = Math.sin(polar)
    const c = Math.cos(polar)
    const ca = Math.cos(azimuth)
    const sa = Math.sin(azimuth)
    return { p: [c * a[0] + s * (ca * u[0] + sa * v[0]), c * a[1] + s * (ca * u[1] + sa * v[1]), c * a[2] + s * (ca * u[2] + sa * v[2])] as Vec3, azimuth, polar }
  })
}

/** Gives each group a wedge of the cap sized by its member count, and inside a wedge puts the best-connected node nearest the centre. */
export function assignWedges<T extends { id: string; group: string; degree: number }>(nodes: T[], lattice: LatticePoint[]): Map<string, Vec3> {
  const groups = new Map<string, T[]>()
  for (const n of nodes) (groups.get(n.group) ?? groups.set(n.group, []).get(n.group)!).push(n)
  const ordered = [...groups.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
  const byAzimuth = [...lattice].sort((a, b) => a.azimuth - b.azimuth)
  const out = new Map<string, Vec3>()
  let start = 0
  for (const [, members] of ordered) {
    const slice = byAzimuth.slice(start, start + members.length).sort((a, b) => a.polar - b.polar)
    const ranked = [...members].sort((a, b) => b.degree - a.degree || a.id.localeCompare(b.id))
    ranked.forEach((node, i) => out.set(node.id, slice[i].p))
    start += members.length
  }
  return out
}

/** Points along the great circle from p to q on a sphere of `radius`, lifted by `lift` at the midpoint. */
export function arc(p: Vec3, q: Vec3, radius: number, segments: number, lift: number): Vec3[] {
  const w = angle(p, q)
  if (w < 1e-4 || w > Math.PI - 1e-3) return [[p[0] * radius, p[1] * radius, p[2] * radius], [q[0] * radius, q[1] * radius, q[2] * radius]]
  const s = Math.sin(w)
  return Array.from({ length: segments + 1 }, (_, i) => {
    const t = i / segments
    const a = Math.sin((1 - t) * w) / s
    const b = Math.sin(t * w) / s
    const d = norm([a * p[0] + b * q[0], a * p[1] + b * q[1], a * p[2] + b * q[2]])
    const r = radius * (1 + lift * Math.sin(Math.PI * t))
    return [d[0] * r, d[1] * r, d[2] * r] as Vec3
  })
}

export interface Cap { source: string; anchor: Vec3; theta: number }

const scale = (p: Vec3, r: number): Vec3 => [p[0] * r, p[1] * r, p[2] * r]

/** One shell: every node on a single full-sphere cap, grouped into wedges. */
function wholeSphere(nodes: GNode[], radius: number, out: Map<string, Vec3>) {
  const group = assignWedges(nodes, capLattice([0, 1, 0], Math.PI, nodes.length))
  for (const [id, p] of group) out.set(id, scale(p, radius))
}

/** Outer shell 1.00: one cap per note source. Skills 0.62, memory files 0.32 on their own caps, Honcho 0.46, core at the centre.
 *  Quiet notes are dropped unless `showQuiet`. Deterministic: the same data always gives the same positions. */
export function layoutGlobe(data: GraphData, opts: { showQuiet: boolean }): { positions: Map<string, Vec3>; caps: Cap[] } {
  const positions = new Map<string, Vec3>()
  const caps: Cap[] = []
  const nodes = data.nodes.filter(n => opts.showQuiet || !n.quiet)
  const kind = (k: GNode['kind']) => nodes.filter(n => n.kind === k)

  const bySource = new Map<string, GNode[]>()
  for (const n of kind('note')) (bySource.get(n.source) ?? bySource.set(n.source, []).get(n.source)!).push(n)
  const place = (groups: Array<[string, GNode[]]>, radius: number, keep?: Cap[]) => {
    const ordered = groups.filter(g => g[1].length).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    if (!ordered.length) return
    const { anchors, thetas } = placeCaps(ordered.map(g => g[1].length))
    ordered.forEach(([source, members], i) => {
      const lattice = capLattice(anchors[i], thetas[i], members.length)
      for (const [id, p] of assignWedges(members, lattice)) positions.set(id, scale(p, radius))
      keep?.push({ source, anchor: anchors[i], theta: thetas[i] })
    })
  }
  place([...bySource.entries()], 1, caps)
  wholeSphere(kind('skill'), 0.62, positions)
  const files = new Map<string, GNode[]>()
  for (const n of kind('memory')) (files.get(n.group) ?? files.set(n.group, []).get(n.group)!).push(n)
  place([...files.entries()], 0.32)
  wholeSphere(kind('honcho'), 0.46, positions)
  if (nodes.some(n => n.kind === 'core')) positions.set(nodes.find(n => n.kind === 'core')!.id, [0, 0, 0])
  return { positions, caps }
}
