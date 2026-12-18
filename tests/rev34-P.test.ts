import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { addTab, closeTab, MAX_TABS, OPEN_TABS_KEY, parseOpen, pruneTabs, stepTab } from '../src/renderer/sessions/openTabs'

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8')
const ids = (n: number) => Array.from({ length: n }, (_, i) => `s${i + 1}`)
afterEach(() => vi.unstubAllGlobals())

describe('rev 34, lane P: session tabs', () => {
  it('adds a tab once, at the end, and is the same array when it exists', () => {
    expect(addTab(['a', 'b'], 'c')).toEqual(['a', 'b', 'c'])
    const open = ['a', 'b']
    expect(addTab(open, 'a')).toBe(open)
  })

  it('at the cap the oldest inactive tab gives way', () => {
    const full = ids(MAX_TABS)
    expect(addTab(full, 'new')).toEqual([...full.slice(1), 'new'])
    // the oldest is the active one: the next oldest goes instead
    expect(addTab(full, 'new', 's1')).toEqual(['s1', ...full.slice(2), 'new'])
    expect(addTab(full, 'new').length).toBe(MAX_TABS)
  })

  it('closing the active tab opens its right neighbour, else the left, else a new conversation', () => {
    expect(closeTab(['a', 'b', 'c'], 'b', 'b')).toEqual({ ids: ['a', 'c'], open: 'c' })
    expect(closeTab(['a', 'b', 'c'], 'c', 'c')).toEqual({ ids: ['a', 'b'], open: 'b' })
    expect(closeTab(['a'], 'a', 'a')).toEqual({ ids: [], open: null })
  })

  it('closing another tab keeps the open conversation; an unknown id changes nothing', () => {
    expect(closeTab(['a', 'b', 'c'], 'a', 'c')).toEqual({ ids: ['b', 'c'], open: 'c' })
    const open = ['a', 'b']
    expect(closeTab(open, 'x', 'a')).toEqual({ ids: open, open: 'a' })
  })

  it('a new conversation getting its session id is one tab, not a switch', () => {
    // the draft is no tab (null); when its id arrives it is added once, at the end, and a repeat changes nothing
    let open = addTab(['a'], 'made')
    expect(open).toEqual(['a', 'made'])
    open = addTab(open, 'made')
    expect(open).toEqual(['a', 'made'])
  })

  it('prunes only sessions the list once held, or everything unlisted on the first list', () => {
    const listed = new Set(['a', 'c'])
    expect(pruneTabs(['a', 'b', 'c'], listed, null)).toEqual(['a', 'c']) // first list after launch: b is gone
    expect(pruneTabs(['a', 'b', 'c', 'fresh'], listed, new Set(['a', 'b', 'c']))).toEqual(['a', 'c', 'fresh']) // b was listed and is gone; fresh was never listed yet
    const open = ['a', 'c']
    expect(pruneTabs(open, listed, null)).toBe(open)
  })

  it('steps to the next and previous tab, wrapping, with null as the new conversation', () => {
    const order = ['a', 'b', null]
    expect(stepTab(order, 'a', 1)).toBe('b')
    expect(stepTab(order, 'b', 1)).toBe(null)
    expect(stepTab(order, null, 1)).toBe('a')
    expect(stepTab(order, 'a', -1)).toBe(null)
    expect(stepTab(order, 'zzz', 1)).toBe('a') // the open session has no tab: start from the edge
    expect(stepTab(order, 'zzz', -1)).toBe(null)
    expect(stepTab([], 'a', 1)).toBe('a')
  })

  it('restores from a damaged stored value', () => {
    expect(parseOpen(null)).toEqual([])
    expect(parseOpen('{not json')).toEqual([])
    expect(parseOpen('{"a":1}')).toEqual([])
    expect(parseOpen('["a",3,null,"","b","a"]')).toEqual(['a', 'b'])
    expect(parseOpen(JSON.stringify(ids(30)))).toEqual(ids(30).slice(-MAX_TABS))
  })

  it('the store reads localStorage at start and writes each change; a blocked store loses only the preference', async () => {
    const data = new Map<string, string>([[OPEN_TABS_KEY, '["x","y"]']])
    vi.stubGlobal('localStorage', { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) })
    vi.resetModules()
    const { useOpenTabs } = await import('../src/renderer/sessions/openTabs')
    expect(useOpenTabs.getState().ids).toEqual(['x', 'y'])
    useOpenTabs.getState().set(['x', 'y', 'z'])
    expect(data.get(OPEN_TABS_KEY)).toBe('["x","y","z"]')
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } })
    vi.resetModules()
    const blocked = await import('../src/renderer/sessions/openTabs')
    expect(blocked.useOpenTabs.getState().ids).toEqual([])
    expect(() => blocked.useOpenTabs.getState().set(['q'])).not.toThrow()
  })

  it('the strip is mounted in the conversation column and wired the way the sidebar opens sessions', () => {
    expect(read('src/renderer/App.tsx')).toMatch(/<SessionTabs \/>\s*<\/ErrorBoundary>\s*<ErrorBoundary name="Conversation" resetKey=\{selected\}><Transcript \/><\/ErrorBoundary>/) // audit 36: the Transcript has a boundary of its own
    const tabs = read('src/renderer/sessions/SessionTabs.tsx')
    expect(tabs).toContain('useSessions.getState().select(to)') // a click opens a session as a sidebar row does; null is New session
    expect(tabs).toContain("role=\"tab\"")
    expect(tabs).toContain('no-drag')
    expect(tabs).toContain('onAuxClick') // middle click closes
    expect(tabs).toContain("e.key !== 'Tab'") // Ctrl+Tab, Ctrl+Shift+Tab
    expect(tabs).toContain('useTwoClick') // a tab still at work asks for a second click
    expect(tabs).not.toMatch(/window\.gw|session\.(delete|mutate|detach|resume)/) // closing a tab never touches the session
    expect(tabs).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/) // tokens only
  })
})
