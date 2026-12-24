/** Main-process Kanban bridge: typed, zero-trust IPC over Hermes's authenticated `/api/plugins/kanban/*` REST & WS routes.
 *  Tickets never leave main; file pickers, attachment bytes, and board archive paths are mediated strictly inside main. */

import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { makeWay, pickOpen, pickSave } from './picker'
import {
  holdPatch,
  type KanbanEvent,
  type KanbanEventFrame,
  type KanbanTaskCreateInput,
  type KanbanTaskFull,
  type KanbanTaskPatchInput,
} from '../shared/kanban'
import {
  hermesFetchBuffer,
  hermesFetchJson,
  hermesUploadFile,
  mintKanbanEventsDial,
} from './hermesHttp'

const BASE = '/api/plugins/kanban'
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i
const TASK_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const INT_ID_RE = /^\d{1,12}$/
const PROFILE_RE = /^[A-Za-z0-9._-]{1,64}$/
const PLATFORM_RE = /^[a-z0-9_-]{1,32}$/i
const WAKE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024

function assertMain(event: IpcMainInvokeEvent, getWindow: () => BrowserWindow | null): BrowserWindow {
  const win = getWindow()
  if (!win || win.isDestroyed() || event.sender !== win.webContents) {
    throw new Error('Kanban IPC is restricted to the Workstation window')
  }
  return win
}

function safeSlug(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : ''
  if (!s || !SLUG_RE.test(s)) throw new Error(`invalid board slug: ${String(raw)}`)
  return s
}

function optBoard(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  return safeSlug(raw)
}

function safeTaskId(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : ''
  if (!s || !TASK_ID_RE.test(s)) throw new Error(`invalid task id: ${String(raw)}`)
  return s
}

function safeIntId(raw: unknown, label: string): string {
  const s = String(raw ?? '').trim()
  if (!INT_ID_RE.test(s)) throw new Error(`invalid ${label}: ${String(raw)}`)
  return s
}

function safeProfile(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : ''
  if (!s || !PROFILE_RE.test(s)) throw new Error(`invalid profile name: ${String(raw)}`)
  return s
}

function safePlatform(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : ''
  if (!s || !PLATFORM_RE.test(s)) throw new Error(`invalid platform: ${String(raw)}`)
  return s
}

function qs(params: Record<string, string | number | boolean | undefined>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === '') continue
    sp.set(k, String(v))
  }
  const out = sp.toString()
  return out ? `?${out}` : ''
}

// --- Live WebSocket event stream (single active socket in main) ---------------

interface StreamState {
  active: boolean
  gen: number
  board?: string
  cursor: number
  ws: WebSocket | null
  timer: NodeJS.Timeout | null
  attempt: number
  getWindow: (() => BrowserWindow | null) | null
}

const stream: StreamState = {
  active: false,
  gen: 0,
  board: undefined,
  cursor: 0,
  ws: null,
  timer: null,
  attempt: 0,
  getWindow: null,
}

function emitFrame(frame: KanbanEventFrame): void {
  const win = stream.getWindow?.()
  if (!win || win.isDestroyed()) return
  try { win.webContents.send('kanban:event', frame) } catch { /* closing */ }
}

function clearStreamSocket(): void {
  if (stream.timer) { clearTimeout(stream.timer); stream.timer = null }
  const ws = stream.ws
  stream.ws = null
  if (ws) {
    try { ws.onopen = null; ws.onmessage = null; ws.onerror = null; ws.onclose = null; ws.close() } catch { /* ignore */ }
  }
}

export function stopKanbanStream(): void {
  stream.gen += 1
  stream.active = false
  clearStreamSocket()
}

/** The gateway came back as a new process: the old socket is dead and may never say so. The window asked for the stream once
 *  and does not ask again, so it is dialled anew here, from the last event seen. */
export function restartKanbanStream(): void {
  if (!stream.active) return
  stream.gen += 1
  stream.attempt = 0
  void connectStream(stream.gen)
}

function scheduleReconnect(gen: number): void {
  if (!stream.active || stream.gen !== gen) return
  const delay = Math.min(15_000, 1000 * Math.pow(2, Math.min(stream.attempt, 4)))
  stream.attempt += 1
  emitFrame({ type: 'status', board: stream.board, status: 'reconnecting' })
  stream.timer = setTimeout(() => { void connectStream(gen) }, delay)
}

async function connectStream(gen: number): Promise<void> {
  if (!stream.active || stream.gen !== gen) return
  clearStreamSocket()
  let dial: { url: string; headers: Record<string, string> }
  try {
    dial = await mintKanbanEventsDial({ board: stream.board, since: stream.cursor > 0 ? stream.cursor : undefined })
  } catch (err) {
    console.warn('[kanban.stream] dial failed:', err instanceof Error ? err.message : String(err))
    scheduleReconnect(gen)
    return
  }
  if (!stream.active || stream.gen !== gen) return
  try {
    const WsCtor = WebSocket as unknown as new (url: string, opts: { headers: Record<string, string> }) => WebSocket
    const ws = new WsCtor(dial.url, { headers: dial.headers })
    stream.ws = ws
    ws.onopen = () => {
      if (stream.gen !== gen) { try { ws.close() } catch { /* ignore */ } return }
      stream.attempt = 0
      emitFrame({ type: 'status', board: stream.board, status: 'live' })
    }
    ws.onmessage = ev => {
      if (stream.gen !== gen) return
      try {
        const parsed = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)) as Record<string, unknown>
        if (!parsed || typeof parsed !== 'object') return
        if (typeof parsed.cursor === 'number' && parsed.cursor > stream.cursor) stream.cursor = parsed.cursor
        if (Array.isArray(parsed.events)) {
          for (const item of parsed.events) {
            if (!item || typeof item !== 'object') continue
            const row = item as Record<string, unknown>
            if (typeof row.id === 'number' && row.id > stream.cursor) stream.cursor = row.id
            if (typeof row.kind === 'string') {
              emitFrame({ type: 'event', board: stream.board, event: row as unknown as KanbanEvent })
            }
          }
          return
        }
        if (typeof parsed.id === 'number' && parsed.id > stream.cursor) stream.cursor = parsed.id
        if (typeof parsed.kind === 'string') {
          emitFrame({ type: 'event', board: stream.board, event: parsed as unknown as KanbanEvent })
        }
      } catch { /* ignore malformed frame */ }
    }
    ws.onerror = () => {
      // onclose handles reconnect cleanly
    }
    ws.onclose = ev => {
      if (stream.gen !== gen) return
      stream.ws = null
      // 1008 = board deleted/archived or policy violation; avoid hammering a missing board
      if (ev.code === 1008) {
        emitFrame({ type: 'status', board: stream.board, status: 'closed', detail: ev.reason || 'board stream closed' })
        return
      }
      scheduleReconnect(gen)
    }
  } catch (err) {
    console.warn('[kanban.stream] socket open failed:', err instanceof Error ? err.message : String(err))
    scheduleReconnect(gen)
  }
}

// --- IPC registration ---------------------------------------------------------

export function registerKanbanIpc(ipcMain: IpcMain, getWindow: () => BrowserWindow | null): void {
  stream.getWindow = getWindow

  ipcMain.handle('kanban:board', (ev, board?: string, includeArchived?: boolean) => {
    assertMain(ev, getWindow)
    const b = optBoard(board)
    return hermesFetchJson(`${BASE}/board${qs({ board: b, include_archived: includeArchived ? 1 : undefined })}`)
  })

  ipcMain.handle('kanban:task', (ev, taskId: string, board?: string) => {
    assertMain(ev, getWindow)
    const id = safeTaskId(taskId)
    const b = optBoard(board)
    return hermesFetchJson(`${BASE}/tasks/${id}${qs({ board: b })}`)
  })

  ipcMain.handle('kanban:task-create', async (ev, input: KanbanTaskCreateInput, board?: string) => {
    assertMain(ev, getWindow)
    const b = optBoard(board)
    const hold = input?.status === 'scheduled'
    const wakeAt = input?.wake_at
    if (hold && wakeAt !== undefined && !WAKE_RE.test(wakeAt)) throw new Error(`invalid start time: ${String(wakeAt)}`)
    const created = await hermesFetchJson<{ task: KanbanTaskFull; warning?: string | null }>(`${BASE}/tasks${qs({ board: b })}`, {
      method: 'POST',
      body: {
        title: String(input?.title ?? '').trim(),
        body: input?.body ?? undefined,
        // Hermes creates every such card in Ready. Without an agent it cannot be started before it is parked below.
        assignee: hold ? undefined : input?.assignee ?? undefined,
        tenant: input?.tenant ?? undefined,
        priority: typeof input?.priority === 'number' ? input.priority : 0,
        workspace_kind: input?.workspace_kind || undefined,
        workspace_path: input?.workspace_path || undefined,
        parents: Array.isArray(input?.parents) ? input.parents : [],
        triage: input?.status === 'triage',
        max_runtime_seconds: input?.max_runtime_seconds ?? undefined,
        skills: Array.isArray(input?.skills) && input.skills.length ? input.skills : undefined,
        goal_mode: Boolean(input?.goal_mode),
        goal_max_turns: input?.goal_max_turns ?? undefined,
        model_override: input?.model_override || undefined,
        provider_override: input?.provider_override || undefined,
        reasoning_effort: input?.reasoning_effort || undefined,
        project_id: input?.project_id || undefined,
      },
    })
    if (!hold || !created?.task) return created
    const url = `${BASE}/tasks/${safeTaskId(created.task.id)}${qs({ board: b })}`
    const patch = (body: KanbanTaskPatchInput) => hermesFetchJson<{ task: KanbanTaskFull }>(url, { method: 'PATCH', body })
    try {
      let parked = await patch(holdPatch(wakeAt))
      if (input.assignee) parked = await patch({ assignee: input.assignee })
      return { task: parked.task }
    } catch (err) {
      // Never report a hold that did not happen: the card would start the moment someone gives it an agent.
      throw new Error(`The card was created but could not be put on hold (${err instanceof Error ? err.message : String(err)})`)
    }
  })

  ipcMain.handle('kanban:task-patch', (ev, taskId: string, patch: KanbanTaskPatchInput, board?: string) => {
    assertMain(ev, getWindow)
    const id = safeTaskId(taskId)
    const b = optBoard(board)
    return hermesFetchJson(`${BASE}/tasks/${id}${qs({ board: b })}`, { method: 'PATCH', body: patch ?? {} })
  })

  ipcMain.handle('kanban:task-delete', (ev, taskId: string, board?: string) => {
    assertMain(ev, getWindow)
    const id = safeTaskId(taskId)
    const b = optBoard(board)
    return hermesFetchJson(`${BASE}/tasks/${id}${qs({ board: b })}`, { method: 'DELETE' })
  })

  ipcMain.handle('kanban:comment-add', (ev, taskId: string, body: string, board?: string) => {
    assertMain(ev, getWindow)
    return hermesFetchJson(`${BASE}/tasks/${safeTaskId(taskId)}/comments${qs({ board: optBoard(board) })}`, {
      method: 'POST',
      body: { body: String(body ?? '') },
    })
  })

  ipcMain.handle('kanban:link-add', (ev, parentId: string, childId: string, board?: string) => {
    assertMain(ev, getWindow)
    const b = optBoard(board)
    return hermesFetchJson(`${BASE}/links${qs({ board: b })}`, {
      method: 'POST',
      body: { parent_id: safeTaskId(parentId), child_id: safeTaskId(childId) },
    })
  })

  ipcMain.handle('kanban:link-delete', (ev, parentId: string, childId: string, board?: string) => {
    assertMain(ev, getWindow)
    const b = optBoard(board)
    return hermesFetchJson(`${BASE}/links${qs({ parent_id: safeTaskId(parentId), child_id: safeTaskId(childId), board: b })}`, {
      method: 'DELETE',
    })
  })

  ipcMain.handle('kanban:task-reclaim', (ev, taskId: string, reason?: string, board?: string) => {
    assertMain(ev, getWindow)
    const id = safeTaskId(taskId)
    const b = optBoard(board)
    return hermesFetchJson(`${BASE}/tasks/${id}/reclaim${qs({ board: b })}`, {
      method: 'POST',
      body: { reason: reason || undefined },
    })
  })

  // Not the backend's /reassign route: Hermes reads a body field called `profile` as the home the caller acts for, so from
  // this app that route answers 403 for every agent but the active one. The card's own PATCH takes the same assignment.
  ipcMain.handle('kanban:task-reassign', async (ev, taskId: string, assignee: string | null, opts?: { reclaim?: boolean; reason?: string }, board?: string) => {
    assertMain(ev, getWindow)
    const url = `${BASE}/tasks/${safeTaskId(taskId)}`
    const q = qs({ board: optBoard(board) })
    if (opts?.reclaim) {
      // 409: its run ended meanwhile, so there is nothing to take back. A card that is still running is refused below.
      await hermesFetchJson(`${url}/reclaim${q}`, { method: 'POST', body: { reason: opts.reason || 'given to another agent' } })
        .catch((err: unknown) => { if (!String(err).includes('409')) throw err })
    }
    return hermesFetchJson(`${url}${q}`, { method: 'PATCH', body: { assignee: assignee ?? '' } })
  })

  ipcMain.handle('kanban:task-specify', (ev, taskId: string, board?: string) => {
    assertMain(ev, getWindow)
    const id = safeTaskId(taskId)
    const b = optBoard(board)
    return hermesFetchJson(`${BASE}/tasks/${id}/specify${qs({ board: b })}`, {
      method: 'POST',
      body: {},
      timeoutMs: 90_000,
    })
  })

  ipcMain.handle('kanban:task-decompose', (ev, taskId: string, board?: string) => {
    assertMain(ev, getWindow)
    const id = safeTaskId(taskId)
    const b = optBoard(board)
    return hermesFetchJson(`${BASE}/tasks/${id}/decompose${qs({ board: b })}`, {
      method: 'POST',
      body: {},
      timeoutMs: 90_000,
    })
  })

  ipcMain.handle('kanban:estimate-new', (ev, input: { title: string; body?: string }) => {
    assertMain(ev, getWindow)
    return hermesFetchJson(`${BASE}/estimate`, {
      method: 'POST',
      body: { title: String(input?.title ?? ''), body: input?.body ?? undefined },
      timeoutMs: 65_000,
    })
  })

  ipcMain.handle('kanban:task-estimate', (ev, taskId: string, board?: string) => {
    assertMain(ev, getWindow)
    const id = safeTaskId(taskId)
    const b = optBoard(board)
    return hermesFetchJson(`${BASE}/tasks/${id}/estimate${qs({ board: b })}`, {
      method: 'POST',
      body: {},
      timeoutMs: 65_000,
    })
  })

  ipcMain.handle('kanban:task-log', (ev, taskId: string, tail?: number, board?: string) => {
    assertMain(ev, getWindow)
    const id = safeTaskId(taskId)
    const b = optBoard(board)
    const cap = typeof tail === 'number' && Number.isFinite(tail) ? Math.max(1024, Math.min(200_000, Math.floor(tail))) : 64_000
    return hermesFetchJson(`${BASE}/tasks/${id}/log${qs({ tail: cap, board: b })}`)
  })

  ipcMain.handle('kanban:dispatch', (ev, opts?: { dryRun?: boolean }, board?: string) => {
    assertMain(ev, getWindow)
    const b = optBoard(board)
    return hermesFetchJson(`${BASE}/dispatch${qs({ dry_run: opts?.dryRun ? 'true' : undefined, board: b })}`, {
      method: 'POST',
    })
  })

  ipcMain.handle('kanban:diagnostics', (ev, board?: string) => {
    assertMain(ev, getWindow)
    return hermesFetchJson(`${BASE}/diagnostics${qs({ board: optBoard(board) })}`)
  })

  ipcMain.handle('kanban:workers-active', (ev, board?: string) => {
    assertMain(ev, getWindow)
    return hermesFetchJson(`${BASE}/workers/active${qs({ board: optBoard(board) })}`)
  })

  ipcMain.handle('kanban:run-inspect', (ev, runId: number | string, board?: string) => {
    assertMain(ev, getWindow)
    const id = safeIntId(runId, 'run id')
    return hermesFetchJson(`${BASE}/runs/${id}/inspect${qs({ board: optBoard(board) })}`)
  })

  ipcMain.handle('kanban:run-terminate', (ev, runId: number | string, reason?: string, board?: string) => {
    assertMain(ev, getWindow)
    const id = safeIntId(runId, 'run id')
    return hermesFetchJson(`${BASE}/runs/${id}/terminate${qs({ board: optBoard(board) })}`, {
      method: 'POST',
      body: { reason: reason || 'terminated from Workstation' },
    })
  })

  ipcMain.handle('kanban:boards', (ev) => {
    assertMain(ev, getWindow)
    return hermesFetchJson(`${BASE}/boards`)
  })

  ipcMain.handle('kanban:board-create', (ev, input: Record<string, unknown>) => {
    assertMain(ev, getWindow)
    const slug = safeSlug(input?.slug)
    return hermesFetchJson(`${BASE}/boards`, {
      method: 'POST',
      body: {
        slug,
        name: typeof input?.name === 'string' ? input.name.trim() || slug : slug,
        description: typeof input?.description === 'string' ? input.description.trim() : undefined,
        default_workdir: typeof input?.default_workdir === 'string' ? input.default_workdir.trim() || undefined : undefined,
        project_id: typeof input?.project_id === 'string' ? input.project_id.trim() || undefined : undefined,
        project_profile: typeof input?.project_profile === 'string' ? input.project_profile.trim() || undefined : undefined,
      },
    })
  })

  ipcMain.handle('kanban:board-update', (ev, slug: string, patch: Record<string, unknown>) => {
    assertMain(ev, getWindow)
    const s = safeSlug(slug)
    return hermesFetchJson(`${BASE}/boards/${s}`, { method: 'PATCH', body: patch ?? {} })
  })

  // Archiving moves the board's folder, which Windows refuses while anything holds its database open: the live stream of a
  // tab that just left it, or a dispatcher pass. Hermes answers 500 then, and lets go within a second or two.
  ipcMain.handle('kanban:board-delete', async (ev, slug: string) => {
    assertMain(ev, getWindow)
    const url = `${BASE}/boards/${safeSlug(slug)}`
    for (let left = 6; ; left--) {
      try {
        return await hermesFetchJson(url, { method: 'DELETE' })
      } catch (err) {
        if (!String(err).includes('500:')) throw err
        if (left === 0) throw new Error('Hermes still has this board open. Try again when no agent is working on it.')
        await new Promise(resolve => setTimeout(resolve, 700))
      }
    }
  })

  ipcMain.handle('kanban:board-export', async (ev, slug: string, suggestedName?: string) => {
    const win = assertMain(ev, getWindow)
    const s = safeSlug(slug)
    const picked = await pickSave(win, {
      title: `Export board "${s}"`,
      defaultPath: suggestedName || `${s}-board.tar.gz`,
      filters: [{ name: 'Hermes board archive', extensions: ['tar.gz', 'tgz'] }],
    })
    if (picked.canceled || !picked.filePath) return { ok: false, canceled: true }
    if (picked.replace) await makeWay(picked.filePath)
    const out = await hermesFetchJson<Record<string, unknown>>(`${BASE}/boards/${s}/export`, {
      method: 'POST',
      body: { output: picked.filePath, attachments: true, logs: false },
      timeoutMs: 60_000,
    })
    return { ok: true, path: picked.filePath, summary: out }
  })

  ipcMain.handle('kanban:board-import', async (ev) => {
    const win = assertMain(ev, getWindow)
    const picked = await pickOpen(win, {
      title: 'Import Hermes Kanban board archive',
      properties: ['openFile'],
      filters: [{ name: 'Hermes board archive', extensions: ['tar.gz', 'tgz'] }],
    })
    if (picked.canceled || !picked.filePaths?.[0]) return { ok: false, canceled: true }
    const out = await hermesFetchJson<{ board?: string; renamed?: boolean; warnings?: string[] }>(`${BASE}/boards/import`, {
      method: 'POST',
      body: { archive: picked.filePaths[0], switch: false },
      timeoutMs: 60_000,
    })
    return { ok: true, slug: out.board, renamed: out.renamed, warnings: out.warnings }
  })

  ipcMain.handle('kanban:profiles', (ev) => {
    assertMain(ev, getWindow)
    return hermesFetchJson(`${BASE}/profiles`)
  })

  ipcMain.handle('kanban:profile-describe', (ev, profileName: string, description: string) => {
    assertMain(ev, getWindow)
    return hermesFetchJson(`${BASE}/profiles/${safeProfile(profileName)}`, {
      method: 'PATCH',
      body: { description: String(description ?? '') },
    })
  })

  ipcMain.handle('kanban:profile-describe-auto', (ev, profileName: string, overwrite?: boolean) => {
    assertMain(ev, getWindow)
    return hermesFetchJson(`${BASE}/profiles/${safeProfile(profileName)}/describe-auto`, {
      method: 'POST',
      body: { overwrite: Boolean(overwrite) },
      timeoutMs: 60_000,
    })
  })

  ipcMain.handle('kanban:projects', (ev) => {
    assertMain(ev, getWindow)
    return hermesFetchJson(`${BASE}/projects?all_agents=1`)
  })

  ipcMain.handle('kanban:orchestration-get', (ev) => {
    assertMain(ev, getWindow)
    return hermesFetchJson(`${BASE}/orchestration`)
  })

  ipcMain.handle('kanban:orchestration-set', (ev, settings: Record<string, unknown>) => {
    assertMain(ev, getWindow)
    return hermesFetchJson(`${BASE}/orchestration`, { method: 'PUT', body: settings ?? {} })
  })

  ipcMain.handle('kanban:home-channels', (ev, taskId?: string, board?: string) => {
    assertMain(ev, getWindow)
    const tid = taskId ? safeTaskId(taskId) : undefined
    const b = optBoard(board)
    return hermesFetchJson(`${BASE}/home-channels${qs({ task_id: tid, board: b })}`)
  })

  ipcMain.handle('kanban:home-subscribe', (ev, taskId: string, platform: string, subscribe: boolean, board?: string) => {
    assertMain(ev, getWindow)
    const id = safeTaskId(taskId)
    const p = safePlatform(platform)
    const b = optBoard(board)
    return hermesFetchJson(`${BASE}/tasks/${id}/home-subscribe/${p}${qs({ board: b })}`, {
      method: subscribe ? 'POST' : 'DELETE',
    })
  })

  ipcMain.handle('kanban:attachment-upload', async (ev, taskId: string, board?: string) => {
    const win = assertMain(ev, getWindow)
    const id = safeTaskId(taskId)
    const b = optBoard(board)
    const picked = await pickOpen(win, {
      title: 'Attach file to Kanban task',
      properties: ['openFile'],
    })
    if (picked.canceled || !picked.filePaths?.[0]) return { ok: false, canceled: true }
    const filePath = picked.filePaths[0]
    const info = await stat(filePath)
    if (info.size > MAX_UPLOAD_BYTES) throw new Error('File exceeds the 25 MB attachment limit')
    const data = await readFile(filePath)
    const uploaded = await hermesUploadFile<{ attachment?: unknown }>(
      `${BASE}/tasks/${id}/attachments${qs({ board: b })}`,
      'file',
      data,
      basename(filePath)
    )
    return { ok: true, attachment: uploaded.attachment ?? uploaded }
  })

  ipcMain.handle('kanban:attachment-delete', (ev, attachmentId: number | string, board?: string) => {
    assertMain(ev, getWindow)
    const id = safeIntId(attachmentId, 'attachment id')
    const b = optBoard(board)
    return hermesFetchJson(`${BASE}/attachments/${id}${qs({ board: b })}`, { method: 'DELETE' })
  })

  ipcMain.handle('kanban:attachment-save', async (ev, attachmentId: number | string, suggestedName: string, board?: string) => {
    const win = assertMain(ev, getWindow)
    const id = safeIntId(attachmentId, 'attachment id')
    const b = optBoard(board)
    const picked = await pickSave(win, {
      title: 'Save Kanban attachment',
      defaultPath: suggestedName || `attachment-${id}`,
    })
    if (picked.canceled || !picked.filePath) return { ok: false, canceled: true }
    const { buffer } = await hermesFetchBuffer(`${BASE}/attachments/${id}${qs({ board: b })}`)
    if (picked.replace) await makeWay(picked.filePath)
    await writeFile(picked.filePath, buffer)
    return { ok: true, path: picked.filePath }
  })

  ipcMain.handle('kanban:stream-start', (ev, board?: string, since?: number) => {
    assertMain(ev, getWindow)
    const b = optBoard(board)
    stream.gen += 1
    stream.active = true
    stream.board = b
    stream.cursor = typeof since === 'number' && Number.isFinite(since) ? Math.max(0, Math.floor(since)) : 0
    stream.attempt = 0
    void connectStream(stream.gen)
    return { ok: true }
  })
}
