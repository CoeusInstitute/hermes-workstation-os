import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { actionBlock, heldShown } from '../src/renderer/chat/messageActions'

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n')
const entry = (id: string) => ({ id, text: 't', status: 'queued' as const, canSteer: true, canReplace: true, local: true })

describe('rev 34, lane T: message actions, timestamps, held rows, Compress', () => {
  it('T1: the actions are blocked, with the reason, while a reply runs or messages wait', () => {
    expect(actionBlock(false, false)).toBe('')
    expect(actionBlock(true, false)).toMatch(/still running/)
    expect(actionBlock(false, true)).toMatch(/waiting behind/)
    expect(actionBlock(true, true)).toMatch(/still running/)
  })

  it('T3: a held row is hidden only when the queue strip already shows its entry', () => {
    expect(heldShown('k1', [entry('k1'), entry('k2')])).toBe(false)
    expect(heldShown('k3', [entry('k1')])).toBe(true) // redirected, steered, sent: not in the queue, still drawn
    expect(heldShown('k1', [])).toBe(true)
  })

  const transcript = read('src/renderer/chat/Transcript.tsx')
  const user = transcript.slice(transcript.indexOf('function UserMessage'), transcript.indexOf('function StoredRow'))

  it('T1: a stored user message gets Edit, Retry and Rewind, each wired to its store action; Retry and Rewind take two clicks', () => {
    expect(user).toContain('const { edit, retry, rewind } = useChat.getState()')
    expect(user).toContain('const stored = rewindable(row)')
    expect(user).toContain('run(() => edit(row, draft))')
    expect(user).toMatch(/guarded\('retry'[^\n]*Ask again from here\?[^\n]*retry\(row\)/)
    expect(user).toMatch(/guarded\('rewind'[^\n]*Remove this and everything after\?/)
    expect(user).toContain('await rewind(row)')
    expect(user).toContain('if (two.confirm(id)) run(act)') // the first click only arms
    expect(user).toContain('const two = useTwoClick()')
    expect(user).not.toMatch(/onClick=\{[^}]*\bedit\(row/) // Edit itself opens the field, the send is explicit
  })

  it('T1: the actions are disabled while a turn runs, with the reason as the tooltip', () => {
    expect(user).toContain('actionBlock(busy, waiting)')
    expect(user).toContain('const dead = Boolean(block) || working')
    expect(user).toContain("title={block || (id === 'retry' ?")
    expect(user).toContain("title={block || 'Edit this message and send it again. Sending removes the messages after it.'}")
  })

  it('T1: Rewind puts the text in the message field through the palette channel, and every failure is shown by its message', () => {
    expect(user).toContain("new CustomEvent('hw:compose', { detail: out.text })")
    expect(read('src/renderer/chat/Composer.tsx')).toContain("addEventListener('hw:compose'")
    expect(user).toContain('.catch(e => setError(')
    expect(user).toContain('role="alert"')
  })

  it('T1: the edit field sends on Enter, breaks the line on Shift+Enter, cancels on Esc and warns first', () => {
    expect(user).toContain("e.key === 'Escape'")
    expect(user).toContain("e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing")
    expect(user).toContain('The messages after this one will be removed.')
    expect(user).toContain('setDraft(shown)') // the text without the prompt tag or attached-context boilerplate
    expect(user).toContain('stripAttachedContext(stripWorkstationTag(row.text))')
  })

  it('T1: a user message has Copy; an assistant row keeps Speak and Copy', () => {
    expect(user).toContain('<CopyButton text={shown} label="Copy this message" />')
    expect(transcript).toContain('<SpeakButton text={row.text} /><CopyButton text={row.text} />')
  })

  it('T2: both kinds of row show their time on hover and a finished turn shows how long it took, without a new line of height', () => {
    expect(user).toContain('formatStamp(row.timestamp)')
    expect(user).toContain('absolute -bottom-3') // floats over the bubble edge
    expect(transcript).toContain('const stamp = formatStamp(row.timestamp)')
    expect(transcript).toContain('group-hover/msg:opacity-100">{stamp}')
    expect(transcript).toContain('Took {formatDuration(row.duration_s)}')
    expect(transcript).toContain('This turn took ${formatDuration(row.duration_s)}')
  })

  it('T3: the live turn skips a held row that is in the queue', () => {
    expect(transcript).toContain('const queue = useChat(s => s.queue)')
    expect(transcript).toContain('heldShown(step.key, queue) ? <HeldMessage')
  })

  const panel = read('src/renderer/context/ContextBreakdown.tsx')

  it('T4: Compress is two clicks, disabled with a reason, shows its working state and result, then rereads the breakdown', () => {
    expect(panel).toContain("if (two.confirm('compress')) compress()")
    expect(panel).toContain('useChat.getState().compress()')
    expect(panel).toContain("!attached ? 'The session is only being read. Send a message in it first.' : actionBlock(busy, waiting)")
    expect(panel).toContain('disabled={Boolean(blocked) || compressing}')
    expect(panel).toContain('title={blocked ||')
    expect(panel).toContain('Compressing…')
    expect(panel).toContain('{squeezed.headline}{squeezed.detail')
    expect(panel).toContain("window.gw.request<Breakdown>('session.context_breakdown', { session_id: id })")
    expect(panel).toContain('setSqueezed(out)')
    expect(panel).toContain('Could not compress the conversation: {squeezeError}')
  })
})
