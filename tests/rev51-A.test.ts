import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { nowOf } from '../src/renderer/chat/nowLine'
import { EMPTY_TURN, type TurnState } from '../src/renderer/chat/reduceTurn'
import { latestThought, separateThoughtBlocks, thoughtNow, thoughtParts, thoughtTitle } from '../src/renderer/chat/transcriptLogic'

const turn = (patch: Partial<TurnState>): TurnState => ({ ...EMPTY_TURN, busy: true, ...patch })
const read = (path: string) => readFileSync(path, 'utf8')

describe('revision 51: a thought is drawn with its titles, never with asterisks', () => {
  it('splits a titled thought into headings and the text under each', () => {
    expect(thoughtParts('**Centering elements visually**\n\nThe hero needs a 24px offset.\nThen the console.\n\n**Checking mobile**\n\nAt 390 wide.')).toEqual([
      { heading: true, text: 'Centering elements visually' },
      { heading: false, text: 'The hero needs a 24px offset.\nThen the console.' },
      { heading: true, text: 'Checking mobile' },
      { heading: false, text: 'At 390 wide.' }
    ])
  })
  it('gives glued summary parts their line break back (the wire carries no part index)', () => {
    expect(separateThoughtBlocks('**One****Two**')).toBe('**One**\n\n**Two**')
    expect(thoughtParts('**One**\nfirst part!**Two**\nsecond').map(p => p.text)).toEqual(['One', 'first part!', 'Two', 'second'])
    // Bold inside a sentence is not a title.
    expect(thoughtParts('this is **important** to check')).toEqual([{ heading: false, text: 'this is **important** to check' }])
  })
  it('treats the line still streaming as a title as soon as it opens one', () => {
    expect(thoughtParts('first\n\n**Centering elem')).toEqual([{ heading: false, text: 'first' }, { heading: true, text: 'Centering elem' }])
    // Only the last line: an unclosed bold higher up is text.
    expect(thoughtParts('**open\nmore')[0]).toEqual({ heading: false, text: '**open\nmore' })
  })
  it('names a finished thought by its first line without marks', () => {
    expect(thoughtTitle('\n**Centering elements visually**\n\nbody')).toBe('Centering elements visually')
    expect(thoughtTitle('## Plan\nbody')).toBe('Plan')
    expect(thoughtTitle('I should read `useTabs.ts` first.')).toBe('I should read useTabs.ts first.')
  })
  it('names what a streaming thought is about: its newest title, else the first line of the paragraph being written', () => {
    expect(thoughtNow('**One**\n\ntext\n\n**Two**\n\nmore text here')).toBe('Two')
    expect(thoughtNow('First paragraph.\n\nSecond paragraph starts here\nand goes on')).toBe('Second paragraph starts here')
    expect(thoughtNow('')).toBe('')
  })
})

describe('revision 51: the thought of the stretch of work in progress', () => {
  it('is the newest thought since the last thing said, streaming only when it is the last step', () => {
    expect(latestThought([{ kind: 'thought', text: 'a' }])).toEqual({ text: 'a', streaming: true })
    expect(latestThought([{ kind: 'thought', text: 'a' }, { kind: 'tool', id: 't1' }, { kind: 'tool', id: 't2' }])).toEqual({ text: 'a', streaming: false })
    // Text said in between ends the stretch: the reply being written shows no old thought.
    expect(latestThought([{ kind: 'thought', text: 'a' }, { kind: 'text', text: 'Here is' }])).toBeNull()
    expect(latestThought([{ kind: 'thought', text: 'a' }, { kind: 'text', text: 'x' }, { kind: 'tool', id: 't' }])).toBeNull()
    expect(latestThought([])).toBeNull()
  })
})

describe('revision 51: what Hermes is doing now, as one line', () => {
  it('is nothing when no turn runs', () => {
    expect(nowOf(EMPTY_TURN)).toBeNull()
  })
  it('a turn joined while it runs, with nothing seen yet, is at work: it does not claim to wait for the model', () => {
    expect(nowOf(turn({ phase: 'waiting' }))).toMatchObject({ kind: 'waiting', label: 'Working', subject: '' })
  })
  it('waits for the model before the first token, with the harness line as its subject', () => {
    expect(nowOf(turn({ phase: 'waiting', wait: '( ^_^) mulling...' }))).toMatchObject({ kind: 'waiting', label: 'Waiting for the model', subject: '( ^_^) mulling...' })
  })
  it('names the thought while it streams, and gets a new key with the next thought', () => {
    const a = nowOf(turn({ phase: 'thinking', steps: [{ kind: 'thought', text: '**Reading the tab store**\n\nfirst' }] }))
    expect(a).toMatchObject({ kind: 'thinking', label: 'Thinking', subject: 'Reading the tab store' })
    const b = nowOf(turn({ phase: 'thinking', steps: [{ kind: 'thought', text: 'x' }, { kind: 'tool', id: 't' }, { kind: 'thought', text: 'y' }], tools: [{ id: 't', name: 'terminal', status: 'done' }] }))
    expect(b?.key).not.toBe(a?.key)
  })
  it('a running action comes before the thought that led to it, and several are counted', () => {
    const one = nowOf(turn({ phase: 'tool', steps: [{ kind: 'thought', text: 'x' }, { kind: 'tool', id: 't1' }], tools: [{ id: 't1', name: 'terminal', context: 'npx tsc --noEmit', status: 'running' }] }))
    expect(one).toMatchObject({ kind: 'tool', label: 'Running', subject: 'terminal npx tsc --noEmit', tool: 'terminal', key: 'tool:t1' })
    const two = nowOf(turn({ phase: 'tool', tools: [{ id: 't1', name: 'read_file', status: 'running' }, { id: 't2', name: 'search_files', context: 'useTabs', status: 'running' }, { id: 't0', name: 'patch', status: 'done' }] }))
    expect(two).toMatchObject({ label: 'Running 2 actions', subject: 'search_files useTabs', key: 'tool:t2' })
  })
  it('after an action ends and before the next token it waits for the model, not "thinking" an old thought', () => {
    const n = nowOf(turn({ phase: 'thinking', steps: [{ kind: 'thought', text: 'old' }, { kind: 'tool', id: 't1' }], tools: [{ id: 't1', name: 'terminal', status: 'done' }] }))
    expect(n).toMatchObject({ kind: 'waiting', label: 'Waiting for the model' })
  })
  it('says when the model writes an action, writes the reply, reconnects or starts sub-agents', () => {
    expect(nowOf(turn({ phase: 'formatting', steps: [{ kind: 'thought', text: 'x' }] }))).toMatchObject({ kind: 'preparing', label: 'Preparing an action' })
    expect(nowOf(turn({ phase: 'writing', steps: [{ kind: 'text', text: 'Done.' }] }))).toMatchObject({ kind: 'writing', label: 'Writing the reply' })
    expect(nowOf(turn({ phase: 'retrying', wait: 'reconnecting (2/5)' }))).toMatchObject({ kind: 'retrying', subject: 'reconnecting (2/5)' })
    // The reducer keeps the phase until the next token: an ordinary wait line that came since is not a reconnect.
    expect(nowOf(turn({ phase: 'retrying', wait: '( ^_^) mulling...' }))).toMatchObject({ kind: 'waiting', label: 'Waiting for the model' })
    expect(nowOf(turn({ phase: 'expanding' }))).toMatchObject({ kind: 'waiting', label: 'Starting sub-agents' })
  })
  it('a question or approval for the user comes before everything else', () => {
    const n = nowOf(turn({ phase: 'tool', tools: [{ id: 't1', name: 'terminal', status: 'running' }], prompt: { kind: 'approval', promptId: 'p1', generation: 1, command: 'rm -rf build', description: 'Delete the build folder' } }))
    expect(n).toMatchObject({ kind: 'prompt', label: 'Waiting for you', subject: 'Delete the build folder', key: 'prompt:p1' })
    expect(nowOf(turn({ prompt: { kind: 'clarify', promptId: 'p2', generation: 1, question: 'Which Henry?' } }))?.subject).toBe('Which Henry?')
  })
})

describe('revision 51: the strip and the tabs in the source', () => {
  const transcript = read('src/renderer/chat/Transcript.tsx')
  const css = read('src/renderer/styles/base.css')
  it('the thought streams in one place: the strip under the conversation, not in the scrolling flow', () => {
    expect(transcript).toMatch(/\{now && now\.kind !== 'prompt' \? <NowStrip now=\{now\}/) // a question or approval has its own card in the alert ring
    expect(transcript).not.toMatch(/function LiveThought/)
    // The strip is outside the scroller: a sibling of the box that holds it.
    expect(transcript.indexOf('<NowStrip now={now}')).toBeGreaterThan(transcript.indexOf('<QueryTicks box={box}'))
  })
  it('a conversation tab at work wears the turning ring, paused with the window and stilled for reduced motion', () => {
    expect(css).toMatch(/\.tab\[data-mark\]::after, \.tab:has\(> \[data-tab-mark\]\)::after \{[^}]*animation: hw-ring/s)
    expect(css).toMatch(/:root\[data-focus='false'\] \.tab::after/)
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{ \.tab\[data-mark\]::after[^}]*animation: none/)
    expect(css).toMatch(/\.tab\[data-session-tab\]:not\(\[aria-selected='true'\]\):not\(:hover\) \{ color:/)
    expect(read('src/renderer/sessions/SessionTabs.tsx')).toMatch(/data-mark=\{mark \|\| undefined\}/)
    expect(read('src/renderer/chat/ChatPane.tsx')).toMatch(/data-tab-mark=\{mark\}/)
  })
})
