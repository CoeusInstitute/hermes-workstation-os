import { OrbitControls } from '@react-three/drei'
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { type Palette, usePalette } from '../graph/colours'
import { arc, assignWedges, capLattice, dot, norm, placeCaps, type Vec3 } from '../graph/layout'
import { redrawOnRestore } from '../graph/view'
import { initialWindowFocus, subscribeWindowFocus } from '../ui/windowFocus'
import { useHost } from '../ui/host'

export interface VaultGraphNode {
  id: string
  label: string
  folder?: string
  size?: number
  degree?: number
}

export interface VaultGraphEdge {
  source: string
  target: string
}

export interface VaultGraphPayload {
  nodes: VaultGraphNode[]
  edges: VaultGraphEdge[]
}

const AMBIENT = 0.6 * Math.PI
const DIRECTIONAL = 0.5 * Math.PI
const FOLDER_KEYS = ['vault1', 'vault2', 'skills', 'memory', 'honcho', 'vault3'] as const

/** Places a single Obsidian vault's notes across a 3D sphere clustered by folder, reusing Workstation's spherical layout math. */
export function layoutVaultSphere(nodes: VaultGraphNode[], edges: VaultGraphEdge[]) {
  const degree = new Map<string, number>()
  for (const e of edges) {
    degree.set(e.source, (degree.get(e.source) ?? 0) + 1)
    degree.set(e.target, (degree.get(e.target) ?? 0) + 1)
  }
  const byFolder = new Map<string, VaultGraphNode[]>()
  for (const n of nodes) {
    const f = (n.folder || 'Root').split(/[\\/]/)[0] || 'Root'
    const bucket = byFolder.get(f) ?? []
    bucket.push(n)
    byFolder.set(f, bucket)
  }
  const folders = [...byFolder.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
  const positions = new Map<string, Vec3>()
  const folderOrder = folders.map(([name]) => name)
  if (folders.length === 0) return { positions, degree, folderOrder, caps: [] as Array<{ folder: string; anchor: Vec3; count: number }> }

  const { anchors, thetas } = placeCaps(folders.map(([, list]) => list.length), 0.78, 0.04)
  const caps = folders.map(([folder, list], idx) => {
    const anchor = anchors[idx]
    const lattice = capLattice(anchor, thetas[idx], list.length)
    const items = list.map(n => ({ id: n.id, group: n.folder || 'Root', degree: degree.get(n.id) ?? 0 }))
    for (const [id, p] of assignWedges(items, lattice)) positions.set(id, p)
    return { folder, anchor, count: list.length }
  })
  return { positions, degree, folderOrder, caps }
}

const radiusFor = (deg: number, size?: number) => {
  const base = 0.011 + Math.min(0.024, Math.sqrt(deg) * 0.0045)
  return size ? base + Math.min(0.005, (size - 10) * 0.00015) : base
}

interface SceneProps {
  layout: ReturnType<typeof layoutVaultSphere>
  nodes: VaultGraphNode[]
  edges: VaultGraphEdge[]
  matchedIds: Set<string> | null
  palette: Palette
  rotating: boolean
  labels: boolean
  onHover(node: { node: VaultGraphNode; degree: number; x: number; y: number } | null): void
  onOpenNote(id: string): void
  labelRefs: Map<string, HTMLElement>
  onLabelIds(ids: string[]): void
}

function VaultScene({ layout, nodes, edges, matchedIds, palette, rotating, labels, onHover, onOpenNote, labelRefs, onLabelIds }: SceneProps) {
  const { camera, invalidate, size, gl } = useThree()
  const { positions, degree, folderOrder, caps } = layout
  const placedNodes = useMemo(() => nodes.filter(n => positions.has(n.id)), [nodes, positions])
  const index = useMemo(() => new Map(placedNodes.map((n, i) => [n.id, i])), [placedNodes])
  const ranked = useMemo(
    () => [...placedNodes].sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0) || a.label.localeCompare(b.label)),
    [placedNodes, degree]
  )
  const [hoverId, setHoverId] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)

  const folderColor = useMemo(() => {
    const map = new Map<string, THREE.Color>()
    folderOrder.forEach((f, i) => {
      const key = FOLDER_KEYS[i % FOLDER_KEYS.length]
      map.set(f, palette[key] ?? palette.vault1)
    })
    return map
  }, [folderOrder, palette])

  const edgeBuild = useMemo(() => {
    const pts: number[] = []
    const spans: Array<{ a: number; b: number; start: number; count: number }> = []
    const incident = new Map<number, number[]>()
    for (const e of edges) {
      const ai = index.get(e.source)
      const bi = index.get(e.target)
      if (ai === undefined || bi === undefined || ai === bi) continue
      const pa = positions.get(e.source)
      const pb = positions.get(e.target)
      if (!pa || !pb) continue
      const curve = arc(pa, pb, 1.002, 8, 0.05)
      const start = pts.length / 3
      for (let i = 0; i < curve.length - 1; i += 1) pts.push(...curve[i], ...curve[i + 1])
      const count = pts.length / 3 - start
      const si = spans.length
      spans.push({ a: ai, b: bi, start, count })
      ;(incident.get(ai) ?? incident.set(ai, []).get(ai)!).push(si)
      ;(incident.get(bi) ?? incident.set(bi, []).get(bi)!).push(si)
    }
    return { points: new Float32Array(pts), spans, incident }
  }, [edges, index, positions])

  const edgeGeo = useMemo(() => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(edgeBuild.points, 3))
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array((edgeBuild.points.length / 3) * 4), 4))
    return g
  }, [edgeBuild])
  useEffect(() => () => edgeGeo.dispose(), [edgeGeo])

  const graticule = useMemo(() => {
    const pts: number[] = []
    const ring = (f: (t: number) => [number, number, number]) => {
      for (let i = 0; i < 72; i += 1) pts.push(...f((i / 72) * Math.PI * 2), ...f(((i + 1) / 72) * Math.PI * 2))
    }
    for (let k = 1; k < 6; k += 1) {
      const lat = (k / 6) * Math.PI - Math.PI / 2
      ring(t => [Math.cos(lat) * Math.cos(t), Math.sin(lat), Math.cos(lat) * Math.sin(t)])
    }
    for (let k = 0; k < 6; k += 1) {
      const lon = (k / 6) * Math.PI
      ring(t => [Math.cos(t) * Math.cos(lon), Math.sin(t), Math.cos(t) * Math.sin(lon)])
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pts), 3))
    return g
  }, [])
  useEffect(() => () => graticule.dispose(), [graticule])

  const mesh = useRef<THREE.InstancedMesh>(null)
  const tmp = useMemo(() => new THREE.Color(), [])

  useLayoutEffect(() => {
    const m = mesh.current
    if (!m) return
    const dummy = new THREE.Object3D()
    placedNodes.forEach((n, i) => {
      const p = positions.get(n.id)!
      const matched = !matchedIds || matchedIds.has(n.id)
      const r = radiusFor(degree.get(n.id) ?? 0, n.size) * (matched ? 1 : 0.65)
      dummy.position.set(...p)
      dummy.scale.setScalar(r)
      dummy.updateMatrix()
      m.setMatrixAt(i, dummy.matrix)
    })
    m.instanceMatrix.needsUpdate = true
    m.computeBoundingSphere()
    invalidate()
  }, [placedNodes, positions, degree, matchedIds, invalidate])

  useEffect(() => {
    const m = mesh.current
    if (!m) return
    const hoverIdx = hoverId ? index.get(hoverId) : undefined
    const neighbors = new Set<number>()
    if (hoverIdx !== undefined) {
      for (const si of edgeBuild.incident.get(hoverIdx) ?? []) {
        const sp = edgeBuild.spans[si]
        neighbors.add(sp.a); neighbors.add(sp.b)
      }
    }
    placedNodes.forEach((n, i) => {
      const top = (n.folder || 'Root').split(/[\\/]/)[0] || 'Root'
      const base = folderColor.get(top) ?? palette.vault1
      const matched = !matchedIds || matchedIds.has(n.id)
      if (n.id === hoverId) tmp.copy(palette.active)
      else if (hoverIdx !== undefined && neighbors.has(i)) tmp.copy(base).lerp(palette.active, 0.45)
      else if (!matched || hoverIdx !== undefined) tmp.copy(base).lerp(palette.fog, !matched ? 0.72 : 0.52)
      else tmp.copy(base)
      m.setColorAt(i, tmp)
    })
    if (m.instanceColor) m.instanceColor.needsUpdate = true
    invalidate()
  }, [placedNodes, folderColor, palette, hoverId, matchedIds, index, edgeBuild, tmp, invalidate])

  useEffect(() => {
    const attr = edgeGeo.getAttribute('color') as THREE.BufferAttribute
    const lit = new Set<number>(hoverId ? (edgeBuild.incident.get(index.get(hoverId) ?? -1) ?? []) : [])
    edgeBuild.spans.forEach((s, i) => {
      const isLit = lit.has(i)
      const c = isLit ? palette.active : palette.edge
      const a = isLit ? 0.85 : matchedIds ? 0.08 : 0.22
      for (let v = s.start; v < s.start + s.count; v += 1) attr.setXYZW(v, c.r, c.g, c.b, a)
    })
    attr.needsUpdate = true
    invalidate()
  }, [edgeGeo, edgeBuild, hoverId, index, palette, matchedIds, invalidate])

  const v3 = useMemo(() => new THREE.Vector3(), [])
  const labelKey = useRef('')
  const labelSizes = useRef(new WeakMap<HTMLElement, [number, number]>())
  const up = useMemo(() => new THREE.Vector3(0, 1, 0), [])

  // Wake the demand frameloop when rotation or label visibility toggles on.
  useEffect(() => { invalidate() }, [rotating, labels, invalidate])

  useFrame((_, dt) => {
    if (rotating && !dragging) {
      camera.position.applyAxisAngle(up, Math.min(dt, 0.05) * 0.08)
      camera.lookAt(0, 0, 0)
      invalidate()
    }
    const dir = norm([camera.position.x, camera.position.y, camera.position.z])
    const chosen: string[] = []
    if (hoverId && positions.has(hoverId)) chosen.push(hoverId)
    if (labels) {
      for (const n of ranked) {
        if (chosen.length >= 16) break
        if (matchedIds && !matchedIds.has(n.id)) continue
        if (chosen.includes(n.id)) continue
        if (dot(positions.get(n.id)!, dir) > 0.35) chosen.push(n.id)
      }
    }
    const key = chosen.join('|')
    if (key !== labelKey.current) { labelKey.current = key; onLabelIds(chosen) }

    const placed: Array<[number, number, number, number]> = []
    for (const [k, el] of labelRefs) {
      const p = k.startsWith('f:')
        ? caps.find(c => c.folder === k.slice(2))?.anchor.map(x => x * 1.12) as Vec3 | undefined
        : positions.get(k.slice(2))
      if (!p) { el.style.visibility = 'hidden'; continue }
      v3.set(...p).project(camera)
      const x = (v3.x * 0.5 + 0.5) * size.width
      const y = (-v3.y * 0.5 + 0.5) * size.height
      const front = dot(norm(p), dir)
      el.style.visibility = 'visible'
      let dim = labelSizes.current.get(el)
      if (!dim) {
        const mw = el.offsetWidth
        const mh = el.offsetHeight
        if (mw > 0 && mh > 0) { dim = [mw, mh]; labelSizes.current.set(el, dim) }
      }
      const w = dim ? dim[0] : 80
      const h = dim ? dim[1] : 18
      const left = Math.max(6, Math.min(x - w / 2, size.width - w - 6))
      el.style.transform = `translate(${Math.round(left)}px, ${Math.round(y - h * 1.35)}px)`
      const forced = k === `n:${hoverId}` || k.startsWith('f:')
      const box: [number, number, number, number] = [left, y - h * 1.35, left + w, y - h * 0.35]
      const clash = !forced && placed.some(q => box[0] < q[2] + 12 && box[2] > q[0] - 12 && box[1] < q[3] + 8 && box[3] > q[1] - 8)
      if (!clash && (forced || front > 0.12)) placed.push(box)
      el.style.opacity = k.startsWith('f:') ? (front > 0 ? '0.9' : '0.25') : forced ? '1' : front > 0.12 && !clash ? '0.9' : '0'
    }
  })

  const at = (e: ThreeEvent<MouseEvent | PointerEvent>) => (e.instanceId !== undefined ? placedNodes[e.instanceId] : undefined)

  return (
    <>
      <OrbitControls enablePan={false} minDistance={1.35} maxDistance={5.5} enableDamping onStart={() => setDragging(true)} onEnd={() => setDragging(false)} />
      {placedNodes.length > 0 ? (
        <instancedMesh
          key={placedNodes.length}
          ref={mesh}
          args={[undefined, undefined, placedNodes.length]}
          onPointerMove={e => {
            e.stopPropagation()
            const n = at(e)
            gl.domElement.style.cursor = n ? 'pointer' : ''
            setHoverId(n?.id ?? null)
            onHover(n ? { node: n, degree: degree.get(n.id) ?? 0, x: e.offsetX, y: e.offsetY } : null)
          }}
          onPointerOut={() => {
            gl.domElement.style.cursor = ''
            setHoverId(null)
            onHover(null)
          }}
          onClick={e => {
            e.stopPropagation()
            // Ignore orbit-drag releases so rotating the 3D vault never accidentally opens a note.
            if (e.delta > 5) return
            const n = at(e)
            if (n) onOpenNote(n.id)
          }}
        >
          <sphereGeometry args={[1, 14, 10]} />
          <meshStandardMaterial roughness={0.95} metalness={0} />
        </instancedMesh>
      ) : null}
      <lineSegments geometry={graticule} frustumCulled={false}>
        <lineBasicMaterial color={palette.edge} transparent opacity={0.07} depthWrite={false} />
      </lineSegments>
      <lineSegments geometry={edgeGeo} frustumCulled={false}>
        <lineBasicMaterial vertexColors transparent depthWrite={false} />
      </lineSegments>
    </>
  )
}

/** 3D Obsidian vault graph built directly in Hermes Workstation's Globe design language.
 *  Click any note node to open it in the Obsidian reader; drag to orbit, scroll to zoom. */
export default function VaultGraph3D({
  vaultName,
  nodes,
  edges,
  matchedIds,
  onOpenNote
}: {
  vaultName: string
  nodes: VaultGraphNode[]
  edges: VaultGraphEdge[]
  matchedIds: Set<string> | null
  onOpenNote(id: string): void
}) {
  const palette = usePalette()
  const [labels, setLabels] = useState(true)
  const [rotate, setRotate] = useState(true)
  const [labelIds, setLabelIds] = useState<string[]>([])
  const [hovered, setHovered] = useState<{ node: VaultGraphNode; degree: number; x: number; y: number } | null>(null)
  const [away, setAway] = useState(() => !initialWindowFocus())
  const [onScreen, setOnScreen] = useState(true)
  const [reduced, setReduced] = useState(() => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches))
  const wrap = useRef<HTMLDivElement>(null)
  const host = useHost()
  const labelRefs = useRef(new Map<string, HTMLElement>())

  const byId = useMemo(() => new Map(nodes.map(n => [n.id, n])), [nodes])
  const layout = useMemo(() => layoutVaultSphere(nodes, edges), [nodes, edges])
  const folderCaps = useMemo(() => layout.caps.slice(0, 10), [layout])
  const capNames = useMemo(() => new Set(folderCaps.map(c => c.folder.toLowerCase())), [folderCaps])

  useEffect(() => {
    const el = wrap.current
    const io = el && typeof IntersectionObserver !== 'undefined' ? new host.IntersectionObserver(([entry]) => setOnScreen(entry.isIntersecting)) : null
    if (el) io?.observe(el)
    const offFocus = subscribeWindowFocus(f => setAway(!f))
    const mq = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-reduced-motion: reduce)') : null
    const onMotion = () => setReduced(Boolean(mq?.matches))
    mq?.addEventListener?.('change', onMotion)
    return () => {
      io?.disconnect()
      offFocus()
      mq?.removeEventListener?.('change', onMotion)
    }
  }, [host])

  const bindRef = (key: string) => (el: HTMLElement | null) => {
    if (el) labelRefs.current.set(key, el)
    else labelRefs.current.delete(key)
  }

  const rotating = rotate && !reduced && !away && onScreen && !hovered

  return (
    <div ref={wrap} className="relative h-full w-full overflow-hidden bg-sunk" data-obsidian-graph={vaultName}>
      {nodes.length === 0 ? (
        <div className="flex h-full items-center justify-center text-sm text-tx3">No notes to graph in {vaultName}.</div>
      ) : (
        <>
          <Canvas
            key={host === window ? 'here' : 'away'} // it watches its size in the window it was made in
            flat
            frameloop="demand"
            dpr={[1, 2]}
            camera={{ position: [0, 0.35, 3.1], fov: 45 }}
            onCreated={({ gl, invalidate }) => redrawOnRestore(gl.domElement, invalidate)}
          >
            <fog attach="fog" args={[palette.fog, 2.3, 5.2]} />
            <ambientLight intensity={AMBIENT} />
            <directionalLight position={[2, 3, 4]} intensity={DIRECTIONAL} />
            <VaultScene
              layout={layout}
              nodes={nodes}
              edges={edges}
              matchedIds={matchedIds}
              palette={palette}
              rotating={rotating}
              labels={labels}
              onHover={setHovered}
              onOpenNote={onOpenNote}
              labelRefs={labelRefs.current}
              onLabelIds={setLabelIds}
            />
          </Canvas>

          {/* Floating folder & note labels */}
          <div className="pointer-events-none absolute inset-0 overflow-hidden">
            {labels ? folderCaps.map(c => (
              <span
                key={`f:${c.folder}`}
                ref={bindRef(`f:${c.folder}`)}
                className="absolute left-0 top-0 whitespace-nowrap rounded bg-sunk/75 px-1.5 py-0.5 text-xs font-medium uppercase tracking-[0.06em] text-tx/85 will-change-transform"
                style={{ visibility: 'hidden' }}
              >
                {c.folder}
              </span>
            )) : null}
            {labelIds.map(id => {
              const n = byId.get(id)
              if (!n) return null
              const isHover = hovered?.node.id === id
              if (!isHover && labels && capNames.has(n.label.toLowerCase())) return null
              return (
                <span
                  key={`n:${id}`}
                  ref={bindRef(`n:${id}`)}
                  className={`absolute left-0 top-0 max-w-[180px] truncate whitespace-nowrap rounded px-1.5 py-0.5 text-xs will-change-transform ${isHover ? 'glass-menu font-medium text-tx' : 'bg-sunk/65 text-tx2'}`}
                  style={{ visibility: 'hidden' }}
                >
                  {n.label}
                </span>
              )
            })}
          </div>

          {/* Floating Workstation glass HUD */}
          <div className="glass-menu pointer-events-auto absolute left-3 top-3 flex flex-col gap-1.5 rounded-lg px-3 py-2 text-xs text-tx2">
            <div className="flex items-center gap-2">
              <span className="font-medium text-tx">{vaultName}</span>
              <span className="num text-tx3">{nodes.length} notes · {edges.length} links</span>
            </div>
            <div className="flex items-center gap-3">
              <label className="flex cursor-pointer items-center gap-1.5">
                <input type="checkbox" checked={labels} onChange={e => setLabels(e.target.checked)} />
                <span>Labels</span>
              </label>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input type="checkbox" checked={rotate} onChange={e => setRotate(e.target.checked)} />
                <span>Slow rotation</span>
              </label>
            </div>
          </div>

          {/* Hovered note glass hint at bottom-left */}
          <div className="glass-menu pointer-events-none absolute bottom-3 left-3 rounded-lg px-2.5 py-1.5 text-xs text-tx2">
            {hovered ? (
              <div className="flex items-center gap-2">
                <span className="font-medium text-tx">{hovered.node.label}</span>
                {hovered.node.folder ? <span className="text-tx3">{hovered.node.folder}</span> : null}
                <span className="num text-tx3">{hovered.degree} {hovered.degree === 1 ? 'link' : 'links'}</span>
                <span className="text-act">Click to open</span>
              </div>
            ) : (
              <span>Click any note to open · Drag to orbit · Scroll to zoom</span>
            )}
          </div>
        </>
      )}
    </div>
  )
}
