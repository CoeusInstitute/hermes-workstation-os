import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import type { ArenaDeltaEvent, OpenRouterModelBenchmark } from '../../main/modelLab'
import { GENERAL_ROUTE, newRunId, RUN_SCHEMA, type RouteInfo, type RunJudge, type RunRecord } from '../../shared/modelLabRecord'
import { applyArenaEvent, ARENA_PROMPT_FAMILIES, buildJudgePrompt, laneOf, parseJudgeReply, resultOf, type ArenaMetricLane, type ArenaPreset } from '../../shared/modelLabUtils'
import type { VoiceLabAction } from '../../shared/voiceControl'
import { clampEffort, effortsFor, findProvider, platforms } from '../chat/models'
import { shortModel, useModelCatalog } from '../chat/ModelMenus'
import { ipcMessage } from '../ui/ipcMessage'

/** One model of the comparison. `runId` names the answer it holds, or the request it is waiting for. */
export interface Lane extends ArenaMetricLane { runId: string | null; startedAt: number | null }
/** The scoring pass: its own stream, the lanes in the order the judge saw them, and what it said. */
export interface Judging { lane: Lane | null; order: string[]; error?: string }
type Run = Omit<RunRecord, 'results'>
interface Prefs { models: string[]; efforts: Array<string | null>; judge: string; judgeEffort: string | null; autoJudge: boolean; pinned: boolean }

const PREFS_KEY = 'hermes-workstation:v1:model-lab'
const OLD_LANES_KEY = 'hermes-workstation.model-lab.lanes.v2'
const DEFAULT_MODELS = ['google/gemini-4-neon', 'deepseek/deepseek-v4.1-flash-1214', 'anthropic/claude-opus-5.5']
const SPARE_MODELS = [...DEFAULT_MODELS, 'openai/gpt-6.1-sol-pro', 'qwen/qwen4-35b-a3b', 'mistralai/mistral-5-nano-20261217', 'x-ai/grok-4.7']
const DEFAULT_JUDGE = 'openai/gpt-6.1-sol-pro' // pinned by the policy and not one of the models compared by default
export const MAX_LANES = 4
const OPENS_WITH = 3
const FLUSH_MS = 120

const read = (key: string): unknown => { try { return JSON.parse(localStorage.getItem(key) ?? 'null') } catch { return null } }
function loadPrefs(): Prefs {
  const p = (read(PREFS_KEY) ?? {}) as Partial<Prefs>
  const old = read(OLD_LANES_KEY)
  const models = (Array.isArray(p.models) ? p.models : Array.isArray(old) ? old : []).filter((m): m is string => typeof m === 'string' && m.trim() !== '').slice(0, MAX_LANES)
  // The tab opens with at least three, also after a comparison of two; a fourth that was added stays.
  for (const m of SPARE_MODELS) if (models.length < OPENS_WITH && !models.includes(m)) models.push(m)
  return {
    models, efforts: Array.isArray(p.efforts) ? p.efforts : [], judge: typeof p.judge === 'string' && p.judge ? p.judge : DEFAULT_JUDGE,
    judgeEffort: typeof p.judgeEffort === 'string' ? p.judgeEffort : null, autoJudge: p.autoJudge !== false, pinned: p.pinned !== false
  }
}

export const toast = (detail: string) => window.dispatchEvent(new CustomEvent('hw:toast', { detail }))
const staleNote = (files: string[]) => `${files.join(' and ')} could not be updated, probably open in another program. The next save updates ${files.length > 1 ? 'them' : 'it'}.`
export const effortLabel = (s: string) => (s === 'xhigh' ? 'Extra high' : s.charAt(0).toUpperCase() + s.slice(1))
/** What a lane is called: its model, the thinking level if one is set, and a number when two would read the same. */
export function laneNames(lanes: ReadonlyArray<Pick<ArenaMetricLane, 'model' | 'effort'>>): string[] {
  const base = lanes.map(l => `${shortModel(l.model)}${l.effort ? ` · ${effortLabel(l.effort)}` : ''}`)
  return base.map((n, i) => (base.indexOf(n) === i ? n : `${n} (${base.slice(0, i + 1).filter(x => x === n).length})`))
}
export const answered = (l: ArenaMetricLane) => l.status === 'done' && l.text.trim() !== ''

const uid = () => Math.random().toString(36).slice(2, 8)
const newLane = (model: string, effort: string | null = null): Lane => ({ laneId: `lane-${uid()}`, model, effort, status: 'idle', text: '', reasoning: '', samples: [], runId: null, startedAt: null })
const blank = (l: Lane): Lane => ({ ...newLane(l.model, l.effort), laneId: l.laneId })
const start = (l: Lane, runId: string): Lane => ({ ...blank(l), status: 'running', runId, startedAt: Date.now() })
const cancel = (l: Lane | null | undefined) => { if (l?.status === 'running' && l.runId) void window.modelLab.cancel(l.runId).catch(() => {}) }
const shuffle = <T,>(list: T[]): T[] => list.map(v => [Math.random(), v] as const).sort((a, b) => a[0] - b[0]).map(p => p[1])
const presetOf = (id: string | undefined) => ARENA_PROMPT_FAMILIES.flatMap(f => f.prompts).find(p => p.id === id)

/** State that callbacks read at once, not after the next render: streams and saves outlive the render that began them. */
function useLive<T>(initial: () => T): [T, () => T, (next: T | ((now: T) => T)) => void] {
  const [value, setValue] = useState(initial)
  const ref = useRef(value)
  const put = useCallback((next: T | ((now: T) => T)) => { ref.current = typeof next === 'function' ? (next as (now: T) => T)(ref.current) : next; setValue(ref.current) }, [])
  return [value, useCallback(() => ref.current, []), put]
}

export function useModelLab() {
  const [prefs, prefsNow, putPrefs] = useLive<Prefs>(loadPrefs)
  const [lanes, lanesNow, putLanes] = useLive<Lane[]>(() => prefs.models.map((m, i) => newLane(m, prefs.efforts[i] ?? null)))
  const [prompt, setPromptText] = useState('')
  const [system, setSystem] = useState('')
  const [route, setRoute] = useState(GENERAL_ROUTE)
  const [testId, setTestId] = useState<string>()
  /** The comparison on screen: what its answers were asked, whatever the fields say now. */
  const [shown, shownNow, putShown] = useLive<Run | null>(() => null)
  const [judging, judgingNow, putJudging] = useLive<Judging>(() => ({ lane: null, order: [] }))
  const [saveState, setSaveState] = useState<{ state: 'saving' | 'saved' | 'failed'; note?: string } | null>(null)
  const [library, setLibrary] = useState<{ dir: string; runs: RunRecord[]; unreadable: number; routes: RouteInfo[] } | null>(null)
  const [published, setPublished] = useState<Record<string, OpenRouterModelBenchmark>>({})
  const [publishedBusy, setPublishedBusy] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  /** The saved record of `shown`, whole: a model taken out of the view later stays in its file. */
  const record = useRef<RunRecord | null>(null)
  /** False once the tab is closed: what was cut off then is neither saved nor scored. */
  const open = useRef(true)

  const catalog = useModelCatalog(s => s.catalog)
  const ensureCatalog = useModelCatalog(s => s.ensure)
  const options = useModelCatalog(s => s.options)
  useEffect(() => { ensureCatalog() }, [ensureCatalog])
  const openrouter = useMemo(() => findProvider(platforms(options?.providers ?? []), 'openrouter'), [options])
  const effortsOf = useCallback((model: string) => effortsFor(model, openrouter, catalog), [openrouter, catalog])

  const setPref = useCallback((patch: Partial<Prefs>) => putPrefs(p => ({ ...p, ...patch })), [putPrefs])
  const modelKey = lanes.map(l => `${l.model}|${l.effort ?? ''}`).join(',')
  useEffect(() => {
    const now = lanesNow()
    try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...prefs, models: now.map(l => l.model), efforts: now.map(l => l.effort ?? null) })) } catch { /* storage full or off: only a convenience */ }
  }, [prefs, modelKey, lanesNow])

  const refreshLibrary = useCallback(async () => { try { setLibrary(await window.modelLab.runs()) } catch (e) { toast(`Saved comparisons could not be read: ${ipcMessage(e)}`) } }, [])
  useEffect(() => { void refreshLibrary() }, [refreshLibrary])

  const [allowed, setAllowed] = useState<ReadonlySet<string> | null>(null)
  const loadPublished = useCallback(async (force = false) => {
    setPublishedBusy(true)
    try { const data = await window.modelLab.benchmarks(lanesNow().map(l => l.model), force); setPublished(p => ({ ...p, ...data })) } catch { /* the page shows what the catalogue has */ }
    finally { setPublishedBusy(false) }
  }, [lanesNow])
  const models = lanes.map(l => l.model).join(',')
  useEffect(() => { void loadPublished() }, [models, loadPublished])
  // Unknown while the gateway starts: asked again with the next change of models, until there is an answer.
  useEffect(() => { if (!allowed) void window.modelLab.allowed().then(ids => { if (ids) setAllowed(new Set(ids)) }, () => {}) }, [models, allowed])

  // ---- streams: events are gathered and applied together, so three fast models do not redraw the page 300 times a second
  const inbox = useRef<ArenaDeltaEvent[]>([])
  const timer = useRef<number | undefined>(undefined)
  const flush = useCallback(() => {
    window.clearTimeout(timer.current)
    timer.current = undefined
    const events = inbox.current.splice(0)
    if (!events.length) return
    const after = (l: Lane) => events.reduce((lane, ev) => (ev.runId === lane.runId ? applyArenaEvent(lane, ev) : lane), l)
    if (lanesNow().some(l => events.some(ev => ev.runId === l.runId))) putLanes(ls => ls.map(after))
    if (events.some(ev => ev.runId === judgingNow().lane?.runId)) putJudging(j => ({ ...j, lane: j.lane && after(j.lane) }))
  }, [lanesNow, putLanes, judgingNow, putJudging])
  useEffect(() => {
    open.current = true
    const off = window.modelLab.onDelta(ev => { inbox.current.push(ev); timer.current ??= window.setTimeout(flush, FLUSH_MS) })
    return () => { open.current = false; off(); window.clearTimeout(timer.current); lanesNow().forEach(cancel); cancel(judgingNow().lane) }
  }, [flush, lanesNow, judgingNow])

  const running = lanes.some(l => l.status === 'running')
  const busy = running || judging.lane?.status === 'running'
  useEffect(() => {
    if (!busy) return
    setNow(Date.now())
    const id = window.setInterval(() => setNow(Date.now()), 200)
    return () => window.clearInterval(id)
  }, [busy])

  /** Waits for the last events of a request: its answer can arrive before the stream's final event does. */
  const settled = useCallback(async (find: () => Lane | null | undefined): Promise<void> => {
    for (let i = 0; i < 40; i += 1) { flush(); if (find()?.status !== 'running') return; await new Promise(r => setTimeout(r, 50)) }
  }, [flush])

  const save = useCallback(async (run: RunRecord) => {
    setSaveState({ state: 'saving' })
    try {
      const { stale } = await window.modelLab.saveRun(run)
      setSaveState({ state: 'saved' })
      if (stale.length) toast(staleNote(stale))
      void refreshLibrary()
    } catch (e) { setSaveState({ state: 'failed', note: ipcMessage(e) }); toast(`The comparison was not saved: ${ipcMessage(e)}`) }
  }, [refreshLibrary])

  const pinned = prefs.pinned
  const score = useCallback(async () => {
    const run = shownNow()
    const good = lanesNow().filter(answered)
    if (!run || !record.current || good.length < 2 || judgingNow().lane?.status === 'running') return
    const judgeModel = prefsNow().judge
    const wanted = prefsNow().judgeEffort
    const judgeEffort = wanted ? clampEffort(wanted, effortsOf(judgeModel)) : null
    const order = shuffle(good.map(l => l.laneId))
    // As they are now: a model taken out while the judge works must not shift the others' names.
    const all = laneNames(lanesNow())
    const names = new Map(lanesNow().map((l, i) => [l.laneId, all[i]]))
    const runId = `judge-${Date.now()}-${uid()}`
    putJudging({ lane: start(newLane(judgeModel, judgeEffort), runId), order })
    const mine = () => (judgingNow().lane?.runId === runId ? judgingNow().lane : null)
    let failed = ''
    try {
      await window.modelLab.run({
        runId, prompt: buildJudgePrompt(run.prompt, run.system ?? '', good, order), system: 'You are an exacting, fair evaluator. You answer with one JSON object.',
        enforcePolicy: prefsNow().pinned, lanes: [{ laneId: 'judge', model: judgeModel, ...(judgeEffort ? { reasoningEffort: judgeEffort } : { temperature: 0.2 }) }] // some providers refuse a set temperature beside thinking
      })
    } catch (e) { failed = ipcMessage(e) }
    await settled(mine)
    const lane = mine()
    if (!open.current || !lane || shownNow()?.id !== run.id || !record.current) return // closed, or another comparison took its place
    if (/^stopped$/i.test(lane.error ?? '')) { putJudging({ lane: null, order: [] }); return }
    const reply = failed || lane.status === 'error' ? null : parseJudgeReply(lane.text, order, id => names.get(id) ?? id)
    if (!reply) {
      putJudging(j => ({ ...j, lane: { ...lane, status: 'error' }, error: failed || lane.error || 'The judge did not give a score for every answer. Its reply is below; score again or choose another judge.' }))
      return
    }
    const judge: RunJudge = { model: judgeModel, ...(judgeEffort ? { effort: judgeEffort } : {}), at: new Date().toISOString(), verdict: reply.verdict, differences: reply.differences, costUsd: lane.costUsd, contestant: good.some(l => l.model === judgeModel) }
    const byResult = new Map(good.map(l => [l.runId, reply.scores[l.laneId]]))
    putLanes(ls => ls.map(l => (reply.scores[l.laneId] && byResult.has(l.runId) ? { ...l, score: reply.scores[l.laneId] } : l)))
    putShown({ ...run, judge })
    record.current = { ...record.current, judge, results: record.current.results.map(r => ({ ...r, score: byResult.get(r.resultId) })) } // one judge, one pass: an older score does not stay beside new ones
    await save(record.current)
  }, [shownNow, lanesNow, judgingNow, putJudging, putLanes, putShown, prefsNow, effortsOf, settled, save])

  const launch = useCallback(async (only?: string) => {
    const text = prompt.trim()
    if (!text) return
    const sys = system.trim()
    const before = shownNow()
    // A comparison is one prompt. When only one model runs again the others keep their answers, unless the question changed.
    const same = Boolean(only && before && before.prompt === text && (before.system ?? '') === sys && before.route === route && before.pinned === pinned)
    cancel(judgingNow().lane)
    putJudging({ lane: null, order: [] })
    setSaveState(null)
    record.current = null
    const run: Run = {
      schema: RUN_SCHEMA, id: newRunId(), at: new Date().toISOString(), route, ...(testId ? { testId } : {}), title: presetOf(testId)?.title ?? text.replace(/\s+/g, ' ').slice(0, 80),
      prompt: text, ...(sys ? { system: sys } : {}), pinned
    }
    putShown(run)
    const targets = lanesNow().filter(l => !only || l.laneId === only)
    ;(same ? targets : lanesNow()).forEach(cancel)
    const ids = new Map(targets.map(l => [l.laneId, `arena-${Date.now()}-${uid()}`]))
    // The level that is sent is the one that is saved. Answers that stay lose their scores: they are judged again as a set.
    const sent = (l: Lane) => (l.effort ? clampEffort(l.effort, effortsOf(l.model)) : null)
    putLanes(ls => ls.map(l => { const id = ids.get(l.laneId); return id ? { ...start(l, id), effort: sent(l) } : same ? { ...l, score: undefined } : blank(l) }))
    await Promise.all(targets.map(async l => {
      const runId = ids.get(l.laneId)!
      const effort = sent(l)
      const end = (error: string) => putLanes(ls => ls.map(x => (x.runId === runId && x.status === 'running' ? { ...x, status: 'error', error } : x)))
      try {
        await window.modelLab.run({ runId, prompt: text, ...(sys ? { system: sys } : {}), enforcePolicy: pinned, lanes: [{ laneId: l.laneId, model: l.model, ...(effort ? { reasoningEffort: effort } : {}) }] })
        await settled(() => lanesNow().find(x => x.runId === runId))
        end('The stream ended without its final event') // only reached by a lane that is still running
      } catch (e) { end(ipcMessage(e)) }
    }))
    // The last launch to end saves for all: one model can be started again while the others still write.
    const current = shownNow()
    if (!open.current || !current || record.current || lanesNow().some(l => l.status === 'running')) return
    // An error without a time never left this computer (no key, no gateway): it says nothing about the model. Neither does a
    // comparison in which nobody answered.
    const results = lanesNow().filter(l => l.runId && l.status !== 'idle' && !(l.status === 'error' && l.elapsedMs === undefined)).map(l => resultOf(l, l.runId!))
    if (!results.some(r => r.status === 'done' || r.status === 'empty')) return
    record.current = { ...current, results }
    await save(record.current)
    if (prefsNow().autoJudge && shownNow()?.id === current.id && !results.some(r => r.status === 'stopped')) await score()
  }, [prompt, system, route, testId, pinned, prefsNow, shownNow, putShown, judgingNow, putJudging, lanesNow, putLanes, effortsOf, settled, save, score])

  const stop = useCallback((laneId?: string) => { lanesNow().filter(l => !laneId || l.laneId === laneId).forEach(cancel); if (!laneId) cancel(judgingNow().lane) }, [lanesNow, judgingNow])

  /** An answer belongs to the model and thinking level that wrote it, so changing either clears it here (its file keeps it). */
  const setLane = useCallback((laneId: string, patch: { model?: string; effort?: string | null }) => putLanes(ls => ls.map(l => {
    if (l.laneId !== laneId) return l
    cancel(l)
    return blank({ ...l, model: patch.model ?? l.model, effort: patch.model ? null : patch.effort ?? null })
  })), [putLanes])
  /** Adds a model. With a thinking level given, a model that is already here is set to it instead; without one it is added a
   *  second time, which is how one model is compared with itself at two levels. */
  const addLane = useCallback((model: string, effort?: string | null) => putLanes(ls => {
    const same = effort !== undefined ? ls.find(l => l.model === model) : undefined
    if (same) return ls.map(l => (l === same && (l.effort ?? null) !== effort ? (cancel(l), blank({ ...l, effort })) : l))
    if (ls.length >= MAX_LANES) cancel(ls[ls.length - 1])
    return [...ls.slice(0, MAX_LANES - 1), newLane(model, effort ?? null)]
  }), [putLanes])
  const removeLane = useCallback((laneId: string) => putLanes(ls => { if (ls.length <= 2) return ls; cancel(ls.find(l => l.laneId === laneId)); return ls.filter(l => l.laneId !== laneId) }), [putLanes])

  const setPrompt = useCallback((text: string) => { setPromptText(text); setTestId(undefined) }, [])
  const usePreset = useCallback((p: ArenaPreset) => { setPromptText(p.prompt); setSystem(p.system ?? ''); setRoute(p.route ?? GENERAL_ROUTE); setTestId(p.id) }, [])

  const openRun = useCallback(async (id: string): Promise<boolean> => {
    let run: RunRecord
    try { run = await window.modelLab.openRun(id) } catch (e) { toast(`It could not be opened: ${ipcMessage(e)}`); return false }
    stop()
    const { results, ...head } = run
    record.current = run
    putShown(head)
    putJudging({ lane: null, order: [] })
    putLanes(results.map(r => ({ ...laneOf(r), laneId: `lane-${uid()}`, runId: r.resultId, startedAt: null })))
    setPromptText(run.prompt); setSystem(run.system ?? ''); setRoute(run.route); setTestId(run.testId)
    setSaveState({ state: 'saved' })
    return true
  }, [stop, putShown, putJudging, putLanes])
  const trashRun = useCallback(async (id: string) => {
    const mine = shownNow()?.id === id, kept = record.current
    if (mine) { cancel(judgingNow().lane); putJudging({ lane: null, order: [] }); record.current = null } // or its scores would write it back
    try {
      const { stale } = await window.modelLab.trashRun(id)
      toast(stale.length ? staleNote(stale) : 'Moved to the Recycle Bin')
    } catch (e) {
      if (mine) record.current = kept
      toast(`It could not be removed: ${ipcMessage(e)}`)
      return
    }
    if (mine && shownNow()?.id === id) { putShown(null); putLanes(ls => ls.map(blank)); setSaveState(null) }
    await refreshLibrary()
  }, [shownNow, putShown, putLanes, judgingNow, putJudging, refreshLibrary])

  return {
    prefs, setPref, lanes, names: laneNames(lanes), prompt, setPrompt, system, setSystem, route, setRoute, testId, usePreset, shown, judging, saveState, library, refreshLibrary, published, publishedBusy, loadPublished,
    /** False only when OpenRouter says the account may not use it. */
    knowsAccount: allowed !== null,
    canUse: useCallback((model: string) => !allowed || allowed.has(model), [allowed]),
    now, running, busy, launch, stop, score, setLane, addLane, removeLane, openRun, trashRun, effortsOf, catalog, record: useCallback(() => record.current, [])
  }
}
/** What was asked of the lab by voice, in order; the tab takes it when it is there. */
export const useLabAsk = create<{ asks: Array<{ action: VoiceLabAction; text?: string }> }>(() => ({ asks: [] }))
export type ModelLab = ReturnType<typeof useModelLab>
