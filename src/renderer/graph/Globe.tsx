import { OrbitControls } from '@react-three/drei'
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js'
import type { GraphData, GraphHealth } from '../../shared/graph-types'
import { initialWindowFocus, subscribeWindowFocus } from '../ui/windowFocus'
import { useGraphActivity } from './activity'
import { colorForSource, type Palette, usePalette } from './colours'
import { buildEdges, nodeRadius } from './geometry'
import { Field } from './Field'
import { type Bridge, GlobeOverlay, nodeHasAuditIssue } from './GlobeOverlay'
import { dot, layoutGlobe, norm, type Vec3 } from './layout'
import { birth, exit, flare, grow, lit, MAX_SEGMENTS, reveal, ring, SETTLE, T, tracePaths, wave, type Trace, type TraceEntry, type TracePath } from './trace'
import { isPrivateSource, isShown, redrawOnRestore, sourceKey, spins, useGraphView } from './view'
import { dialogOpen } from '../ui/host'

const DAY = 24 * 3600 * 1000
const MAX_RINGS = 64
const MAX_GLOW = 256
/** The turn before stays on the canvas this long after the next begins: its exit, plus a few frames at rest so every mark is put back. */
const GHOST_MS = T.exit + 300
/** How far the rest of the globe steps back while a trace is up (half). */
const DIM = 0.5
/** What the smallest touched node gains in radius, in sphere units. A bigger node gains less: a hub is easy to find already. */
const BUMP = 0.004
const SMALLEST = 0.008
/** A touched node's name shows a little past the rim, where its mark still does. */
const RIM = -0.15
const UP = new THREE.Vector3(0, 1, 0)
// Lights are in physical units since three r155: a plan intensity of 0.6 or 0.5 needs a factor of pi to look as intended.
const AMBIENT = 0.6 * Math.PI
const DIRECTIONAL = 0.5 * Math.PI

/** A soft round falloff, so one square per node reads as light and not as a disc. Built from numbers, so it holds no colour of its own. */
function glowTexture(): THREE.DataTexture {
  const n = 64
  const px = new Uint8Array(n * n * 4).fill(255)
  for (let y = 0; y < n; y += 1) for (let x = 0; x < n; x += 1) px[(y * n + x) * 4 + 3] = Math.round(255 * 0.85 * Math.max(0, 1 - Math.hypot(x + 0.5 - n / 2, y + 0.5 - n / 2) / (n / 2)) ** 2)
  const t = new THREE.DataTexture(px, n, n, THREE.RGBAFormat)
  t.magFilter = THREE.LinearFilter
  t.minFilter = THREE.LinearFilter
  t.needsUpdate = true
  return t
}

interface SceneProps {
  data: GraphData
  health?: GraphHealth | null
  home: Vec3
  layout: ReturnType<typeof layoutGlobe>
  palette: Palette
  bridge: Bridge
  rotating: boolean
  awake: boolean
  reduced: boolean
  onLabels(ids: string[]): void
  onOpenNote?(path: string): void
}

function Scene({ data, health, home, layout, palette, bridge, rotating, awake, reduced, onLabels, onOpenNote }: SceneProps) {
  const { camera, invalidate, size, gl } = useThree()
  const hidden = useGraphView(s => s.hidden)
  const showQuiet = useGraphView(s => s.showQuiet)
  const hidePrivate = useGraphView(s => s.hidePrivate)
  const showLabels = useGraphView(s => s.labels)
  const healthOverlay = useGraphView(s => s.healthOverlay)
  const isolateNeighbors = useGraphView(s => s.isolateNeighbors)
  const resetSeq = useGraphView(s => s.resetSeq)
  const liveTrace = useGraphActivity(s => s.trace)
  const liveLinks = useGraphActivity(s => s.links)
  const history = useGraphActivity(s => s.history)
  const viewingIdx = useGraphActivity(s => s.viewingHistoryIndex)
  const trace = viewingIdx !== null && history[viewingIdx] ? history[viewingIdx].trace : liveTrace
  const links = viewingIdx !== null && history[viewingIdx] ? history[viewingIdx].links : liveLinks
  const ghost = useGraphActivity(s => s.ghost)
  const running = useGraphActivity(s => s.running) && viewingIdx === null
  const hoverId = useGraphView(s => s.hoverId)
  const selectedId = useGraphView(s => s.selectedId)
  const fly = useGraphView(s => s.fly)
  const { positions, caps } = layout

  const nodes = useMemo(() => data.nodes.filter(n => positions.has(n.id)), [data, positions])
  const index = useMemo(() => new Map(nodes.map((n, i) => [n.id, i])), [nodes])
  const visible = useMemo(() => nodes.map(n => isShown(n, { hidden, showQuiet })), [nodes, hidden, showQuiet])
  const ranked = useMemo(() => nodes.filter(n => n.kind === 'note').sort((a, b) => b.degree - a.degree || a.id.localeCompare(b.id)), [nodes])
  const auditSet = useMemo(() => {
    const out = new Set<string>()
    for (const n of nodes) if (nodeHasAuditIssue(n, health)) out.add(n.id)
    return out
  }, [nodes, health])
  const neighborsOfSelected = useMemo(() => {
    if (!selectedId || !isolateNeighbors) return null
    const set = new Set<string>([selectedId])
    for (const e of data.edges) {
      if (e.a === selectedId) set.add(e.b)
      else if (e.b === selectedId) set.add(e.a)
    }
    return set
  }, [data.edges, selectedId, isolateNeighbors])
  const base = useMemo(() => nodes.map(n => {
    const c = colorForSource(palette, sourceKey(n)).clone()
    // Opacity 0.75 for notes untouched for a day, shown as a blend toward the fog colour.
    if (n.kind === 'note' && !(n.mtimeMs && Date.now() - n.mtimeMs < DAY)) c.lerp(palette.fog, 0.25)
    return c
  }), [nodes, palette])

  const edges = useMemo(() => buildEdges(data.edges, index, positions, visible), [data, index, positions, visible])
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(edges.points, 3))
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array((edges.points.length / 3) * 4), 4))
    return g
  }, [edges])
  useEffect(() => () => geometry.dispose(), [geometry])
  const incident = useMemo(() => {
    const m = new Map<number, number[]>()
    edges.spans.forEach((s, i) => { for (const n of [s.a, s.b]) (m.get(n) ?? m.set(n, []).get(n)!).push(i) })
    return m
  }, [edges])

  // What the turn's trace puts on the canvas: the touched nodes that are in view, and the paths that join them.
  const marks = useMemo(() => {
    const of = (t: Trace) => Object.entries(t).flatMap(([id, e]) => {
      const i = index.get(id)
      return i === undefined || !visible[i] ? [] : [{ id, i, e, p: positions.get(id)!, r: nodeRadius(nodes[i]) }]
    })
    const ctx = { ids: nodes.map(n => n.id), shown: (id: string) => visible[index.get(id) ?? -1] === true, positions, spans: edges.spans, points: edges.points }
    const live = of(trace)
    return {
      live, gone: ghost ? of(ghost.trace) : [],
      paths: tracePaths(trace, links, ctx), gonePaths: ghost ? tracePaths(ghost.trace, ghost.links, ctx) : [],
      // Names go to what was opened on its own or made new, newest first; thirty labels on one Honcho recall would say nothing.
      named: live.filter(t => t.id !== 'core' && (t.e.solo || t.e.fresh)).sort((a, b) => b.e.last - a.e.last)
    }
  }, [trace, links, ghost, nodes, index, visible, positions, edges])

  const mesh = useRef<THREE.InstancedMesh>(null)
  const rings = useRef<THREE.InstancedMesh>(null)
  const glow = useRef<THREE.InstancedMesh>(null)
  const edgeMat = useRef<THREE.LineBasicMaterial>(null)
  const tmp = useMemo(() => new THREE.Color(), [])
  const glowMap = useMemo(glowTexture, [])
  useEffect(() => () => glowMap.dispose(), [glowMap])
  // Light adds on a dark globe; on a light one it would wash out, so there it is laid over.
  const dark = palette.fog.r + palette.fog.g + palette.fog.b < 1.5
  // The trace's paths are drawn wider than the mesh behind them: a hairline cannot be followed across a thousand others.
  const wires = useMemo(() => {
    const g = new LineSegmentsGeometry()
    g.setPositions(new Float32Array(MAX_SEGMENTS * 6))
    g.setColors(new Float32Array(MAX_SEGMENTS * 6))
    g.instanceCount = 0
    const line = new LineSegments2(g, new LineMaterial({ vertexColors: true, transparent: true, opacity: 0.92, depthWrite: false }))
    line.frustumCulled = false
    return line
  }, [])
  useEffect(() => () => { wires.geometry.dispose(); wires.material.dispose() }, [wires])
  useEffect(() => { wires.material.linewidth = 1.1 * gl.getPixelRatio() }, [wires, gl, size])

  const tint = useCallback((e: TraceEntry) => (e.kind === 'read' ? palette.active : palette.fresh), [palette.active, palette.fresh])
  const glare = useCallback((age: number) => (reduced ? 0 : flare(age)), [reduced])
  const dim = useRef(0)
  const paint = useCallback((now = Date.now()) => {
    const m = mesh.current
    if (!m) return
    const gone = ghost && now - ghost.at < GHOST_MS ? ghost : null
    const back = gone ? 1 - exit(now - gone.at) : 0
    nodes.forEach((n, i) => {
      const e = trace[n.id]
      const was = e ? undefined : gone?.trace[n.id]
      if (n.id === hoverId || n.id === selectedId) tmp.copy(palette.active)
      else if (healthOverlay && n.kind === 'note' && auditSet.has(n.id)) tmp.copy(palette.alert)
      else if (healthOverlay && n.kind === 'note' && n.degree === 0) tmp.copy(palette.warn)
      else if (e) tmp.copy(base[i]).lerp(tint(e), (e.kind === 'linked' ? 0.7 : 1) * lit(now - e.at)).lerp(palette.core, 0.7 * glare(now - e.last))
      else {
        // Every path ends at the core, so it keeps its strength while the rest steps back.
        const outOfFocus = Boolean(neighborsOfSelected && !neighborsOfSelected.has(n.id))
        const extraDim = outOfFocus ? 0.78 : healthOverlay ? 0.65 : DIM * dim.current
        tmp.copy(base[i]).lerp(palette.fog, n.kind === 'core' ? 0 : extraDim)
        if (was) tmp.lerp(tint(was), (was.kind === 'linked' ? 0.7 : 1) * back)
      }
      m.setColorAt(i, tmp)
    })
    if (m.instanceColor) m.instanceColor.needsUpdate = true
  }, [nodes, base, trace, ghost, hoverId, selectedId, palette, tint, glare, tmp, healthOverlay, auditSet, neighborsOfSelected])

  useLayoutEffect(() => {
    const m = mesh.current
    if (!m) return
    const dummy = new THREE.Object3D()
    nodes.forEach((n, i) => {
      dummy.position.set(...positions.get(n.id)!)
      const healthBoost = healthOverlay && n.kind === 'note' && (auditSet.has(n.id) || n.degree === 0) ? 1.4 : 1
      dummy.scale.setScalar(visible[i] ? nodeRadius(n) * healthBoost : 0)
      dummy.updateMatrix()
      m.setMatrixAt(i, dummy.matrix)
    })
    m.instanceMatrix.needsUpdate = true
    m.computeBoundingSphere()
    invalidate()
  }, [nodes, visible, positions, healthOverlay, auditSet, invalidate])

  useEffect(() => { paint(); invalidate() }, [paint, base, hoverId, selectedId, invalidate])
  useEffect(() => {
    const attr = geometry.getAttribute('color') as THREE.BufferAttribute
    const lit = new Set([...(incident.get(index.get(hoverId ?? '') ?? -1) ?? []), ...(incident.get(index.get(selectedId ?? '') ?? -1) ?? [])])
    const core = index.get('core')
    const isolated = Boolean(neighborsOfSelected)
    edges.spans.forEach((s, i) => {
      const c = lit.has(i) ? palette.active : palette.edge
      // The core links to every memory and Honcho node: drawn at full strength those spokes hide everything else.
      const rest = isolated ? 0.015 : (s.a === core || s.b === core ? 0.02 : 0.1)
      for (let v = s.start; v < s.start + s.count; v += 1) attr.setXYZW(v, c.r, c.g, c.b, lit.has(i) ? 0.8 : rest)
    })
    attr.needsUpdate = true
    invalidate()
  }, [geometry, edges, incident, index, palette, hoverId, selectedId, neighborsOfSelected, invalidate])
  useEffect(() => { bridge.invalidate = invalidate }, [bridge, invalidate])
  useEffect(() => { paint(); invalidate() }, [paint, trace, ghost, hidden, hidePrivate, showQuiet, showLabels, invalidate])
  useEffect(() => useGraphActivity.subscribe(() => invalidate()), [invalidate])

  const flight = useRef<{ dir: THREE.Vector3; rot: THREE.Quaternion; r0: number; r1: number; ms: number; t0: number } | null>(null)
  useEffect(() => {
    const p = fly && positions.get(fly.id)
    if (!p) return
    const dir = camera.position.clone().normalize()
    const to = new THREE.Vector3(...p).normalize()
    if (to.lengthSq() === 0) to.copy(dir)
    const r0 = camera.position.length()
    flight.current = { dir, rot: new THREE.Quaternion().setFromUnitVectors(dir, to), r0, r1: fly.zoom ? Math.min(r0, 2.4) : r0, ms: reduced ? 1 : 800, t0: Date.now() }
    invalidate()
  }, [fly, positions, camera, reduced, invalidate])

  const initialResetSeq = useRef(resetSeq)
  useEffect(() => {
    if (resetSeq === initialResetSeq.current) return
    initialResetSeq.current = resetSeq
    const dir = camera.position.clone().normalize()
    const target = new THREE.Vector3(...home)
    const r1 = target.length() || 3.2
    const to = target.clone().normalize()
    flight.current = { dir, rot: new THREE.Quaternion().setFromUnitVectors(dir, to), r0: camera.position.length(), r1, ms: reduced ? 1 : 650, t0: Date.now() }
    invalidate()
  }, [resetSeq, home, camera, reduced, invalidate])

  const sizes = useRef(new WeakMap<HTMLElement, [number, number]>()).current
  // The camera orbits instead of the scene turning, so labels and the card keep their world positions.
  // Rotation yields to the hand: it pauses while the globe is dragged or a node is under the pointer, not merely because the pointer is over the globe.
  const [dragging, setDragging] = useState(false)
  const spin = rotating && !dragging && !hoverId
  useEffect(() => { if (spin) invalidate() }, [spin, invalidate])

  const painting = useRef(false)
  const cleared = useRef<object | null>(null)
  const labelKey = useRef('')
  const v3 = useMemo(() => new THREE.Vector3(), [])
  const dummy = useMemo(() => new THREE.Object3D(), [])
  useFrame((_, delta) => {
    const now = Date.now()
    let animating = false

    const f = flight.current
    if (f) {
      const k = Math.min(1, (now - f.t0) / f.ms)
      const e = k * k * (3 - 2 * k)
      camera.position.copy(f.dir).applyQuaternion(new THREE.Quaternion().slerp(f.rot, e)).multiplyScalar(f.r0 + (f.r1 - f.r0) * e)
      camera.lookAt(0, 0, 0)
      if (k < 1) animating = true; else flight.current = null
    } else if (spin) {
      camera.position.applyAxisAngle(UP, (-Math.min(delta, 0.1) * Math.PI * 2) / 120) // one turn in two minutes
      camera.lookAt(0, 0, 0)
      animating = true // every frame: a timer-driven redraw made the turn visibly stutter
    }

    // While a trace is up the rest of the globe steps back, and it returns when the trace is cleared.
    const target = marks.live.length ? 1 : 0
    const moved = dim.current !== target
    if (moved) {
      const step = reduced ? 1 : (Math.min(delta, 0.1) * 1000) / T.dim
      dim.current = target > dim.current ? Math.min(target, dim.current + step) : Math.max(target, dim.current - step)
    }
    if (edgeMat.current) edgeMat.current.opacity = 1 - DIM * dim.current

    const gone = ghost && now - ghost.at < GHOST_MS ? ghost : null
    const out = gone ? exit(now - gone.at) : 1
    const pulsing = running && awake && !reduced
    // Marks on the far side keep half the fog off: they are part of the turn and must stay readable, but still sit behind.
    const eye = camera.position
    const near = (x: number, y: number, z: number) => 1 - 0.5 * Math.max(0, Math.min(1, (Math.hypot(x - eye.x, y - eye.y, z - eye.z) - 2.4) / 2.8))
    let recent = false
    let ringCount = 0
    let glowCount = 0
    // `keep` is 1 for this turn's marks, and runs down to 0 for the marks of the turn before as they leave.
    const place = (list: typeof marks.live, keep: number) => {
      for (const t of list) {
        const age = now - t.e.last
        if (keep === 1 && (age < SETTLE || now - t.e.at < T.birth)) recent = true
        dummy.position.set(...t.p)
        const radius = (t.r + ((BUMP * SMALLEST) / t.r) * grow(t.e, now) * keep) * birth(t.e, now)
        if (mesh.current) {
          dummy.quaternion.identity()
          dummy.scale.setScalar(radius)
          dummy.updateMatrix()
          mesh.current.setMatrixAt(t.i, dummy.matrix)
        }
        dummy.quaternion.copy(camera.quaternion)
        if (glow.current && glowCount < MAX_GLOW && keep > 0) {
          // The flare, then the ember it settles into: a soft light that stays on the node for the rest of the turn.
          const fl = keep === 1 ? glare(age) : 0
          dummy.scale.setScalar((radius * 1.25 + 0.006 + fl * (t.e.solo ? 0.08 : 0.04)) * keep)
          dummy.updateMatrix()
          glow.current.setMatrixAt(glowCount, dummy.matrix)
          glow.current.setColorAt(glowCount, tmp.copy(tint(t.e)).lerp(palette.core, 0.6 * fl).multiplyScalar((0.35 + 0.65 * fl) * near(...t.p)))
          glowCount += 1
        }
        // A node made this turn keeps its ring for the whole turn: it is the one thing on the globe that was not there before.
        const r = keep === 1 && t.e.solo && !reduced ? ring(t.e.fresh ? Math.min(age, T.ringIn) : age) : null
        if (r && rings.current && ringCount < MAX_RINGS) {
          dummy.scale.setScalar((radius * 1.4 + 0.016) * r.scale)
          dummy.updateMatrix()
          rings.current.setMatrixAt(ringCount, dummy.matrix)
          rings.current.setColorAt(ringCount, tmp.copy(palette.fog).lerp(tint(t.e), r.level * near(...t.p)))
          ringCount += 1
        }
      }
    }
    if (gone) place(marks.gone, 1 - out)
    // Frames stop when the window is hidden, so an exit can end unseen: put those nodes back to their own size once.
    else if (ghost && cleared.current !== ghost) { place(marks.gone, 0); cleared.current = ghost }
    place(marks.live, 1)
    if (mesh.current) mesh.current.instanceMatrix.needsUpdate = true
    for (const [m, count] of [[rings.current, ringCount], [glow.current, glowCount]] as const) {
      if (!m) continue
      m.count = count
      m.instanceMatrix.needsUpdate = true
      if (m.instanceColor) m.instanceColor.needsUpdate = true
    }

    // Paths: each is drawn from where its signal starts, up to the share revealed so far, with a crest that runs along it while the turn runs.
    const pos = (wires.geometry.attributes.instanceStart as THREE.InterleavedBufferAttribute).data
    const col = (wires.geometry.attributes.instanceColorStart as THREE.InterleavedBufferAttribute).data
    let seg = 0
    const draw = (list: TracePath[], from: number, keep: number) => {
      for (const p of list) {
        const n = p.pts.length - 1
        const to = keep === 1 ? reveal(now - p.at) : 1
        if (to < 1) recent = true
        const colour = p.fresh ? palette.freshPath : palette.activePath
        for (let k = 0; k < n && seg < MAX_SEGMENTS; k += 1) {
          const s0 = Math.max(k / n, from)
          const s1 = Math.min((k + 1) / n, to)
          if (s1 <= s0) continue
          const a = p.pts[k]
          const b = p.pts[k + 1]
          const o = seg * 6
          for (let c = 0; c < 3; c += 1) {
            pos.array[o + c] = a[c] + (b[c] - a[c]) * (s0 * n - k)
            pos.array[o + 3 + c] = a[c] + (b[c] - a[c]) * (s1 * n - k)
          }
          const strength = keep * p.gain
          tmp.copy(palette.fog).lerp(colour, wave(s0, now, p.phase, pulsing) * strength * near(pos.array[o], pos.array[o + 1], pos.array[o + 2])).toArray(col.array, o)
          tmp.copy(palette.fog).lerp(colour, wave(s1, now, p.phase, pulsing) * strength * near(pos.array[o + 3], pos.array[o + 4], pos.array[o + 5])).toArray(col.array, o + 3)
          seg += 1
        }
      }
    }
    // A leaving path is taken up from its start, the way it was drawn.
    if (gone) draw(marks.gonePaths, out, 1 - 0.6 * out)
    draw(marks.paths, 0, 1)
    wires.geometry.instanceCount = seg
    pos.needsUpdate = true
    col.needsUpdate = true

    const busy = moved || recent || !!gone
    if (busy || painting.current) paint(now) // once more after the last moving frame, so every node ends at rest
    painting.current = busy
    if (busy || (pulsing && marks.paths.length > 0)) animating = true

    // Labels: the hovered and selected node first, then what this turn opened, then the best-connected notes facing the camera, more of them the closer the camera is.
    const dir = camera.position.clone().normalize().toArray() as Vec3
    const budget = Math.max(8, Math.min(28, Math.round(8 + ((3.2 - camera.position.length()) / 1.8) * 20)))
    const chosen = [hoverId, selectedId].filter((id, k, a): id is string => !!id && positions.has(id) && a.indexOf(id) === k)
    for (const t of marks.named) {
      if (!showLabels || chosen.length >= 14) break
      if (chosen.includes(t.id) || (hidePrivate && isPrivateSource(sourceKey(nodes[t.i])))) continue
      if (dot(norm(t.p), dir) > RIM) chosen.push(t.id)
    }
    for (const n of ranked) {
      if (!showLabels || chosen.length >= Math.max(budget, 14)) break
      if (!visible[index.get(n.id)!] || (hidePrivate && isPrivateSource(sourceKey(n))) || chosen.includes(n.id)) continue
      if (dot(positions.get(n.id)!, dir) > 0.35) chosen.push(n.id)
    }
    const key = chosen.join('|')
    if (key !== labelKey.current) { labelKey.current = key; onLabels(chosen) }

    const placed: Array<[number, number, number, number]> = []
    const order = [...bridge.reg].sort(([a], [b]) => rank(a) - rank(b))
    for (const [k, el] of order) {
      const p = k === 'card' ? positions.get(selectedId ?? '') : k.startsWith('v:') ? caps.find(c => c.source === k.slice(2))?.anchor.map(x => x * 1.12) as Vec3 | undefined : positions.get(k.slice(2))
      if (!p) { el.style.visibility = 'hidden'; continue }
      v3.set(...p).project(camera)
      const x = (v3.x * 0.5 + 0.5) * size.width
      const y = (-v3.y * 0.5 + 0.5) * size.height
      const front = dot(norm(p), dir)
      el.style.visibility = 'visible'
      if (k === 'card') {
        el.style.transform = `translate(${Math.max(8, Math.min(x + 14, size.width - el.offsetWidth - 8))}px, ${Math.max(8, Math.min(y - 10, size.height - el.offsetHeight - 8))}px)`
      } else {
        // Sizes are measured once per label: reading layout every frame for every label made the turn stutter.
        let wh = sizes.get(el)
        if (!wh) { wh = [el.offsetWidth, el.offsetHeight]; sizes.set(el, wh) }
        const [w, h] = wh
        const left = Math.max(4, Math.min(x - w / 2, size.width - w - 4)) // a name near the rim stays whole instead of running off the canvas
        el.style.transform = `translate(${Math.round(left)}px, ${Math.round(y - h * 1.3)}px)` // whole pixels keep the text sharp
        const forced = k.startsWith('v:') || k === `n:${hoverId}` || k === `n:${selectedId}`
        const box: [number, number, number, number] = [left, y - h * 1.3, left + w, y - h * 0.3]
        const clash = !forced && placed.some(q => box[0] < q[2] + 14 && box[2] > q[0] - 14 && box[1] < q[3] + 10 && box[3] > q[1] - 10)
        const touched = !!trace[k.slice(2)]
        const facing = front > (touched ? RIM : 0.1)
        if (!clash && (forced || facing)) placed.push(box)
        // A label of something this turn did not touch steps back with its node.
        const full = forced || marks.live.length === 0 || touched ? '1' : String(1 - DIM)
        el.style.opacity = k.startsWith('v:') ? (front > 0 ? '1' : '0.3') : forced ? '1' : facing && !clash ? full : '0'
      }
    }
    if (animating) invalidate()
  })

  const rank = (k: string) => (k === `n:${hoverId}` || k === `n:${selectedId}` ? 0 : k.startsWith('v:') ? 1 : trace[k.slice(2)] ? 2 : 3)
  const graticule = useMemo(() => {
    // A faint grid of parallels and meridians, so the globe reads as a clean sphere even where a vault region is sparse.
    const pts: number[] = []
    const ring = (f: (t: number) => [number, number, number]) => { for (let i = 0; i < 72; i += 1) pts.push(...f((i / 72) * Math.PI * 2), ...f(((i + 1) / 72) * Math.PI * 2)) }
    for (let k = 1; k < 6; k += 1) { const lat = (k / 6) * Math.PI - Math.PI / 2; ring(t => [Math.cos(lat) * Math.cos(t), Math.sin(lat), Math.cos(lat) * Math.sin(t)]) }
    for (let k = 0; k < 6; k += 1) { const lon = (k / 6) * Math.PI; ring(t => [Math.cos(t) * Math.cos(lon), Math.sin(t), Math.cos(t) * Math.sin(lon)]) }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pts), 3))
    return g
  }, [])
  useEffect(() => () => graticule.dispose(), [graticule])
  const equator = useMemo(() => {
    const pts: number[] = []
    const r = 1.04
    for (let i = 0; i < 96; i += 1) {
      const a0 = (i / 96) * Math.PI * 2
      const a1 = ((i + 1) / 96) * Math.PI * 2
      pts.push(Math.cos(a0) * r, 0, Math.sin(a0) * r, Math.cos(a1) * r, 0, Math.sin(a1) * r)
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pts), 3))
    return g
  }, [])
  useEffect(() => () => equator.dispose(), [equator])

  // Compute-efficient Fresnel rim shell: zero textures, zero extra idle frames (renders only on demand), gives subtle atmospheric depth.
  const shellMat = useMemo(() => new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.BackSide,
    blending: dark ? THREE.AdditiveBlending : THREE.NormalBlending,
    uniforms: {
      uColor: { value: palette.accent.clone() },
      uStrength: { value: dark ? 0.16 : 0.08 }
    },
    vertexShader: `
      varying vec3 vNormal;
      varying vec3 vView;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vNormal = normalize(normalMatrix * normal);
        vView = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uStrength;
      varying vec3 vNormal;
      varying vec3 vView;
      void main() {
        float rim = pow(clamp(1.0 - abs(dot(vNormal, vView)), 0.0, 1.0), 3.0);
        gl_FragColor = vec4(uColor, rim * uStrength);
      }
    `
  }), [dark, palette.accent])
  useEffect(() => () => shellMat.dispose(), [shellMat])

  const at = (e: ThreeEvent<MouseEvent | PointerEvent>) => (e.instanceId !== undefined && visible[e.instanceId] ? nodes[e.instanceId] : undefined)
  const view = useGraphView.getState
  return (
    <>
      <OrbitControls enablePan={false} minDistance={1.4} maxDistance={6} enableDamping onStart={() => { flight.current = null; setDragging(true) }} onEnd={() => setDragging(false)} />
      <Field palette={palette} touched={marks.live} ghost={ghost} live={running && awake && !reduced} reduced={reduced} />
      <mesh material={shellMat} scale={1.06} raycast={() => null}>
        <sphereGeometry args={[1, 32, 24]} />
      </mesh>
      <lineSegments geometry={equator} frustumCulled={false}>
        <lineBasicMaterial color={palette.accent} transparent opacity={dark ? 0.24 : 0.26} depthWrite={false} />
      </lineSegments>
      {nodes.length > 0 && (
        <instancedMesh ref={mesh} args={[undefined, undefined, nodes.length]}
          onPointerMove={e => { e.stopPropagation(); const n = at(e); gl.domElement.style.cursor = n ? 'pointer' : ''; view().hover(n?.id ?? null) }}
          onPointerOut={() => { gl.domElement.style.cursor = ''; view().hover(null) }}
          onClick={e => { e.stopPropagation(); const n = at(e); if (n) view().select(n.id) }}
          onDoubleClick={e => { e.stopPropagation(); const n = at(e); if (n?.kind === 'note' && n.path) onOpenNote?.(n.path) }}>
          <sphereGeometry args={[1, 12, 8]} />
          <meshStandardMaterial roughness={1} metalness={0} />
        </instancedMesh>
      )}
      <lineSegments geometry={graticule} frustumCulled={false}>
        <lineBasicMaterial color={palette.edge} transparent opacity={0.07} depthWrite={false} />
      </lineSegments>
      <lineSegments geometry={geometry} frustumCulled={false}>
        <lineBasicMaterial ref={edgeMat} vertexColors transparent depthWrite={false} />
      </lineSegments>
      <primitive object={wires} />
      <instancedMesh ref={glow} args={[undefined, undefined, MAX_GLOW]} frustumCulled={false}>
        <planeGeometry args={[2, 2]} />
        <meshBasicMaterial map={glowMap} transparent depthWrite={false} fog={false} blending={dark ? THREE.AdditiveBlending : THREE.NormalBlending} />
      </instancedMesh>
      <instancedMesh ref={rings} args={[undefined, undefined, MAX_RINGS]} frustumCulled={false}>
        <ringGeometry args={[0.92, 1, 48]} />
        <meshBasicMaterial depthTest={false} fog={false} />
      </instancedMesh>
    </>
  )
}

export default function Globe({ data, health, onOpenNote }: { data: GraphData; health?: GraphHealth | null; onOpenNote?(path: string): void }) {
  const palette = usePalette()
  const showQuiet = useGraphView(s => s.showQuiet)
  const rotate = useGraphView(s => s.rotate)
  const selectedId = useGraphView(s => s.selectedId)
  const layout = useMemo(() => layoutGlobe(data, { showQuiet }), [data, showQuiet])
  // First view looks between the two largest vaults. Fixed for the life of the canvas.
  const [start] = useState<Vec3>(() => {
    const [a, b] = layout.caps
    const d = a ? norm(b ? [a.anchor[0] + b.anchor[0], a.anchor[1] + b.anchor[1], a.anchor[2] + b.anchor[2]] : a.anchor) : ([0, 0, 1] as Vec3)
    return [d[0] * 3.2, d[1] * 3.2, d[2] * 3.2]
  })
  const bridge = useRef<Bridge>({ invalidate: () => undefined, reg: new Map() })
  const [labels, setLabels] = useState<string[]>([])
  const wrap = useRef<HTMLDivElement>(null)
  const [away, setAway] = useState(() => !initialWindowFocus())
  const [onScreen, setOnScreen] = useState(true)
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (dialogOpen('[aria-modal="true"], [data-sub-window], [data-menu]')) return
      const target = e.target as HTMLElement | null
      const tag = target?.tagName
      const editing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(target?.isContentEditable)
      if (e.key === 'Escape') {
        if (!editing) useGraphView.getState().select(null)
        return
      }
      if ((e.key === 'r' || e.key === 'R') && !e.ctrlKey && !e.metaKey && !e.altKey && !editing && wrap.current?.offsetParent !== null) {
        useGraphView.getState().resetView()
      }
    }
    const io = new IntersectionObserver(([entry]) => setOnScreen(entry.isIntersecting))
    io.observe(wrap.current!)
    const offFocus = subscribeWindowFocus(f => setAway(!f))
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onMotion = () => setReduced(motion.matches)
    motion.addEventListener('change', onMotion)
    window.addEventListener('keydown', onKey)
    return () => {
      io.disconnect()
      offFocus()
      motion.removeEventListener('change', onMotion)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  const awake = !away && onScreen
  return (
    <div ref={wrap} className="relative h-full w-full bg-sunk">
      <Canvas flat frameloop="demand" dpr={[1, 2]} camera={{ position: start, fov: 45 }} onCreated={({ gl, invalidate }) => redrawOnRestore(gl.domElement, invalidate)} onPointerMissed={() => useGraphView.getState().select(null)}>
        <fog attach="fog" args={[palette.fog, 2.4, 5.2]} />
        <ambientLight intensity={AMBIENT} />
        <directionalLight position={[2, 3, 4]} intensity={DIRECTIONAL} />
        <Scene data={data} health={health} home={start} layout={layout} palette={palette} bridge={bridge.current} rotating={spins({ rotate, reduced, awake, selectedId })} awake={awake}
          reduced={reduced} onLabels={setLabels} onOpenNote={onOpenNote} />
      </Canvas>
      <GlobeOverlay data={data} health={health} caps={layout.caps} labelIds={labels} bridge={bridge.current} onOpenNote={onOpenNote} />
    </div>
  )
}
