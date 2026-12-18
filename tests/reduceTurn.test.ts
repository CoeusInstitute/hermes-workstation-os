import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { MAX_SUB_LOG, EMPTY_TURN, reduceTurn, type TurnState } from '../src/renderer/chat/reduceTurn'

const run = (events: any[], from: TurnState = EMPTY_TURN): TurnState => events.reduce<TurnState>(reduceTurn, from)
// Resolved from this file, not from the working folder: run from elsewhere, the replays were skipped and the run was green.
const fixturePath = (name: string) => fileURLToPath(new URL(`../fixtures/turn-${name}.jsonl`, import.meta.url))
const fixture = (name: string) =>
  readFileSync(fixturePath(name), 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(f => f.dir === 'event').map(f => f.frame)

describe('reduceTurn', () => {
  it('streams a reply', () => {
    const s = run([
      { type: 'message.start' },
      { type: 'reasoning.delta', payload: { text: 'hm' } },
      { type: 'message.delta', payload: { text: 'Hel' } },
      { type: 'message.delta', payload: { text: 'lo' } }
    ])
    expect(s).toMatchObject({ busy: true, phase: 'writing', text: 'Hello', reasoning: 'hm' })
  })
  it('treats thinking.delta as a wait line and only a reconnect line as retrying', () => {
    const waiting = run([{ type: 'message.start' }, { type: 'thinking.delta', payload: { text: 'mulling...' } }])
    expect(waiting).toMatchObject({ phase: 'waiting', wait: 'mulling...' })
    const retrying = reduceTurn(waiting, { type: 'thinking.delta', payload: { text: 'no output, reconnecting' } })
    expect(retrying.phase).toBe('retrying')
    expect(reduceTurn(retrying, { type: 'thinking.delta', payload: { text: '' } }).phase).toBe('waiting')
  })
  it('tracks a tool from start to finish, including failure', () => {
    const started = run([{ type: 'message.start' }, { type: 'tool.start', payload: { tool_id: 't1', name: 'terminal', context: 'echo hi' } }])
    expect(started.phase).toBe('tool')
    expect(started.tools).toEqual([{ id: 't1', name: 'terminal', context: 'echo hi', status: 'running' }])
    expect(reduceTurn(started, { type: 'tool.complete', payload: { tool_id: 't1', duration_s: 1.5 } }).tools[0]).toMatchObject({ status: 'done', durationS: 1.5 })
    expect(reduceTurn(started, { type: 'tool.complete', payload: { tool_id: 't1', is_error: true } }).tools[0].status).toBe('failed')
  })
  it('tracks sub-agents by id and keeps running or queued ones across a new turn', () => {
    const s = run([
      { type: 'subagent.start', payload: { subagent_id: 'a', goal: 'g', task_index: 0, model: 'm' } },
      { type: 'subagent.tool', payload: { subagent_id: 'a', tool_name: 'web_search' } },
      { type: 'subagent.start', payload: { subagent_id: 'b', goal: 'h', task_index: 1 } },
      { type: 'subagent.spawn_requested', payload: { subagent_id: 'c', goal: 'q', task_index: 2 } },
      { type: 'subagent.complete', payload: { subagent_id: 'a', status: 'completed' } }
    ])
    expect(s.subs.map(x => [x.id, x.status, x.tool])).toEqual([['a', 'completed', 'web_search'], ['b', 'running', undefined], ['c', 'queued', undefined]])
    expect(reduceTurn(s, { type: 'message.start' }).subs.map(x => x.id)).toEqual(['b', 'c'])
  })
  it('tracks auxiliary, compression, fallback and MoA model routing and returns to main', () => {
    const seeded = run([{ type: 'session.info', payload: { model: 'anthropic/claude-fable-5.2' } }, { type: 'message.start' }])
    expect(seeded.route.kind).toBe('main')
    const vis = reduceTurn(seeded, { type: 'tool.start', payload: { tool_id: 'v1', name: 'vision_analyze' } }, 100)
    expect(vis.route).toMatchObject({ kind: 'aux', task: 'vision', label: 'Vision' })
    const backVis = reduceTurn(vis, { type: 'tool.complete', payload: { tool_id: 'v1' } }, 200)
    expect(backVis.route).toMatchObject({ kind: 'main', returnedFrom: 'Vision', at: 200 })

    const cmp = reduceTurn(backVis, { type: 'status.update', payload: { kind: 'compacting', text: 'Compacting context...' } }, 300)
    expect(cmp.route).toMatchObject({ kind: 'aux', task: 'compression', label: 'Compression' })
    expect(reduceTurn(cmp, { type: 'status.update', payload: { kind: 'compacted', text: 'Done' } }, 400).route).toMatchObject({ kind: 'main', returnedFrom: 'Compression' })

    const fb = reduceTurn(seeded, { type: 'session.usage', payload: { fallback_model: 'anthropic/claude-opus-5.5', usage: { calls: 1 } } }, 500)
    expect(fb.route).toMatchObject({ kind: 'fallback', model: 'anthropic/claude-opus-5.5' })
    expect(reduceTurn(fb, { type: 'session.usage', payload: { fallback_model: null, model: 'anthropic/claude-fable-5.2', usage: { calls: 2 } } }, 600).route).toMatchObject({ kind: 'main', returnedFrom: 'Fallback' })

    const moa = reduceTurn(seeded, { type: 'moa.aggregating', payload: { aggregator: 'anthropic/claude-opus-5.5' } }, 700)
    expect(moa.route).toMatchObject({ kind: 'moa', label: 'MoA Aggregator', model: 'anthropic/claude-opus-5.5' })
    expect(reduceTurn(moa, { type: 'message.delta', payload: { text: 'Hi' } }, 800).route).toMatchObject({ kind: 'main', returnedFrom: 'MoA Aggregator' })

    const voice = reduceTurn(seeded, { type: 'session.usage', payload: { model: 'z-ai/glm-5.3-flashx', usage: { calls: 1 } } }, 900)
    expect(voice.route).toMatchObject({ kind: 'aux', task: 'turn_override', model: 'z-ai/glm-5.3-flashx' })
    expect(reduceTurn(voice, { type: 'message.complete', payload: {} }, 1000).route).toMatchObject({ kind: 'main', returnedFrom: 'Aux model' })
  })
  it('keeps the record of what a sub-agent did: its thoughts and tool calls in order, without wait lines or repeats', () => {
    const sub = (type: string, payload: object) => ({ type: `subagent.${type}`, payload: { subagent_id: 'a', goal: 'Find it', task_index: 0, ...payload } })
    const s = run([
      sub('start', { model: 'm' }),
      sub('thinking', { text: '(◔_◔) computing...' }),
      sub('thinking', { text: 'I will search first.' }),
      sub('tool', { tool_name: 'web_search', tool_preview: 'workspace institute' }),
      sub('progress', { text: '🔀 web_search' }),
      sub('tool', { tool_name: 'read_file' }),
      sub('thinking', { text: 'FOUND' }),
      sub('thinking', { text: 'FOUND' }),
      sub('thinking', {}), // reasoning hidden: the frame arrives without its text
      sub('complete', { status: 'completed', summary: 'FOUND', duration_seconds: 3.77, api_calls: 2, input_tokens: 15813, output_tokens: 117, tool_count: 2, files_read: ['C:\\x\\a.md'] })
    ])
    expect(s.subs[0].log.map(e => [e.kind, e.tool, e.text])).toEqual([
      ['thought', undefined, 'I will search first.'], ['tool', 'web_search', 'workspace institute'], ['tool', 'read_file', 'read_file'], ['thought', undefined, 'FOUND']
    ])
    expect(s.subs[0]).toMatchObject({ status: 'completed', summary: 'FOUND', seconds: 3.77, calls: 2, tokensIn: 15813, tokensOut: 117, toolCount: 2, filesRead: ['C:\\x\\a.md'] })
  })
  it('keeps only the newest entries of a sub-agent that reports without end', () => {
    const many = Array.from({ length: MAX_SUB_LOG + 40 }, (_x, i) => ({ type: 'subagent.tool', payload: { subagent_id: 'a', task_index: 0, tool_name: 'terminal', tool_preview: `step ${i}` } }))
    const log = run(many).subs[0].log
    expect(log).toHaveLength(MAX_SUB_LOG)
    expect(log.at(-1)!.text).toBe(`step ${MAX_SUB_LOG + 39}`)
  })
  it('keeps usage across turns and ends the turn on completion', () => {
    const s = run([{ type: 'message.start' }, { type: 'session.usage', payload: { usage: { calls: 3, context_percent: 4 } } }, { type: 'message.complete', payload: {} }])
    expect(s).toMatchObject({ busy: false, phase: 'idle', usage: { calls: 3 } })
    expect(reduceTurn(s, { type: 'message.start' }).usage).toEqual({ calls: 3, context_percent: 4 })
  })
  it('opens and clears a clarify prompt', () => {
    const open = run([{ type: 'clarify.request', execution_generation: 1, payload: { prompt_id: 'p1', question: 'Pick one', choices: ['A', 'B'] } }])
    expect(open.prompt).toEqual({ kind: 'clarify', promptId: 'p1', generation: 1, question: 'Pick one', choices: ['A', 'B'] })
    expect(reduceTurn(open, { type: 'clarify.settled', payload: { prompt_id: 'p1' } }).prompt).toBeNull()
  })
  it('records an error without throwing on unknown events', () => {
    expect(run([{ type: 'error', payload: { message: 'boom' } }, { type: 'never.heard.of.it' }]).error).toBe('boom')
  })
})

describe('synthetic gateway turns', () => {
  it('replays the basic turn to a finished SPIKE_OK reply with usage', () => {
    const s = run(fixture('basic'))
    expect(s).toMatchObject({ busy: false, phase: 'idle', text: 'SPIKE_OK', model: 'example/demo' })
    expect(s.usage?.context_max).toBeGreaterThan(0)
  })
  it('replays the clarify turn: the prompt opens with the displayed choices and is cleared by the end', () => {
    const events = fixture('clarify')
    const upToPrompt = events.slice(0, events.findIndex(e => e.type === 'clarify.request') + 1)
    expect(run(upToPrompt).prompt).toMatchObject({ kind: 'clarify', question: 'Pick one', choices: ['A (Recommended)', 'B'] })
    const end = run(events)
    expect(end.prompt).toBeNull()
    expect(end.text).toContain('PICKED_A')
    expect(end.tools.map(t => [t.name, t.status])).toEqual([['clarify', 'done']])
  })
  it('replays the tools turn: the sub-agent completes and the re-entry turn finishes', () => {
    const events = fixture('tools')
    const firstReply = run(events.slice(0, events.findIndex(e => e.type === 'message.complete') + 1))
    expect(firstReply.tools.map(t => t.name)).toEqual(['terminal', 'delegate_task'])
    expect(firstReply.subs.map(x => x.status)).toEqual(['running'])
    const end = run(events)
    expect(end.busy).toBe(false)
    const reentry = events.map(e => e.type).lastIndexOf('message.start')
    expect(run(events.slice(0, reentry)).subs.map(x => x.status)).toEqual(['completed'])
    expect(end.subs).toEqual([])
    expect(end.text).toBe('SUB_OK')
  })
})
