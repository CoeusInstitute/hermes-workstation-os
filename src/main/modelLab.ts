import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { hermesHome } from './attach'
import { fetchOpenRouterKeyForModelLab, hermesFetchJson, sanitizeDetail } from './hermesHttp'
import { modelCatalog } from './openrouter'
import type { JobUsage } from '../shared/modelLabRecord'
import { opsPulse } from './opsPulse'

export const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions'
// A judge's prompt holds up to four whole answers; at the old 32,000 characters it was cut without a word.
const MAX_PROMPT_CHARS = 400_000
const MAX_SYSTEM_CHARS = 100_000
const MAX_LANES = 4
const MAX_CONCURRENT_RUNS = 6
const STREAM_TIMEOUT_MS = 600_000

export interface ModelLabModelStat {
  model: string
  provider: string
  calls: number
  sessions: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  cacheHitPct: number | null
  costUsd: number
  avgCostPerCallUsd: number | null
  inPolicy: boolean
  pinnedProviders: string[]
  priceIn?: number
  priceOut?: number
}

export interface ModelLabTelemetry {
  days: number
  generatedAt: number
  totalCostUsd: number
  totalCalls: number
  totalSessions: number
  totalInputTokens: number
  totalOutputTokens: number
  policyCount: number
  models: ModelLabModelStat[]
  /** Which job used which model, and spend per day (by the day the session began), from this computer's ledger. */
  jobs: JobUsage[]
  daily: Array<{ day: string; model: string; costUsd: number }>
}

export interface ArenaLaneSpec {
  laneId: string
  model: string
  temperature?: number
  topP?: number
  maxTokens?: number
  reasoningEffort?: string
}

export interface OpenRouterModelBenchmark {
  model: string
  fetchedAt: number
  intelligenceIndex?: number
  engineeringIndex?: number
  codingAgentIndex?: number
  financeIndex?: number
  strategyIndex?: number
  legalIndex?: number
  economicsIndex?: number
  healthcareIndex?: number
  latencyP50Sec?: number
  throughputP50Tps?: number
  contextLength?: string
  maxOutputTokens?: string
  inputPrice?: string
  outputPrice?: string
  cachedInputPrice?: string
  inputModalities?: string
  quantization?: string
  toolUse?: string
  caching?: string
  noPromptTraining?: string
  reasoning?: string
}

export interface ArenaRunRequest {
  runId: string
  prompt: string
  system?: string
  lanes: ArenaLaneSpec[]
  enforcePolicy?: boolean
}

export interface ArenaDeltaEvent {
  runId: string
  laneId: string
  model: string
  type: 'start' | 'reasoning' | 'delta' | 'done' | 'error'
  text?: string
  ttftMs?: number
  elapsedMs?: number
  tokensPerSec?: number
  promptTokens?: number
  completionTokens?: number
  reasoningTokens?: number
  costUsd?: number
  provider?: string
  finishReason?: string
  policyPinned?: string[]
  error?: string
}

interface PolicyRouting {
  onlyByModel: Record<string, string[]>
  ids: Set<string>
}

export async function readPolicyRouting(): Promise<PolicyRouting> {
  return opsPulse.read('openrouter:policy', 60_000, async () => {
    try {
      const raw = JSON.parse(await readFile(join(hermesHome(), 'scripts', 'openrouter_policy', 'policy.json'), 'utf8'))
      const models = raw?.models && typeof raw.models === 'object' ? raw.models : {}
      const onlyByModel: Record<string, string[]> = Object.create(null)
      const ids = new Set<string>(Object.keys(models))
      for (const [id, entry] of Object.entries<any>(models)) {
        const only = Array.isArray(entry?.only)
          ? entry.only.filter((x: unknown): x is string => typeof x === 'string' && x.trim().length > 0).map((x: string) => x.trim())
          : []
        if (only.length) onlyByModel[id] = only
      }
      return { onlyByModel, ids }
    } catch {
      return { onlyByModel: Object.create(null), ids: new Set<string>() }
    }
  })
}

let cachedOpenRouterKey: string | null = null

export function clearModelLabKeyCache(): void {
  cachedOpenRouterKey = null
}

/** Fetches OPENROUTER_API_KEY through Hermes's authenticated local single-purpose helper (never opens `.env` directly; cached in main-process RAM only). */
export async function readOpenRouterKey(): Promise<string> {
  if (process.env.OPENROUTER_API_KEY?.trim()) return process.env.OPENROUTER_API_KEY.trim()
  if (cachedOpenRouterKey) return cachedOpenRouterKey
  const val = await fetchOpenRouterKeyForModelLab().catch(() => '')
  if (val) {
    cachedOpenRouterKey = val
    return val
  }
  return ''
}

/** The models the user's OpenRouter account may use, after account provider, privacy and spending settings. Null when that cannot be
 *  read: then nothing is held back, and OpenRouter itself refuses what it must. */
export async function readAllowedModels(): Promise<string[] | null> {
  return opsPulse.read('model-lab:allowed', 600_000, async () => {
    const key = await readOpenRouterKey()
    if (!key) return null
    const reply = await fetch('https://openrouter.ai/api/v1/models/user', { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) })
    if (!reply.ok) return null
    const ids = (((await reply.json()) as { data?: Array<{ id?: unknown }> })?.data ?? []).flatMap(m => (typeof m?.id === 'string' ? [m.id] : []))
    return ids.length ? ids : null
  }, false, ids => ids !== null).catch(() => null) // a failed read is asked again, never remembered
}

export function redactArenaError(msg: string, apiKey: string): string {
  let clean = sanitizeDetail(msg)
  if (apiKey && apiKey.length >= 6) clean = clean.split(apiKey).join('[REDACTED]')
  return clean.slice(0, 500)
}

/** Aggregates cross-session model performance, cache hit rate, and spend from Hermes's read-only `state.db`. */
export function readModelTelemetryFromDb(days: number, dbFile = join(hermesHome(), 'state.db')): {
  rows: Array<{
    model: string; provider: string; calls: number; sessions: number
    inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; costUsd: number
  }>
  totalSessions: number
} {
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(dbFile, { readOnly: true })
    const cols = (t: string) => new Set(db!.prepare(`PRAGMA table_info(${t})`).all().map(c => String(c.name)))
    const sCols = cols('sessions')
    const uCols = cols('session_model_usage')
    const cutoffSec = days > 0 ? Math.floor(Date.now() / 1000) - days * 86_400 : 0
    const timeCol = sCols.has('started_at') ? 'started_at' : sCols.has('created_at') ? 'created_at' : null
    const useCutoff = cutoffSec > 0 && Boolean(timeCol)
    const whereTime = useCutoff ? `WHERE COALESCE(s.${timeCol}, 0) >= ?` : ''
    const params = useCutoff ? [cutoffSec] : []

    const totalSessions = Number(
      (db.prepare(`SELECT COUNT(*) AS n FROM sessions s ${whereTime}`).get(...params) as { n?: number } | undefined)?.n ?? 0
    )

    const sProv = sCols.has('billing_provider') ? "COALESCE(s.billing_provider, '')" : "''"
    if (uCols.has('model') && uCols.has('session_id')) {
      const charge = uCols.has('actual_cost_usd')
        ? 'CASE WHEN COALESCE(u.actual_cost_usd, 0) > 0 THEN u.actual_cost_usd ELSE COALESCE(u.estimated_cost_usd, 0) END'
        : uCols.has('estimated_cost_usd') ? 'COALESCE(u.estimated_cost_usd, 0)' : '0'
      const prov = uCols.has('billing_provider') ? `COALESCE(NULLIF(u.billing_provider, ''), ${sProv})` : sProv
      const inTok = uCols.has('input_tokens') ? 'COALESCE(u.input_tokens, 0)' : '0'
      const outTok = uCols.has('output_tokens') ? 'COALESCE(u.output_tokens, 0)' : '0'
      const cacheR = uCols.has('cache_read_tokens') ? 'COALESCE(u.cache_read_tokens, 0)' : '0'
      const cacheW = uCols.has('cache_write_tokens') ? 'COALESCE(u.cache_write_tokens, 0)' : '0'
      const calls = uCols.has('api_call_count') ? 'COALESCE(u.api_call_count, 0)' : '1'
      const sModel = sCols.has('model') ? 's.model' : "'unknown'"
      const rows = db.prepare(`
        SELECT COALESCE(NULLIF(u.model, ''), ${sModel}, 'unknown') AS model,
               ${prov} AS provider,
               SUM(${calls}) AS calls,
               COUNT(DISTINCT u.session_id) AS sessions,
               SUM(${inTok}) AS inputTokens,
               SUM(${outTok}) AS outputTokens,
               SUM(${cacheR}) AS cacheReadTokens,
               SUM(${cacheW}) AS cacheWriteTokens,
               SUM(${charge}) AS costUsd
        FROM session_model_usage u
        JOIN sessions s ON s.id = u.session_id
        ${whereTime}
        GROUP BY model, provider
        ORDER BY costUsd DESC, calls DESC
      `).all(...params) as Array<Record<string, unknown>>
      if (rows.length > 0) {
        return {
          totalSessions,
          rows: rows.map(r => ({
            model: String(r.model ?? 'unknown'),
            provider: String(r.provider ?? ''),
            calls: Number(r.calls) || 0,
            sessions: Number(r.sessions) || 0,
            inputTokens: Number(r.inputTokens) || 0,
            outputTokens: Number(r.outputTokens) || 0,
            cacheReadTokens: Number(r.cacheReadTokens) || 0,
            cacheWriteTokens: Number(r.cacheWriteTokens) || 0,
            costUsd: Number(r.costUsd) || 0
          }))
        }
      }
    }

    // Fallback to sessions table when session_model_usage is absent or empty.
    const charge = sCols.has('actual_cost_usd')
      ? 'CASE WHEN COALESCE(s.actual_cost_usd, 0) > 0 THEN s.actual_cost_usd ELSE COALESCE(s.estimated_cost_usd, 0) END'
      : sCols.has('estimated_cost_usd') ? 'COALESCE(s.estimated_cost_usd, 0)' : '0'
    const sModel = sCols.has('model') ? "COALESCE(NULLIF(s.model, ''), 'unknown')" : "'unknown'"
    const sCalls = sCols.has('api_call_count') ? 'COALESCE(s.api_call_count, 0)' : '0'
    const sIn = sCols.has('input_tokens') ? 'COALESCE(s.input_tokens, 0)' : '0'
    const sOut = sCols.has('output_tokens') ? 'COALESCE(s.output_tokens, 0)' : '0'
    const sCacheR = sCols.has('cache_read_tokens') ? 'COALESCE(s.cache_read_tokens, 0)' : '0'
    const sCacheW = sCols.has('cache_write_tokens') ? 'COALESCE(s.cache_write_tokens, 0)' : '0'
    const rows = db.prepare(`
      SELECT ${sModel} AS model,
             ${sProv} AS provider,
             SUM(${sCalls}) AS calls,
             COUNT(*) AS sessions,
             SUM(${sIn}) AS inputTokens,
             SUM(${sOut}) AS outputTokens,
             SUM(${sCacheR}) AS cacheReadTokens,
             SUM(${sCacheW}) AS cacheWriteTokens,
             SUM(${charge}) AS costUsd
      FROM sessions s
      ${whereTime}
      GROUP BY model, provider
      ORDER BY costUsd DESC, calls DESC
    `).all(...params) as Array<Record<string, unknown>>
    return {
      totalSessions,
      rows: rows.map(r => ({
        model: String(r.model ?? 'unknown'),
        provider: String(r.provider ?? ''),
        calls: Number(r.calls) || 0,
        sessions: Number(r.sessions) || 0,
        inputTokens: Number(r.inputTokens) || 0,
        outputTokens: Number(r.outputTokens) || 0,
        cacheReadTokens: Number(r.cacheReadTokens) || 0,
        cacheWriteTokens: Number(r.cacheWriteTokens) || 0,
        costUsd: Number(r.costUsd) || 0
      }))
    }
  } catch {
    return { rows: [], totalSessions: 0 }
  } finally {
    db?.close()
  }
}

/** Splits the ledger's use by job (main agent, sub-agents, each auxiliary task) and by day. Empty when it cannot be read. */
export function readUsageDetail(days: number, dbFile = join(hermesHome(), 'state.db')): Pick<ModelLabTelemetry, 'jobs' | 'daily'> {
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(dbFile, { readOnly: true })
    const cutoff = days > 0 ? Math.floor(Date.now() / 1000) - days * 86_400 : 0
    const cost = 'SUM(CASE WHEN COALESCE(u.actual_cost_usd, 0) > 0 THEN u.actual_cost_usd ELSE COALESCE(u.estimated_cost_usd, 0) END)'
    const from = 'FROM session_model_usage u JOIN sessions s ON s.id = u.session_id WHERE COALESCE(s.started_at, 0) >= ?'
    const jobs = db.prepare(`
      SELECT CASE WHEN COALESCE(u.task, '') <> '' THEN u.task WHEN s.source = 'subagent' THEN 'subagent' ELSE '' END AS job, u.model AS model,
             SUM(COALESCE(u.api_call_count, 0)) AS calls, ${cost} AS costUsd, SUM(COALESCE(u.input_tokens, 0) + COALESCE(u.cache_read_tokens, 0)) AS tokensIn,
             SUM(COALESCE(u.output_tokens, 0)) AS tokensOut, SUM(COALESCE(u.reasoning_tokens, 0)) AS tokensThinking
      ${from} GROUP BY 1, 2 ORDER BY costUsd DESC`).all(cutoff) as Array<Record<string, unknown>>
    const daily = db.prepare(`SELECT date(s.started_at, 'unixepoch', 'localtime') AS day, u.model AS model, ${cost} AS costUsd ${from} GROUP BY 1, 2 ORDER BY 1`).all(cutoff) as Array<Record<string, unknown>>
    const num = (v: unknown) => Number(v) || 0
    return {
      jobs: jobs.map(r => ({ job: String(r.job ?? ''), model: String(r.model ?? 'unknown'), calls: num(r.calls), costUsd: num(r.costUsd), tokensIn: num(r.tokensIn), tokensOut: num(r.tokensOut), tokensThinking: num(r.tokensThinking) })),
      daily: daily.filter(r => r.day).map(r => ({ day: String(r.day), model: String(r.model ?? 'unknown'), costUsd: num(r.costUsd) }))
    }
  } catch {
    return { jobs: [], daily: [] }
  } finally {
    db?.close()
  }
}

async function readModelTelemetryFromHttp(days: number): Promise<{
  rows: Array<{
    model: string; provider: string; calls: number; sessions: number
    inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; costUsd: number
  }>
  totalSessions: number
} | null> {
  try {
    const qDays = days <= 0 ? 365 : Math.min(365, Math.max(1, Math.round(days)))
    const res = await hermesFetchJson(`/api/analytics/models?days=${qDays}`, { timeoutMs: 12_000 }) as {
      models?: Array<Record<string, unknown>>
      totals?: { total_sessions?: number }
    } | null
    if (!res || !Array.isArray(res.models)) return null
    const rows = res.models.map(m => {
      const actual = Number(m.actual_cost) || 0
      const est = Number(m.estimated_cost) || 0
      return {
        model: String(m.model ?? 'unknown'),
        provider: String(m.provider ?? ''),
        calls: Number(m.api_calls) || 0,
        sessions: Number(m.sessions) || 0,
        inputTokens: Number(m.input_tokens) || 0,
        outputTokens: Number(m.output_tokens) || 0,
        cacheReadTokens: Number(m.cache_read_tokens) || 0,
        cacheWriteTokens: 0,
        costUsd: actual > 0 ? actual : est
      }
    })
    return {
      rows,
      totalSessions: Number(res.totals?.total_sessions) || rows.reduce((acc, r) => Math.max(acc, r.sessions), 0)
    }
  } catch {
    return null
  }
}

const ALLOWED_TELEMETRY_DAYS = new Set([0, 7, 30, 90, 365])

export async function loadModelLabTelemetry(days = 30, force = false): Promise<ModelLabTelemetry> {
  const cleanDays = ALLOWED_TELEMETRY_DAYS.has(days) ? days : days <= 0 ? 0 : Math.min(365, Math.max(1, Math.round(days)))
  return opsPulse.read(`model-lab:telemetry:${cleanDays}`, 30_000, async () => {
    const [rawData, catalog, policy] = await Promise.all([
      // For `days === 0` (All time), query SQLite first so history beyond 365 days is not truncated; fall back to HTTP 365d if SQLite is unavailable.
      cleanDays === 0
        ? Promise.resolve(readModelTelemetryFromDb(0)).then(dbRes => (dbRes.rows.length > 0 ? dbRes : readModelTelemetryFromHttp(365).then(h => h ?? dbRes)))
        : readModelTelemetryFromHttp(cleanDays).then(h => h ?? readModelTelemetryFromDb(cleanDays)),
      modelCatalog(force).catch(() => ({ models: [], policy: [] as string[] })),
      readPolicyRouting()
    ])
    const catById = new Map(catalog.models.map(m => [m.id, m]))
    const models: ModelLabModelStat[] = rawData.rows.map(r => {
      const cat = catById.get(r.model)
      const denom = r.inputTokens + r.cacheReadTokens
      const cacheHitPct = denom > 0 ? Math.min(100, Math.round((r.cacheReadTokens / denom) * 100)) : null
      const pinned = policy.onlyByModel[r.model] ?? []
      return {
        model: r.model,
        provider: r.provider,
        calls: r.calls,
        sessions: r.sessions,
        inputTokens: r.inputTokens,
        outputTokens: r.outputTokens,
        cacheReadTokens: r.cacheReadTokens,
        cacheWriteTokens: r.cacheWriteTokens,
        cacheHitPct,
        costUsd: r.costUsd,
        avgCostPerCallUsd: r.calls > 0 ? r.costUsd / r.calls : null,
        inPolicy: policy.ids.has(r.model),
        pinnedProviders: pinned,
        ...(cat?.in !== undefined ? { priceIn: cat.in } : {}),
        ...(cat?.out !== undefined ? { priceOut: cat.out } : {})
      }
    })
    models.sort((a, b) => b.costUsd - a.costUsd || b.calls - a.calls)
    return {
      days: cleanDays,
      generatedAt: Date.now(),
      totalCostUsd: models.reduce((s, m) => s + m.costUsd, 0),
      totalCalls: models.reduce((s, m) => s + m.calls, 0),
      totalSessions: rawData.totalSessions,
      totalInputTokens: models.reduce((s, m) => s + m.inputTokens, 0),
      totalOutputTokens: models.reduce((s, m) => s + m.outputTokens, 0),
      policyCount: policy.ids.size,
      models,
      ...readUsageDetail(cleanDays)
    }
  }, force)
}

/** Parses one SSE `data: ...` line from OpenRouter's streaming chat completions response (including reasoning deltas). */
export function parseOpenRouterSseLine(line: string): {
  delta?: string
  reasoning?: string
  done?: boolean
  provider?: string
  promptTokens?: number
  completionTokens?: number
  reasoningTokens?: number
  costUsd?: number
  finishReason?: string
  error?: string
} | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('data:')) return null
  const payload = trimmed.slice(5).trim()
  if (!payload) return null
  if (payload === '[DONE]') return { done: true }
  try {
    const json = JSON.parse(payload) as Record<string, any>
    if (json.error) {
      const errMsg = typeof json.error === 'string'
        ? json.error
        : typeof json.error?.message === 'string'
          ? json.error.message
          : JSON.stringify(json.error).slice(0, 420)
      return { error: errMsg }
    }
    const deltaObj = json.choices?.[0]?.delta
    const delta = typeof deltaObj?.content === 'string' ? deltaObj.content : undefined
    let reasoning = typeof deltaObj?.reasoning === 'string'
      ? deltaObj.reasoning
      : typeof deltaObj?.reasoning_content === 'string'
        ? deltaObj.reasoning_content
        : undefined
    if (!reasoning && Array.isArray(deltaObj?.reasoning_details)) {
      const pieces = deltaObj.reasoning_details
        .map((d: any) => (typeof d?.text === 'string' ? d.text : typeof d?.summary === 'string' ? d.summary : ''))
        .filter(Boolean)
      if (pieces.length) reasoning = pieces.join('')
    }
    const provider = typeof json.provider === 'string' && json.provider.trim() ? json.provider.trim() : undefined
    const finishRaw = json.choices?.[0]?.finish_reason
    const finishReason = typeof finishRaw === 'string' && finishRaw.trim() ? finishRaw.trim() : undefined
    const usage = json.usage && typeof json.usage === 'object' ? json.usage : null
    const promptTokens = typeof usage?.prompt_tokens === 'number' ? usage.prompt_tokens : undefined
    const completionTokens = typeof usage?.completion_tokens === 'number' ? usage.completion_tokens : undefined
    const reasoningRaw = usage?.completion_tokens_details?.reasoning_tokens
    const reasoningTokens = typeof reasoningRaw === 'number' && reasoningRaw > 0 ? reasoningRaw : undefined
    const costUsd = typeof usage?.cost === 'number' ? usage.cost : undefined
    return {
      ...(delta !== undefined ? { delta } : {}),
      ...(reasoning !== undefined && reasoning.length > 0 ? { reasoning } : {}),
      ...(provider ? { provider } : {}),
      ...(finishReason ? { finishReason } : {}),
      ...(promptTokens !== undefined ? { promptTokens } : {}),
      ...(completionTokens !== undefined ? { completionTokens } : {}),
      ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
      ...(costUsd !== undefined ? { costUsd } : {})
    }
  } catch {
    return null
  }
}

const SAFE_OR_SLUG = /^[a-z0-9][a-z0-9_.-]{0,63}\/[a-z0-9][a-z0-9_.:-]{0,95}$/i
const BENCHMARK_TTL_MS = 30 * 60_000
const BENCHMARK_ANCHOR = 'deepseek/deepseek-v4.1-flash-1214'
export const ALLOWED_REASONING_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'persistent'])

const parseNum = (raw: string | undefined): number | undefined => {
  if (!raw) return undefined
  const m = raw.match(/-?\d+(?:\.\d+)?/)
  if (!m) return undefined
  const n = Number(m[0])
  return Number.isFinite(n) ? n : undefined
}

const cleanVal = (raw: string | undefined): string | undefined => {
  if (!raw) return undefined
  const s = raw.trim()
  if (!s || s === '—' || s === '-' || /^not available$/i.test(s) || /^n\/a$/i.test(s)) return undefined
  return s
}

/** Parses OpenRouter's public server-rendered `/compare/<slugA>/<slugB>` HTML into structured per-model benchmarks & specs. */
export function parseOpenRouterCompareHtml(html: string, slugs: readonly string[]): Record<string, OpenRouterModelBenchmark> {
  const now = Date.now()
  const out: Record<string, OpenRouterModelBenchmark> = {}
  for (const s of slugs) out[s] = { model: s, fetchedAt: now }
  if (!html || !slugs.length) return out

  const chunks = html.split('data-slot="compare-data-row"').slice(1)
  for (const ch of chunks) {
    const parts = ch.split('data-slot="compare-row-label"').slice(1)
    if (parts.length < slugs.length) continue
    const labelEnd = parts[0].indexOf('</div>')
    if (labelEnd < 0) continue
    const label = parts[0]
      .slice(parts[0].indexOf('>') + 1, labelEnd)
      .replace(/<span[^>]*data-slot="compare-row-source"[^>]*>.*?<\/span>/gs, '')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim()
    if (!label) continue

    for (let i = 0; i < slugs.length; i++) {
      const p = parts[i]
      const divClose = p.indexOf('</div>')
      if (divClose < 0) continue
      const after = p.slice(divClose + 6)
      const cellEnd = after.indexOf('</div>')
      const raw = (cellEnd >= 0 ? after.slice(0, cellEnd) : after.slice(0, 220))
        .replace(/<[^>]+>/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/\s+/g, ' ')
        .trim()
      const v = cleanVal(raw)
      if (!v) continue
      const rec = out[slugs[i]]
      switch (label) {
        case 'Intelligence Index': rec.intelligenceIndex ??= parseNum(v); break
        case 'Engineering Index': rec.engineeringIndex ??= parseNum(v); break
        case 'Coding Agent Index': rec.codingAgentIndex ??= parseNum(v); break
        case 'Finance & Accounting Index': rec.financeIndex ??= parseNum(v); break
        case 'Strategy & Ops Index': rec.strategyIndex ??= parseNum(v); break
        case 'Legal Index': rec.legalIndex ??= parseNum(v); break
        case 'Economics Index': rec.economicsIndex ??= parseNum(v); break
        case 'Healthcare & Medical Index': rec.healthcareIndex ??= parseNum(v); break
        case 'Latency (p50)': rec.latencyP50Sec ??= parseNum(v); break
        case 'Throughput (p50)': rec.throughputP50Tps ??= parseNum(v); break
        case 'Context length': rec.contextLength ??= v; break
        case 'Max output tokens': rec.maxOutputTokens ??= v; break
        case 'Input': case 'Input price': rec.inputPrice ??= v; break
        case 'Output': case 'Output price': rec.outputPrice ??= v; break
        case 'Cached input': rec.cachedInputPrice ??= v; break
        case 'Input modalities': rec.inputModalities ??= v; break
        case 'Quantization': rec.quantization ??= v; break
        case 'Tool use': rec.toolUse ??= v; break
        case 'Caching': rec.caching ??= v; break
        case 'No prompt training': rec.noPromptTraining ??= v; break
        case 'Reasoning': rec.reasoning ??= v; break
      }
    }
  }
  return out
}

const benchmarkCache = new Map<string, OpenRouterModelBenchmark>()

/** Fetches and caches live OpenRouter + Artificial Analysis benchmarks for up to 4 selected models (no API key sent). */
export async function loadOpenRouterBenchmarks(rawModels: readonly string[], force = false): Promise<Record<string, OpenRouterModelBenchmark>> {
  const unique = [...new Set(rawModels.map(m => String(m ?? '').trim()).filter(m => SAFE_OR_SLUG.test(m)))].slice(0, MAX_LANES)
  const now = Date.now()
  const result: Record<string, OpenRouterModelBenchmark> = {}
  const missing: string[] = []

  for (const id of unique) {
    const cached = !force ? benchmarkCache.get(id) : undefined
    if (cached && now - cached.fetchedAt < BENCHMARK_TTL_MS) {
      result[id] = cached
    } else {
      missing.push(id)
    }
  }
  if (!missing.length) return result

  // OpenRouter SSR-renders full Artificial Analysis + p50 performance rows cleanly for 2-model compare URLs.
  const pairs: Array<[string, string]> = []
  for (let i = 0; i < missing.length; i += 2) {
    const a = missing[i]
    const b = missing[i + 1] ?? (unique.find(u => u !== a) ?? (a === BENCHMARK_ANCHOR ? 'google/gemini-4-neon' : BENCHMARK_ANCHOR))
    pairs.push([a, b])
  }

  await Promise.all(pairs.map(async ([a, b]) => {
    const key = `model-lab:compare:${a}:${b}`
    const parsed = await opsPulse.read(key, BENCHMARK_TTL_MS, async () => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 10_000)
      try {
        const url = `https://openrouter.ai/compare/${a.split('/').map(encodeURIComponent).join('/')}/${b.split('/').map(encodeURIComponent).join('/')}`
        const res = await fetch(url, {
          signal: controller.signal,
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
        })
        if (!res.ok) return {} as Record<string, OpenRouterModelBenchmark>
        const html = await res.text()
        return parseOpenRouterCompareHtml(html, [a, b])
      } catch {
        return {} as Record<string, OpenRouterModelBenchmark>
      } finally {
        clearTimeout(timer)
      }
    }, force)

    for (const id of [a, b]) {
      const rec = parsed[id]
      if (rec) {
        benchmarkCache.set(id, rec)
        if (unique.includes(id)) result[id] = rec
      }
    }
  }))

  for (const id of unique) {
    if (!result[id]) result[id] = { model: id, fetchedAt: now }
  }
  return result
}

const activeRuns = new Map<string, AbortController>()

/** Aborts every in-flight Model Lab stream (called on reload, crash, window close, or quit). */
export function stopAllModelLabRuns(): void {
  for (const ac of activeRuns.values()) {
    try { ac.abort() } catch { /* ignore */ }
  }
  activeRuns.clear()
}

export function registerModelLabIpc(ipcMain: IpcMain, getWindow: () => BrowserWindow | null): void {
  const fromWindow = (event: IpcMainInvokeEvent) => {
    const win = getWindow()
    if (!win || win.isDestroyed() || event.sender !== win.webContents) throw new Error('Model Lab is for the workstation window only')
  }
  const emit = (ev: ArenaDeltaEvent) => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send('model-lab:delta', ev)
  }

  ipcMain.handle('model-lab:telemetry', (event, days?: unknown, force?: unknown) => {
    fromWindow(event)
    const n = typeof days === 'number' && Number.isFinite(days) ? days : 30
    return loadModelLabTelemetry(n, force === true)
  })

  ipcMain.handle('model-lab:benchmarks', (event, models?: unknown, force?: unknown) => {
    fromWindow(event)
    const list = Array.isArray(models) ? models.filter((m): m is string => typeof m === 'string') : []
    return loadOpenRouterBenchmarks(list, force === true)
  })

  ipcMain.handle('model-lab:allowed', event => { fromWindow(event); return readAllowedModels() })

  ipcMain.handle('model-lab:cancel', (event, runId: unknown) => {
    fromWindow(event)
    if (typeof runId !== 'string') return false
    const ac = activeRuns.get(runId)
    if (!ac) return false
    ac.abort()
    activeRuns.delete(runId)
    return true
  })

  ipcMain.handle('model-lab:run', async (event, raw: unknown) => {
    fromWindow(event)
    const req = (raw ?? {}) as Partial<ArenaRunRequest>
    const runId = typeof req.runId === 'string' && req.runId.trim() ? req.runId.trim().slice(0, 64) : ''
    const prompt = typeof req.prompt === 'string' ? req.prompt.trim() : ''
    const system = typeof req.system === 'string' ? req.system.trim() : ''
    const lanes = Array.isArray(req.lanes) ? req.lanes.slice(0, MAX_LANES) : []
    if (!runId || !prompt || lanes.length === 0) throw new Error('Prompt and at least one model are required')

    // Refused, never cut: a shortened question would be saved and judged as if it had been asked whole.
    if (prompt.length > MAX_PROMPT_CHARS) throw new Error(`The prompt is longer than ${MAX_PROMPT_CHARS.toLocaleString('en-US')} characters`)
    if (system.length > MAX_SYSTEM_CHARS) throw new Error(`The system instruction is longer than ${MAX_SYSTEM_CHARS.toLocaleString('en-US')} characters`)

    const existing = activeRuns.get(runId)
    if (existing) {
      try { existing.abort() } catch { /* ignore */ }
      activeRuns.delete(runId)
    }
    if (activeRuns.size >= MAX_CONCURRENT_RUNS) {
      throw new Error('Too many Prompt Arena runs active at once. Stop an existing run first.')
    }

    // Registered before anything is waited for, so a stop that comes at once finds it.
    const controller = new AbortController()
    activeRuns.set(runId, controller)
    const timeout = setTimeout(() => controller.abort('timeout'), STREAM_TIMEOUT_MS)
    const enforcePolicy = req.enforcePolicy !== false
    let apiKey = ''
    let policy: Awaited<ReturnType<typeof readPolicyRouting>>

    const messages: Array<{ role: 'system' | 'user'; content: string }> = [
      ...(system ? [{ role: 'system' as const, content: system }] : []),
      { role: 'user' as const, content: prompt }
    ]

    const runLane = async (laneRaw: unknown, idx: number): Promise<void> => {
      const lane = (laneRaw && typeof laneRaw === 'object' ? laneRaw : {}) as Partial<ArenaLaneSpec>
      const model = typeof lane.model === 'string' ? lane.model.trim() : ''
      const laneId = typeof lane.laneId === 'string' && lane.laneId.trim() ? lane.laneId.trim() : `lane-${idx + 1}`
      if (!model) {
        emit({ runId, laneId, model: '', type: 'error', error: 'No model selected' })
        return
      }
      const pinned = enforcePolicy ? policy.onlyByModel[model] : undefined
      const started = Date.now()
      let firstTokenAt: number | null = null
      let provider: string | undefined
      let finishReason: string | undefined
      let promptTokens: number | undefined
      let completionTokens: number | undefined
      let reasoningTokens: number | undefined
      let costUsd: number | undefined
      let chunkChars = 0

      emit({ runId, laneId, model, type: 'start', ...(pinned?.length ? { policyPinned: pinned } : {}) })
      try {
        const rawEffort = typeof lane.reasoningEffort === 'string' ? lane.reasoningEffort.trim().toLowerCase() : ''
        const effort = ALLOWED_REASONING_EFFORTS.has(rawEffort) ? rawEffort : ''
        const reasoningParam = effort === 'none'
          ? { enabled: false }
          : effort
            ? { effort: effort === 'persistent' ? 'high' : effort }
            : undefined
        const body: Record<string, unknown> = {
          model,
          messages,
          stream: true,
          usage: { include: true },
          stream_options: { include_usage: true },
          ...(typeof lane.temperature === 'number' && Number.isFinite(lane.temperature) ? { temperature: Math.max(0, Math.min(2, lane.temperature)) } : {}),
          ...(typeof lane.topP === 'number' && Number.isFinite(lane.topP) ? { top_p: Math.max(0.05, Math.min(1, lane.topP)) } : {}),
          // Omit max_tokens by default so OpenRouter lets each model use its native output ceiling.
          ...(typeof lane.maxTokens === 'number' && Number.isFinite(lane.maxTokens) && lane.maxTokens > 0 ? { max_tokens: Math.round(lane.maxTokens) } : {}),
          ...(reasoningParam ? { reasoning: reasoningParam } : {}),
          ...(pinned?.length ? { provider: { only: pinned, allow_fallbacks: false } } : {})
        }
        const res = await fetch(OPENROUTER_CHAT_URL, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
            'HTTP-Referer': 'https://github.com/CoeusInstitute/hermes-workstation-os',
            'X-Title': 'Hermes Workstation OS Model Lab'
          },
          body: JSON.stringify(body)
        })
        if (!res.ok) {
          const text = await res.text().catch(() => '')
          let detail = `OpenRouter HTTP ${res.status}`
          try {
            const parsed = JSON.parse(text)
            if (parsed?.error?.message) detail = String(parsed.error.message)
          } catch { if (text.trim()) detail = `${detail}: ${text.trim().slice(0, 420)}` }
          emit({ runId, laneId, model, type: 'error', elapsedMs: Date.now() - started, error: redactArenaError(detail, apiKey) })
          return
        }
        if (!res.body) {
          emit({ runId, laneId, model, type: 'error', elapsedMs: Date.now() - started, error: 'Empty response stream' })
          return
        }
        const reader = res.body.getReader()
        const dec = new TextDecoder()
        let buf = ''
        let reachedEof = false
        let failedInline = false
        let hadReasoningStream = false
        const processLines = (lines: string[]) => {
          for (const line of lines) {
            const parsed = parseOpenRouterSseLine(line)
            if (!parsed) continue
            if (parsed.error) {
              failedInline = true
              emit({ runId, laneId, model, type: 'error', elapsedMs: Date.now() - started, error: redactArenaError(parsed.error, apiKey) })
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
              emit({
                runId, laneId, model, type: 'reasoning', text: parsed.reasoning,
                elapsedMs: Date.now() - started,
                ...(provider ? { provider } : {})
              })
            }
            if (parsed.delta) {
              if (firstTokenAt === null) firstTokenAt = Date.now()
              chunkChars += parsed.delta.length
              emit({
                runId, laneId, model, type: 'delta', text: parsed.delta,
                ttftMs: firstTokenAt - started,
                elapsedMs: Date.now() - started,
                ...(provider ? { provider } : {})
              })
            }
          }
          return true
        }
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) {
              reachedEof = true
              break
            }
            buf += dec.decode(value, { stream: true })
            const lines = buf.split('\n')
            buf = lines.pop() ?? ''
            if (!processLines(lines)) return
          }
          buf += dec.decode()
          if (buf.trim()) {
            if (!processLines(buf.split('\n'))) return
          }
        } finally {
          if (!reachedEof) await reader.cancel().catch(() => {})
          reader.releaseLock()
        }
        if (failedInline) return
        const elapsedMs = Date.now() - started
        const ttftMs = firstTokenAt !== null ? firstTokenAt - started : elapsedMs
        // Reasoning models generate hidden thinking tokens before the first visible character arrives; dividing total completion tokens by (elapsed - ttft) inflates tok/s artificially, so measure reasoning runs over total elapsed time.
        const genSec = reasoningTokens || hadReasoningStream
          ? Math.max(0.05, elapsedMs / 1000)
          : Math.max(0.05, (elapsedMs - ttftMs) / 1000)
        const approxOutTokens = completionTokens ?? Math.round(chunkChars / 4)
        const tokensPerSec = approxOutTokens > 0 ? Math.round((approxOutTokens / genSec) * 10) / 10 : undefined
        emit({
          runId, laneId, model, type: 'done',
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
      } catch (err) {
        const aborted = controller.signal.aborted
        emit({
          runId, laneId, model, type: 'error',
          elapsedMs: Date.now() - started,
          error: aborted ? (controller.signal.reason === 'timeout' ? `No finished answer within ${STREAM_TIMEOUT_MS / 60_000} minutes` : 'Stopped') : redactArenaError(String((err as Error)?.message ?? err), apiKey)
        })
      }
    }

    try {
      apiKey = (await readOpenRouterKey()) || ''
      if (!apiKey) throw new Error('OPENROUTER_API_KEY is not available from Hermes')
      policy = await readPolicyRouting()
      await Promise.all(lanes.map((lane, idx) => runLane(lane, idx)))
      return { ok: true, runId }
    } finally {
      clearTimeout(timeout)
      if (activeRuns.get(runId) === controller) activeRuns.delete(runId)
    }
  })
}
