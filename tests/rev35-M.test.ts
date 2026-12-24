import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { leaveQuietWindow } from './quietWindow'
import { discard } from '../src/main/project'
import { readSessionCost, readSessionCosts } from '../src/main/stats'
import { groupSessions, parsePrefs } from '../src/renderer/sessions/groupSessions'
import { busyAction, busyMode, steerBlock } from '../src/renderer/chat/busySend'
import { resetWatch } from '../src/renderer/sessions/watch'

const read = (path: string) => readFileSync(path, 'utf8')
const ev = (type: string, payload: Record<string, unknown> = {}) => ({ type, session_id: 'a', payload }) as never

/** The chat store over a fake gateway: every request is recorded, answers come from `handlers`. */
async function chat(handlers: Record<string, (params: any) => unknown> = {}) {
  vi.resetModules()
  const calls: Array<{ method: string; params: any }> = []
  const base: Record<string, (params: any) => unknown> = {
    'session.transcript': () => ({ rows: [{ role: 'user', text: 'one', row_id: 3 }, { role: 'assistant', text: 'ok', row_id: 4 }] }),
    'session.resume': () => ({ subscription_id: 's', execution_generation: 3, revision: 5 }),
    'prompt.submit': () => ({ status: 'queued', admission_id: `adm${calls.filter(c => c.method === 'prompt.submit').length}` }),
    'config.get': () => ({ key: 'busy', value: 'interrupt', scope: 'session' }),
    ...handlers
  }
  vi.stubGlobal('window', {
    gw: { request: async (method: string, params: any) => { calls.push({ method, params }); const h = base[method]; if (!h) return {}; return h(params) } },
    shell: { sessionCost: async () => null, sessionFigures: async () => null }, addEventListener: () => {}, dispatchEvent: () => true
  })
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
  const { useChat } = await import('../src/renderer/chat/useChat')
  await useChat.getState().open('a')
  const of = (method: string) => calls.filter(c => c.method === method).map(c => c.params)
  return { useChat, of, calls }
}
/** A session with a reply running: the first send attaches, `message.start` makes it busy. */
async function running(handlers: Record<string, (params: any) => unknown> = {}) {
  let first = true
  const made = await chat({ 'prompt.submit': () => { if (first) { first = false; return { status: 'started', admission_id: 'adm0' } } return { status: 'queued', admission_id: 'adm1' } }, ...handlers })
  await made.useChat.getState().send('first')
  made.useChat.getState().onEvent(ev('message.start'))
  await Promise.resolve(); await Promise.resolve()
  return made
}

afterEach(() => { vi.unstubAllGlobals(); leaveQuietWindow(); resetWatch() })

describe("revision 35: native Desktop's keys while a reply runs", () => {
  it("Enter does what Hermes's busy input policy says for text that can reach the reply, and queues otherwise", () => {
    expect(busyAction('interrupt', null)).toBe('interrupt')
    expect(busyAction('steer', null)).toBe('steer')
    expect(busyAction('queue', null)).toBe('queue')
    // A command, a message with files, or a reply parked on a question cannot be corrected: it queues.
    expect(busyAction('interrupt', steerBlock('/help', 0, false))).toBe('queue')
    expect(busyAction('interrupt', steerBlock('look', 1, false))).toBe('queue')
    expect(busyAction('steer', steerBlock('look', 0, true))).toBe('queue')
    // A policy not read yet never interrupts.
    expect(busyAction(null, null)).toBe('queue')
    expect([busyMode('interrupt'), busyMode('steer'), busyMode('queue'), busyMode('loud'), busyMode(undefined)]).toEqual(['interrupt', 'steer', 'queue', null, null])
  })

  it('the policy is asked of the session when a turn starts', async () => {
    const { useChat, of } = await running({ 'config.get': () => ({ key: 'busy', value: 'steer', scope: 'session' }) })
    await new Promise(r => setTimeout(r, 0))
    expect(of('config.get')).toEqual([{ session_id: 'a', key: 'busy' }])
    expect(useChat.getState().busyMode).toBe('steer')
  })

  it('an interrupt is session.redirect with the generation; the turn then shows the correction where it was sent', async () => {
    const answers: any[] = [{ status: 'redirected', text: 'x', execution_generation: 3 }, { status: 'rejected', delivered: false }, { status: 'rejected' }]
    const { useChat, of } = await running({ 'session.redirect': () => answers.shift() })
    expect(await useChat.getState().redirect('  do the other thing ')).toBe('steered')
    expect(of('session.redirect')[0]).toEqual({ session_id: 'a', text: 'do the other thing', execution_generation: 3 })
    expect(useChat.getState().turn.steps.at(-1)).toMatchObject({ kind: 'user', text: 'do the other thing', status: 'redirected' })
    const count = useChat.getState().turn.steps.length
    expect(await useChat.getState().redirect('b')).toBe('undelivered') // nothing saw it: the field sends it as a message
    expect(await useChat.getState().redirect('c')).toBe('rejected') // may have been delivered: never sent again
    expect(useChat.getState().turn.steps).toHaveLength(count)
    expect(of('session.steer')).toHaveLength(0)
  })

  it('both calls are in the contract the window may use', () => {
    const contract = read('src/shared/used-contract.ts')
    expect(contract).toMatch(/'session\.redirect', 'config\.get'/)
  })
})

describe('revision 35: an edit or a steer of a waiting message can fail without losing it', () => {
  const listed = (id: string, status = 'queued') => ev('session.info', { pending: [
    { admission_id: 'adm0', input_id: 'turn', status: 'started', text: 'first', controls: [] },
    { admission_id: 'adm1', input_id: id, status, text: 'later', controls: [] }
  ] })

  it('the new text is queued first, and only then the old message is removed', async () => {
    const { useChat, calls } = await running()
    await useChat.getState().send('later')
    const [entry] = useChat.getState().queue
    useChat.getState().onEvent(listed(entry.id))
    const before = calls.length
    await useChat.getState().replaceQueued(entry.id, 'changed')
    expect(calls.slice(before).map(c => c.method)).toEqual(['prompt.submit', 'prompt.cancel'])
    expect(useChat.getState().queue.map(e => e.text.split('\n')[0])).toEqual(['changed'])
  })

  it('a new text that cannot be sent leaves the old message waiting, untouched', async () => {
    let sends = 0
    const { useChat, of } = await running({ 'prompt.submit': () => { sends += 1; if (sends === 1) return { status: 'started', admission_id: 'adm0' }; if (sends === 2) return { status: 'queued', admission_id: 'adm1' }; throw new Error('queue full') } })
    await useChat.getState().send('later')
    const [entry] = useChat.getState().queue
    useChat.getState().onEvent(listed(entry.id))
    await expect(useChat.getState().replaceQueued(entry.id, 'changed')).rejects.toThrow(/queue full/)
    expect(of('prompt.cancel')).toHaveLength(0)
    expect(useChat.getState().queue.map(e => e.id)).toEqual([entry.id])
  })

  it('an old message that started meanwhile is not cancelled: that would stop its turn', async () => {
    let made: Awaited<ReturnType<typeof running>>
    let sends = 0
    made = await running({ 'prompt.submit': () => {
      sends += 1
      if (sends === 1) return { status: 'started', admission_id: 'adm0' }
      if (sends === 2) return { status: 'queued', admission_id: 'adm1' }
      // While the edit is on its way Hermes starts the old message.
      made.useChat.getState().onEvent(ev('session.info', { pending: [{ admission_id: 'adm1', input_id: made.useChat.getState().queue[0].id, status: 'started', text: 'later', controls: [] }] }))
      return { status: 'queued', admission_id: 'adm2' }
    } })
    await made.useChat.getState().send('later')
    const [entry] = made.useChat.getState().queue
    made.useChat.getState().onEvent(listed(entry.id))
    await made.useChat.getState().replaceQueued(entry.id, 'changed')
    expect(made.of('prompt.cancel')).toHaveLength(0)
  })

  it('a steer that cannot be removed from the queue afterwards says the message will also run', async () => {
    const { useChat } = await running({ 'session.steer': () => ({ status: 'queued' }), 'prompt.cancel': () => { throw new Error('gone') } })
    await useChat.getState().send('later')
    const [entry] = useChat.getState().queue
    useChat.getState().onEvent(listed(entry.id))
    await expect(useChat.getState().steerQueued(entry.id)).rejects.toThrow(/will also run/)
    expect(useChat.getState().queue).toHaveLength(1) // still listed: nothing is hidden from the user
  })
})

describe('revision 35: the conversation tab strip does not end on a hard line', () => {
  it('it casts the same shadow as the header above it, over the header', () => {
    expect(read('src/renderer/sessions/SessionTabs.tsx')).toContain('<div className="relative z-[11] shrink-0 bg-sb shadow-head">')
    expect(read('src/renderer/App.tsx')).toContain('<div className="relative z-10 shrink-0 bg-sb shadow-head">')
  })
})

describe('revision 35: the session list ordered by cost', () => {
  const NOW = Date.UTC(2026, 10, 27, 18) / 1000
  const row = (id: string, ago: number, extra: Record<string, unknown> = {}) => ({ session_id: id, started_at: NOW - ago, last_active_at: NOW - ago, message_count: 1, source: 'gui', ...extra }) as never
  const rows = [row('cheap', 60), row('dear', 9 * 86_400), row('mid', 2 * 86_400), row('pin', 30 * 86_400, { pinned: true })]
  const costs = { cheap: 0.1, dear: 98.15, mid: 4 }

  it('the most expensive session leads one list, however old it is; pinned stay on top; an unknown cost counts as nothing', () => {
    const out = groupSessions(rows, NOW, { order: 'cost', costs })
    expect(out.map(g => [g.label, g.rows.map(r => r.session_id)])).toEqual([['PINNED', ['pin']], ['ALL SESSIONS', ['dear', 'mid', 'cheap']]])
    // Positive control: the same rows by activity are cut into date buckets.
    expect(groupSessions(rows, NOW, { order: 'active' }).length).toBeGreaterThan(2)
    // A chosen grouping other than date is kept, ranked inside.
    expect(groupSessions(rows, NOW, { order: 'cost', group: 'source', costs }).at(-1)!.rows.map(r => r.session_id)).toEqual(['dear', 'mid', 'cheap'])
    expect(parsePrefs(JSON.stringify({ order: 'cost' })).order).toBe('cost')
  })

  it("every session's cost comes from one read of the ledger and agrees with the single read, compressed parts included", () => {
    const dir = mkdtempSync(join(tmpdir(), 'hw-costs-'))
    const path = join(dir, 'state.db')
    const db = new DatabaseSync(path)
    db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, parent_session_id TEXT, end_reason TEXT, actual_cost_usd REAL, estimated_cost_usd REAL);
      INSERT INTO sessions VALUES ('old', NULL, 'compression', 2.5, 9), ('live', 'old', NULL, NULL, 1.25), ('other', NULL, NULL, NULL, NULL), ('child', 'other', NULL, 0.5, NULL)`)
    db.close()
    try {
      const all = readSessionCosts(path)
      expect(all).toEqual({ old: 2.5, live: 3.75, other: 0, child: 0.5 }) // a sub-agent's parent did not end by compression: not added
      for (const id of ['old', 'live', 'child']) expect(all[id]).toBe(readSessionCost(id, path))
      expect(readSessionCosts(join(dir, 'missing.db'))).toEqual({})
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('the list asks for it once, only for that order, and shows the figure in the row', () => {
    const sidebar = read('src/renderer/sessions/Sidebar.tsx')
    expect(sidebar).toContain('if (!byCost) return')
    expect(sidebar).toContain('window.shell.sessionCosts()')
    expect(sidebar).toContain('cost={byCost ? costs[r.session_id] ?? 0 : undefined}')
    expect(read('src/main/index.ts')).toContain("ipcMain.handle('stats:costs', event => { fromMainWindow(event); return readSessionCosts() })")
  })
})

describe("revision 35: the Project tab's discard", () => {
  it("never deletes a new folder that holds Hermes's own folder; another new folder is deleted", async () => {
    const repo = mkdtempSync(join(tmpdir(), 'hw-proj-'))
    const before = process.env.HERMES_HOME
    try {
      execFileSync('git', ['init', '-q'], { cwd: repo })
      mkdirSync(join(repo, 'AppData', 'hermes'), { recursive: true })
      writeFileSync(join(repo, 'AppData', 'hermes', 'state.db'), 'x')
      mkdirSync(join(repo, 'scratch'))
      writeFileSync(join(repo, 'scratch', 'a.txt'), 'a')
      process.env.HERMES_HOME = join(repo, 'AppData', 'hermes')
      await expect(discard(repo, 'AppData/')).rejects.toThrow(/Hermes's own folder is inside/)
      expect(existsSync(join(repo, 'AppData', 'hermes', 'state.db'))).toBe(true)
      await discard(repo, 'scratch/')
      expect(existsSync(join(repo, 'scratch'))).toBe(false)
    } finally {
      if (before === undefined) delete process.env.HERMES_HOME; else process.env.HERMES_HOME = before
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('the tab is reachable from the sidebar and the palette', () => {
    expect(read('src/renderer/sessions/Sidebar.tsx')).toMatch(/data-nav="project"[\s\S]{0,400}? onClick=\{\(\) => openProject\(\)\}/) // a tooltip now sits between the two
    expect(read('src/renderer/palette/Palette.tsx')).toContain("if (entry.id === 'a-project') { openProject(); return }")
  })
})

describe('revision 35: speech can be played', () => {
  it("the window's policy lets it play the data: clip Hermes answers with (seen live: every reading was refused), and still loads nothing remote", () => {
    const csp = read('src/renderer/index.html').match(/Content-Security-Policy" content="([^"]+)"/)![1]
    const media = csp.split(';').map(d => d.trim()).find(d => d.startsWith('media-src'))!
    expect(media.split(' ')).toContain('data:')
    for (const directive of csp.split(';').filter(d => /^\s*(img|media|default)-src/.test(d))) expect(directive).not.toMatch(/http|\*/)
    // One player for the message button, the automatic reading and the spoken conversation: never two voices.
    const transcript = read('src/renderer/chat/Transcript.tsx')
    expect(transcript).toContain("try { await speak(text, who) } catch (err) {")
    expect(transcript).not.toContain('new Audio(')
  })
})

describe('revision 35: the microphone is never opened by the window itself', () => {
  it('a conversation left on is off again at the next launch; reading aloud is remembered', () => {
    expect(read('src/renderer/chat/useVoice.ts')).toContain("{ ...parsePrefs(localStorage.getItem(KEY)), conversation: false }")
  })
})
