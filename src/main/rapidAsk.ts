import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron'
import { serialQueue } from '../shared/serial'
import type {
  RapidAskDeltaEvent, RapidAskMessage, RapidAskSettings, RapidAskState, RapidAskTab
} from '../shared/types'
import { hermesHome } from './attach'
import {
  ALLOWED_REASONING_EFFORTS, OPENROUTER_CHAT_URL, parseOpenRouterSseLine,
  readOpenRouterKey, readPolicyRouting, redactArenaError
} from './modelLab'

const MAX_TABS = 40
const MAX_MESSAGES_PER_TAB = 100
const MAX_CONTEXT_MESSAGES = 40
const MAX_CONTEXT_CHARS = 120_000
const MAX_PROMPT_CHARS = 32_000
const MAX_SYSTEM_CHARS = 4_000
const MAX_TITLE_CHARS = 64
const STREAM_TIMEOUT_MS = 240_000

export const DEFAULT_RAPID_ASK_SETTINGS: RapidAskSettings = {
  model: 'google/gemini-4-hydrogen',
  effort: 'low',
  enforcePolicy: true,
  systemPrompt: 'Answer directly, accurately, and concisely. Use clean Markdown when helpful.'
}

/** Canonical path where Workstation persists Rapid Response threads so both the UI and real Hermes session agents can read them. */
export function rapidAskStorePath(): string {
  return join(hermesHome(), 'workstation', 'rapid-ask.json')
}

const makeTab = (settings: RapidAskSettings, overrides?: { title?: string; model?: string; effort?: string }): RapidAskTab => {
  const now = Date.now()
  return {
    id: `ra-${randomUUID().slice(0, 10)}`,
    title: sanitizeTitle(overrides?.title) || 'New thread',
    ...(overrides?.title?.trim() ? { customTitle: true } : {}),
    model: sanitizeModel(overrides?.model) || settings.model,
    effort: sanitizeEffort(overrides?.effort, settings.effort),
    createdAt: now,
    updatedAt: now,
    messages: []
  }
}

function sanitizeTitle(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_CHARS)
}

function sanitizeModel(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().slice(0, 160)
}

function sanitizeEffort(raw: unknown, fallback = ''): string {
  if (typeof raw !== 'string') return fallback
  const low = raw.trim().toLowerCase()
  if (!low) return ''
  return ALLOWED_REASONING_EFFORTS.has(low) ? low : fallback
}

export function deriveTabTitle(prompt: string): string {
  const firstLine = prompt.split(/\r?\n/).find(l => l.trim()) ?? prompt
  const clean = firstLine.replace(/\s+/g, ' ').trim()
  if (!clean) return 'New thread'
  return clean.length > 44 ? `${clean.slice(0, 43).trimEnd()}…` : clean
}

export function sanitizeSettings(raw: unknown, base: RapidAskSettings = DEFAULT_RAPID_ASK_SETTINGS): RapidAskSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<RapidAskSettings>
  return {
    model: sanitizeModel(r.model) || base.model,
    effort: typeof r.effort === 'string' ? sanitizeEffort(r.effort, base.effort) : base.effort,
    enforcePolicy: typeof r.enforcePolicy === 'boolean' ? r.enforcePolicy : base.enforcePolicy,
    systemPrompt: typeof r.systemPrompt === 'string' ? r.systemPrompt.trim().slice(0, MAX_SYSTEM_CHARS) : base.systemPrompt
  }
}

/** Builds a bounded OpenRouter chat messages payload for a Rapid Response tab's own mini session cache. */
export function buildRapidAskMessages(
  systemPrompt: string,
  history: readonly Pick<RapidAskMessage, 'role' | 'content'>[]
): Array<{ role: 'system' | 'user' | 'assistant'; content: string }> {
  const out: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = []
  const sys = systemPrompt.trim()
  if (sys) out.push({ role: 'system', content: sys })
  const picked: Array<{ role: 'user' | 'assistant'; content: string }> = []
  let chars = sys.length
  for (let i = history.length - 1; i >= 0 && picked.length < MAX_CONTEXT_MESSAGES; i--) {
    const m = history[i]
    if ((m.role !== 'user' && m.role !== 'assistant') || !m.content.trim()) continue
    const piece = m.content.slice(0, MAX_PROMPT_CHARS)
    if (picked.length > 0 && chars + piece.length > MAX_CONTEXT_CHARS) break
    chars += piece.length
    picked.push({ role: m.role, content: piece })
  }
  picked.reverse()
  return [...out, ...picked]
}

function normalizeLoadedState(raw: unknown, storeFile: string): RapidAskState {
  const doc = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>
  const settings = sanitizeSettings(doc.settings, DEFAULT_RAPID_ASK_SETTINGS)
  const rawTabs = Array.isArray(doc.tabs) ? doc.tabs : []
  const tabs: RapidAskTab[] = []
  const seen = new Set<string>()
  for (const item of rawTabs.slice(0, MAX_TABS)) {
    if (!item || typeof item !== 'object') continue
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 64) : `ra-${randomUUID().slice(0, 10)}`
    if (seen.has(id)) continue
    seen.add(id)
    const rawMsgs = Array.isArray(item.messages) ? item.messages : []
    const messages: RapidAskMessage[] = []
    for (const m of rawMsgs.slice(-MAX_MESSAGES_PER_TAB)) {
      if (!m || typeof m !== 'object') continue
      if (m.role !== 'user' && m.role !== 'assistant') continue
      if (typeof m.content !== 'string') continue
      messages.push({
        id: typeof m.id === 'string' && m.id ? m.id : `m-${randomUUID().slice(0, 10)}`,
        role: m.role,
        content: m.content,
        ...(typeof m.reasoning === 'string' && m.reasoning ? { reasoning: m.reasoning } : {}),
        ...(typeof m.model === 'string' && m.model ? { model: m.model } : {}),
        ...(typeof m.effort === 'string' ? { effort: m.effort } : {}),
        ...(typeof m.provider === 'string' && m.provider ? { provider: m.provider } : {}),
        ...(typeof m.ttftMs === 'number' ? { ttftMs: m.ttftMs } : {}),
        ...(typeof m.elapsedMs === 'number' ? { elapsedMs: m.elapsedMs } : {}),
        ...(typeof m.tokensPerSec === 'number' ? { tokensPerSec: m.tokensPerSec } : {}),
        ...(typeof m.promptTokens === 'number' ? { promptTokens: m.promptTokens } : {}),
        ...(typeof m.completionTokens === 'number' ? { completionTokens: m.completionTokens } : {}),
        ...(typeof m.reasoningTokens === 'number' ? { reasoningTokens: m.reasoningTokens } : {}),
        ...(typeof m.costUsd === 'number' ? { costUsd: m.costUsd } : {}),
        ...(typeof m.finishReason === 'string' ? { finishReason: m.finishReason } : {}),
        ...(m.stopped === true ? { stopped: true } : {}),
        createdAt: typeof m.createdAt === 'number' && Number.isFinite(m.createdAt) ? m.createdAt : Date.now()
      })
    }
    tabs.push({
      id,
      title: sanitizeTitle(item.title) || 'New thread',
      ...(item.customTitle === true ? { customTitle: true } : {}),
      model: sanitizeModel(item.model) || settings.model,
      effort: typeof item.effort === 'string' ? sanitizeEffort(item.effort, settings.effort) : settings.effort,
      createdAt: typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
      updatedAt: typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : Date.now(),
      messages
    })
  }
  if (tabs.length === 0) tabs.push(makeTab(settings))
  const activeTabId = typeof doc.activeTabId === 'string' && tabs.some(t => t.id === doc.activeTabId)
    ? doc.activeTabId
    : tabs[0].id
  return { version: 1, storagePath: storeFile, settings, activeTabId, tabs }
}

const activeStreams = new Map<string, AbortController>()

/** Aborts every in-flight Rapid Response stream (called on window reload, crash, close, or quit). */
export function stopAllRapidAskRuns(): void {
  for (const ac of activeStreams.values()) {
    try { ac.abort() } catch { /* ignore */ }
  }
  activeStreams.clear()
}

export interface RapidAskStoreDeps {
  storeFile?: string
  fetchFn?: typeof fetch
  getApiKey?: () => Promise<string>
  getPolicy?: () => Promise<{ onlyByModel: Record<string, string[]>; ids: Set<string> }>
}

/** Creates a self-contained, disk-backed Rapid Response service (testable independently of Electron). */
export function createRapidAskService(
  emitDelta: (ev: RapidAskDeltaEvent) => void,
  emitState: (state: RapidAskState) => void,
  deps: RapidAskStoreDeps = {}
) {
  const storeFile = deps.storeFile ?? rapidAskStorePath()
  const doFetch = deps.fetchFn ?? fetch
  const getKey = deps.getApiKey ?? readOpenRouterKey
  const getPolicy = deps.getPolicy ?? readPolicyRouting
  const queue = serialQueue()
  let cached: RapidAskState | null = null

  const persist = async (state: RapidAskState): Promise<void> => {
    const dir = dirname(storeFile)
    await mkdir(dir, { recursive: true })
    const payload = JSON.stringify({
      version: 1,
      updatedAt: new Date().toISOString(),
      settings: state.settings,
      activeTabId: state.activeTabId,
      tabs: state.tabs
    }, null, 2) + '\n'
    const tmp = `${storeFile}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tmp, payload, 'utf8')
    try {
      await rename(tmp, storeFile)
    } catch {
      await writeFile(storeFile, payload, 'utf8')
      await unlink(tmp).catch(() => {})
    }
  }

  const ensureLoaded = async (): Promise<RapidAskState> => {
    if (cached) return cached
    try {
      const raw = await readFile(storeFile, 'utf8')
      cached = normalizeLoadedState(JSON.parse(raw), storeFile)
    } catch {
      cached = normalizeLoadedState({}, storeFile)
      await persist(cached).catch(() => {})
    }
    return cached
  }

  const mutate = (fn: (state: RapidAskState) => RapidAskState | void): Promise<RapidAskState> =>
    queue(async () => {
      const current = await ensureLoaded()
      const maybeNext = fn(current) ?? current
      cached = { ...maybeNext, storagePath: storeFile }
      await persist(cached)
      emitState(cached)
      return cached
    })

  const load = () => queue(() => ensureLoaded())

  const saveSettings = (patch: Partial<RapidAskSettings>) =>
    mutate(s => ({ ...s, settings: sanitizeSettings(patch, s.settings) }))

  const createTab = (opts?: { title?: string; model?: string; effort?: string }) =>
    mutate(s => {
      const created = makeTab(s.settings, opts)
      const nextTabs = [...s.tabs, created].slice(-MAX_TABS)
      return { ...s, tabs: nextTabs, activeTabId: created.id }
    })

  const selectTab = (tabId: string) =>
    mutate(s => (s.tabs.some(t => t.id === tabId) ? { ...s, activeTabId: tabId } : s))

  const renameTab = (tabId: string, title: string) =>
    mutate(s => {
      const clean = sanitizeTitle(title)
      if (!clean) return s
      return {
        ...s,
        tabs: s.tabs.map(t => (t.id === tabId ? { ...t, title: clean, customTitle: true, updatedAt: Date.now() } : t))
      }
    })

  const updateTabModel = (tabId: string, model: string, effort?: string) =>
    mutate(s => {
      const cleanModel = sanitizeModel(model)
      return {
        ...s,
        tabs: s.tabs.map(t => (t.id === tabId ? {
          ...t,
          ...(cleanModel ? { model: cleanModel } : {}),
          ...(effort !== undefined ? { effort: sanitizeEffort(effort, '') } : {}),
          updatedAt: Date.now()
        } : t))
      }
    })

  const clearTab = (tabId: string) => {
    const running = activeStreams.get(tabId)
    if (running) { running.abort(); activeStreams.delete(tabId) }
    return mutate(s => ({
      ...s,
      tabs: s.tabs.map(t => (t.id === tabId ? {
        ...t,
        title: t.customTitle ? t.title : 'New thread',
        messages: [],
        updatedAt: Date.now()
      } : t))
    }))
  }

  const deleteTab = (tabId: string) => {
    const running = activeStreams.get(tabId)
    if (running) { running.abort(); activeStreams.delete(tabId) }
    return mutate(s => {
      const idx = s.tabs.findIndex(t => t.id === tabId)
      if (idx < 0) return s
      const remaining = s.tabs.filter(t => t.id !== tabId)
      if (remaining.length === 0) {
        const fresh = makeTab(s.settings)
        return { ...s, tabs: [fresh], activeTabId: fresh.id }
      }
      const nextActive = s.activeTabId === tabId
        ? remaining[Math.max(0, idx - 1)].id
        : s.activeTabId
      return { ...s, tabs: remaining, activeTabId: nextActive }
    })
  }

  const cancel = (tabId: string): boolean => {
    const ac = activeStreams.get(tabId)
    if (!ac) return false
    ac.abort()
    activeStreams.delete(tabId)
    return true
  }

  const send = async (req: { tabId: string; prompt?: string; regenerate?: boolean; model?: string; effort?: string }): Promise<{ ok: boolean; tabId: string; messageId: string }> => {
    const tabId = typeof req.tabId === 'string' ? req.tabId.trim() : ''
    const prompt = typeof req.prompt === 'string' ? req.prompt.trim().slice(0, MAX_PROMPT_CHARS) : ''
    const regenerate = req.regenerate === true
    if (!tabId) throw new Error('Rapid Response tab id is required')
    if (!regenerate && !prompt) throw new Error('Ask a question first')

    const apiKey = await getKey()
    if (!apiKey) throw new Error('OPENROUTER_API_KEY is not configured in Settings -> Providers.')

    // Abort any existing stream on the same tab cleanly before starting a new reply.
    const prev = activeStreams.get(tabId)
    if (prev) { prev.abort(); activeStreams.delete(tabId) }

    const messageId = `m-${randomUUID().slice(0, 10)}`
    let resolvedModel = ''
    let resolvedEffort = ''
    let systemPrompt = ''
    let enforcePolicy = true
    let contextHistory: RapidAskMessage[] = []

    await mutate(s => {
      const idx = s.tabs.findIndex(t => t.id === tabId)
      if (idx < 0) throw new Error('Rapid Response thread was not found')
      const tab = s.tabs[idx]
      const model = sanitizeModel(req.model) || tab.model || s.settings.model
      const effort = req.effort !== undefined ? sanitizeEffort(req.effort, '') : tab.effort
      let messages = [...tab.messages]
      let title = tab.title
      if (regenerate) {
        while (messages.length > 0 && messages[messages.length - 1].role === 'assistant') messages.pop()
        if (messages.length === 0 || messages[messages.length - 1].role !== 'user') {
          throw new Error('No user question to regenerate')
        }
      } else {
        const userMsg: RapidAskMessage = {
          id: `m-${randomUUID().slice(0, 10)}`,
          role: 'user',
          content: prompt,
          createdAt: Date.now()
        }
        messages = [...messages, userMsg].slice(-MAX_MESSAGES_PER_TAB)
        if (!tab.customTitle && tab.messages.length === 0) title = deriveTabTitle(prompt)
      }
      resolvedModel = model
      resolvedEffort = effort
      systemPrompt = s.settings.systemPrompt
      enforcePolicy = s.settings.enforcePolicy
      contextHistory = messages
      const updatedTab: RapidAskTab = { ...tab, title, model, effort, messages, updatedAt: Date.now() }
      const nextTabs = s.tabs.map((t, i) => (i === idx ? updatedTab : t))
      return { ...s, activeTabId: tabId, tabs: nextTabs }
    })

    const policy = await getPolicy()
    const pinned = enforcePolicy ? policy.onlyByModel[resolvedModel] : undefined
    const controller = new AbortController()
    activeStreams.set(tabId, controller)
    const timeout = setTimeout(() => controller.abort(), STREAM_TIMEOUT_MS)

    const started = Date.now()
    let firstTokenAt: number | null = null
    let provider: string | undefined
    let finishReason: string | undefined
    let promptTokens: number | undefined
    let completionTokens: number | undefined
    let reasoningTokens: number | undefined
    let costUsd: number | undefined
    let hadReasoningStream = false
    const contentChunks: string[] = []
    const reasoningChunks: string[] = []

    const saveAssistant = async (stopped = false) => {
      const content = contentChunks.join('')
      const reasoning = reasoningChunks.join('')
      if (!content && !reasoning) return
      const elapsedMs = Date.now() - started
      const ttftMs = firstTokenAt !== null ? firstTokenAt - started : elapsedMs
      const genSec = reasoningTokens || hadReasoningStream
        ? Math.max(0.05, elapsedMs / 1000)
        : Math.max(0.05, (elapsedMs - ttftMs) / 1000)
      const approxOut = completionTokens ?? Math.round(content.length / 4)
      const tokensPerSec = approxOut > 0 ? Math.round((approxOut / genSec) * 10) / 10 : undefined
      const assistantMsg: RapidAskMessage = {
        id: messageId,
        role: 'assistant',
        content,
        ...(reasoning ? { reasoning } : {}),
        model: resolvedModel,
        ...(resolvedEffort ? { effort: resolvedEffort } : {}),
        ...(provider ? { provider } : {}),
        ttftMs,
        elapsedMs,
        ...(tokensPerSec !== undefined ? { tokensPerSec } : {}),
        ...(promptTokens !== undefined ? { promptTokens } : {}),
        ...(completionTokens !== undefined ? { completionTokens } : {}),
        ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
        ...(costUsd !== undefined ? { costUsd } : {}),
        ...(finishReason ? { finishReason } : {}),
        ...(stopped ? { stopped: true } : {}),
        createdAt: Date.now()
      }
      await mutate(s => {
        if (!s.tabs.some(t => t.id === tabId)) return s
        return {
          ...s,
          tabs: s.tabs.map(t => (t.id === tabId ? {
            ...t,
            messages: [...t.messages, assistantMsg].slice(-MAX_MESSAGES_PER_TAB),
            updatedAt: Date.now()
          } : t))
        }
      })
    }

    emitDelta({ tabId, messageId, model: resolvedModel, type: 'start', ...(pinned?.length ? { policyPinned: pinned } : {}) })

    try {
      const makeBody = (effortValue: string): Record<string, unknown> => {
        const reasoningParam = effortValue === 'none'
          ? { enabled: false }
          : effortValue
            ? { effort: effortValue === 'persistent' ? 'high' : effortValue }
            : undefined
        return {
          model: resolvedModel,
          messages: buildRapidAskMessages(systemPrompt, contextHistory),
          stream: true,
          usage: { include: true },
          stream_options: { include_usage: true },
          ...(reasoningParam ? { reasoning: reasoningParam } : {}),
          ...(pinned?.length ? { provider: { only: pinned, allow_fallbacks: false } } : {})
        }
      }
      const postOpenRouter = (effortValue: string) => doFetch(OPENROUTER_CHAT_URL, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'HTTP-Referer': 'https://github.com/CoeusInstitute/hermes-workstation-os',
          'X-Title': 'Hermes Workstation Rapid Response'
        },
        body: JSON.stringify(makeBody(effortValue))
      })
      let res = await postOpenRouter(resolvedEffort)
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        // Models with mandatory reasoning reject `{ enabled: false }`; fall back seamlessly to `low` effort once.
        if (res.status === 400 && resolvedEffort === 'none' && /reasoning.*mandatory|cannot be disabled/i.test(text)) {
          resolvedEffort = 'low'
          res = await postOpenRouter('low')
        } else {
          let detail = `OpenRouter HTTP ${res.status}`
          try {
            const parsed = JSON.parse(text)
            if (parsed?.error?.message) detail = String(parsed.error.message)
          } catch { if (text.trim()) detail = `${detail}: ${text.trim().slice(0, 420)}` }
          emitDelta({ tabId, messageId, model: resolvedModel, type: 'error', elapsedMs: Date.now() - started, error: redactArenaError(detail, apiKey) })
          return { ok: false, tabId, messageId }
        }
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        let detail = `OpenRouter HTTP ${res.status}`
        try {
          const parsed = JSON.parse(text)
          if (parsed?.error?.message) detail = String(parsed.error.message)
        } catch { if (text.trim()) detail = `${detail}: ${text.trim().slice(0, 420)}` }
        emitDelta({ tabId, messageId, model: resolvedModel, type: 'error', elapsedMs: Date.now() - started, error: redactArenaError(detail, apiKey) })
        return { ok: false, tabId, messageId }
      }
      if (!res.body) {
        emitDelta({ tabId, messageId, model: resolvedModel, type: 'error', elapsedMs: Date.now() - started, error: 'Empty response stream' })
        return { ok: false, tabId, messageId }
      }

      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let buf = ''
      let reachedEof = false
      let failedInline = false

      const processLines = (lines: string[]) => {
        for (const line of lines) {
          const parsed = parseOpenRouterSseLine(line)
          if (!parsed) continue
          if (parsed.error) {
            failedInline = true
            emitDelta({ tabId, messageId, model: resolvedModel, type: 'error', elapsedMs: Date.now() - started, error: redactArenaError(parsed.error, apiKey) })
            return false
          }
          if (parsed.provider) provider = parsed.provider
          if (parsed.finishReason) finishReason = parsed.finishReason
          if (typeof parsed.promptTokens === 'number') promptTokens = parsed.promptTokens
          if (typeof parsed.completionTokens === 'number') completionTokens = parsed.completionTokens
          if (typeof parsed.reasoningTokens === 'number') reasoningTokens = parsed.reasoningTokens
          if (typeof parsed.costUsd === 'number') costUsd = parsed.costUsd
          if (parsed.reasoning) {
            hadReasoningStream = true
            reasoningChunks.push(parsed.reasoning)
            emitDelta({ tabId, messageId, model: resolvedModel, type: 'reasoning', text: parsed.reasoning, elapsedMs: Date.now() - started, ...(provider ? { provider } : {}) })
          }
          if (parsed.delta) {
            if (firstTokenAt === null) firstTokenAt = Date.now()
            contentChunks.push(parsed.delta)
            emitDelta({
              tabId, messageId, model: resolvedModel, type: 'delta', text: parsed.delta,
              ttftMs: firstTokenAt - started, elapsedMs: Date.now() - started, ...(provider ? { provider } : {})
            })
          }
        }
        return true
      }

      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) { reachedEof = true; break }
          buf += dec.decode(value, { stream: true })
          const lines = buf.split('\n')
          buf = lines.pop() ?? ''
          if (!processLines(lines)) break
        }
        if (!failedInline) {
          buf += dec.decode()
          if (buf.trim()) processLines(buf.split('\n'))
        }
      } finally {
        if (!reachedEof) await reader.cancel().catch(() => {})
        reader.releaseLock()
      }

      if (failedInline) return { ok: false, tabId, messageId }

      await saveAssistant(false)
      const elapsedMs = Date.now() - started
      const ttftMs = firstTokenAt !== null ? firstTokenAt - started : elapsedMs
      const genSec = reasoningTokens || hadReasoningStream
        ? Math.max(0.05, elapsedMs / 1000)
        : Math.max(0.05, (elapsedMs - ttftMs) / 1000)
      const approxOut = completionTokens ?? Math.round(contentChunks.join('').length / 4)
      const tokensPerSec = approxOut > 0 ? Math.round((approxOut / genSec) * 10) / 10 : undefined
      emitDelta({
        tabId, messageId, model: resolvedModel, type: 'done',
        ttftMs, elapsedMs,
        ...(tokensPerSec !== undefined ? { tokensPerSec } : {}),
        ...(promptTokens !== undefined ? { promptTokens } : {}),
        ...(completionTokens !== undefined ? { completionTokens } : {}),
        ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
        ...(costUsd !== undefined ? { costUsd } : {}),
        ...(provider ? { provider } : {}),
        ...(finishReason ? { finishReason } : {}),
        ...(pinned?.length ? { policyPinned: pinned } : {})
      })
      return { ok: true, tabId, messageId }
    } catch (error) {
      const aborted = controller.signal.aborted
      if (aborted) await saveAssistant(true).catch(() => {})
      emitDelta({
        tabId, messageId, model: resolvedModel, type: 'error',
        elapsedMs: Date.now() - started,
        error: aborted ? 'Stopped' : redactArenaError(String((error as Error)?.message ?? error), apiKey)
      })
      return { ok: false, tabId, messageId }
    } finally {
      clearTimeout(timeout)
      if (activeStreams.get(tabId) === controller) activeStreams.delete(tabId)
    }
  }

  return { load, saveSettings, createTab, selectTab, renameTab, updateTabModel, clearTab, deleteTab, send, cancel }
}

/** Wires main-window-only IPC channels for Rapid Response standalone multi-tab OpenRouter Q&A. */
export function registerRapidAskIpc(ipcMain: Pick<IpcMain, 'handle'>, getWindow: () => BrowserWindow | null): void {
  const fromWindow = (event: IpcMainInvokeEvent) => {
    const win = getWindow()
    if (!win || win.isDestroyed() || event.sender !== win.webContents) {
      throw new Error('Rapid Response is for the workstation window only')
    }
  }
  const send = (channel: string, payload: unknown) => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }
  const svc = createRapidAskService(
    ev => send('rapid-ask:delta', ev),
    state => send('rapid-ask:state', state)
  )

  ipcMain.handle('rapid-ask:load', event => { fromWindow(event); return svc.load() })
  ipcMain.handle('rapid-ask:save-settings', (event, patch: unknown) => {
    fromWindow(event)
    return svc.saveSettings((patch && typeof patch === 'object' ? patch : {}) as Partial<RapidAskSettings>)
  })
  ipcMain.handle('rapid-ask:create-tab', (event, opts?: unknown) => {
    fromWindow(event)
    return svc.createTab((opts && typeof opts === 'object' ? opts : undefined) as { title?: string; model?: string; effort?: string } | undefined)
  })
  ipcMain.handle('rapid-ask:select-tab', (event, tabId: unknown) => {
    fromWindow(event)
    return svc.selectTab(String(tabId ?? ''))
  })
  ipcMain.handle('rapid-ask:rename-tab', (event, tabId: unknown, title: unknown) => {
    fromWindow(event)
    return svc.renameTab(String(tabId ?? ''), String(title ?? ''))
  })
  ipcMain.handle('rapid-ask:update-tab-model', (event, tabId: unknown, model: unknown, effort?: unknown) => {
    fromWindow(event)
    return svc.updateTabModel(String(tabId ?? ''), String(model ?? ''), typeof effort === 'string' ? effort : undefined)
  })
  ipcMain.handle('rapid-ask:clear-tab', (event, tabId: unknown) => {
    fromWindow(event)
    return svc.clearTab(String(tabId ?? ''))
  })
  ipcMain.handle('rapid-ask:delete-tab', (event, tabId: unknown) => {
    fromWindow(event)
    return svc.deleteTab(String(tabId ?? ''))
  })
  ipcMain.handle('rapid-ask:send', (event, raw: unknown) => {
    fromWindow(event)
    const req = (raw && typeof raw === 'object' ? raw : {}) as { tabId?: unknown; prompt?: unknown; regenerate?: unknown; model?: unknown; effort?: unknown }
    return svc.send({
      tabId: String(req.tabId ?? ''),
      prompt: typeof req.prompt === 'string' ? req.prompt : undefined,
      regenerate: req.regenerate === true,
      model: typeof req.model === 'string' ? req.model : undefined,
      effort: typeof req.effort === 'string' ? req.effort : undefined
    })
  })
  ipcMain.handle('rapid-ask:cancel', (event, tabId: unknown) => {
    fromWindow(event)
    return svc.cancel(String(tabId ?? ''))
  })
}
