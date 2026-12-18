import { describe, expect, it } from 'vitest'
import { stepsToRows } from '../src/renderer/chat/transcriptLogic'
import type { Step, ToolRow } from '../src/renderer/chat/reduceTurn'

describe('a finished turn stays on screen', () => {
  const tools: ToolRow[] = [
    { id: 't1', name: 'terminal', context: 'echo hi', status: 'done' },
    { id: 't2', name: 'patch', context: 'a.ts', status: 'failed', diff: '+x\n-y' }
  ]
  const steps: Step[] = [
    { kind: 'thought', text: 'plan' },
    { kind: 'text', text: 'Checking.\n\n' },
    { kind: 'tool', id: 't1' },
    { kind: 'tool', id: 't2' },
    { kind: 'tool', id: 'gone' },
    { kind: 'text', text: '  ' },
    { kind: 'text', text: 'Done.' }
  ]

  it('keeps thoughts, actions and text as rows, in the order they happened', () => {
    expect(stepsToRows(steps, tools)).toEqual([
      { role: 'assistant', reasoning: 'plan' },
      { role: 'assistant', text: 'Checking.' },
      { role: 'tool', name: 'terminal', context: 'echo hi', inline_diff: null },
      { role: 'tool', name: 'patch', context: 'a.ts', inline_diff: '+x\n-y', failed: true },
      { role: 'assistant', text: 'Done.' }
    ])
  })

  it('gives nothing for a turn that streamed nothing', () => expect(stepsToRows([], [])).toEqual([]))
})
