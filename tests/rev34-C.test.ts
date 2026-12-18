import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { queueHeading, steerBlock, steerNotice } from '../src/renderer/chat/busySend'

const composer = readFileSync(join(__dirname, '..', 'src/renderer/chat/Composer.tsx'), 'utf8').replace(/\r\n/g, '\n')
// The text of one named function or block, from its first line to the next top-level closing brace.
const part = (start: string) => { const from = composer.indexOf(start); expect(from).toBeGreaterThan(-1); return composer.slice(from, composer.indexOf('\n  }\n', from) > -1 && start.startsWith('  ') ? composer.indexOf('\n  }\n', from) : composer.indexOf('\n}\n', from)) }

describe('rev 34, lane C: busy send helpers', () => {
  it('C1: a draft can steer only as text, outside a slash command, with no files and no question waiting', () => {
    expect(steerBlock('go left', 0, false)).toBeNull()
    expect(steerBlock('   ', 0, false)).toMatch(/Type the message/)
    expect(steerBlock('/undo', 0, false)).toMatch(/slash command/)
    expect(steerBlock('look at this', 2, false)).toMatch(/files/)
    expect(steerBlock('go left', 0, true)).toMatch(/waiting for your answer/)
  })

  it('C1: a refused correction says so and keeps the text; one that landed, or was sent on, says nothing', () => {
    expect(steerNotice('steered')).toBeNull()
    expect(steerNotice('undelivered')).toBeNull() // revision 35: it goes out as an ordinary message instead, as in Desktop
    expect(steerNotice('rejected')).toMatch(/refused.*still here/)
  })

  it('C2: the queue heading counts the messages and says they go in order when the reply ends', () => {
    expect(queueHeading(1)).toBe('1 message waiting, sent in order when the reply ends')
    expect(queueHeading(3)).toBe('3 messages waiting, sent in order when the reply ends')
  })
})

describe('rev 34, lane C: Composer wiring (source pins: the file touches the DOM at import)', () => {
  it('C3: the @ list is asked through completeAt 150 ms after the last key, and an older answer is dropped', () => {
    const effect = composer.slice(composer.indexOf('const slashOpen'), composer.indexOf('  const canSend = Boolean'))
    expect(effect).toContain('atToken(text, caret)')
    expect(effect).toContain('useChat.getState().completeAt(asked)')
    expect(effect).toContain('buildSlashItems(')
    expect(effect).toContain('const delay = askNow.current ? 0 : 150')
    expect(effect).toMatch(/if \(!stale\) \{ setAtOpen/)
    expect(effect).toContain('return () => { stale = true; clearTimeout(timer) }')
    expect(effect).toContain('.catch(() => { if (!stale) setSlash([]) })') // an empty or failed answer shows nothing
  })

  it('C3: taking a row applies insertReference, puts the caret where it says and asks again at once for a folder', () => {
    const complete = part('  const complete = (item: SlashItem) => {')
    expect(complete).toContain('insertReference(text, box.current?.selectionStart ?? caret, item.text)')
    expect(complete).toContain('askNow.current = !next.done')
    expect(complete).toContain('caretTo.current = next.caret')
    expect(composer).toContain('setSelectionRange(caretTo.current, caretTo.current)')
  })

  it('C3: Esc with a list open closes the list only; the Esc that stops the turn needs every list closed and an empty field', () => {
    const keys = composer.slice(composer.indexOf('  const onKey = (event'))
    const list = keys.indexOf("if (event.key === 'Escape') { event.preventDefault(); setSlash([]); return }")
    const stop = keys.indexOf("if (event.key === 'Escape' && turn.busy && !text)")
    expect(list).toBeGreaterThan(-1)
    expect(stop).toBeGreaterThan(list) // the list's Esc returns first
    expect(keys.indexOf('if (slash.length > 0)')).toBeLessThan(list)
  })

  it('C3: each row shows an icon for its kind before its display, and where it is (or its meta) at the right', () => {
    const list = composer.slice(composer.indexOf('role="listbox"'), composer.indexOf('{/* 10 px over the field'))
    expect(list).toMatch(/<Folder [\s\S]*<File [\s\S]*<AtSign /)
    expect(list.indexOf('<Folder')).toBeLessThan(list.indexOf('{item.display'))
    expect(list.indexOf('{item.display')).toBeLessThan(list.indexOf('{(atOpen && atWhere(item)) || item.meta}'))
    expect(list).toContain('{(atOpen && atWhere(item)) || item.meta}')
  })

  it('C4: the strip reads the store queue and calls the store actions by id', () => {
    const strip = part('function QueueStrip() {')
    expect(strip).toContain('useChat(s => s.queue)')
    expect(strip).toContain('useChat.getState().steerQueued(entry.id)')
    expect(strip).toContain('useChat.getState().replaceQueued(id, typed)')
    expect(strip).toContain('useChat.getState().removeQueued(entry.id)')
    // Steer now and Edit for every message Hermes has queued (the store takes two steps where Hermes offers no one-step control).
    expect(strip).toContain("busy && entry.admissionId && entry.status === 'queued' ?")
    expect(strip).toContain("{(entry.admissionId && entry.status === 'queued') || entry.status === 'held' ? (") // revision 36: a held message is edited here too
    // A list for other letters is never taken from: it is narrowed to the typed word until the answer lands.
    expect(composer).toMatch(/if \(!slashOpen\) \{ const word = asked\.toLowerCase\(\); setSlash\(items => items\.filter\(/)
    expect(strip).toContain('cleanUserPrompt(entry.text)') // the prompt tag and expanded attached-context boilerplate are never shown
    expect(strip).toContain('{failures[entry.id] ?') // a failure sits on its own row
  })

  it('C4: Remove takes two clicks, Enter saves an edit and Esc cancels it, the fold is remembered', () => {
    const strip = part('function QueueStrip() {')
    expect(strip).toContain('useTwoClick()')
    expect(strip).toMatch(/if \(twoClick\.confirm\(removeId\)\) run\(entry\.id, useChat\.getState\(\)\.removeQueued/)
    expect(strip).toMatch(/e\.key === 'Escape'\) \{ e\.preventDefault\(\); setEditing\(null\)/)
    expect(strip).toMatch(/e\.key === 'Enter' && !e\.nativeEvent\.isComposing\) \{ e\.preventDefault\(\); save\(/)
    expect(composer).toContain("'hermes-workstation:v1:queue-folded'")
    expect(strip).toContain('localStorage.setItem(QUEUE_FOLD')
    expect(composer).toContain('<QueueStrip />')
  })

  it('C5: while a turn runs the field keeps Stop and offers Queue (send) and Steer (steer)', () => {
    const busy = composer.slice(composer.indexOf('{turn.busy ? ('), composer.indexOf('Send message'))
    expect(busy).toMatch(/aria-label="Queue message" title=\{`Send this when the running reply ends[^`]*\(Ctrl\+Enter\)`\} onClick=\{submit\}/)
    expect(busy).toMatch(/aria-label="Steer the running reply" title=\{blocked \?\? `Send this into the running reply at its next step/)
    expect(busy).toMatch(/aria-label="Interrupt the running reply" title=\{blocked \?\? `Stop the running reply and send this instead/)
    expect(busy).toContain("onClick={() => void steerNow('redirect')}")
    expect(busy).toContain('onClick={stopTurn}')
  })

  it('C5: a correction clears the field only when it landed; the keys are native Desktop\'s (Enter follows the policy, Ctrl+Enter queues)', () => {
    const steer = part("  const steerNow = async (verb: 'steer' | 'redirect' = 'steer') => {")
    expect(steer).toContain("await (verb === 'steer' ? steer(typed) : redirect(typed))")
    expect(steer).toMatch(/if \(out === 'undelivered'\) \{\s*if \(draftKeyRef\.current === originKey\) void submit\(\)\s*return\s*\}/) // the reply had ended: sent only if still on the originating session
    expect(steer).toMatch(/if \(notice\) \{\s*if \(draftKeyRef\.current === originKey\) setFailed\(notice\)\s*\} else \{\s*setText\(/) // a refusal leaves the text
    const keys = composer.slice(composer.indexOf('  const onKey = (event'))
    expect(keys).toContain("if (turn.busy && !(event.ctrlKey || event.metaKey) && enterDoes !== 'queue') void steerNow(enterDoes === 'steer' ? 'steer' : 'redirect')")
    expect(composer).toContain('const enterDoes = busyAction(policy, blocked)')
  })
})
