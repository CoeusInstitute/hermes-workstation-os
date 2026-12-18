import type { GEdge, GNode } from '../../shared/graph-types'
import { angle, arc, norm, type Vec3 } from './layout'

/** Sphere-unit radius of a node marker. */
export const nodeRadius = (n: GNode) => (n.kind === 'core' ? 0.03 : n.kind === 'note' ? 0.008 + 0.014 * Math.sqrt(Math.min(n.degree, 60) / 60) : 0.008)

/** One edge's slice of the shared line-segment buffer, in vertices. */
export interface EdgeSpan { a: number; b: number; start: number; count: number }

const len = (v: Vec3) => Math.hypot(v[0], v[1], v[2])

/** Links inside one shell are lifted great-circle arcs; everything else is a straight chord through the interior. */
export function buildEdges(edges: GEdge[], index: Map<string, number>, positions: Map<string, Vec3>, visible: boolean[]): { points: Float32Array; spans: EdgeSpan[] } {
  const points: number[] = []
  const spans: EdgeSpan[] = []
  for (const e of edges) {
    const a = index.get(e.a)
    const b = index.get(e.b)
    if (a === undefined || b === undefined || !visible[a] || !visible[b]) continue
    const pa = positions.get(e.a)!
    const pb = positions.get(e.b)!
    let line: Vec3[] = [pa, pb]
    if (e.kind === 'link' && Math.abs(len(pa) - len(pb)) < 1e-6) {
      const w = angle(norm(pa), norm(pb))
      line = arc(norm(pa), norm(pb), len(pa), w > 0.35 ? 12 : 4, 0.03 + (0.08 * w) / Math.PI)
    }
    const start = points.length / 3
    for (let i = 0; i < line.length - 1; i += 1) points.push(...line[i], ...line[i + 1])
    spans.push({ a, b, start, count: (line.length - 1) * 2 })
  }
  return { points: new Float32Array(points), spans }
}
