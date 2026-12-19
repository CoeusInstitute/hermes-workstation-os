import { create } from 'zustand'
import type { GNode } from '../../shared/graph-types'

const KEY = 'hermes-workstation:v1:graph'

export interface Prefs {
  hidden: string[]
  hidePrivate: boolean
  showQuiet: boolean
  rotate: boolean
  follow: boolean
  labels: boolean
  healthOverlay: boolean
  isolateNeighbors: boolean
}
const DEFAULTS: Prefs = {
  hidden: [],
  hidePrivate: false,
  showQuiet: false,
  rotate: true,
  follow: false,
  labels: true,
  healthOverlay: false,
  isolateNeighbors: false
}

function load(): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    const flag = (k: Exclude<keyof Prefs, 'hidden'>) => (typeof raw[k] === 'boolean' ? raw[k] : DEFAULTS[k])
    return {
      hidden: Array.isArray(raw.hidden) ? raw.hidden.filter((s: unknown) => typeof s === 'string') : [],
      hidePrivate: flag('hidePrivate'),
      showQuiet: flag('showQuiet'),
      rotate: flag('rotate'),
      follow: flag('follow'),
      labels: flag('labels'),
      healthOverlay: flag('healthOverlay'),
      isolateNeighbors: flag('isolateNeighbors')
    }
  } catch { return DEFAULTS }
}

interface ViewState extends Prefs {
  selectedId: string | null
  hoverId: string | null
  /** Camera fly-to request; `seq` makes a repeated request for the same node count. */
  fly: { id: string; seq: number; zoom: boolean } | null
  /** Monotonic camera-reset counter triggered by Reset button or R key. */
  resetSeq: number
  setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): void
  toggleSource(key: string): void
  select(id: string | null): void
  hover(id: string | null): void
  /** Turns the camera to face a node. `zoom` also moves it closer: for a node the user picked, never for one the agent touched. */
  flyTo(id: string, zoom?: boolean): void
  resetView(): void
}

export const useGraphView = create<ViewState>((set, get) => ({
  ...load(), selectedId: null, hoverId: null, fly: null, resetSeq: 0,
  setPref: (key, value) => set({ [key]: value } as Partial<ViewState>),
  toggleSource: key => set({ hidden: get().hidden.includes(key) ? get().hidden.filter(k => k !== key) : [...get().hidden, key] }),
  select: id => set({ selectedId: id }),
  hover: id => { if (get().hoverId !== id) set({ hoverId: id }) },
  flyTo: (id, zoom = true) => set({ fly: { id, zoom, seq: (get().fly?.seq ?? 0) + 1 } }),
  resetView: () => set(s => ({ selectedId: null, fly: null, resetSeq: s.resetSeq + 1 }))
}))

let saved = JSON.stringify(load())
useGraphView.subscribe(s => {
  const next = JSON.stringify({
    hidden: s.hidden, hidePrivate: s.hidePrivate, showQuiet: s.showQuiet,
    rotate: s.rotate, follow: s.follow, labels: s.labels,
    healthOverlay: s.healthOverlay, isolateNeighbors: s.isolateNeighbors
  })
  if (next === saved) return
  saved = next
  try { localStorage.setItem(KEY, next) } catch { /* a full or blocked store only loses the preference */ }
})

/** The legend and filter key of a node: its vault for notes, else its kind. */
export const sourceKey = (n: GNode) => (n.kind === 'note' ? n.source : n.kind === 'skill' ? 'skills' : n.kind)
/** Heuristic for vaults marked private/sensitive when screen-sharing title redaction is enabled. */
export const isPrivateSource = (key: string) => /(?:^|[-_])(private|finance|personal|sensitive)(?:$|[-_])/i.test(key)
/** The camera orbits by itself only when the user wants it, the OS does not ask for reduced motion, the globe is on screen and nothing is picked. */
export const spins = (v: { rotate: boolean; reduced: boolean; awake: boolean; selectedId: string | null }) => v.rotate && !v.reduced && v.awake && !v.selectedId
/** With frameloop="demand" a restored WebGL context shows nothing until a frame is asked for. */
export const redrawOnRestore = (canvas: EventTarget, invalidate: () => void) => canvas.addEventListener('webglcontextrestored', () => invalidate())
export const isShown = (n: GNode, v: Pick<Prefs, 'hidden' | 'showQuiet'>) => (v.showQuiet || !n.quiet) && !v.hidden.includes(sourceKey(n))
export const shownTitle = (n: GNode, hidePrivate: boolean) => (hidePrivate && isPrivateSource(sourceKey(n)) ? 'Private note' : n.title)
