/** What Model Lab saves. One JSON file per comparison is the source; the flat table and the written summary are rebuilt from
 *  those files, so they never disagree with them. Pure: main does the reading and writing (`src/main/modelLabRuns.ts`). */

export const RUN_SCHEMA = 1
/** A run's id is its file name: UTC date and time, then a few random characters. */
export const RUN_ID = /^\d{8}-\d{6}-[a-z0-9]{4,12}$/
export const GENERAL_ROUTE = 'general'
const ROUTE = /^[A-Za-z0-9_.-]{1,80}$/

export const newRunId = (now = new Date(), tail = Math.random().toString(36).slice(2, 8).padEnd(6, '0')): string =>
  `${now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}-${tail}`

/** Cumulative: milliseconds since the request, characters of thinking, characters of answer. */
export type Sample = [number, number, number]
/** `empty`: the model finished without a word of answer. `stopped`: the user stopped it, so it says nothing about the model. */
export type ResultStatus = 'done' | 'empty' | 'failed' | 'stopped'

export const JUDGE_CRITERIA = ['accuracy', 'instructions', 'reasoning', 'clarity'] as const
export type JudgeCriterion = (typeof JUDGE_CRITERIA)[number]
export type JudgeScore = Partial<Record<JudgeCriterion, number>> & { overall: number; strength?: string; weakness?: string }

export interface RunResult {
  /** Unique per answer. A retry of one model carries the other answers into a new run under their old ids, so they count once. */
  resultId: string
  model: string
  /** Thinking level that was sent; `default` when none was. */
  effort: string
  status: ResultStatus
  provider?: string
  pinned?: string[]
  totalMs?: number
  /** Time to the first character of the answer (thinking excluded). */
  firstWordMs?: number
  tokensPerSec?: number
  tokensIn?: number
  /** All output tokens, thinking included. */
  tokensOut?: number
  tokensThinking?: number
  costUsd?: number
  finishReason?: string
  error?: string
  score?: JudgeScore
  answer: string
  thinking?: string
  timeline?: Sample[]
}

export interface RunJudge { model: string; /** Thinking level that was sent; absent when none was. */ effort?: string; at: string; verdict?: string; differences?: string[]; costUsd?: number; /** The judge also answered. */ contestant: boolean }

export interface RunRecord {
  schema: number
  id: string
  at: string
  /** The Hermes route this test stands for (`main`, `auxiliary.compression`, `delegation.Research`), or `general`. */
  route: string
  testId?: string
  title: string
  prompt: string
  system?: string
  /** Whether each model was held to the provider the routing policy names. */
  pinned: boolean
  judge?: RunJudge
  results: RunResult[]
}

const isObj = (v: unknown): v is Record<string, any> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** Reads a record from the window or from disk: null unless every field the table and summary rely on is usable. */
export function checkRun(raw: unknown): RunRecord | null {
  if (!isObj(raw) || raw.schema !== RUN_SCHEMA || typeof raw.id !== 'string' || !RUN_ID.test(raw.id)) return null
  if (typeof raw.at !== 'string' || Number.isNaN(Date.parse(raw.at)) || typeof raw.route !== 'string' || !ROUTE.test(raw.route)) return null
  if (typeof raw.title !== 'string' || typeof raw.prompt !== 'string' || !Array.isArray(raw.results) || !raw.results.length || raw.results.length > 4) return null
  if (raw.judge !== undefined && (!isObj(raw.judge) || typeof raw.judge.model !== 'string')) return null
  const fine = raw.results.every(r => isObj(r) && typeof r.resultId === 'string' && typeof r.model === 'string' && typeof r.effort === 'string' && typeof r.answer === 'string'
    && ['done', 'empty', 'failed', 'stopped'].includes(r.status) && (r.score === undefined || (isObj(r.score) && isNum(r.score.overall))))
  return fine ? (raw as RunRecord) : null
}

/** A run without its long texts: what the window's list and standings need. */
export const lightRun = (run: RunRecord): RunRecord => ({
  ...run, prompt: run.prompt.slice(0, 280), system: undefined,
  results: run.results.map(r => ({ ...r, answer: '', thinking: undefined, timeline: undefined }))
})

/** At most `max` points of a timeline, always keeping the last one and the moment the answer began. */
export function thinTimeline(samples: readonly Sample[], max = 80): Sample[] {
  if (samples.length <= max) return [...samples]
  const keep = new Set([0, samples.length - 1, samples.findIndex(s => s[2] > 0)])
  for (let i = 0; i < max - 3; i += 1) keep.add(Math.round((i * (samples.length - 1)) / (max - 4)))
  return samples.filter((_, i) => keep.has(i))
}

// ---------------------------------------------------------------- routes

export interface RouteInfo { route: string; model: string; provider?: string; effort?: string; pinned?: string[] }
/** One job's use of one model in the ledger. `job` is '' for the main agent, `subagent`, or an auxiliary task's name. */
export interface JobUsage { job: string; model: string; calls: number; costUsd: number; tokensIn: number; tokensOut: number; tokensThinking: number }

const JOB_LABELS: Record<string, string> = {
  '': 'Main agent', subagent: 'Sub-agents', background_review: 'Post-turn review', cache_warm: 'Cache warming', memory_query_rewrite: 'Memory lookup',
  title_generation: 'Session titles', tts_audio_tags: 'Speech tags', voice_chat: 'Voice chat', triage_specifier: 'Task specifier', kanban_decomposer: 'Task splitting',
  goal_judge: 'Goal check', prompt_suggestion: 'Prompt suggestions', mcp: 'MCP', moa_reference: 'Mixture references', moa_aggregator: 'Mixture aggregator'
}
export const jobLabel = (job: string): string => {
  const words = job.replace(/_/g, ' ')
  return JOB_LABELS[job] ?? words.charAt(0).toUpperCase() + words.slice(1)
}
export const routeOfJob = (job: string): string => (job === '' ? 'main' : job === 'subagent' ? 'delegation' : `auxiliary.${job}`)
export function routeLabel(route: string): string {
  if (route === GENERAL_ROUTE) return 'General'
  if (route === 'main') return 'Main agent'
  if (route === 'delegation') return 'Sub-agents'
  const [kind, ...rest] = route.split('.')
  const name = rest.join('.')
  return kind === 'auxiliary' ? jobLabel(name) : kind === 'delegation' ? `Sub-agent: ${name}` : kind === 'fallback' ? `Fallback ${name}` : kind === 'moa' ? `Mixture ${name}` : route
}

/** Output caps Hermes puts on a call (approval/smart.py, plugins/memory/query_rewrite.py, agent/title_generator.py, read at
 *  5ed9f859d0). The lab sends none, so an answer longer than the cap would come back cut or empty in Hermes. */
export const ROUTE_CAPS: Record<string, number> = { 'auxiliary.approval': 16, 'auxiliary.memory_query_rewrite': 96, 'auxiliary.title_generation': 512 }

/** Every model choice in Hermes's config.yaml, under the name a saved run uses for it. */
export function routesOf(config: unknown): RouteInfo[] {
  const cfg = isObj(config) ? config : {}
  const out: RouteInfo[] = []
  const add = (route: string, entry: unknown, model: unknown = isObj(entry) ? entry.model : undefined, effort?: unknown) => {
    if (!isObj(entry) || typeof model !== 'string' || !model.trim() || !ROUTE.test(route)) return
    const level = effort ?? entry.reasoning_effort
    const only = entry.extra_body?.provider?.only ?? cfg.provider_routing?.models?.[model]?.only
    out.push({
      route, model: model.trim(),
      ...(typeof entry.provider === 'string' && entry.provider ? { provider: entry.provider } : {}),
      ...(typeof level === 'string' && level ? { effort: level } : {}),
      ...(Array.isArray(only) && only.length ? { pinned: only.map(String) } : {})
    })
  }
  add('main', cfg.model, cfg.model?.default, cfg.agent?.reasoning_effort)
  if (Array.isArray(cfg.fallback_providers)) cfg.fallback_providers.forEach((f: unknown, i: number) => add(`fallback.${i + 1}`, f))
  if (isObj(cfg.auxiliary)) for (const [task, entry] of Object.entries(cfg.auxiliary)) add(`auxiliary.${task}`, entry)
  add('delegation', cfg.delegation)
  const options = cfg.delegation?.backends?.model_map?.options
  if (Array.isArray(options)) for (const o of options) add(`delegation.${o?.name}`, o)
  add('moa.aggregator', cfg.moa?.aggregator)
  return out
}

// ---------------------------------------------------------------- standings

export interface Standing {
  route: string; model: string; effort: string
  answers: number; failed: number; judged: number; wins: number
  score?: number; totalMs?: number; firstWordMs?: number; costUsd?: number; tokensOut?: number
  providers: string[]; lastAt: string
}

export function median(values: Array<number | undefined>): number | undefined {
  const v = values.filter(isNum).sort((a, b) => a - b)
  if (!v.length) return undefined
  const mid = v.length >> 1
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2
}

/** The model that scored highest in a run, or null on a tie, with fewer than two scores, or while an answer has none. */
export function winnerOf(run: RunRecord): RunResult | null {
  if (run.results.some(r => r.status === 'done' && !r.score)) return null
  const scored = run.results.filter(r => r.score).sort((a, b) => b.score!.overall - a.score!.overall)
  return scored.length >= 2 && scored[0].score!.overall > scored[1].score!.overall ? scored[0] : null
}

/** OpenRouter refused it because of the account's own provider list. The model was never asked, so it is no failure of the model. */
const refused = (r: RunResult) => r.status === 'failed' && /no allowed providers/i.test(r.error ?? '')

/** How each model did on each route: middle values over its answers, best score first. Stopped and refused ones are not counted. */
export function standings(runs: readonly RunRecord[], route?: string): Standing[] {
  const latest = new Map<string, { run: RunRecord; r: RunResult }>()
  for (const run of [...runs].sort((a, b) => a.at.localeCompare(b.at))) {
    if (route && run.route !== route) continue
    // An answer carried into a later run that was never scored keeps the score it had.
    for (const r of run.results) if (r.status !== 'stopped' && !refused(r) && (r.score || !latest.get(r.resultId)?.r.score)) latest.set(r.resultId, { run, r })
  }
  const groups = new Map<string, Array<{ run: RunRecord; r: RunResult }>>()
  for (const item of latest.values()) {
    const key = [item.run.route, item.r.model, item.r.effort].join('|')
    groups.set(key, [...(groups.get(key) ?? []), item])
  }
  return [...groups.values()].map((items): Standing => {
    const good = items.filter(i => i.r.status === 'done').map(i => i.r)
    const scores = good.flatMap(r => (r.score ? [r.score.overall] : []))
    return {
      route: items[0].run.route, model: items[0].r.model, effort: items[0].r.effort,
      answers: items.length, failed: items.length - good.length, judged: scores.length,
      wins: items.filter(i => winnerOf(i.run)?.resultId === i.r.resultId).length,
      ...(scores.length ? { score: scores.reduce((s, n) => s + n, 0) / scores.length } : {}),
      totalMs: median(good.map(r => r.totalMs)), firstWordMs: median(good.map(r => r.firstWordMs)),
      costUsd: median(good.map(r => r.costUsd)), tokensOut: median(good.map(r => r.tokensOut)),
      providers: [...new Set(items.flatMap(i => (i.r.provider ? [i.r.provider] : [])))],
      lastAt: items[items.length - 1].run.at
    }
  }).sort((a, b) => a.route.localeCompare(b.route) || (b.score ?? -1) - (a.score ?? -1) || a.failed / a.answers - b.failed / b.answers || (a.costUsd ?? Infinity) - (b.costUsd ?? Infinity))
}

// ---------------------------------------------------------------- files

const CSV_COLUMNS = [
  'run_id', 'at', 'route', 'test_id', 'title', 'model', 'effort', 'provider', 'pinned', 'status', 'score', ...JUDGE_CRITERIA.map(c => `score_${c}`), 'won', 'judge_model', 'judge_effort', 'judge_is_contestant',
  'total_ms', 'first_word_ms', 'tokens_per_sec', 'tokens_in', 'tokens_out', 'tokens_thinking', 'cost_usd', 'finish_reason', 'error', 'result_id'
]
// Text that a spreadsheet would run as a formula gets a leading apostrophe: titles come from prompts and errors from providers.
const csvCell = (v: unknown): string => {
  if (v === undefined || v === null) return ''
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').replace(/^([=+\-@])/, "'$1") : String(v)
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** One row per answer in each run, oldest first. An answer carried into a later run repeats its `result_id`. */
export function resultsCsv(runs: readonly RunRecord[]): string {
  const rows = [...runs].sort((a, b) => a.at.localeCompare(b.at)).flatMap(run => {
    const won = winnerOf(run)
    return run.results.map(r => [
      run.id, run.at, run.route, run.testId, run.title, r.model, r.effort, r.provider, (r.pinned ?? []).join(' '), r.status, r.score?.overall, ...JUDGE_CRITERIA.map(c => r.score?.[c]),
      won ? won.resultId === r.resultId : undefined, run.judge?.model, run.judge && (run.judge.effort ?? 'default'), run.judge?.contestant,
      r.totalMs, r.firstWordMs, r.tokensPerSec, r.tokensIn, r.tokensOut, r.tokensThinking, r.costUsd, r.finishReason, r.error, r.resultId
    ].map(csvCell).join(','))
  })
  return [CSV_COLUMNS.join(','), ...rows].join('\n') + '\n'
}

const secs = (ms: number | undefined) => (ms === undefined ? '' : `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`)
const usd = (n: number | undefined) => (n === undefined ? '' : `$${n >= 1 ? n.toFixed(2) : +n.toPrecision(2) === 0 ? '0' : n.toFixed(Math.min(8, Math.max(2, 1 - Math.floor(Math.log10(n)))))}`)
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s+/g, ' ')

/** SUMMARY.md: what an agent reads first when it is asked which model should do which job. */
export function summaryMarkdown(opts: { runs: readonly RunRecord[]; routes: readonly RouteInfo[]; jobs: readonly JobUsage[]; dir: string; days: number; now?: Date }): string {
  const { runs, routes, jobs, dir, days } = opts
  const all = standings(runs)
  const now = new Map(routes.map(r => [r.route, r]))
  const used = (route: string) => jobs.filter(j => routeOfJob(j.job) === route).sort((a, b) => b.costUsd - a.costUsd)
  const setting = (r: RouteInfo | undefined) => (r ? `\`${r.model}\`${r.effort ? `, thinking ${r.effort}` : ''}${r.provider && r.provider !== 'openrouter' ? `, provider ${r.provider}` : ''}${r.pinned ? `, pinned to ${r.pinned.join(', ')}` : ', not pinned'}` : 'no setting of its own (follows the main agent)')
  const usage = (route: string) => used(route).map(j => `\`${j.model}\` ${j.calls} calls ${usd(j.costUsd)}`).join('; ')

  const withEvidence = [...new Set(all.map(s => s.route))].sort((a, b) => Number(a === GENERAL_ROUTE) - Number(b === GENERAL_ROUTE) || a.localeCompare(b))
  const sections = withEvidence.flatMap(route => [
    `### ${routeLabel(route)} (\`${route}\`)`, '',
    ...(route === GENERAL_ROUTE ? ['Tests that stand for no single route.', ''] : [
      `- Set now: ${setting(now.get(route))}`,
      ...(usage(route) ? [`- Ran on in the last ${days} days: ${usage(route)}`] : []),
      ...(ROUTE_CAPS[route] ? [`- Hermes caps this call at ${ROUTE_CAPS[route]} output tokens, thinking included. The lab sends no cap: a model whose output tokens below exceed it can come back cut or empty.`] : []), ''
    ]),
    '| Model | Thinking | Answers | Failed | Score /10 | Won | Total | First word | Cost | Output tokens | Served by | Last tested |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...all.filter(s => s.route === route).map(s =>
      `| ${cell(s.model)} | ${cell(s.effort)} | ${s.answers} | ${s.failed} | ${s.score === undefined ? '' : `${s.score.toFixed(1)} (${s.judged})`} | ${s.wins} | ${secs(s.totalMs)} | ${secs(s.firstWordMs)} | ${usd(s.costUsd)} | ${s.tokensOut === undefined ? '' : Math.round(s.tokensOut)} | ${cell(s.providers.join(', '))} | ${s.lastAt.slice(0, 10)} |`),
    ''
  ])
  const tested = new Set(withEvidence)
  const gaps = [...new Set([...routes.map(r => r.route), ...jobs.map(j => routeOfJob(j.job))])].filter(r => !tested.has(r))
    .map(route => ({ route, cost: used(route).reduce((s, j) => s + j.costUsd, 0) })).sort((a, b) => b.cost - a.cost)

  return [
    '# Model Lab results', '',
    `Written by Hermes Workstation at ${(opts.now ?? new Date()).toISOString()} from ${runs.length} saved comparison${runs.length === 1 ? '' : 's'}. Rebuilt after every save; do not edit.`, '',
    '## How to use this for a routing review', '',
    `1. Each section below is one Hermes route: what is set, what it really ran on, and how the tested models did. \`Total\`, \`First word\`, \`Cost\` and \`Output tokens\` are medians; \`Score\` is the mean, with the number of scored answers in brackets.`,
    `2. \`${dir}\\results.csv\` has one row per answer. \`${dir}\\runs\\<run_id>.json\` has the full prompt, system text, answers, thinking, timeline and the judge's reasons.`,
    '3. Compare models within the same `run_id`: only those answered the same prompt. Fewer than three answers is a hint, not a finding. Count each `result_id` once.',
    '4. Scores come from an AI judge that saw the answers in random order without model names. Check `judge_is_contestant`: a judge scoring its own answer is weak evidence.',
    '5. The settings here were read when this file was written. Read `config.yaml` again before proposing a change, and compare "set now" with "ran on": a difference means the setting changed in that time or is not taking effect.',
    '6. A model change also requires updating any provider pin in config; propose changes to the user before writing any.', '',
    '## Tested routes', '',
    ...(sections.length ? sections : ['None yet.', '']),
    '## Routes without a test', '',
    ...(gaps.length ? [
      `| Route | Set now | Ran on, last ${days} days |`, '|---|---|---|',
      ...gaps.map(g => `| ${routeLabel(g.route)} (\`${g.route}\`) | ${setting(now.get(g.route))} | ${usage(g.route)} |`)
    ] : ['None.']), ''
  ].join('\n')
}
