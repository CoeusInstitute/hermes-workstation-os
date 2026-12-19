import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { GEdge, GraphData, GraphHealth } from '../../shared/graph-types'
import { opsPulse } from '../opsPulse'
import { fetchHonchoNodes } from './honcho'
import { scanSources } from './scan'
import { auditReport, discoverVaultSources, memoryDir, skillsDir } from './sources'

// Fallback caps when the audit report carries none: the limits the Hermes memory tool enforces.
const CAPS = { 'MEMORY.md': 25000, 'USER.md': 18000 } as const

const HONCHO_WAIT_MS = 2500

const readJson = async (path: string): Promise<any> => { try { return JSON.parse(await readFile(path, 'utf8')) } catch { return null } }

async function scan(): Promise<GraphData> {
  const data = await scanSources(discoverVaultSources(), { memoryDir: memoryDir(), skillsDir: skillsDir() })
  // A slow Honcho is waited for only this long; its answer is cached when it lands and the next scan picks it up.
  const empty = { nodes: [], edges: [] }
  const honcho = await Promise.race([fetchHonchoNodes().catch(() => empty), new Promise<typeof empty>(done => setTimeout(done, HONCHO_WAIT_MS, empty).unref())])
  if (!honcho.nodes.length) return data
  const core = data.nodes.find(n => n.id === 'core')!
  const pointers: GEdge[] = honcho.nodes.map(n => ({ a: core.id < n.id ? core.id : n.id, b: core.id < n.id ? n.id : core.id, kind: 'pointer' }))
  // Copies: honcho.ts hands back its cached objects, and counting on them would add one link per scan.
  const hNodes = honcho.nodes.map(n => ({ ...n, degree: n.degree + 1 }))
  core.degree += hNodes.length
  const perSource = { ...data.stats.perSource }
  for (const n of hNodes) {
    const s = (perSource[n.source] ??= { nodes: 0, edges: 0, changedToday: 0 })
    s.nodes += 1
    s.edges += 1
  }
  return { nodes: [...data.nodes, ...hNodes], edges: [...data.edges, ...honcho.edges, ...pointers], stats: { ...data.stats, perSource } }
}

async function health(): Promise<GraphHealth> {
  return opsPulse.read('graph:health', 15_000, async () => {
    const report = await readJson(auditReport())
    const mem = memoryDir()
    const memory = await Promise.all((['MEMORY.md', 'USER.md'] as const).map(async file => {
      const text = await readFile(join(mem, file), 'utf8').catch(() => '')
      const cap = report?.measurements?.[file]?.cap
      return { file, chars: text.length, cap: typeof cap === 'number' && cap > 0 ? cap : CAPS[file] }
    }))
    const findings: Array<Record<string, unknown>> = Array.isArray(report?.findings) ? report.findings : []
    const first = findings[0]
    const issueSet = new Set<string>()
    const addIfPath = (raw: unknown) => {
      if (typeof raw !== 'string') return
      const s = raw.trim()
      if (!s || s.length > 300) return
      if (s.includes('/') || s.includes('\\') || /\.md$/i.test(s)) issueSet.add(s)
    }
    for (const f of findings) {
      for (const k of ['path', 'file', 'note']) addIfPath(f?.[k])
      if (Array.isArray(f?.paths)) {
        for (const p of f.paths) addIfPath(p)
      }
    }
    const issuePaths = [...issueSet].slice(0, 200)
    const audit = report && typeof report.when === 'string'
      ? {
          when: report.when,
          findings: findings.length,
          ...(first ? { first: `${first.code ?? ''} ${first.detail ?? ''}`.trim() } : {}),
          ...(issuePaths.length ? { issuePaths } : {})
        }
      : null
    return { memory, audit }
  })
}

export function registerGraphIpc(
  ipcMain: Electron.IpcMain,
  fromWindow?: (event: Electron.IpcMainInvokeEvent) => void
): void {
  ipcMain.handle('graph:scan', event => { fromWindow?.(event); return scan() })
  ipcMain.handle('graph:health', event => { fromWindow?.(event); return health() })
}
