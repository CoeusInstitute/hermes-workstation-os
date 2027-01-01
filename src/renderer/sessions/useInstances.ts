import { create } from 'zustand'
import type { HermesInstance, InstancesSnapshot } from '../../shared/types'
import { useModelCatalog } from '../chat/ModelMenus'
import { useElsewhere } from '../chat/remoteFile'
import { useSlashCatalog } from '../chat/slashCatalog'
import { clearSessionTabCache, useChat } from '../chat/useChat'
import { useTabs } from '../viewport/useTabs'
import { useOpenTabs } from './openTabs'
import { useSessions } from './useSessions'
import { resetWatch } from './watch'

const DEFAULT_LOCAL: HermesInstance = {
  id: 'local',
  name: 'This device',
  kind: 'local',
  state: 'online',
  detail: 'Local workstation'
}

interface SavedInstanceView {
  selected: string | null
  openTabs: string[]
}

const savedViews = new Map<string, SavedInstanceView>()

interface InstancesState {
  activeId: string
  instances: HermesInstance[]
  loading: boolean
  refreshing: boolean
  switching: boolean
  error: string | null
  load(force?: boolean): Promise<void>
  select(id: string): Promise<boolean>
  wake(id: string): Promise<{ ok: boolean; state?: HermesInstance['state']; error?: string }>
  quickSend(id: string, message: string): Promise<{ ok: boolean; reply?: string; sessionId?: string; error?: string }>
  applySnapshot(snapshot: InstancesSnapshot): void
}

export const useInstances = create<InstancesState>((set, get) => ({
  activeId: 'local',
  instances: [DEFAULT_LOCAL],
  loading: false,
  refreshing: false,
  switching: false,
  error: null,
  applySnapshot: snapshot => {
    if (!snapshot || !Array.isArray(snapshot.instances)) return
    set({
      activeId: snapshot.activeId || 'local',
      instances: snapshot.instances.length ? snapshot.instances : [DEFAULT_LOCAL],
      loading: false,
      refreshing: false
    })
  },
  load: async (force = false) => {
    const api = window.instances
    if (!api) return
    set(s => ({ loading: s.instances.length <= 1, refreshing: force || s.instances.length > 1, error: null }))
    try {
      const snap = await api.list(force)
      get().applySnapshot(snap)
    } catch (error) {
      set({ loading: false, refreshing: false, error: String((error as Error)?.message ?? error) })
    }
  },
  select: async id => {
    const api = window.instances
    if (!api) return false
    const prevId = get().activeId
    if (prevId === id || get().switching) return true
    set({ switching: true, error: null })
    // Snapshot the departing instance's open tabs & selected session in RAM so switching back restores them seamlessly.
    savedViews.set(prevId, {
      selected: useSessions.getState().selected,
      openTabs: [...useOpenTabs.getState().ids]
    })
    try {
      const res = await api.select(id)
      if (!res?.ok) {
        set({ switching: false, error: res?.error || 'Could not switch Hermes instance.' })
        return false
      }
      const nextId = res.activeId || id
      const restored = savedViews.get(nextId) ?? { selected: null, openTabs: [] }
      resetWatch()
      // Conversations beside belong to the machine being left: kept, their file chips would act on this one's disk.
      for (const tab of useTabs.getState().tabs) if (tab.kind === 'chat') useTabs.getState().close(tab.id)
      clearSessionTabCache()
      useOpenTabs.getState().set(restored.openTabs, nextId === 'local')
      useSessions.setState({
        rows: [],
        jobs: [],
        delegated: [],
        peerAudit: {},
        selected: restored.selected,
        loading: true,
        error: null,
        truncated: false
      })
      void useChat.getState().open(restored.selected)
      // Invalidate per-instance model & slash catalogs so the target instance's own options load fresh.
      useModelCatalog.setState({ options: null, priced: false })
      useSlashCatalog.setState({ catalog: null, sessionCatalogs: {} })
      set({ activeId: nextId, switching: false, error: null })
      // If switching back to local (already ready), kick a fresh list & catalog load right away;
      // for a remote instance, `watchSessions` / `App.tsx` also react to its `gateway.ready` transition.
      if (nextId === 'local') {
        void useSessions.getState().load()
        void useSessions.getState().loadJobs()
        useModelCatalog.getState().ensure()
        void useSlashCatalog.getState().ensure()
      }
      return true
    } catch (error) {
      set({ switching: false, error: String((error as Error)?.message ?? error) })
      return false
    }
  },
  wake: async id => {
    const api = window.instances
    if (!api?.wake) return { ok: false, error: 'Instance wake unavailable' }
    try {
      return await api.wake(id)
    } catch (error) {
      return { ok: false, error: String((error as Error)?.message ?? error) }
    }
  },
  quickSend: async (id, message) => {
    const api = window.instances
    if (!api) return { ok: false, error: 'Instance bridge unavailable' }
    return api.quickSend(id, message)
  }
}))

useInstances.subscribe(({ activeId, instances }) => useElsewhere.setState({ name: activeId === 'local' ? '' : instances.find(i => i.id === activeId)?.name ?? 'another machine' }))

export function watchInstances(): () => void {
  const api = window.instances
  if (!api) return () => {}
  void useInstances.getState().load(false)
  const offChanged = api.onChanged(snap => useInstances.getState().applySnapshot(snap))
  const offStatus = window.gw?.onStatus?.(status => {
    if (status.state === 'ready' && useInstances.getState().activeId === 'local' && useInstances.getState().instances.length <= 1) {
      void useInstances.getState().load(false)
    }
  }) ?? (() => {})
  return () => { offChanged(); offStatus() }
}

/** Test helper: resets instance state and saved per-instance view snapshots. */
export function resetInstancesStore(): void {
  savedViews.clear()
  useInstances.setState({
    activeId: 'local',
    instances: [DEFAULT_LOCAL],
    loading: false,
    refreshing: false,
    switching: false,
    error: null
  })
}
