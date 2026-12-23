import { create } from 'zustand'
import { raiseFloat } from '../ui/host'
import type {
  RapidAskDeltaEvent, RapidAskSettings, RapidAskState, RapidAskTab
} from '../../shared/types'

export interface RapidAskStream {
  messageId: string
  model: string
  content: string
  reasoning: string
  ttftMs?: number
  elapsedMs?: number
  provider?: string
  policyPinned?: string[]
  startedAt: number
}

const DEFAULT_SETTINGS: RapidAskSettings = {
  model: 'google/gemini-4-hydrogen',
  effort: 'low',
  enforcePolicy: true,
  systemPrompt: 'Answer directly, accurately, and concisely. Use clean Markdown when helpful.'
}

interface RapidAskStore {
  open: boolean
  loaded: boolean
  loading: boolean
  storagePath: string
  settings: RapidAskSettings
  activeTabId: string
  tabs: RapidAskTab[]
  streamingByTab: Record<string, RapidAskStream>
  errorByTab: Record<string, string | null>
  openWindow(): void
  closeWindow(): void
  toggleWindow(): void
  load(): Promise<void>
  saveSettings(patch: Partial<RapidAskSettings>): Promise<void>
  createTab(opts?: { title?: string; model?: string; effort?: string }): Promise<void>
  selectTab(tabId: string): Promise<void>
  renameTab(tabId: string, title: string): Promise<void>
  updateTabModel(tabId: string, model: string, effort?: string): Promise<void>
  clearTab(tabId: string): Promise<void>
  deleteTab(tabId: string): Promise<void>
  send(tabId: string, prompt: string): Promise<void>
  regenerate(tabId: string): Promise<void>
  cancel(tabId: string): Promise<void>
  applyState(next: RapidAskState): void
  applyDelta(ev: RapidAskDeltaEvent): void
}

let subscribed = false
function ensureListeners() {
  if (subscribed || typeof window === 'undefined' || !window.rapidAsk) return
  subscribed = true
  window.rapidAsk.onState(state => useRapidAsk.getState().applyState(state))
  window.rapidAsk.onDelta(ev => useRapidAsk.getState().applyDelta(ev))
}

export const useRapidAsk = create<RapidAskStore>((set, get) => ({
  open: false,
  loaded: false,
  loading: false,
  storagePath: '',
  settings: DEFAULT_SETTINGS,
  activeTabId: '',
  tabs: [],
  streamingByTab: {},
  errorByTab: {},
  applyState: next => set(state => {
    if (!next || !Array.isArray(next.tabs)) return state
    const validIds = new Set(next.tabs.map(t => t.id))
    const streamingByTab: Record<string, RapidAskStream> = {}
    for (const [k, v] of Object.entries(state.streamingByTab)) {
      if (validIds.has(k)) streamingByTab[k] = v
    }
    return {
      loaded: true,
      loading: false,
      storagePath: next.storagePath || state.storagePath,
      settings: next.settings,
      activeTabId: next.activeTabId,
      tabs: next.tabs,
      streamingByTab
    }
  }),
  applyDelta: ev => set(state => {
    const cur = state.streamingByTab[ev.tabId]
    if (ev.type === 'start') {
      return {
        errorByTab: { ...state.errorByTab, [ev.tabId]: null },
        streamingByTab: {
          ...state.streamingByTab,
          [ev.tabId]: {
            messageId: ev.messageId,
            model: ev.model,
            content: '',
            reasoning: '',
            policyPinned: ev.policyPinned,
            startedAt: Date.now()
          }
        }
      }
    }
    if (ev.type === 'reasoning') {
      const base: RapidAskStream = cur ?? { messageId: ev.messageId, model: ev.model, content: '', reasoning: '', startedAt: Date.now() }
      return {
        streamingByTab: {
          ...state.streamingByTab,
          [ev.tabId]: {
            ...base,
            reasoning: base.reasoning + (ev.text ?? ''),
            elapsedMs: ev.elapsedMs ?? base.elapsedMs,
            provider: ev.provider ?? base.provider
          }
        }
      }
    }
    if (ev.type === 'delta') {
      const base: RapidAskStream = cur ?? { messageId: ev.messageId, model: ev.model, content: '', reasoning: '', startedAt: Date.now() }
      return {
        streamingByTab: {
          ...state.streamingByTab,
          [ev.tabId]: {
            ...base,
            content: base.content + (ev.text ?? ''),
            ttftMs: ev.ttftMs ?? base.ttftMs,
            elapsedMs: ev.elapsedMs ?? base.elapsedMs,
            provider: ev.provider ?? base.provider
          }
        }
      }
    }
    // done or error: remove active stream; main already persisted & emitted state on done/stop.
    const { [ev.tabId]: _done, ...restStreams } = state.streamingByTab
    return {
      streamingByTab: restStreams,
      errorByTab: ev.type === 'error' && ev.error !== 'Stopped'
        ? { ...state.errorByTab, [ev.tabId]: ev.error ?? 'Request failed' }
        : { ...state.errorByTab, [ev.tabId]: null }
    }
  }),
  openWindow: () => {
    ensureListeners()
    set({ open: true })
    if (!get().loaded && !get().loading) void get().load()
  },
  closeWindow: () => set({ open: false }),
  toggleWindow: () => {
    if (get().open) { if (!raiseFloat('rapid')) get().closeWindow() } // behind something on another screen it comes up instead
    else get().openWindow()
  },
  load: async () => {
    ensureListeners()
    const api = window.rapidAsk
    if (!api) return
    set({ loading: true })
    try {
      const state = await api.load()
      get().applyState(state)
    } catch (error) {
      set(s => ({ loading: false, errorByTab: { ...s.errorByTab, [s.activeTabId || '_']: String((error as Error)?.message ?? error) } }))
    }
  },
  saveSettings: async patch => {
    ensureListeners()
    const api = window.rapidAsk
    if (!api) return
    const next = await api.saveSettings(patch)
    get().applyState(next)
  },
  createTab: async opts => {
    ensureListeners()
    const api = window.rapidAsk
    if (!api) return
    const next = await api.createTab(opts)
    get().applyState(next)
  },
  selectTab: async tabId => {
    ensureListeners()
    const api = window.rapidAsk
    if (!api) return
    set({ activeTabId: tabId })
    const next = await api.selectTab(tabId)
    get().applyState(next)
  },
  renameTab: async (tabId, title) => {
    ensureListeners()
    const api = window.rapidAsk
    if (!api) return
    const next = await api.renameTab(tabId, title)
    get().applyState(next)
  },
  updateTabModel: async (tabId, model, effort) => {
    ensureListeners()
    const api = window.rapidAsk
    if (!api) return
    const next = await api.updateTabModel(tabId, model, effort)
    get().applyState(next)
  },
  clearTab: async tabId => {
    ensureListeners()
    const api = window.rapidAsk
    if (!api) return
    set(s => ({ errorByTab: { ...s.errorByTab, [tabId]: null } }))
    const next = await api.clearTab(tabId)
    get().applyState(next)
  },
  deleteTab: async tabId => {
    ensureListeners()
    const api = window.rapidAsk
    if (!api) return
    const next = await api.deleteTab(tabId)
    get().applyState(next)
  },
  send: async (tabId, prompt) => {
    ensureListeners()
    const api = window.rapidAsk
    if (!api) return
    const tab = get().tabs.find(t => t.id === tabId)
    set(s => ({ errorByTab: { ...s.errorByTab, [tabId]: null } }))
    try {
      await api.send({ tabId, prompt, model: tab?.model, effort: tab?.effort })
    } catch (error) {
      set(s => ({ errorByTab: { ...s.errorByTab, [tabId]: String((error as Error)?.message ?? error) } }))
    }
  },
  regenerate: async tabId => {
    ensureListeners()
    const api = window.rapidAsk
    if (!api) return
    const tab = get().tabs.find(t => t.id === tabId)
    set(s => ({ errorByTab: { ...s.errorByTab, [tabId]: null } }))
    try {
      await api.send({ tabId, regenerate: true, model: tab?.model, effort: tab?.effort })
    } catch (error) {
      set(s => ({ errorByTab: { ...s.errorByTab, [tabId]: String((error as Error)?.message ?? error) } }))
    }
  },
  cancel: async tabId => {
    const api = window.rapidAsk
    if (!api) return
    await api.cancel(tabId)
  }
}))

export function resetRapidAskStore(): void {
  subscribed = false
  useRapidAsk.setState({
    open: false,
    loaded: false,
    loading: false,
    storagePath: '',
    settings: DEFAULT_SETTINGS,
    activeTabId: '',
    tabs: [],
    streamingByTab: {},
    errorByTab: {}
  })
}
