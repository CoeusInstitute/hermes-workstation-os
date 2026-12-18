import { describe, expect, it } from 'vitest'
import { buildFlow, liveSeq, processLines, stepsToRows, storedSeq, stripWorkstationTag, workstationTag } from '../src/renderer/chat/transcriptLogic'

const row = (role: string, text = '', extra = {}) => ({ role, text, ...extra }) as any
const step = (kind: string, text = '') => ({ kind, text, id: text }) as any

describe('workstation tag', () => {
  it('names the tab in view and every tab open', () => {
    const tabs = [{ id: 'graph', n: 1, kind: 'graph', title: 'Graph', active: false }, { id: 'm', n: 2, kind: 'mail', account: 'outlook', title: 'Inbox', active: true }, { id: 'f', n: 3, kind: 'file', path: 'C:\\x\\a.md', title: 'a.md', active: false }]
    const tag = workstationTag(tabs, [])
    expect(tag).toContain('In view: tab 2.')
    expect(tag).toContain('\n1 graph\n2 mail outlook "Inbox" (in view)\n3 file C:\\x\\a.md]')
  })
  it('is there while the graph is the tab in view too', () => {
    expect(workstationTag([{ id: 'graph', n: 1, kind: 'graph', title: 'Graph', active: true }], [])).toContain('\n1 graph (in view)]')
  })
  it('is stripped from what the bubble shows', () => {
    expect(stripWorkstationTag(`Check the inbox${workstationTag([{ id: 'graph', n: 1, kind: 'graph', title: 'Graph', active: true }], ['github.com', 'vercel.com'])}`)).toBe('Check the inbox')
    expect(stripWorkstationTag('Check the inbox\n\n[workstation-ui: active=mail/outlook; tabs=graph,mail/outlook]')).toBe('Check the inbox')
    expect(stripWorkstationTag('plain')).toBe('plain')
    expect(stripWorkstationTag(undefined)).toBe('')
  })
})

describe('the tree of work (buildFlow)', () => {
  it('folds every stretch of work between two things said into one block, each thought with its tool calls under it', () => {
    const rows = [row('user', 'q'), row('assistant', '', { reasoning: 'plan' }), row('tool', 'a'), row('tool', 'b'), row('assistant', '', { reasoning: 'check' }), row('tool', 'c'), row('assistant', 'answer', { reasoning: 'done' }), row('user', 'next')]
    const flow = buildFlow(storedSeq(rows))
    expect(flow.map(f => f.kind)).toEqual(['item', 'process', 'item', 'item'])
    const block = flow[1]
    expect(block.kind === 'process' && block.branches.map(b => [b.thought, b.tools.map(t => t.tool.text)])).toEqual([['plan', ['a', 'b']], ['check', ['c']], ['done', []]])
    // The reply keeps its text and loses the reasoning, which went into the tree.
    expect(flow[2].kind === 'item' && [flow[2].item.text, flow[2].item.reasoning]).toEqual(['answer', undefined])
  })
  it('starts a block with a branch of its own when the work begins with a tool call, and counts lines for the inline rule', () => {
    const flow = buildFlow(storedSeq([row('tool', 'a'), row('tool', 'b')]))
    expect(flow.length).toBe(1)
    expect(flow[0].kind === 'process' && flow[0].branches[0].thought).toBe(null)
    expect(flow[0].kind === 'process' && processLines(flow[0].branches)).toBe(2)
    expect(buildFlow(storedSeq([]))).toEqual([])
  })
  it('reads the live turn the same way, with text and a message sent meanwhile as items between blocks', () => {
    const steps = [step('thought', 't1'), step('tool', 'x'), { kind: 'user', text: 'also this', status: 'redirected', key: 'k' }, step('thought', 't2'), step('text', 'answer')] as any
    const flow = buildFlow(liveSeq(steps))
    expect(flow.map(f => f.kind)).toEqual(['process', 'item', 'process', 'item'])
  })
})

describe('a message sent while a turn runs (stepsToRows)', () => {
  const tools = [{ id: 'x', name: 'terminal', status: 'done' }] as any
  it('stays where it was sent when Hermes took it into the turn', () => {
    const rows = stepsToRows([step('tool', 'x'), { kind: 'user', text: 'also', status: 'redirected', key: 'k' }, step('text', 'ok')] as any, tools)
    expect(rows.map(r => r.role)).toEqual(['tool', 'user', 'assistant'])
  })
  it('goes after the turn when Hermes queued it for the next one', () => {
    const rows = stepsToRows([{ kind: 'user', text: 'later', status: 'queued', key: 'k' }, step('tool', 'x'), step('text', 'ok')] as any, tools)
    expect(rows.map(r => [r.role, r.text ?? r.name])).toEqual([['tool', 'terminal'], ['assistant', 'ok'], ['user', 'later']])
  })
})
