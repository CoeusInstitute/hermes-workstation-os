import { create } from 'zustand'
import { parseGatewayError } from '../chat/useChat'

/** One Hermes project (a projects.db row) and the sessions the gateway assigned to it. */
export interface HermesProject {
  id: string
  label: string
  hint?: string
  sessionIds: string[]
}

interface ProjectsState {
  projects: HermesProject[]
  activeId: string | null
  loaded: boolean
  available: boolean
  load(): Promise<void>; loadOnce(): Promise<void>
  create(name: string, folder: string): Promise<void>
  rename(id: string, name: string): Promise<void>
  archive(id: string): Promise<void>
  remove(id: string): Promise<void>
}

/** A gateway without projects answers JSON-RPC -32601 (or a plain "method not found"). */
const missingMethod = (error: unknown): boolean => {
  const text = String((error as Error)?.message ?? error)
  return (error as { code?: number })?.code === -32601 || text.includes('-32601') || /method not found|unknown method/i.test(text)
}

export function resetProjects(): void {
  running = null; queued = null
  useProjects.setState({ projects: [], activeId: null, loaded: false, available: true })
}

function nodeIds(node: Record<string, any>): string[] {
  const ids = new Set<string>()
  for (const id of Array.isArray(node.sessionIds) ? node.sessionIds : []) if (typeof id === 'string' && id) ids.add(id)
  for (const s of Array.isArray(node.previewSessions) ? node.previewSessions : []) if (typeof s?.id === 'string' && s.id) ids.add(s.id)
  for (const repo of Array.isArray(node.repos) ? node.repos : []) {
    for (const lane of Array.isArray(repo?.groups) ? repo.groups : []) {
      for (const s of Array.isArray(lane?.sessions) ? lane.sessions : []) if (typeof s?.id === 'string' && s.id) ids.add(s.id)
    }
  }
  return [...ids]
}

/** Active explicit projects from `projects.tree`; archived, auto and Home nodes are not user projects to group by. */
export function parseProjectTree(out: unknown): { projects: HermesProject[]; activeId: string | null } {
  const raw = (out && typeof out === 'object' ? out : {}) as Record<string, any>
  const list = Array.isArray(raw.projects) ? raw.projects : []
  const projects = list
    .filter((p: any) => p && typeof p.id === 'string' && p.id && !p.isAuto && !p.isNoProject && p.archived !== true)
    .map((p: any): HermesProject => ({
      id: p.id,
      label: (typeof p.label === 'string' && p.label.trim()) || (typeof p.name === 'string' && p.name.trim()) || p.id,
      ...(typeof p.path === 'string' && p.path ? { hint: p.path } : {}),
      sessionIds: nodeIds(p)
    }))
  return { projects, activeId: typeof raw.active_id === 'string' ? raw.active_id : null }
}

let running: Promise<void> | null = null
let queued: Promise<void> | null = null

/** Hermes projects, read only while the list is grouped by project: one call on enable, on projects.changed and on reconnect, coalesced. */
export const useProjects = create<ProjectsState>((set, get) => ({
  projects: [],
  activeId: null,
  loaded: false,
  available: true,
  load: () => {
    if (!get().available) return Promise.resolve()
    if (!running) { running = get().loadOnce().finally(() => { running = null }); return running }
    return queued ??= running.then(() => { queued = null; return get().load() })
  },
  loadOnce: async () => {
    try {
      const out = await window.gw.request<unknown>('projects.tree', {})
      set({ ...parseProjectTree(out), loaded: true, available: true })
    } catch (error) {
      const parsed = parseGatewayError(error)
      if (missingMethod(error) || missingMethod(parsed)) set({ available: false, loaded: true, projects: [], activeId: null })
      else set({ loaded: true })
    }
  },
  create: async (name, folder) => {
    try { await window.gw.request('projects.create', { name, folders: [folder] }) }
    catch (error) { const parsed = parseGatewayError(error); if (missingMethod(error) || missingMethod(parsed)) set({ available: false }); throw parsed }
    await get().load()
  },
  rename: async (id, name) => {
    try { await window.gw.request('projects.update', { id, name }) }
    catch (error) { const parsed = parseGatewayError(error); if (missingMethod(error) || missingMethod(parsed)) set({ available: false }); throw parsed }
    await get().load()
  },
  archive: async id => {
    try { await window.gw.request('projects.archive', { id }) }
    catch (error) { const parsed = parseGatewayError(error); if (missingMethod(error) || missingMethod(parsed)) set({ available: false }); throw parsed }
    await get().load()
  },
  remove: async id => {
    try { await window.gw.request('projects.delete', { id }) }
    catch (error) { const parsed = parseGatewayError(error); if (missingMethod(error) || missingMethod(parsed)) set({ available: false }); throw parsed }
    await get().load()
  }
}))

/** Reads the tree while the grouping is on and refreshes it on projects.changed and reconnect. */
export function watchProjects(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const schedule = () => { clearTimeout(timer); timer = setTimeout(() => void useProjects.getState().load(), 250) }
  void useProjects.getState().load()
  const stop = window.gw.onEvent(event => { if (event.type === 'projects.changed' || event.type === 'gateway.ready') schedule() })
  const stopStatus = window.gw.onStatus(status => { if (status.state === 'ready') schedule() })
  return () => { clearTimeout(timer); stop(); stopStatus() }
}
