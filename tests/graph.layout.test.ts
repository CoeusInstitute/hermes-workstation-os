import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scanSources } from '../src/main/graph/scan'
import { angle, arc, assignWedges, capAngle, capLattice, fibonacciSphere, layoutGlobe, placeCaps, type Vec3 } from '../src/renderer/graph/layout'

const len = (v: Vec3) => Math.hypot(v[0], v[1], v[2])

describe('sphere helpers', () => {
  it('capAngle', () => {
    expect(Math.abs(capAngle(0.5) - Math.PI / 2)).toBeLessThan(1e-9)
    expect(capAngle(1)).toBe(Math.PI)
  })
  it('fibonacciSphere gives unit vectors', () => {
    for (const v of fibonacciSphere(50)) expect(Math.abs(len(v) - 1)).toBeLessThan(1e-9)
  })
  it('placeCaps separates the caps and is deterministic', () => {
    const { anchors, thetas } = placeCaps([276, 240, 57])
    anchors.forEach((a, i) => {
      expect(Math.abs(len(a) - 1)).toBeLessThan(1e-9)
      anchors.forEach((b, j) => { if (j > i) expect(angle(a, b)).toBeGreaterThanOrEqual(thetas[i] + thetas[j]) })
    })
    expect(placeCaps([276, 240, 57])).toEqual({ anchors, thetas })
  })
  it('capLattice stays inside the cap, ordered by polar angle', () => {
    const anchor: Vec3 = [0, 0, 1]
    const pts = capLattice(anchor, 0.6, 200)
    pts.forEach((p, i) => {
      expect(Math.abs(len(p.p) - 1)).toBeLessThan(1e-9)
      expect(angle(p.p, anchor)).toBeLessThanOrEqual(0.6 + 1e-9)
      if (i) expect(p.polar).toBeGreaterThanOrEqual(pts[i - 1].polar)
    })
  })
  it('assignWedges gives distinct points and the hub of each group the smallest polar angle', () => {
    const lattice = capLattice([0, 0, 1], 1, 10)
    const nodes = [6, 3, 1].flatMap((n, g) => Array.from({ length: n }, (_, i) => ({ id: `g${g}n${i}`, group: `g${g}`, degree: (i * 7) % 5 })))
    const out = assignWedges(nodes, lattice)
    expect(new Set([...out.values()].map(p => p.join())).size).toBe(10)
    const polar = (id: string) => lattice.find(l => l.p === out.get(id))!.polar
    for (const g of ['g0', 'g1', 'g2']) {
      const members = nodes.filter(n => n.group === g)
      const hub = members.reduce((a, b) => (b.degree > a.degree ? b : a))
      for (const m of members) expect(polar(hub.id)).toBeLessThanOrEqual(polar(m.id))
    }
  })
  it('arc', () => {
    const p: Vec3 = [1, 0, 0]
    const q: Vec3 = [0, 1, 0]
    const pts = arc(p, q, 2, 8, 0.1)
    expect(pts[0].every((v, i) => Math.abs(v - p[i] * 2) < 1e-9)).toBe(true)
    expect(pts[8].every((v, i) => Math.abs(v - q[i] * 2) < 1e-9)).toBe(true)
    expect(Math.abs(len(pts[4]) - 2 * 1.1)).toBeLessThan(1e-9)
    expect(arc(p, p, 1, 8, 0.1)).toHaveLength(2)
  })
})

describe('layoutGlobe', async () => {
  const vault = resolve(__dirname, 'fixtures', 'vault')
  const data = await scanSources([{ id: 'hermes', label: 'Hermes', root: join(vault, 'alpha') }, { id: 'notes', label: 'User', root: join(vault, 'beta') }], { memoryDir: join(vault, 'memory'), skillsDir: join(vault, 'skills') })
  const { positions, caps } = layoutGlobe(data, { showQuiet: true })
  const radius = (kind: string) => data.nodes.filter(n => n.kind === kind).map(n => len(positions.get(n.id)!))

  it('puts each shell at its radius and the core at the centre', () => {
    for (const [kind, r] of [['note', 1], ['skill', 0.62], ['memory', 0.32], ['core', 0]] as const) for (const l of radius(kind)) expect(Math.abs(l - r)).toBeLessThan(1e-9)
    expect(caps.map(c => c.source)).toEqual(['hermes', 'notes'])
  })
  it('keeps a source together', () => {
    const notes = data.nodes.filter(n => n.kind === 'note')
    const mean = (pairs: Array<[string, string]>) => pairs.reduce((s, [a, b]) => s + angle(positions.get(a)!, positions.get(b)!), 0) / pairs.length
    const pairs = notes.flatMap((a, i) => notes.slice(i + 1).map(b => [a, b] as const))
    const ids = (same: boolean) => pairs.filter(([a, b]) => (a.source === b.source) === same).map(([a, b]) => [a.id, b.id] as [string, string])
    expect(mean(ids(true))).toBeLessThan(mean(ids(false)))
  })
  it('is deterministic and drops quiet notes unless asked', () => {
    expect(layoutGlobe(data, { showQuiet: true }).positions).toEqual(positions)
    expect(layoutGlobe(data, { showQuiet: false }).positions.has('hermes:98 Templates/Template.md')).toBe(false)
  })
  it('places Honcho nodes on their own shell at 0.46', () => {
    const honcho = [0, 1, 2].map(i => ({ id: `h${i}`, kind: 'honcho' as const, source: 'honcho', group: i ? 'a' : 'b', title: 't', degree: 1 }))
    const out = layoutGlobe({ ...data, nodes: [...data.nodes, ...honcho] }, { showQuiet: true }).positions
    for (const h of honcho) expect(Math.abs(len(out.get(h.id)!) - 0.46)).toBeLessThan(1e-9)
  })
})
