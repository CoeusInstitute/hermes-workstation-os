import type { BrowserWindow, IpcMain, IpcMainInvokeEvent, WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  BINDING_NAME,
  buildRecording,
  formatUtcStamp,
  isIgnorableNavUrl,
  learnPromptFor,
  MAX_RAW_EVENTS,
  recorderScript,
  slugForUrl,
  type WorkflowRecording
} from '../shared/workflowRecord'
import { sharesDebugger } from './uploads'

const MAX_PAYLOAD_CHARS = 16_384

/**
 * Main-process workflow recorder backed directly by Electron's in-process Chromium DevTools
 * Protocol (`webContents.debugger`) on a specific canvas `<webview>` tab.
 *
 * Zero external debug ports are opened (section 4.7), zero files are written inside Hermes's
 * install directory (AGENTS.md Hard Rule 1), and passwords are masked in-page before crossing
 * CDP and masked again here before writing owner-only JSON under Workstation's userData.
 */

export interface RecordStopResult {
  saved: boolean
  path?: string
  steps: number
  url: string
  prompt?: string
  reason?: string
}

export interface RecordStatus {
  recording: boolean
  steps: number
  startedAt: number | null
  url: string
}

export interface RecordDebugger {
  attach(protocolVersion?: string): void
  detach(): void
  isAttached(): boolean
  sendCommand(method: string, params?: Record<string, unknown>): Promise<any>
  on(event: 'message', listener: (ev: unknown, method: string, params: Record<string, any>, sessionId?: string) => void): this
  once(event: 'detach', listener: (ev: unknown, reason: string) => void): this
  removeListener(event: string, listener: (...args: any[]) => void): this
}

export interface RecordableGuest {
  debugger: RecordDebugger
  getURL(): string
  isDestroyed(): boolean
  once(event: 'destroyed', listener: () => void): this
  removeListener(event: string, listener: (...args: any[]) => void): this
}

export function saveRecordingFile(recording: WorkflowRecording, dir: string, now = new Date()): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const slug = slugForUrl(recording.url)
  const stamp = formatUtcStamp(now)
  let target = join(dir, `${slug}-${stamp}.json`)
  let n = 2
  while (existsSync(target)) {
    target = join(dir, `${slug}-${stamp}-${n}.json`)
    n += 1
  }
  const tmp = `${target}.${randomUUID()}.tmp`
  try {
    writeFileSync(tmp, `${JSON.stringify(recording, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, target)
  } catch (error) {
    try { unlinkSync(tmp) } catch { /* ignore cleanup failure */ }
    throw error
  }
  return target
}

interface ActiveRecording {
  guest: RecordableGuest
  startedAtIso: string
  startedAtMs: number
  startUrl: string
  lastNavUrl: string
  mainFrameId: string | null
  scriptId: string | null
  events: Record<string, unknown>[]
  onMessage: (_ev: unknown, method: string, params: Record<string, any>, sessionId?: string) => void
  onDetach: (_ev: unknown, reason: string) => void
  onDestroyed: () => void
}

export interface WorkflowRecordController {
  stopIfActive(): Promise<void>
}

export function registerWorkflowRecordIpc(
  ipcMain: IpcMain,
  getWindow: () => BrowserWindow | null,
  getGuestPage: (contentsId: unknown) => RecordableGuest | WebContents,
  recordingsDir: () => string
): WorkflowRecordController {
  let active: ActiveRecording | null = null
  let stopping = false

  const fromWindow = (event: IpcMainInvokeEvent) => {
    const win = getWindow()
    if (!win || win.isDestroyed() || event.sender !== win.webContents) {
      throw new Error('workflow recording is for the workstation window only')
    }
  }

  const sendToWindow = (channel: string, payload: unknown) => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }

  /** Gives the debugger back: closed when the recorder opened it, else only what the recorder switched on is switched off. */
  async function release(guest: RecordableGuest): Promise<void> {
    try {
      if (guest.isDestroyed() || !guest.debugger.isAttached()) return
      if (sharesDebugger(guest)) await guest.debugger.sendCommand('Runtime.disable') // left on, a page could tell it is being driven
      else guest.debugger.detach()
    } catch { /* already gone */ }
  }

  function detachListeners(rec: ActiveRecording): void {
    try { rec.guest.debugger.removeListener('message', rec.onMessage) } catch { /* guest gone */ }
    try { rec.guest.debugger.removeListener('detach', rec.onDetach) } catch { /* guest gone */ }
    try { rec.guest.removeListener('destroyed', rec.onDestroyed) } catch { /* guest gone */ }
  }

  function finalize(rec: ActiveRecording, reason?: string): RecordStopResult {
    const built = buildRecording(rec.startUrl, rec.startedAtIso, rec.events)
    if (built.steps.length === 0) {
      return { saved: false, steps: 0, url: built.url, ...(reason ? { reason } : {}) }
    }
    const filePath = saveRecordingFile(built, recordingsDir())
    return {
      saved: true,
      path: filePath,
      steps: built.steps.length,
      url: built.url,
      prompt: learnPromptFor(filePath),
      ...(reason ? { reason } : {})
    }
  }

  async function stopRecording(expectedReason?: string): Promise<RecordStopResult> {
    const rec = active
    if (!rec || stopping) return { saved: false, steps: 0, url: '' }
    stopping = true
    try {
      const alive = !rec.guest.isDestroyed() && rec.guest.debugger.isAttached()
      if (alive) {
        // Keep `active === rec` until flush finishes so the flushed Runtime.bindingCalled payload is buffered.
        await rec.guest.debugger.sendCommand('Runtime.evaluate', { expression: 'window.__hermesRecorderFlush?.()' }).catch(() => {})
        await new Promise(resolve => setTimeout(resolve, 40))
      }
      active = null
      detachListeners(rec)
      if (!rec.guest.isDestroyed() && rec.guest.debugger.isAttached()) {
        if (rec.scriptId) {
          await rec.guest.debugger.sendCommand('Page.removeScriptToEvaluateOnNewDocument', { identifier: rec.scriptId }).catch(() => {})
        }
        await rec.guest.debugger.sendCommand('Runtime.evaluate', { expression: 'window.__hermesRecorderStop?.()' }).catch(() => {})
        await rec.guest.debugger.sendCommand('Runtime.removeBinding', { name: BINDING_NAME }).catch(() => {})
        await release(rec.guest)
      }
      return finalize(rec, expectedReason)
    } finally {
      stopping = false
    }
  }

  function handleUnexpectedEnd(rec: ActiveRecording, reason: string): void {
    if (active !== rec || stopping) return
    active = null
    detachListeners(rec)
    void release(rec.guest)
    let result: RecordStopResult
    try {
      result = finalize(rec, reason)
    } catch {
      result = { saved: false, steps: 0, url: rec.startUrl, reason }
    }
    sendToWindow('record:ended', result)
  }

  ipcMain.handle('record:status', (event): RecordStatus => {
    fromWindow(event)
    if (!active) return { recording: false, steps: 0, startedAt: null, url: '' }
    return { recording: true, steps: active.events.length, startedAt: active.startedAtMs, url: active.startUrl }
  })

  ipcMain.handle('record:start', async (event, contentsId: unknown) => {
    fromWindow(event)
    if (active || stopping) throw new Error('a workflow recording is already active')
    const guest = getGuestPage(contentsId) as RecordableGuest
    if (guest.isDestroyed()) throw new Error('the browser tab is no longer open')
    // Uploads keep a debugger on every signed-in page (`uploads.ts`): that one connection is shared, never refused or closed.
    if (guest.debugger.isAttached() && !sharesDebugger(guest)) {
      throw new Error('another debugger is already attached to this browser tab')
    }

    const startUrl = guest.getURL() || ''
    const startedAtMs = Date.now()
    const startedAtIso = new Date(startedAtMs).toISOString()
    const events: Record<string, unknown>[] = []
    const pushEvent = (rec: ActiveRecording, ev: Record<string, unknown>) => {
      rec.events.push(ev)
      if (rec.events.length > MAX_RAW_EVENTS) rec.events.shift()
      sendToWindow('record:step', { steps: rec.events.length })
    }

    const rec: ActiveRecording = {
      guest,
      startedAtIso,
      startedAtMs,
      startUrl,
      lastNavUrl: startUrl,
      mainFrameId: null,
      scriptId: null,
      events,
      onMessage: (_ev, method, params, sessionId) => {
        if (active !== rec || sessionId) return // a frame from another site: not the page being recorded
        if (method === 'Runtime.bindingCalled' && params?.name === BINDING_NAME) {
          // A page-sized or page-planted payload is dropped: the recorder only sends small click/input/enter events (A6).
          const raw = String(params.payload ?? '{}')
          if (raw.length > MAX_PAYLOAD_CHARS) return
          try {
            const payload = JSON.parse(raw)
            if (payload && typeof payload === 'object' && !Array.isArray(payload) && payload.type !== 'manual') {
              pushEvent(rec, payload as Record<string, unknown>)
            }
          } catch { /* ignore malformed page payload */ }
          return
        }
        if (method === 'Page.frameNavigated') {
          const frame = params?.frame as { id?: string; parentId?: string; url?: string } | undefined
          if (!frame || frame.parentId) return
          if (!rec.mainFrameId && typeof frame.id === 'string') rec.mainFrameId = frame.id
          const url = String(frame.url ?? '').trim()
          if (!isIgnorableNavUrl(url) && url !== rec.lastNavUrl) {
            rec.lastNavUrl = url
            pushEvent(rec, { t: Date.now(), type: 'navigate', url })
          }
          return
        }
        if (method === 'Page.navigatedWithinDocument') {
          if (rec.mainFrameId && params?.frameId !== rec.mainFrameId) return
          const url = String(params?.url ?? '').trim()
          if (!isIgnorableNavUrl(url) && url !== rec.lastNavUrl) {
            rec.lastNavUrl = url
            pushEvent(rec, { t: Date.now(), type: 'navigate', url })
          }
        }
      },
      onDetach: (_ev, reason) => handleUnexpectedEnd(rec, reason || 'detached'),
      onDestroyed: () => handleUnexpectedEnd(rec, 'tab_closed')
    }

    if (!guest.debugger.isAttached()) guest.debugger.attach('1.3')
    active = rec
    guest.debugger.on('message', rec.onMessage)
    guest.debugger.once('detach', rec.onDetach)
    guest.once('destroyed', rec.onDestroyed)

    try {
      await guest.debugger.sendCommand('Runtime.enable')
      await guest.debugger.sendCommand('Page.enable')
      const tree = await guest.debugger.sendCommand('Page.getFrameTree').catch(() => null)
      if (typeof tree?.frameTree?.frame?.id === 'string') rec.mainFrameId = tree.frameTree.frame.id
      await guest.debugger.sendCommand('Runtime.addBinding', { name: BINDING_NAME })
      const script = recorderScript()
      const added = await guest.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: script })
      rec.scriptId = typeof added?.identifier === 'string' ? added.identifier : null
      await guest.debugger.sendCommand('Runtime.evaluate', { expression: script })
      return { ok: true, url: startUrl, startedAt: startedAtMs }
    } catch (error) {
      if (active === rec) active = null
      detachListeners(rec)
      await release(guest)
      throw error
    }
  })

  ipcMain.handle('record:stop', async event => {
    fromWindow(event)
    return stopRecording()
  })

  return {
    stopIfActive: async () => {
      if (active) await stopRecording('window_closed')
    }
  }
}
