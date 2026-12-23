// @vitest-environment jsdom
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/settings', () => ({ readStoredConfig: async () => CONFIG }))
vi.mock('../src/main/hermesHttp', async original => ({ ...(await original<object>()), fetchOpenRouterKeyForModelLab: () => new Promise(r => setTimeout(() => r('test-key'), 30)) }))

import { readUsageDetail, registerModelLabIpc, type ArenaDeltaEvent } from '../src/main/modelLab'
import { readRuns, saveRun } from '../src/main/modelLabRuns'
import { bestValue, DotRows, fillDays, fmtUsd, niceStep, placeLabels } from '../src/renderer/viewport/ModelLabCharts'
import { byJob } from '../src/renderer/viewport/ModelLabViews'
import { useModelCatalog } from '../src/renderer/chat/ModelMenus'
import { laneNames, useModelLab } from '../src/renderer/viewport/useModelLab'
import { checkRun, newRunId, resultsCsv, routeOfJob, routesOf, RUN_ID, standings, summaryMarkdown, thinTimeline, winnerOf, type RunRecord, type RunResult, type Sample } from '../src/shared/modelLabRecord'
import { applyArenaEvent, ARENA_PROMPT_FAMILIES, buildComparisonReportMarkdown, buildJudgePrompt, laneOf, parseJudgeReply, resultOf, takeaway, type ArenaMetricLane } from '../src/shared/modelLabUtils'

const CONFIG = {
  model: { default: 'anthropic/claude-sonnet-5.6', provider: 'openrouter' }, agent: { reasoning_effort: 'high' },
  fallback_providers: [{ provider: 'openrouter', model: 'google/gemini-4-neon' }],
  provider_routing: { models: { 'google/gemini-4-neon': { only: ['google-ai-studio'] } } },
  auxiliary: { compression: { provider: 'openrouter', model: 'google/gemini-4-neon', reasoning_effort: 'low' }, vision: { provider: 'auto', model: '' } },
  delegation: { model: 'deepseek/deepseek-v4.1-flash-1214', backends: { model_map: { options: [{ name: 'Research', model: 'x-ai/grok-4.7' }] } } }
}
const answer = (id: string, model: string, overall: number | null, more: Partial<RunResult> = {}): RunResult =>
  ({ resultId: id, model, effort: 'default', status: 'done', totalMs: 1000, costUsd: 0.001, tokensOut: 50, answer: 'text', ...(overall === null ? {} : { score: { overall } }), ...more })
const run = (id: string, route: string, results: RunResult[], at = '2026-12-21T10:00:00.000Z'): RunRecord => ({ schema: 1, id, at, route, title: 'A test', prompt: 'Say hi', pinned: true, results })

describe('Model Lab: what is saved', () => {
  it('names every configured route, with its provider pin, and skips empty ones', () => {
    const routes = routesOf(CONFIG)
    expect(routes.map(r => r.route)).toEqual(['main', 'fallback.1', 'auxiliary.compression', 'delegation', 'delegation.Research'])
    expect(routes[0]).toMatchObject({ model: 'anthropic/claude-sonnet-5.6', effort: 'high' })
    expect(routes[2]).toMatchObject({ effort: 'low', pinned: ['google-ai-studio'] })
    expect(routesOf(null)).toEqual([])
    expect([routeOfJob(''), routeOfJob('subagent'), routeOfJob('approval')]).toEqual(['main', 'delegation', 'auxiliary.approval'])
  })

  it('refuses a record that the table and summary could not use', () => {
    const good = run('20261221-100000-abc123', 'main', [answer('a', 'm/one', 7)])
    expect(checkRun(good)).toBe(good)
    expect(newRunId()).toMatch(RUN_ID)
    for (const bad of [null, { ...good, id: '../../evil' }, { ...good, schema: 2 }, { ...good, route: 'a b' }, { ...good, at: 'soon' }, { ...good, results: [] }, { ...good, results: [{ ...good.results[0], status: 'maybe' }] }, { ...good, results: [{ ...good.results[0], score: { overall: 'high' } }] }]) expect(checkRun(bad)).toBeNull()
  })

  it('counts an answer once, leaves stopped ones out, counts empty ones as failed and gives a tie to nobody', () => {
    const a = answer('a', 'm/one', 8), b = answer('b', 'm/two', 6, { costUsd: 0.003 })
    const runs = [
      run('20261221-100000-aaaaaa', 'main', [a, b]),
      run('20261221-110000-bbbbbb', 'main', [a, answer('c', 'm/two', null, { status: 'empty', answer: '' })], '2026-12-21T11:00:00.000Z'), // `a` carried over
      run('20261221-120000-cccccc', 'main', [answer('d', 'm/one', 7), answer('e', 'm/two', 7, { costUsd: 0.001 }), answer('f', 'm/three', null, { status: 'stopped' })], '2026-12-21T12:00:00.000Z')
    ]
    const [first, second, ...rest] = standings(runs, 'main')
    expect(rest).toEqual([])
    expect(first).toMatchObject({ model: 'm/one', answers: 2, failed: 0, score: 7.5, judged: 2 })
    expect(second).toMatchObject({ model: 'm/two', answers: 3, failed: 1, score: 6.5, wins: 0, costUsd: 0.002 })
    expect(winnerOf(runs[0])?.model).toBe('m/one')
    expect(winnerOf(runs[2])).toBeNull()
  })

  it('keeps the score of an answer carried into a run that was not scored, and names no winner while an answer has no score', () => {
    const a = answer('a', 'm/one', 8), b = answer('b', 'm/two', 6)
    const runs = [run('20261221-100000-aaaaaa', 'main', [a, b]), run('20261221-110000-bbbbbb', 'main', [{ ...a, score: undefined }, answer('c', 'm/two', null)], '2026-12-21T11:00:00.000Z')]
    expect(standings(runs).map(s => [s.model, s.score, s.wins, s.answers])).toEqual([['m/one', 8, 1, 1], ['m/two', 6, 0, 2]])
    expect(winnerOf({ ...runs[0], results: [a, b, answer('c', 'm/three', null)] })).toBeNull()
  })

  it('does not hold a refusal by the account\'s provider list against the model, but does count a real failure', () => {
    const failed = (id: string, error: string) => answer(id, 'm/two', null, { status: 'failed', answer: '', error })
    const of = (error: string) => standings([run('20261221-100000-aaaaaa', 'main', [answer('a', 'm/one', 8), failed('b', error)])]).map(s => [s.model, s.failed])
    expect(of('No allowed providers are available for the selected model.')).toEqual([['m/one', 0]])
    expect(of('HTTP 502 from the provider')).toEqual([['m/one', 0], ['m/two', 1]])
  })

  it('writes a table that survives commas, quotes, line breaks and formulas', () => {
    const csv = resultsCsv([{ ...run('20261221-100000-aaaaaa', 'main', [answer('a', 'm/one', 8, { error: 'bad, "very"\nbad' })]), title: '=SUM(A1)' }])
    const lines = csv.trimEnd().split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[1]).toContain('"bad, ""very"" bad"')
    expect(lines[1]).toContain(",'=SUM(A1),")
    expect(lines[0].split(',')).toHaveLength(29)
  })

  it('says per route what is set, what ran, what was tested and what was not', () => {
    const md = summaryMarkdown({
      runs: [run('20261221-100000-aaaaaa', 'auxiliary.compression', [answer('a', 'm/one', 8), answer('b', 'm/two', 6)])], routes: routesOf(CONFIG), dir: 'C:\\lab', days: 30,
      jobs: [{ job: 'compression', model: 'google/other', calls: 12, costUsd: 3.5, tokensIn: 1, tokensOut: 1, tokensThinking: 0 }, { job: 'approval', model: 'm/x', calls: 4, costUsd: 0.2, tokensIn: 1, tokensOut: 1, tokensThinking: 0 }]
    })
    expect(md).toContain('Set now: `google/gemini-4-neon`, thinking low, pinned to google-ai-studio')
    expect(md).toContain('`google/other` 12 calls $3.50')
    expect(md).toContain('| m/one | default | 1 | 0 | 8.0 (1) | 1 |')
    const untested = md.slice(md.indexOf('## Routes without a test'))
    expect(untested).toContain('auxiliary.approval')
    expect(untested).not.toContain('auxiliary.compression')
  })

  it('keeps the ends of a timeline and the moment the answer began', () => {
    const samples = Array.from({ length: 700 }, (_, i): Sample => [i * 100, 50, i < 333 ? 0 : i])
    const thin = thinTimeline(samples)
    expect(thin.length).toBeLessThanOrEqual(80)
    expect(thin[0]).toBe(samples[0])
    expect(thin.at(-1)).toBe(samples[699])
    expect(thin).toContain(samples[333])
  })
})

describe('Model Lab: files', () => {
  let dir = ''
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'model-lab-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('saves a run, saves it again with scores, and rebuilds table and summary around a broken file', async () => {
    const r = run('20261221-100000-aaaaaa', 'main', [answer('a', 'm/one', null), answer('b', 'm/two', null)])
    await saveRun(r, dir)
    writeFileSync(join(dir, 'runs', '20261221-100001-broken.json'), '{"schema": 1')
    await saveRun({ ...r, results: [answer('a', 'm/one', 9), answer('b', 'm/two', 4)] }, dir)
    const { runs, unreadable } = await readRuns(dir)
    expect([runs.length, unreadable]).toEqual([1, 1])
    expect(readFileSync(join(dir, 'results.csv'), 'utf8').trimEnd().split('\n')).toHaveLength(3)
    expect(readFileSync(join(dir, 'SUMMARY.md'), 'utf8')).toContain('| m/one | default | 1 | 0 | 9.0 (1) | 1 |')
    expect(readdirSync(dir).filter(n => n.endsWith('.tmp'))).toEqual([])
    await expect(saveRun({ ...r, id: '..\\..\\x' }, dir)).rejects.toThrow('not complete')
  })

  it('keeps the run and says which file is behind when the table is locked', async () => {
    mkdirSync(join(dir, 'results.csv', 'locked'), { recursive: true }) // a folder in its place: it cannot be replaced, like a file Excel holds
    const { stale } = await saveRun(run('20261221-100000-aaaaaa', 'main', [answer('a', 'm/one', 9)]), dir)
    expect(stale).toEqual(['results.csv'])
    expect((await readRuns(dir)).runs).toHaveLength(1)
    expect(readFileSync(join(dir, 'SUMMARY.md'), 'utf8')).toContain('m/one')
  })

  it('splits the ledger by job and day, and prefers the real cost to the estimate', () => {
    const file = join(dir, 'state.db'), db = new DatabaseSync(file), now = Math.floor(Date.now() / 1000)
    db.exec(`CREATE TABLE sessions (id TEXT, source TEXT, started_at REAL);
      CREATE TABLE session_model_usage (session_id TEXT, model TEXT, task TEXT, api_call_count INT, input_tokens INT, output_tokens INT, cache_read_tokens INT, reasoning_tokens INT, estimated_cost_usd REAL, actual_cost_usd REAL);
      INSERT INTO sessions VALUES ('s','desktop',${now}),('c','subagent',${now}),('old','desktop',${now - 90 * 86400});
      INSERT INTO session_model_usage VALUES ('s','m/a','',2,10,5,90,1,1.0,3.0),('s','m/b','approval',4,1,1,0,0,0.5,NULL),('c','m/a','',1,1,1,0,0,2.0,0),('old','m/a','',9,1,1,0,0,99,99);`)
    db.close()
    const { jobs, daily } = readUsageDetail(30, file)
    expect(byJob(jobs).map(j => [j.job, j.calls, j.costUsd])).toEqual([['', 2, 3], ['subagent', 1, 2], ['approval', 4, 0.5]])
    expect(daily.reduce((s, d) => s + d.costUsd, 0)).toBe(5.5)
    expect(readUsageDetail(30, join(dir, 'missing.db'))).toEqual({ jobs: [], daily: [] })
  })
})

describe('Model Lab: judging', () => {
  const lane = (laneId: string, text: string): ArenaMetricLane => ({ laneId, model: `vendor/${laneId}-model`, status: 'done', text, costUsd: 1, elapsedMs: 5 })
  const lanes = [lane('x', 'first text'), lane('y', 'second text')]

  it('shows the judge no name, price or time, in the order it was given', () => {
    const p = buildJudgePrompt('Question', 'Rules', lanes, ['y', 'x'])
    expect(p.indexOf('second text')).toBeLessThan(p.indexOf('first text'))
    expect(p).not.toMatch(/vendor|-model|\$|cost/)
    expect(buildJudgePrompt('Q', '', [lane('x', 'a'.repeat(70_000)), lanes[1]], ['x', 'y'])).toContain('cut here for length')
  })

  it('maps letters back to models, holds scores to 0 to 10, and refuses a reply that skips an answer', () => {
    const reply = 'Sure:\n```json\n{"answers":{"A":{"accuracy":12,"overall":"8.25","strength":"Better than Answer B"},"B":{"overall":3}},"differences":["Answer A is right"],"verdict":"Answer A wins"}\n```'
    const got = parseJudgeReply(reply, ['y', 'x'], id => id.toUpperCase())!
    expect(got.scores).toEqual({ y: { overall: 8.3, accuracy: 10, strength: 'Better than X' }, x: { overall: 3 } })
    expect(got.verdict).toBe('Y wins')
    expect(parseJudgeReply('{"answers":{"A":{"overall":5}}}', ['y', 'x'], id => id)).toBeNull()
    expect(parseJudgeReply('no json', ['y'], id => id)).toBeNull()
  })

  it('turns a stream into a saved answer and back', () => {
    const ev = (e: Partial<ArenaDeltaEvent>) => ({ runId: 'r', laneId: 'x', ...e }) as ArenaDeltaEvent
    let l: ArenaMetricLane = { laneId: 'x', model: 'm/one', status: 'idle', text: '' }
    for (const e of [ev({ type: 'start' }), ev({ type: 'reasoning', text: 'hmm', elapsedMs: 200 }), ev({ type: 'delta', text: 'Hello', elapsedMs: 900, ttftMs: 900 }), ev({ type: 'done', elapsedMs: 1000, costUsd: 0.01, finishReason: 'stop' })]) l = applyArenaEvent(l, e)
    const r = resultOf(l, 'id1')
    expect(r).toMatchObject({ status: 'done', answer: 'Hello', thinking: 'hmm', firstWordMs: 900, totalMs: 1000, finishReason: 'stop', timeline: [[200, 3, 0], [900, 3, 5], [1000, 3, 5]] })
    expect(laneOf(r)).toMatchObject({ text: 'Hello', samples: r.timeline, status: 'done' })
    expect(resultOf({ ...l, text: ' ' }, 'i').status).toBe('empty')
    expect(resultOf({ ...l, status: 'error', error: 'Stopped' }, 'i').status).toBe('stopped')
    expect(resultOf({ ...l, status: 'error', error: 'HTTP 500' }, 'i').status).toBe('failed')
  })

  it('says in words who won, what a tie would save, and nothing before there are two answers', () => {
    const l = (id: string, overall: number | undefined, costUsd: number, elapsedMs = 5): ArenaMetricLane => ({ ...lane(id, 'text'), costUsd, elapsedMs, ...(overall === undefined ? {} : { score: { overall } }) })
    const say = (...ls: ArenaMetricLane[]) => takeaway(ls, x => x.laneId)
    expect(say(l('a', 10, 0.0001), l('b', 9.9, 0.004), l('c', 10, 0.005))).toBe('All 3 scored about the same, 9.9 to 10.0. c cost 50 times as much as a.')
    expect(say(l('a', 9, 0.01), l('b', 6, 0.002))).toBe('a scored highest, 9.0. It cost 5.0 times as much as b, which scored 6.0.')
    expect(say(l('a', 9, 0.001), l('b', 6, 0.002))).toBe('a scored highest, 9.0, and cost least.')
    expect(say(l('a', undefined, 0.01, 1), l('b', undefined, 0.002, 9))).toBe('a finished first. b cost least.')
    expect(say(l('a', 9, 1))).toBe('')
    // Free, and unknown, are not "cost least" for someone else.
    expect(say(l('a', 9, 0.01), l('b', 5, 0))).toBe('a scored highest, 9.0. b was free and scored 5.0.')
    expect(say(l('a', 9, 0.01), l('b', 9, 0))).toBe('Both scored about the same, 9.0. b was free.')
    expect(say(l('a', 9, 0.01), { ...l('b', 5, 0), costUsd: undefined })).toBe('a scored highest, 9.0.')
  })

  it('puts the scores and the full record ahead of the answers in a report', () => {
    const md = buildComparisonReportMarkdown({ prompt: 'Q', lanes, judgeAnalysis: 'X wins', savedAs: 'C:\\lab\\runs\\1.json' })
    expect(md.indexOf('X wins')).toBeLessThan(md.indexOf('## Model Responses'))
    expect(md).toContain('C:\\lab\\runs\\1.json')
  })

  it('has a test with Hermes\'s own instructions for each background job it names', () => {
    const jobs = ARENA_PROMPT_FAMILIES.find(f => f.id === 'harness')!.prompts
    expect(jobs.length).toBeGreaterThanOrEqual(7)
    for (const p of jobs) { expect(p.route).toMatch(/^auxiliary\.[a-z_]+$/); expect(p.system!.length).toBeGreaterThan(200) }
  })
})

describe('Model Lab: charts', () => {
  it('puts every name inside the plot, off all marks and off each other, and leaves a minor one out when there is no room', () => {
    const plot = { l: 40, r: 400, t: 20, b: 300 }
    // Two marks 37 px apart on one level (the name of the first used to cover the second), one hard at the left, one at the right.
    const marks = [{ x: 200, y: 60 }, { x: 237, y: 60 }, { x: 60, y: 200 }, { x: 395, y: 240 }].map(m => ({ ...m, r: 8, w: 170, h: 35 }))
    const dots = marks.map(m => ({ l: m.x - 8, r: m.x + 8, t: m.y - 8, b: m.y + 8 }))
    const names = placeLabels(marks, plot, [...dots]).map(b => b!)
    const meet = (a: (typeof dots)[number], b: (typeof dots)[number]) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b
    names.forEach((n, i) => {
      expect(n.l >= plot.l && n.r <= plot.r && n.t >= plot.t && n.b <= plot.b).toBe(true)
      expect(dots.some(d => meet(n, d)) || names.some((o, j) => j !== i && meet(n, o))).toBe(false)
    })
    expect(placeLabels([{ x: 200, y: 60, r: 4, w: 170, h: 15 }], { l: 0, r: 300, t: 0, b: 100 }, [{ l: 0, r: 300, t: 0, b: 100 }], true)).toEqual([null])
  })

  it('steps equal dots apart, keeps the scale at three tenths or more, and shows a missing value as a dash', () => {
    const { container } = render(<DotRows max={10} names={['a', 'b', 'c']} colors={['red', 'green', 'blue']} rows={[{ label: 'Overall', values: [9.5, 9.5, undefined] }]} />)
    const dots = [...container.querySelectorAll<HTMLElement>('.ml-dots-track > span')]
    expect(new Set(dots.map(d => d.style.left)).size).toBe(1)
    expect(new Set(dots.map(d => d.style.top)).size).toBe(2)
    expect([...container.querySelectorAll('.ml-axis')].map(t => t.textContent)).toEqual(['7', '8', '9', '10'])
    expect(container.textContent).toContain('—')
  })

  it('finds the best value at each price, spaces ticks and labels, and keeps empty days', () => {
    const p = (x: number, y: number) => ({ x, y })
    expect(bestValue([p(3, 9), p(1, 5), p(2, 4), p(3, 7), p(4, 9)])).toEqual([p(1, 5), p(3, 9)])
    expect([niceStep(9, 4), niceStep(0.0031, 4), niceStep(0)]).toEqual([2.5, 0.001, 1])
    expect(fillDays(['2026-12-30', '2027-01-02'])).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'])
    expect([0.00042, 0.0561, 3.456, 0, undefined].map(fmtUsd)).toEqual(['$0.00042', '$0.056', '$3.46', '$0', '—'])
  })
})

describe('Model Lab: a comparison from start to saved', () => {
  let emit: (ev: ArenaDeltaEvent) => void
  let saved: RunRecord[]
  let requests: Array<{ runId: string; prompt: string; lanes: Array<{ laneId: string; model: string }> }>
  let judgeReply = ''
  beforeEach(() => {
    localStorage.clear(); saved = []; requests = []
    judgeReply = '{"answers":{"A":{"overall":9},"B":{"overall":5},"C":{"overall":4}},"verdict":"Answer A wins"}'
    ;(window as any).modelLab = {
      onDelta: (fn: typeof emit) => { emit = fn; return () => {} }, benchmarks: async () => ({}), allowed: async () => ['x-ai/grok-4.7'], cancel: vi.fn(async () => true), runs: async () => ({ dir: 'C:\\lab', runs: saved, unreadable: 0, routes: [] }),
      saveRun: async (r: RunRecord) => { saved.push(structuredClone(r)); return { file: 'x', stale: [] } }, trashRun: vi.fn(async () => ({ stale: [] })), openRun: async () => saved[0],
      run: async (req: (typeof requests)[number]) => {
        requests.push(req)
        const base = { runId: req.runId, laneId: req.lanes[0].laneId }
        const text = req.runId.startsWith('judge') ? judgeReply : `Answer from ${req.lanes[0].model}`
        // The final event comes after the call has returned, as it can over IPC.
        setTimeout(() => { emit({ ...base, type: 'delta', text, elapsedMs: 5 } as ArenaDeltaEvent); emit({ ...base, type: 'done', elapsedMs: 9, costUsd: 0.01 } as ArenaDeltaEvent) }, 20)
      }
    }
  })
  afterEach(cleanup)

  it('saves the answers, then the same run with scores; one model again keeps the other answers under their ids', async () => {
    const { result } = renderHook(() => useModelLab())
    act(() => { result.current.setPrompt('Say hi'); result.current.setRoute('auxiliary.approval') })
    await act(async () => { await result.current.launch() })
    expect(saved).toHaveLength(2)
    expect(saved[0].results.map(r => [r.status, Boolean(r.score)])).toEqual([['done', false], ['done', false], ['done', false]])
    expect(saved[1].id).toBe(saved[0].id)
    expect(saved[1].route).toBe('auxiliary.approval')
    expect(saved[1].results.map(r => r.score!.overall).sort()).toEqual([4, 5, 9])
    // The model scored 9 is the one whose answer was shown first.
    const best = saved[1].results.find(r => r.score!.overall === 9)!
    expect(requests.at(-1)!.prompt).toContain(`<answer id="A">\n${best.answer}`)
    expect(saved.every(checkRun)).toBe(true)

    await act(async () => { await result.current.launch(result.current.lanes[1].laneId) })
    const again = saved.at(-1)!
    expect(again.id).not.toBe(saved[0].id)
    expect(again.results.map((r, i) => r.resultId === saved[0].results[i].resultId)).toEqual([true, false, true])
  })

  it('opens with three models, also after a comparison of two, and keeps their thinking levels', () => {
    localStorage.setItem('hermes-workstation:v1:model-lab', JSON.stringify({ models: ['x-ai/grok-4.7', 'google/gemini-4-neon'], efforts: ['high', null] }))
    const { result } = renderHook(() => useModelLab())
    expect(result.current.lanes.map(l => l.model)).toEqual(['x-ai/grok-4.7', 'google/gemini-4-neon', 'deepseek/deepseek-v4.1-flash-1214'])
    expect(result.current.lanes[0].effort).toBe('high')
  })

  it('knows which models the account may use, and holds nothing back when that cannot be read', async () => {
    const { result } = renderHook(() => useModelLab())
    await waitFor(() => expect(result.current.canUse('m/blocked')).toBe(false))
    expect(result.current.canUse('x-ai/grok-4.7')).toBe(true)
    cleanup()
    ;(window as any).modelLab.allowed = async () => null
    const second = renderHook(() => useModelLab())
    await act(async () => {})
    expect([second.result.current.canUse('m/blocked'), second.result.current.knowsAccount]).toEqual([true, false])
    // The gateway is up now: the next change of models asks again.
    ;(window as any).modelLab.allowed = async () => ['x-ai/grok-4.7']
    act(() => second.result.current.addLane('m/new'))
    await waitFor(() => expect(second.result.current.canUse('m/blocked')).toBe(false))
  })

  it('adds a model from the list, the same one twice to compare its levels, and never more than four', () => {
    const { result } = renderHook(() => useModelLab())
    act(() => result.current.addLane('m/new'))
    expect(result.current.lanes.map(l => l.model)).toContain('m/new')
    act(() => { result.current.removeLane(result.current.lanes[0].laneId); result.current.addLane('m/new') })
    expect(result.current.names.filter(n => n.startsWith('new'))).toEqual(['new', 'new (2)'])
    act(() => result.current.addLane('m/new', 'high')) // the route's own setting: sets the one that is here
    expect(result.current.lanes).toHaveLength(4)
    expect(result.current.names).toContain('new · High')
  })

  it('sends the judge its thinking level and saves it', async () => {
    useModelCatalog.setState({ catalog: { models: [{ id: 'some/judge', efforts: ['low', 'high'] }], policy: [] } })
    const { result } = renderHook(() => useModelLab())
    act(() => { result.current.setPrompt('Say hi'); result.current.setPref({ judge: 'some/judge', judgeEffort: 'high' }) })
    await act(async () => { await result.current.launch() })
    expect(requests.at(-1)!.lanes[0]).toEqual({ laneId: 'judge', model: 'some/judge', reasoningEffort: 'high' }) // no temperature beside thinking
    expect(saved.at(-1)!.judge).toMatchObject({ model: 'some/judge', effort: 'high' })
    expect(resultsCsv(saved)).toContain(',some/judge,high,false,')
  })

  it('keeps the answers when the judge fails, and shows why', async () => {
    judgeReply = 'I cannot do that'
    const { result } = renderHook(() => useModelLab())
    act(() => result.current.setPrompt('Say hi'))
    await act(async () => { await result.current.launch() })
    expect(saved).toHaveLength(1)
    expect(result.current.judging.error).toContain('did not give a score')
    expect(result.current.lanes.every(l => l.text)).toBe(true)
  })

  it('saves and scores nothing when the tab is closed while the models still write', async () => {
    const { result, unmount } = renderHook(() => useModelLab())
    act(() => result.current.setPrompt('Say hi'))
    let done!: Promise<void>
    act(() => { done = result.current.launch() })
    unmount()
    await done
    expect([saved.length, requests.filter(r => r.runId.startsWith('judge')).length]).toEqual([0, 0])
    expect((window as any).modelLab.cancel).toHaveBeenCalledTimes(3)
  }, 10_000)

  it('stops every stream when one model is run on a changed prompt, and keeps the answers when scoring is stopped', async () => {
    const { result } = renderHook(() => useModelLab())
    act(() => result.current.setPrompt('Say hi'))
    let first!: Promise<void>
    act(() => { first = result.current.launch() })
    act(() => result.current.setPrompt('Say bye'))
    await act(async () => { await Promise.all([result.current.launch(result.current.lanes[0].laneId), first]) })
    expect((window as any).modelLab.cancel).toHaveBeenCalledTimes(3)
    expect(saved.at(-1)!.results.map(r => r.model)).toEqual([result.current.lanes[0].model])

    const run = (window as any).modelLab.run
    ;(window as any).modelLab.run = async (req: (typeof requests)[number]) => { if (!req.runId.startsWith('judge')) return run(req); setTimeout(() => emit({ runId: req.runId, laneId: 'judge', type: 'error', error: 'Stopped' } as ArenaDeltaEvent), 5) }
    await act(async () => { await result.current.launch() })
    expect([result.current.judging.error, result.current.judging.lane, result.current.lanes.every(l => l.text)]).toEqual([undefined, null, true])
  })

  const three = async () => {
    const hook = renderHook(() => useModelLab())
    act(() => hook.result.current.setPrompt('Say hi'))
    return hook.result
  }

  it('keeps every name on its own model when one is taken out while the judge works', async () => {
    judgeReply = '{"answers":{"A":{"overall":9,"strength":"Answer A is best"},"B":{"overall":5,"strength":"Answer B is fine"},"C":{"overall":4,"strength":"Answer C is short"}},"verdict":"Answer A wins"}'
    const result = await three()
    const run = (window as any).modelLab.run
    ;(window as any).modelLab.run = async (req: (typeof requests)[number]) => { if (req.runId.startsWith('judge')) result.current.removeLane(result.current.lanes[0].laneId); return run(req) }
    await act(async () => { await result.current.launch() })
    for (const r of saved.at(-1)!.results) expect(r.score!.strength).toContain(r.model.split('/')[1])
  })

  it('saves nothing when no request left this computer', async () => {
    const result = await three()
    const run = (window as any).modelLab.run
    ;(window as any).modelLab.run = async () => { throw new Error('OPENROUTER_API_KEY is not available from Hermes') }
    await act(async () => { await result.current.launch() })
    expect([saved.length, result.current.lanes.map(l => l.status)]).toEqual([0, ['error', 'error', 'error']])
    // One refused here while the others answer: it is left out, not counted against its model.
    ;(window as any).modelLab.run = async (req: (typeof requests)[number]) => { if (req.lanes[0].model === result.current.lanes[1].model) throw new Error('Too many runs'); return run(req) }
    await act(async () => { await result.current.launch() })
    expect(saved[0].results.map(r => r.model)).toEqual([0, 2].map(i => result.current.lanes[i].model))
  })

  it('does not score after Stop all, nor with a judge or setting changed meanwhile', async () => {
    const result = await three()
    const run = (window as any).modelLab.run
    ;(window as any).modelLab.run = async (req: (typeof requests)[number]) => {
      if (req.lanes[0].model !== result.current.lanes[2].model) return run(req)
      setTimeout(() => emit({ runId: req.runId, laneId: 'x', type: 'error', error: 'Stopped', elapsedMs: 5 } as ArenaDeltaEvent), 5)
    }
    await act(async () => { await result.current.launch() })
    expect(saved.map(r => r.results.map(x => x.status))).toEqual([['done', 'done', 'stopped']])
    ;(window as any).modelLab.run = run
    let done!: Promise<void>
    act(() => { done = result.current.launch() })
    act(() => result.current.setPref({ judge: 'other/judge' }))
    await act(async () => { await done })
    expect(requests.at(-1)!.lanes[0].model).toBe('other/judge')
    act(() => { done = result.current.launch() })
    act(() => result.current.setPref({ autoJudge: false }))
    await act(async () => { await done })
    expect(requests.at(-1)!.runId).toMatch(/^arena/)
  })

  it('never scores a run opened meanwhile, and never writes back one that was removed', async () => {
    const other = run('20261220-100000-zzzzzz', 'main', [answer('a', 'm/one', 8), answer('b', 'm/two', 6)])
    ;(window as any).modelLab.openRun = async () => other
    const result = await three()
    const save = (window as any).modelLab.saveRun
    ;(window as any).modelLab.saveRun = async (r: RunRecord) => { await result.current.openRun(other.id); return save(r) }
    await act(async () => { await result.current.launch() })
    expect([saved.length, requests.filter(r => r.runId.startsWith('judge')).length]).toEqual([1, 0])

    ;(window as any).modelLab.saveRun = save
    const send = (window as any).modelLab.run
    ;(window as any).modelLab.run = async (req: (typeof requests)[number]) => { if (req.runId.startsWith('judge')) void result.current.trashRun(saved.at(-1)!.id); return send(req) }
    await act(async () => { await result.current.launch() })
    expect(saved).toHaveLength(2) // the answers, before it was removed; not again with scores
    expect(result.current.shown).toBeNull()
  })

  it('opens a saved run without running anything, and tells two lanes of one model apart', async () => {
    saved = [run('20261221-100000-aaaaaa', 'main', [answer('a', 'm/one', 8), answer('b', 'm/two', 6)])]
    const { result } = renderHook(() => useModelLab())
    await act(async () => { expect(await result.current.openRun('20261221-100000-aaaaaa')).toBe(true) })
    await waitFor(() => expect(result.current.lanes.map(l => l.score?.overall)).toEqual([8, 6]))
    expect([result.current.prompt, result.current.route, requests.length]).toEqual(['Say hi', 'main', 0])
    expect(laneNames([{ model: 'm/one', effort: null }, { model: 'm/one', effort: 'high' }, { model: 'm/one', effort: null }])).toEqual(['one', 'one · High', 'one (2)'])
  })
})

describe('Model Lab: the request in main', () => {
  const sender = {}
  const handlers = new Map<string, (event: unknown, arg: unknown) => Promise<unknown>>()
  const sent: ArenaDeltaEvent[] = []
  const call = (channel: string, arg: unknown) => handlers.get(channel)!({ sender }, arg)
  const request = (runId: string, more: object = {}) => ({ runId, prompt: 'Hi', lanes: [{ laneId: 'x', model: 'm/one' }], ...more })
  beforeEach(() => {
    sent.length = 0
    const win = { isDestroyed: () => false, webContents: Object.assign(sender, { send: (_: string, ev: ArenaDeltaEvent) => sent.push(ev) }) }
    registerModelLabIpc({ handle: (c: string, fn: any) => handlers.set(c, fn) } as any, () => win as any)
    // Never answers; ends only when it is aborted, as a stalled provider does.
    vi.stubGlobal('fetch', vi.fn((_: string, init: RequestInit) => new Promise((_r, reject) => {
      const end = () => reject(new Error('aborted'))
      if (init.signal!.aborted) end(); else init.signal!.addEventListener('abort', end)
    })))
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

  it('honours a stop that comes before the key was read', async () => {
    const going = call('model-lab:run', request('early'))
    expect(await call('model-lab:cancel', 'early')).toBe(true)
    await going
    expect(sent.find(e => e.type === 'error')?.error).toBe('Stopped')
  })

  it('reports a timeout as the model\'s failure, not as a stop', async () => {
    vi.useFakeTimers()
    const going = call('model-lab:run', request('slow'))
    await vi.advanceTimersByTimeAsync(600_100)
    await going
    expect(sent.find(e => e.type === 'error')?.error).toBe('No finished answer within 10 minutes')
  })

  it('asks again for the allowed models after a failed read, and keeps a good answer', async () => {
    const reply = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true, json: async () => ({ data: [{ id: 'm/one' }, {}] }) })
    vi.stubGlobal('fetch', reply)
    expect(await call('model-lab:allowed', undefined)).toBeNull()
    expect(await call('model-lab:allowed', undefined)).toEqual(['m/one'])
    expect(await call('model-lab:allowed', undefined)).toEqual(['m/one'])
    expect(reply).toHaveBeenCalledTimes(2)
  })

  it('refuses a text that is too long instead of cutting it', async () => {
    await expect(call('model-lab:run', request('a', { system: 'x'.repeat(100_001) }))).rejects.toThrow('system instruction is longer')
    await expect(call('model-lab:run', request('b', { prompt: 'x'.repeat(400_001) }))).rejects.toThrow('prompt is longer')
    expect(fetch).not.toHaveBeenCalled()
  })
})
