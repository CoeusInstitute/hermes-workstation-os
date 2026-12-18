import { describe, expect, it } from 'vitest'
import { bareAddress, LOCK_MS, parseKey, pickTab, refusal, tabLine, workstationTag } from '../src/shared/canvasPilot'

const open = { session: null, foreground: true }
const front = { session: 'local-front', foreground: true }
const back = { session: 'local-back', foreground: false }

describe('who may change a tab', () => {
  it('lets the open conversation work in any page, file or terminal, User\'s included', () => {
    for (const kind of ['web', 'mail', 'file', 'terminal']) expect(refusal({ kind }, front, undefined, 0)).toBeNull()
    expect(refusal({ kind: 'web' }, open, undefined, 0)).toBeNull() // a call that names no session is the open conversation
  })

  it('never lets anyone drive the settings tab or the graph', () => {
    for (const who of [open, front, back]) for (const kind of ['settings', 'graph']) expect(refusal({ kind, owner: who.session ?? undefined }, who, undefined, 0)).toMatch(/window's own/)
  })

  it('keeps a session in the background to the tabs it opened itself', () => {
    expect(refusal({ kind: 'web', owner: 'local-back' }, back, undefined, 0)).toBeNull()
    expect(refusal({ kind: 'web' }, back, undefined, 0)).toMatch(/belongs to the user/) // the user's tab
    expect(refusal({ kind: 'web', owner: 'local-other' }, back, undefined, 0)).toMatch(/another session/)
    expect(refusal({ kind: 'terminal' }, back, undefined, 0)).toMatch(/opened itself/)
  })

  it('lets a session in the background use a mailbox, of which there is only one per account', () => {
    expect(refusal({ kind: 'mail' }, back, undefined, 0)).toBeNull()
  })

  it('gives a tab to the session that last changed it for a minute, whoever asks next', () => {
    const now = 1_000_000
    expect(refusal({ kind: 'web' }, front, { session: 'local-back', at: now - 5_000 }, now)).toMatch(/another Hermes session is working in this tab/)
    expect(refusal({ kind: 'mail' }, back, { session: 'local-front', at: now - 5_000 }, now)).toMatch(/another Hermes session/)
    expect(refusal({ kind: 'web' }, front, { session: 'local-back', at: now - LOCK_MS - 1 }, now)).toBeNull() // a minute on, it is free
    expect(refusal({ kind: 'web' }, front, { session: 'local-front', at: now }, now)).toBeNull() // its own claim never blocks it
    expect(refusal({ kind: 'web' }, open, { session: 'open', at: now }, now)).toBeNull()
  })
})

describe('which tab a command means', () => {
  const tabs = [{ id: 'graph', n: 1 }, { id: 'a1b2', n: 2 }, { id: 'c3d4', n: 5 }] // 3 and 4 were closed: their numbers are not reused

  it('takes a number from the list, an id, or the fallback when nothing is named', () => {
    expect(pickTab(tabs, '2', 'c3d4').id).toBe('a1b2')
    expect(pickTab(tabs, 5, undefined).id).toBe('c3d4')
    expect(() => pickTab(tabs, 3, undefined)).toThrow(/no tab 3/) // a closed tab's number means nothing, not its neighbour
    expect(pickTab(tabs, 'c3d4', undefined).id).toBe('c3d4')
    expect(pickTab(tabs, undefined, 'a1b2').id).toBe('a1b2')
    expect(pickTab(tabs, '', 'a1b2').id).toBe('a1b2')
  })

  it('says how to find one when the tab does not exist or none was ever used', () => {
    expect(() => pickTab(tabs, '9', 'a1b2')).toThrow(/no tab 9; canvas tabs/)
    expect(() => pickTab(tabs, undefined, undefined)).toThrow(/open one/)
    expect(() => pickTab(tabs, undefined, 'closed-since')).toThrow(/open one/)
  })
})

describe('what Hermes is told is open', () => {
  const tab = (n: number, kind: string, extra: object = {}) => ({ id: `t${n}`, n, kind, title: '', active: false, ...extra })

  it('says one tab in one line: what it holds, and what matters about it', () => {
    expect(tabLine(tab(2, 'file', { path: 'C:\\Projects\\x\\config.yaml', dirty: true, active: true }))).toBe('2 file C:\\Projects\\x\\config.yaml (in view, unsaved edits)')
    expect(tabLine(tab(3, 'web', { url: 'https://github.com/example-org/demo-app/pulls?q=is%3Aopen&token=abc', title: 'Pull requests' }))).toBe('3 web github.com/example-org/demo-app/pulls "Pull requests"')
    expect(tabLine(tab(4, 'mail', { account: 'outlook', title: 'Mail - User' }))).toBe('4 mail outlook "Mail - User"')
    expect(tabLine(tab(5, 'terminal', { title: 'PowerShell 2' }))).toBe('5 terminal PowerShell 2')
    expect(tabLine(tab(6, 'web', { url: 'https://vercel.com/', owner: 'local-x' }))).toBe('6 web vercel.com (opened by Hermes)')
  })

  it('never carries a query or a fragment: they can hold tokens', () => {
    expect(bareAddress('https://app.example.com/reset?token=SECRET#frag')).toBe('app.example.com/reset')
    expect(bareAddress('about:blank')).toBe('about:blank')
  })

  it('cannot be closed early by a title or a path that holds a bracket', () => {
    const tag = workstationTag([tab(1, 'graph', { active: true }), tab(2, 'web', { url: 'https://x.dev/', title: 'Inbox [3] ] done\nnew line' })], [])
    expect(tag.slice(2).indexOf(']')).toBe(tag.length - 3) // the only closing bracket is the last character
    expect(tag).toContain('"Inbox 3 done new line"')
  })

  it('names the sites used in the browser, newest first, and caps both lists', () => {
    const sites = Array.from({ length: 20 }, (_x, i) => `site${i}.com`)
    const tabs = [tab(1, 'graph', { active: true }), ...Array.from({ length: 20 }, (_x, i) => tab(i + 2, 'web', { url: `https://p${i}.dev/` }))]
    const tag = workstationTag(tabs, sites)
    expect(tag).toContain('sites used in this browser: site0.com, site1.com')
    expect(tag).toContain('site11.com, more with canvas sites]')
    expect(tag).not.toContain('site12.com')
    expect(tag).toContain('and 7 more (canvas tabs)')
  })
})

describe('a key as Hermes writes it', () => {
  it('becomes the key code and modifiers the window sends to a page', () => {
    expect(parseKey('Enter')).toEqual({ keyCode: 'Enter', modifiers: [] })
    expect(parseKey('ctrl+shift+a')).toEqual({ keyCode: 'A', modifiers: ['control', 'shift'] })
    expect(parseKey('Esc')).toEqual({ keyCode: 'Escape', modifiers: [] })
    expect(parseKey('F5')).toEqual({ keyCode: 'F5', modifiers: [] })
    expect(parseKey('Alt+Left')).toEqual({ keyCode: 'Left', modifiers: ['alt'] })
  })

  it('refuses what it does not know instead of sending something else', () => {
    expect(() => parseKey('Hyper+K')).toThrow(/unknown modifier/)
    expect(() => parseKey('Frobnicate')).toThrow(/unknown key/)
  })
})

describe('the sites Hermes is told User uses', () => {
  it('puts where the user has been first, newest first, then saved logins, then bookmarks, each once', async () => {
    const { mergeSites } = await import('../src/renderer/viewport/sites')
    const sites = mergeSites({ 'github.com': 200, 'vercel.com': 300 }, ['https://app.box.com/login', 'github.com'], ['https://www.supabase.com/dashboard/x?y=1', 'file:///C:/x.html', 'http://localhost:3000'])
    expect(sites.map(s => s.host)).toEqual(['vercel.com', 'github.com', 'app.box.com', 'supabase.com'])
  })

  it('keeps hosts only, and nothing local', async () => {
    const { hostOf } = await import('../src/renderer/viewport/sites')
    expect(hostOf('https://www.Example.com/a/b?token=1#x')).toBe('example.com')
    expect(hostOf('portal.azure.com')).toBe('portal.azure.com')
    for (const local of ['http://localhost:5173', 'http://127.0.0.1:8790/mcp', 'about:blank', 'file:///C:/x.html', 'intranet']) expect(hostOf(local)).toBe('')
  })
})
