import type { GraphData, GraphHealth } from '../../shared/graph-types'

declare global {
  interface Window { graph: { scan(): Promise<GraphData>; health(): Promise<GraphHealth> } }
}

export {}
