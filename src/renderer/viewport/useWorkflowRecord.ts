import { create } from 'zustand'
import { pickRecordableTab } from '../../shared/workflowRecord'
import type { WorkflowRecordStopResult } from '../../shared/types'
import { openFile, useTabs } from './useTabs'
import { webviewFor } from './webviews'

export type RecordPhase = 'idle' | 'starting' | 'recording' | 'stopping'

const ipcMessage = (error: unknown) =>
  String((error as Error)?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

const toast = (detail: string | { text: string; actionLabel?: string; onAction?: () => void }) =>
  window.dispatchEvent(new CustomEvent('hw:toast', { detail }))

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

async function waitForGuestId(tabId: string): Promise<number> {
  for (let waited = 0; waited < 5_000; waited += 80) {
    const view = webviewFor(tabId)
    if (view) {
      try {
        view.getURL()
        const id = view.getWebContentsId()
        if (typeof id === 'number' && id > 0) return id
      } catch { /* webview has not reached dom-ready yet */ }
    }
    await sleep(80)
  }
  throw new Error('The browser tab is not ready yet. Wait for it to finish loading and try again.')
}

function handOffResult(result: WorkflowRecordStopResult, unexpected = false): void {
  if (result.saved && result.prompt && result.path) {
    const savedPath = result.path
    window.dispatchEvent(new CustomEvent('hw:compose', { detail: result.prompt }))
    const count = `${result.steps} ${result.steps === 1 ? 'step' : 'steps'}`
    toast({
      text: unexpected
        ? `Browser tab closed: saved ${count}. Press Enter to learn it.`
        : `Recorded ${count}. Review or press Enter to learn it.`,
      actionLabel: 'Open JSON',
      onAction: () => openFile(savedPath)
    })
    return
  }
  toast(unexpected
    ? 'Workflow recording stopped: the browser tab closed with no steps captured.'
    : 'No browser actions were captured, so nothing was saved.')
}

interface WorkflowRecordState {
  phase: RecordPhase
  tabId: string | null
  url: string
  startedAt: number | null
  steps: number
  toggle(onError?: (text: string) => void): Promise<void>
  setSteps(steps: number): void
  handleEnded(result: WorkflowRecordStopResult): void
}

const IDLE = { phase: 'idle' as RecordPhase, tabId: null, url: '', startedAt: null, steps: 0 }

export const useWorkflowRecord = create<WorkflowRecordState>((set, get) => ({
  ...IDLE,
  setSteps: steps => set(s => (s.phase === 'recording' ? { steps } : s)),
  handleEnded: result => {
    const { phase } = get()
    if (phase === 'idle' || phase === 'stopping') return
    set(IDLE)
    handOffResult(result, true)
  },
  toggle: async onError => {
    const { phase } = get()
    if (phase === 'starting' || phase === 'stopping') return

    if (phase === 'recording') {
      set({ phase: 'stopping' })
      try {
        const result = await window.workflowRecord.stop()
        set(IDLE)
        handOffResult(result, false)
      } catch (error) {
        set(IDLE)
        onError?.(`Workflow recording did not stop cleanly: ${ipcMessage(error)}`)
      }
      return
    }

    const tabsState = useTabs.getState()
    const target = pickRecordableTab(tabsState.tabs, tabsState.active)
    if (!target) return

    set({ phase: 'starting', tabId: target.id })
    try {
      if (tabsState.active !== target.id) tabsState.activate(target.id)
      const contentsId = await waitForGuestId(target.id)
      const started = await window.workflowRecord.start(contentsId)
      set({ phase: 'recording', tabId: target.id, url: started.url, startedAt: started.startedAt, steps: 0 })
      toast('Recording workflow in the canvas browser. Click Stop when done.')
    } catch (error) {
      set(IDLE)
      onError?.(`Workflow recording did not start: ${ipcMessage(error)}`)
    }
  }
}))

export function watchWorkflowRecord(): () => void {
  const offStep = window.workflowRecord.onStep(ev => {
    if (typeof ev?.steps === 'number') useWorkflowRecord.getState().setSteps(ev.steps)
  })
  const offEnded = window.workflowRecord.onEnded(result => {
    useWorkflowRecord.getState().handleEnded(result)
  })
  return () => { offStep(); offEnded() }
}
