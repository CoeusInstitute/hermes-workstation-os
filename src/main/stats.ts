import { statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { isPeerNoiseSession, parseControlAuditLines, parsePeerEnvelope, type PeerAuditMark } from '../shared/peerJobs'
import { collectSessionFiles, EMPTY_STORED_FILES, type SessionFile, type SessionFileRow, type StoredSessionFiles } from '../shared/sessionFiles'
import type { SessionCostBreakdown, SessionCostModelRow } from '../shared/types'
import { hermesHome } from './attach'

const isExistingLocalFile = (filePath: string): boolean => {
  try { return statSync(filePath).isFile() } catch { return false }
}

const dbPath = () => join(hermesHome(), 'state.db')

// Only voice and cache warming use the same per-call writer as main turns. All other
// named tasks are independent usage, including work performed after a turn ends.
function costCte(db: DatabaseSync, single: boolean): { cte: string; session: Set<string>; usage: Set<string>; hasTasks: boolean; charge: string } {
  const columns = (table: string) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => String(c.name)))
  const session = columns('sessions')
  const usage = columns('session_model_usage')
  const hasTasks = ['session_id', 'estimated_cost_usd', 'task'].every(k => usage.has(k))
  const hasCalls = hasTasks && session.has('api_call_count') && usage.has('api_call_count')
  const charge = usage.has('actual_cost_usd')
    ? 'CASE WHEN u.actual_cost_usd > 0 THEN u.actual_cost_usd ELSE u.estimated_cost_usd END'
    : 'u.estimated_cost_usd'
  // Compression copies model_config. A fork marker matters only on the edge it names.
  const marker = (name: string) => session.has('model_config')
    ? `(CASE WHEN json_valid(model_config) THEN json_extract(model_config, '$._${name}_from') END IS parent_session_id AND parent_session_id IS NOT NULL)` : '0'
  const worker = [session.has('source') && "source IS 'subagent'", session.has('created_source') && "created_source IS 'subagent'", marker('delegate')].filter(Boolean).join(' OR ')
  // UNION (not UNION ALL) terminates cycles and counts each descendant once, even after compression.
  const cte = `
WITH RECURSIVE edges AS NOT MATERIALIZED (
  SELECT id, parent_session_id AS parent, end_reason, (${worker}) AS worker,
    (${marker('branched')} OR ${marker('reset')} ${session.has('source') ? "OR source IS 'tool'" : ''}) AS separate,
    ${marker('delegate')} AS delegated FROM sessions
), lineage(root, id) AS (
  SELECT id, id FROM sessions ${single ? 'WHERE id = ?' : ''}
  UNION
  SELECT l.root, p.id FROM lineage l JOIN edges c ON c.id = l.id JOIN edges p ON p.id = c.parent
  WHERE p.end_reason = 'compression' AND NOT c.separate AND NOT c.delegated AND (NOT c.worker OR p.worker)
), tree(root, id) AS (
  SELECT root, id FROM lineage
  UNION
  SELECT t.root, ch.id FROM tree t JOIN edges ch ON ch.parent = t.id
  WHERE ch.worker AND NOT ch.separate
), charges AS (
  SELECT t.root, t.id, l.id IS NULL AS child, s.actual_cost_usd AS actual, s.estimated_cost_usd AS estimate,
         ${hasCalls ? 's.api_call_count' : 'NULL'} AS calls,
         ${hasTasks ? `COALESCE(u.task, '') AS task, ${charge} AS amount, ${hasCalls ? 'u.api_call_count' : 'NULL'} AS count_delta` : "'' AS task, NULL AS amount, NULL AS count_delta"}
  FROM tree t JOIN sessions s ON s.id = t.id
  LEFT JOIN lineage l ON l.root = t.root AND l.id = t.id
  ${hasTasks ? 'LEFT JOIN session_model_usage u ON u.session_id = t.id' : ''}
), nodes AS (
  SELECT root, id, child, actual, estimate, calls,
    SUM(count_delta) FILTER (WHERE task IN ('', 'voice_chat', 'cache_warm')) AS recorded,
    SUM(amount) FILTER (WHERE task IN ('', 'voice_chat', 'cache_warm')) AS per_call,
    COALESCE(SUM(amount) FILTER (WHERE task IN ('voice_chat', 'cache_warm')), 0) AS routed,
    COALESCE(SUM(amount) FILTER (WHERE task NOT IN ('', 'voice_chat', 'cache_warm')), 0) AS extra
  FROM charges GROUP BY root, id
), billed AS (
  SELECT *, COALESCE(actual,
    CASE WHEN recorded >= calls AND recorded > 0 THEN per_call ELSE estimate END,
    per_call, 0) AS own FROM nodes
)`
  return { cte, session, usage, hasTasks, charge }
}

function costSql(db: DatabaseSync, single: boolean): string {
  const { cte } = costCte(db, single)
  return `${cte}
SELECT root AS id, SUM(own + extra) AS total,
  SUM(CASE WHEN NOT child THEN own - MIN(own, routed) ELSE 0 END) AS main,
  SUM(CASE WHEN NOT child THEN extra + MIN(own, routed) ELSE 0 END) AS aux,
  SUM(CASE WHEN child THEN own + extra ELSE 0 END) AS subagents
FROM billed GROUP BY root`
}

const OWN_TASKS = new Set(['', 'voice_chat', 'cache_warm'])

/** Attributes per-model spend across the session's compression lineage and delegated sub-agents, reconciled to match `billed`. */
function readSessionModels(db: DatabaseSync, id: string): SessionCostModelRow[] {
  const { cte, session, usage, hasTasks, charge } = costCte(db, true)
  const modelCol = session.has('model') ? 's.model' : 'NULL'
  const provCol = session.has('billing_provider') ? 's.billing_provider' : 'NULL'
  const callCol = session.has('api_call_count') ? 's.api_call_count' : 'NULL'
  const nodeRows = db.prepare(`${cte}
SELECT b.id, b.child, b.own, b.extra, ${modelCol} AS model, ${provCol} AS provider, ${callCol} AS calls
FROM billed b JOIN sessions s ON s.id = b.id`).all(id) as Array<{
    id: string; child: number; own: number; extra: number; model: string | null; provider: string | null; calls: number | null
  }>
  if (!nodeRows.length) return []

  const usageBySession = new Map<string, Array<{ model: string; provider: string; task: string; amount: number; calls: number }>>()
  if (hasTasks && usage.has('model')) {
    const uProv = usage.has('billing_provider') ? "COALESCE(u.billing_provider, '')" : "''"
    const uCalls = usage.has('api_call_count') ? 'COALESCE(u.api_call_count, 0)' : '0'
    const rawUsage = db.prepare(`${cte}
SELECT u.session_id, COALESCE(u.model, '') AS model, ${uProv} AS provider, COALESCE(u.task, '') AS task,
       COALESCE(${charge}, 0) AS amount, ${uCalls} AS calls
FROM tree t JOIN session_model_usage u ON u.session_id = t.id`).all(id) as Array<{
      session_id: string; model: string; provider: string; task: string; amount: number; calls: number
    }>
    for (const r of rawUsage) {
      const list = usageBySession.get(r.session_id) ?? []
      list.push({ model: r.model, provider: r.provider, task: r.task, amount: Number(r.amount) || 0, calls: Number(r.calls) || 0 })
      usageBySession.set(r.session_id, list)
    }
  }

  const buckets = new Map<string, { model: string; provider?: string; role: SessionCostModelRow['role']; cost: number; calls: number; tasks: Set<string> }>()
  const add = (role: SessionCostModelRow['role'], model: string, cost: number, calls: number, provider?: string, task?: string) => {
    const name = model.trim() || 'Unknown model'
    const key = `${role}\0${name}`
    let item = buckets.get(key)
    if (!item) {
      item = { model: name, ...(provider ? { provider } : {}), role, cost: 0, calls: 0, tasks: new Set<string>() }
      buckets.set(key, item)
    }
    item.cost += cost
    item.calls += calls
    if (!item.provider && provider) item.provider = provider
    if (task) item.tasks.add(task)
  }

  for (const node of nodeRows) {
    const isChild = Boolean(node.child)
    const rows = usageBySession.get(node.id) ?? []
    const ownRows = rows.filter(r => OWN_TASKS.has(r.task))
    const extraRows = rows.filter(r => !OWN_TASKS.has(r.task))
    const fallbackModel = (node.model || '').trim() || 'Unknown model'
    const fallbackProvider = (node.provider || '').trim() || undefined

    for (const r of extraRows) {
      add(isChild ? 'subagent' : 'aux', r.model || fallbackModel, r.amount, r.calls, r.provider || fallbackProvider, r.task || undefined)
    }
    if (!extraRows.length && (Number(node.extra) || 0) > 0) {
      add(isChild ? 'subagent' : 'aux', fallbackModel, Number(node.extra), 0, fallbackProvider)
    }

    const own = Number(node.own) || 0
    const rawOwn = ownRows.reduce((sum, r) => sum + r.amount, 0)
    if (own <= 0) {
      for (const r of ownRows) {
        if (r.calls > 0) add(isChild ? 'subagent' : r.task ? 'aux' : 'main', r.model || fallbackModel, 0, r.calls, r.provider || fallbackProvider, r.task || undefined)
      }
      continue
    }
    if (rawOwn <= 0) {
      add(isChild ? 'subagent' : 'main', fallbackModel, own, Number(node.calls) || 0, fallbackProvider)
      continue
    }
    if (Math.abs(own - rawOwn) < 1e-9) {
      for (const r of ownRows) {
        add(isChild ? 'subagent' : r.task ? 'aux' : 'main', r.model || fallbackModel, r.amount, r.calls, r.provider || fallbackProvider, r.task || undefined)
      }
      continue
    }
    if (own > rawOwn) {
      for (const r of ownRows) {
        add(isChild ? 'subagent' : r.task ? 'aux' : 'main', r.model || fallbackModel, r.amount, r.calls, r.provider || fallbackProvider, r.task || undefined)
      }
      const recordedCalls = ownRows.reduce((sum, r) => sum + r.calls, 0)
      const remCalls = Math.max(0, (Number(node.calls) || 0) - recordedCalls)
      add(isChild ? 'subagent' : 'main', fallbackModel, own - rawOwn, remCalls, fallbackProvider)
      continue
    }
    // own < rawOwn (e.g. billed actual_cost_usd below per-call estimate): preserve costSql's exact main/aux/subagent totals.
    if (isChild) {
      const scale = own / rawOwn
      for (const r of ownRows) add('subagent', r.model || fallbackModel, r.amount * scale, r.calls, r.provider || fallbackProvider, r.task || undefined)
    } else {
      const routedRows = ownRows.filter(r => r.task !== '')
      const mainRows = ownRows.filter(r => r.task === '')
      const rawRouted = routedRows.reduce((sum, r) => sum + r.amount, 0)
      const rawMain = mainRows.reduce((sum, r) => sum + r.amount, 0)
      const allocAux = Math.min(own, rawRouted)
      const allocMain = Math.max(0, own - allocAux)
      const auxScale = rawRouted > 0 ? allocAux / rawRouted : 0
      for (const r of routedRows) add('aux', r.model || fallbackModel, r.amount * auxScale, r.calls, r.provider || fallbackProvider, r.task)
      if (rawMain > 0) {
        const mainScale = allocMain / rawMain
        for (const r of mainRows) add('main', r.model || fallbackModel, r.amount * mainScale, r.calls, r.provider || fallbackProvider)
      } else if (allocMain > 0) {
        add('main', fallbackModel, allocMain, 0, fallbackProvider)
      }
    }
  }

  return [...buckets.values()]
    .filter(item => item.cost > 0 || item.calls > 0)
    .sort((a, b) => (b.cost - a.cost) || (b.calls - a.calls) || a.model.localeCompare(b.model))
    .map(item => ({
      model: item.model,
      ...(item.provider ? { provider: item.provider } : {}),
      role: item.role,
      cost: item.cost,
      calls: item.calls,
      ...(item.tasks.size ? { tasks: [...item.tasks].sort() } : {})
    }))
}

const FIGURES_SQL = `
WITH RECURSIVE chain(id, parent, depth) AS (
  SELECT id, parent_session_id, 0 FROM sessions WHERE id = ?
  UNION ALL
  SELECT s.id, s.parent_session_id, c.depth + 1 FROM sessions s JOIN chain c ON s.id = c.parent WHERE s.end_reason = 'compression' AND c.depth < 32
)
SELECT COUNT(*) AS n, SUM(COALESCE(api_call_count, 0)) AS calls, SUM(COALESCE(input_tokens, 0)) AS input,
       SUM(COALESCE(cache_read_tokens, 0)) AS cached, SUM(COALESCE(cache_write_tokens, 0)) AS written
FROM sessions WHERE id IN (SELECT id FROM chain)`

/** Share of prompt tokens served from cache, as the gateway reports it for a live session. */
export function cachePercent(input: number, cached: number, written: number): number | undefined {
  const prompt = input + cached + written
  return prompt > 0 ? Math.round((cached / prompt) * 100) : undefined
}

/** The platform a stored session runs on now. `billing_provider` keeps the platform the session started on; a later switch
 *  is recorded only in the runtime block of `model_config` (seen live after switching a session from Nous to OpenRouter). */
export function currentProvider(row: { model_config?: string | null; billing_provider?: string | null } | undefined): string | undefined {
  try {
    const runtime = JSON.parse(row?.model_config || '{}')?.gateway_runtime?.provider
    if (typeof runtime === 'string' && runtime) return runtime
  } catch { /* an unreadable config falls back to the billing column */ }
  return row?.billing_provider || undefined
}

/** Calls and cache share of a session that is only being read, from the same ledger as its cost (no attach needed). */
export function readSessionFigures(id: string, path = dbPath()): { calls?: number; cache_hit_pct?: number; provider?: string } {
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(path, { readOnly: true })
    const row = db.prepare(FIGURES_SQL).get(id) as { n: number; calls: number; input: number; cached: number; written: number } | undefined
    if (!row || row.n === 0) return {}
    const pct = cachePercent(row.input, row.cached, row.written)
    const provider = currentProvider(db.prepare('SELECT model_config, billing_provider FROM sessions WHERE id = ?').get(id) as { model_config?: string | null; billing_provider?: string | null } | undefined)
    return { calls: row.calls, ...(pct === undefined ? {} : { cache_hit_pct: pct }), ...(provider ? { provider } : {}) }
  } catch {
    return {}
  } finally {
    db?.close()
  }
}

/** Every session's total cost in USD (compression lineage + auxiliary models + sub-agents, agreeing with `readSessionCost`)
 *  in one read, for ordering the session list by cost. */
export function readSessionCosts(path = dbPath()): Record<string, number> {
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(path, { readOnly: true })
    const rows = db.prepare(costSql(db, false)).all() as Array<{ id: string; total: number | null }>
    return Object.fromEntries(rows.map(r => [r.id, r.total ?? 0]))
  } catch {
    return {}
  } finally {
    db?.close()
  }
}

/** Session cost breakdown in USD from Hermes's own ledger (main loop + auxiliary models + sub-agents across compression lineage).
 *  Open, read, close: a handle is never kept, because a long-lived reader can hold back WAL checkpoints in Hermes's database. */
export function readSessionCostBreakdown(id: string, path = dbPath()): SessionCostBreakdown | null {
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(path, { readOnly: true })
    const row = db.prepare(costSql(db, true)).get(id) as SessionCostBreakdown | undefined
    if (!row) return null
    const { total, main, aux, subagents } = row
    const models = readSessionModels(db, id)
    return { total, main, aux, subagents, ...(models.length ? { models } : {}) }
  } catch {
    return null
  } finally {
    db?.close()
  }
}

/** Session total cost in USD from Hermes's own ledger (main loop + auxiliary models + sub-agents across compression lineage). */
export function readSessionCost(id: string, path = dbPath()): number | null {
  return readSessionCostBreakdown(id, path)?.total ?? null
}

const SESSION_FILES_SQL = `
WITH RECURSIVE chain(id, parent, depth) AS (
  SELECT id, parent_session_id, 0 FROM sessions WHERE id = ?
  UNION ALL
  SELECT s.id, s.parent_session_id, c.depth + 1
  FROM sessions s JOIN chain c ON s.id = c.parent
  WHERE s.end_reason = 'compression' AND c.depth < 32
)
SELECT m.id AS row_id, m.role, m.content, m.display_kind, m.timestamp, s.cwd
FROM chain c
CROSS JOIN messages m ON m.session_id = c.id
JOIN sessions s ON s.id = c.id
WHERE (m.active = 1 OR m.compacted = 1)
  AND m.role IN ('user', 'assistant')
  AND m.content IS NOT NULL
  AND (
    m.content LIKE '%@image:%' OR m.content LIKE '%@file:%'
    OR m.content LIKE '%MEDIA:%' OR m.content LIKE '%::preview{%'
    OR m.content LIKE '%image_url:%' OR m.content LIKE '%![%'
  )
ORDER BY c.depth DESC, m.id ASC`

const SESSION_MAX_ROW_SQL = `
WITH RECURSIVE chain(id, parent, depth) AS (
  SELECT id, parent_session_id, 0 FROM sessions WHERE id = ?
  UNION ALL
  SELECT s.id, s.parent_session_id, c.depth + 1
  FROM sessions s JOIN chain c ON s.id = c.parent
  WHERE s.end_reason = 'compression' AND c.depth < 32
)
SELECT COALESCE(MAX(m.id), 0) AS max_id, COALESCE(MAX(m.timestamp), 0) AS max_ts
FROM chain c CROSS JOIN messages m ON m.session_id = c.id
WHERE m.active = 1 OR m.compacted = 1`

/** Every user-uploaded and Hermes-generated file across the whole session (including older pages and compacted turns,
 *  excluding rewound rows and sources). Open, read, close per call — never holds a handle on state.db. */
export function readSessionFiles(id: string, path = dbPath()): StoredSessionFiles {
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(path, { readOnly: true })
    const maxRow = db.prepare(SESSION_MAX_ROW_SQL).get(id) as { max_id?: number; max_ts?: number } | undefined
    const maxRowId = typeof maxRow?.max_id === 'number' ? maxRow.max_id : 0
    const maxTimestamp = typeof maxRow?.max_ts === 'number' ? maxRow.max_ts : 0
    const rawRows = db.prepare(SESSION_FILES_SQL).all(id) as Array<{
      row_id: number; role: string; content: string; display_kind?: string | null; timestamp?: number | null; cwd?: string | null
    }>
    const rows: SessionFileRow[] = rawRows.map(r => ({
      row_id: r.row_id,
      role: r.role,
      text: r.content,
      ...(r.display_kind ? { display_kind: r.display_kind } : {}),
      ...(typeof r.timestamp === 'number' ? { timestamp: r.timestamp } : {}),
      ...(r.cwd ? { cwd: r.cwd } : {})
    }))
    const collected = collectSessionFiles(rows)
    const keepExisting = (list: SessionFile[]) => list.filter(f => isExistingLocalFile(f.path))
    return {
      uploaded: keepExisting(collected.uploaded),
      generated: keepExisting(collected.generated),
      maxRowId,
      maxTimestamp
    }
  } catch {
    return EMPTY_STORED_FILES
  } finally {
    db?.close()
  }
}

export interface PeerSessionMeta {
  from?: string
  firstBody?: string
  isNoise: boolean
}

/** Reads origin (`from=<name>`), unwrapped body, and health/benchmark noise flag for recent `api_server` sessions.
 *  Open, read, close per call — never holds a handle on state.db. */
export function readPeerSessionMeta(path = dbPath()): Record<string, PeerSessionMeta> {
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(path, { readOnly: true })
    const rows = db.prepare(`
      SELECT s.id, s.title,
        (SELECT m.content FROM messages m
         WHERE m.session_id = s.id AND m.role = 'user'
         ORDER BY m.id ASC LIMIT 1) AS first_msg
      FROM sessions s
      WHERE s.source = 'api_server' AND COALESCE(s.archived, 0) = 0 AND COALESCE(s.hidden, 0) = 0
      ORDER BY COALESCE(s.last_activity_at, s.started_at) DESC
      LIMIT 200
    `).all() as Array<{ id: string; title?: string | null; first_msg?: string | null }>
    const out: Record<string, PeerSessionMeta> = {}
    for (const row of rows) {
      if (!row?.id) continue
      const rawMsg = typeof row.first_msg === 'string' ? row.first_msg : ''
      const env = parsePeerEnvelope(rawMsg)
      out[row.id] = {
        ...(env.from ? { from: env.from } : {}),
        ...(env.body ? { firstBody: env.body } : {}),
        isNoise: isPeerNoiseSession({ title: row.title, firstMessage: rawMsg, kind: env.kind })
      }
    }
    return out
  } catch {
    return {}
  } finally {
    db?.close()
  }
}

/** Reads peer steer/answer audit marks from `<hermesHome>/peerlink/control-audit.jsonl` cleanly without any file watcher. */
export async function readPeerControlAudit(filePath = join(hermesHome(), 'peerlink', 'control-audit.jsonl')): Promise<Record<string, PeerAuditMark>> {
  try {
    const raw = await readFile(filePath, 'utf8')
    return parseControlAuditLines(raw)
  } catch {
    return {}
  }
}
