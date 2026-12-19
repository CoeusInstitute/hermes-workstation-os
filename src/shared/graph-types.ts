export interface GNode {
  id: string
  kind: 'note' | 'skill' | 'memory' | 'honcho' | 'core'
  source: string
  group: string
  title: string
  path?: string
  degree: number
  mtimeMs?: number
  quiet?: boolean
}

export interface GEdge { a: string; b: string; kind: 'link' | 'cross' | 'pointer' }

export interface GraphData {
  nodes: GNode[]
  edges: GEdge[]
  stats: {
    unresolved: number
    orphans: number
    missingRoots: string[]
    perSource: Record<string, { nodes: number; edges: number; changedToday: number }>
  }
}

export interface GraphHealth {
  memory: Array<{ file: 'MEMORY.md' | 'USER.md'; chars: number; cap: number }>
  audit: { when: string; findings: number; first?: string; issuePaths?: string[] } | null
}
