import { beforeEach, describe, expect, it } from 'vitest'
import type { GEdge, GNode } from '../src/shared/graph-types'
import { useGraphActivity } from '../src/renderer/graph/activity'
import { birth, edgeKey, exit, flare, grow, mark, MAX_SEGMENTS, reveal, ring, ripples, SETTLE, T, tally, tracePaths, turned, wave } from '../src/renderer/graph/trace'
import { useGraphView } from '../src/renderer/graph/view'

describe('trace timing', () => {
  it('flares fast and is back to nothing within a second', () => {
    expect(flare(0)).toBe(0)
    expect(flare(T.flareIn)).toBe(1)
    expect(flare(T.flareIn + T.flareOut / 2)).toBeLessThan(0.2) // quickly down, not a slow fade
    expect(flare(T.flareIn + T.flareOut)).toBe(0)
    expect(flare(-1)).toBe(0)
  })
  it('gives the ring an entrance, a hold and an exit, then none', () => {
    expect(ring(0)).toEqual({ scale: 2.4, level: 0 })
    expect(ring(T.ringIn)).toEqual({ scale: 1, level: 1 })
    const leaving = ring(T.ringIn + T.ringHold + T.ringOut / 2)!
    expect(leaving.scale).toBeGreaterThan(1)
    expect(leaving.level).toBeCloseTo(0.5)
    expect(ring(SETTLE)).toBeNull()
  })
  it('draws a path in and takes it out', () => {
    expect(reveal(0)).toBe(0)
    expect(reveal(T.draw)).toBe(1)
    expect(exit(0)).toBe(0)
    expect(exit(T.exit * 3)).toBe(1)
  })
  it('moves a crest along a path only while the turn runs', () => {
    expect(wave(0.2, 0, 0, false)).toBe(wave(0.9, 5000, 0.3, false)) // steady once the turn is over
    const crest = (now: number) => [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7].reduce((best, s) => (wave(s, now, 0, true) > wave(best, now, 0, true) ? s : best), 0)
    expect(crest(T.wave * 0.25)).toBeGreaterThan(crest(0)) // toward where the signal arrives
    for (const s of [0, 0.33, 0.8]) { expect(wave(s, 123, 0.4, true)).toBeGreaterThan(0.3); expect(wave(s, 123, 0.4, true)).toBeLessThanOrEqual(1) }
  })
  it('swells a touched node and grows a new one from nothing', () => {
    const read = mark(undefined, 'read', 0, true)
    expect([grow(read, 0), grow(read, 5000), birth(read, 0)]).toEqual([0, 1, 1])
    const born = { ...mark(undefined, 'write', 0, true), fresh: true }
    expect(birth(born, 0)).toBeCloseTo(0)
    expect(birth(born, T.birth * 0.6)).toBeGreaterThan(1) // overshoots once
    expect(birth(born, T.birth)).toBeCloseTo(1)
  })
})

describe('trace bookkeeping', () => {
  it('lets a write outrank a read and keeps the first touch time', () => {
    const read = mark(undefined, 'read', 10, false)
    const both = mark(read, 'write', 50, true)
    expect(both).toMatchObject({ at: 10, last: 50, kind: 'write', count: 2, solo: true })
    expect(mark(both, 'read', 90, false).kind).toBe('write')
    expect(mark(mark(undefined, 'linked', 1, false), 'read', 2, true).kind).toBe('read')
  })
  it('joins every touched node to the core, a read inward and a write outward, and lights a link between two touched nodes', () => {
    const trace = { a: mark(undefined, 'read', 100, true), b: mark(undefined, 'write', 200, true), c: mark(undefined, 'linked', 300, false), core: mark(undefined, 'read', 1, true) }
    const positions = new Map<string, [number, number, number]>([['a', [1, 0, 0]], ['b', [0, 1, 0]], ['c', [0, 0, 1]], ['core', [0, 0, 0]]])
    // One real edge a-b (two segments) and one a-x where x was not touched.
    const points = new Float32Array([1, 0, 0, 0.7, 0.7, 0, 0.7, 0.7, 0, 0, 1, 0, 1, 0, 0, 9, 9, 9])
    const spans = [{ a: 0, b: 1, start: 0, count: 4 }, { a: 0, b: 3, start: 4, count: 2 }]
    const paths = tracePaths(trace, { [edgeKey('b', 'a')]: 250 }, { ids: ['a', 'b', 'c', 'x'], shown: () => true, positions, spans, points })
    expect(paths).toHaveLength(3) // two spokes and the a-b link; nothing for the core itself, the linked node or the untouched end
    const [spokeA, spokeB, link] = paths
    expect(spokeA.pts[0]).toEqual([1, 0, 0]) // a read starts at the node
    expect(spokeA.pts.at(-1)).toEqual([0, 0, 0])
    expect(spokeA.fresh).toBe(false)
    expect(spokeB.pts[0]).toEqual([0, 0, 0]) // a write starts at the core
    expect(spokeB.fresh).toBe(true)
    expect(link.pts).toEqual([[1, 0, 0], [expect.closeTo(0.7), expect.closeTo(0.7), 0], [0, 1, 0]]) // from the end touched first
    expect(link).toMatchObject({ at: 250, fresh: true, gain: 1 })
  })
  it('stops drawing paths when the buffer is full instead of overrunning it', () => {
    const trace = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`n${i}`, mark(undefined, 'read', i, false)]))
    const positions = new Map(Object.keys(trace).map(id => [id, [1, 0, 0] as [number, number, number]]))
    const paths = tracePaths(trace, {}, { ids: [], shown: () => true, positions, spans: [], points: new Float32Array() })
    expect(paths.reduce((n, p) => n + p.pts.length - 1, 0)).toBeLessThanOrEqual(MAX_SEGMENTS)
  })
  it('joins nodes lit together as one tree from the core, and lets nodes far from each other reach the core themselves', () => {
    const lit = (at: number, kind: 'read' | 'write') => mark(undefined, kind, at, false)
    const positions = new Map<string, [number, number, number]>([['m1', [0.3, 0.02, 0]], ['m2', [0.3, -0.02, 0]], ['m3', [0.3, 0, 0.02]], ['h1', [0.46, 0, 0]], ['h2', [-0.46, 0, 0]], ['h3', [0, 0.46, 0]]])
    const trace = { m1: lit(5, 'write'), m2: lit(5, 'write'), m3: lit(5, 'write'), h1: lit(9, 'read'), h2: lit(9, 'read'), h3: lit(9, 'read') }
    const paths = tracePaths(trace, {}, { ids: [], shown: () => true, positions, spans: [], points: new Float32Array() })
    const atCore = paths.filter(p => [p.pts[0], p.pts.at(-1)].some(v => v!.every(x => x === 0)))
    expect(atCore).toHaveLength(4) // one stroke for the three written side by side, three for the three on opposite sides
    const trunk = atCore.find(p => p.fresh)!
    expect(trunk.pts[0]).toEqual([0, 0, 0]) // a write leaves the core
    const twigs = paths.filter(p => !atCore.includes(p))
    expect(twigs).toHaveLength(2) // the other two hang off their neighbour, not off the core
    expect(twigs.every(p => p.at > trunk.at && p.fresh)).toBe(true) // and light after the trunk
    expect(paths.every(p => p.gain < 1)).toBe(true) // a tree is softer than a path of its own
    expect(atCore.filter(p => !p.fresh).every(p => p.pts.at(-1)!.every(x => x === 0))).toBe(true) // reads run in to the core
  })
  it('starts one ripple per new call: at the node, or in the middle of nodes lit together', () => {
    const at = (p: [number, number, number], kind: 'read' | 'write', last: number) => ({ p, e: { ...mark(undefined, kind, 1, false), last } })
    const marks = [at([1, 0, 0], 'read', 50), at([0, 1, 0], 'write', 80), at([0, 0, 1], 'write', 80), at([0, 0, -1], 'read', 10)]
    expect(ripples(marks, 20)).toEqual([{ origin: [1, 0, 0], write: false, at: 50 }, { origin: [0, 0.5, 0.5], write: true, at: 80 }])
    expect(ripples(marks, 80)).toEqual([]) // nothing new since the last look
  })
  it('measures a turn the short way round, across the place where the angle wraps', () => {
    expect(turned(0.2, 0.5)).toBeCloseTo(0.3)
    expect(turned(Math.PI - 0.1, -Math.PI + 0.1)).toBeCloseTo(0.2) // not a whole turn back
    expect(turned(-Math.PI + 0.1, Math.PI - 0.1)).toBeCloseTo(-0.2)
  })
  it('counts how often knowledge was opened and changed, and what is new', () => {
    const trace = { a: mark(undefined, 'read', 1, true), b: mark(undefined, 'write', 1, true), c: { ...mark(undefined, 'write', 1, true), fresh: true }, d: mark(undefined, 'linked', 1, false) }
    expect(tally(trace, { 'c|d': 1 }, [{ kind: 'read' }, { kind: 'read' }, { kind: 'write' }])).toEqual({ reads: 2, writes: 1, fresh: 1, links: 1, nodes: 4 })
  })
})

describe('the turn trace in the activity store', () => {
  const node = (id: string, path: string): GNode => ({ id, kind: 'note', source: 'hermes', group: 'g', title: id, degree: 0, path })
  const core: GNode = { id: 'core', kind: 'core', source: 'core', group: 'core', title: 'Hermes', degree: 0 }
  const nodes = [core, node('n1', 'C:/Vault/A.md'), node('n2', 'C:/Vault/B.md'), node('n3', 'C:/Vault/sub/C.md'), node('n4', 'C:/Vault/sub/D.md'), node('n5', 'C:/Vault/sub/E.md'), node('n6', 'C:/Vault/sub/F.md')]
  const edges: GEdge[] = [{ a: 'n1', b: 'n2', kind: 'link' }]
  const store = useGraphActivity
  beforeEach(() => {
    store.getState().beginTurn()
    store.setState({ ghost: null, running: false })
    store.getState().setLookup(nodes, edges)
    useGraphView.setState({ follow: false, fly: null })
  })

  it('keeps everything a turn touched until the next turn begins, then hands it over to fade', () => {
    store.getState().touch('read', { path: 'C:/Vault/A.md' })
    store.getState().touch('write', { path: 'C:/Vault/B.md' })
    expect(Object.keys(store.getState().trace)).toEqual(['n1', 'n2'])
    expect(store.getState().trace.n2.kind).toBe('write')
    expect(store.getState().items).toHaveLength(2)
    store.getState().setRunning(false) // the turn ending clears nothing
    expect(Object.keys(store.getState().trace)).toHaveLength(2)
    store.getState().beginTurn()
    expect(store.getState().trace).toEqual({})
    expect(store.getState().items).toEqual([])
    expect(Object.keys(store.getState().ghost!.trace)).toEqual(['n1', 'n2'])
  })
  it('gives rings to nodes touched on their own and none to a group', () => {
    store.getState().touch('read', { path: 'C:/Vault/A.md' })
    store.getState().touch('read', { path: 'C:/Vault/sub' }) // a folder: four notes at once
    expect(store.getState().trace.n1.solo).toBe(true)
    expect(['n3', 'n4', 'n5', 'n6'].map(id => store.getState().trace[id].solo)).toEqual([false, false, false, false])
  })
  it('marks nodes and links that a reread after a write did not hold before, and nothing on a plain reread', () => {
    const more = [...nodes, node('n7', 'C:/Vault/New.md')]
    const moreEdges: GEdge[] = [...edges, { a: 'n7', b: 'n3', kind: 'link' }, { a: 'core', b: 'n7', kind: 'pointer' }]
    store.getState().setLookup(more, moreEdges) // not after a write: someone else's edits are not this turn's
    expect(store.getState().trace).toEqual({})
    store.getState().setLookup(nodes, edges)
    store.getState().setLookup(more, moreEdges, true)
    const { trace, links } = store.getState()
    expect(trace.n7).toMatchObject({ kind: 'write', fresh: true })
    expect(trace.n3.kind).toBe('linked') // the far end of the new link is lit, not counted as opened
    expect(Object.keys(links)).toEqual([edgeKey('n7', 'n3')]) // the link to the core is the node's own spoke
  })
  it('turns the camera toward a touched node without moving it closer', () => {
    useGraphView.setState({ follow: true })
    store.getState().touch('read', { path: 'C:/Vault/A.md' })
    expect(useGraphView.getState().fly).toMatchObject({ id: 'n1', zoom: false })
    useGraphView.getState().flyTo('n2') // a node the user picked still zooms
    expect(useGraphView.getState().fly).toMatchObject({ id: 'n2', zoom: true })
  })
})
