import { create } from 'zustand'
import type { GraphData } from '../../shared/graph-types'

/** The last graph read, shared so the command palette can search notes and skills without loading the graph itself. */
interface GraphStore {
  data: GraphData | null
  set(data: GraphData): void
  ensure(): Promise<void>
}

export const useGraphData = create<GraphStore>((set, get) => ({
  data: null,
  set: data => set({ data }),
  ensure: async () => {
    if (get().data) return
    try {
      set({ data: await window.graph.scan() })
    } catch {
      /* the graph tab reports its own errors */
    }
  }
}))
