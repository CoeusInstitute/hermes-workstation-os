import { beforeEach, describe, expect, it } from 'vitest'
import { toUrl } from '../src/renderer/viewport/BrowserTab'
import { close, hasClosed, notClosed, openFile, openWeb, reopenClosed, tabTitle, useTabs } from '../src/renderer/viewport/useTabs'

beforeEach(() => useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph', dirty: {}, out: {} }))

describe('useTabs', () => {
  it('opens the same file once', () => {
    openFile('D:\\notes\\a.md')
    openFile('d:/notes/a.md')
    expect(useTabs.getState().tabs).toHaveLength(2)
  })

  it('closing the active tab activates its left neighbour', () => {
    openFile('D:\\a.md')
    openFile('D:\\b.md')
    openFile('D:\\c.md')
    const [, a, b, c] = useTabs.getState().tabs
    useTabs.getState().activate(b.id)
    close(b.id)
    expect(useTabs.getState().active).toBe(a.id)
    close(c.id)
    expect(useTabs.getState().active).toBe(a.id)
  })

  it('keeps the graph tab', () => {
    close('graph')
    expect(useTabs.getState().tabs.map(t => t.id)).toEqual(['graph'])
  })

  it('focuses an existing web tab, but every blank tab is new', () => {
    openWeb('https://example.com/')
    openWeb('about:blank')
    openWeb('about:blank')
    openWeb('https://example.com/')
    expect(useTabs.getState().tabs).toHaveLength(4)
    expect(useTabs.getState().active).toBe(useTabs.getState().tabs[1].id)
  })

  it('titles: file name, page title, else host', () => {
    openFile('D:\\x\\y\\notes.md')
    openWeb('https://example.com/a')
    const [, file, web] = useTabs.getState().tabs
    expect(tabTitle(file)).toBe('notes.md')
    expect(tabTitle(web)).toBe('example.com')
    useTabs.getState().patchTab(web.id, { title: 'Example' })
    expect(tabTitle(useTabs.getState().tabs[2])).toBe('Example')
  })
})

describe('toUrl', () => {
  it.each([
    ['example.com', 'https://example.com'],
    ['http://localhost:3000', 'http://localhost:3000'],
    ['localhost:3000/x', 'http://localhost:3000/x'],
    ['cats', 'https://duckduckgo.com/?q=cats'],
    ['best pizza.com', 'https://duckduckgo.com/?q=best%20pizza.com']
  ])('%s', (input, out) => expect(toUrl(input)).toBe(out))
})

describe('tabs in a window of their own, and tabs closed by mistake (revision 126)', () => {
  it('a tab that leaves the strip gives the view to its neighbour, is never the neighbour of another, and is not kept over a restart', () => {
    openFile('D:\\a.md'); openFile('D:\\b.md'); openFile('D:\\c.md')
    const [, a, b, c] = useTabs.getState().tabs
    useTabs.getState().setOut(b.id, true)
    close(c.id)
    expect(useTabs.getState().active).toBe(a.id)
    useTabs.getState().setOut(a.id, true)
    expect(useTabs.getState().active).toBe('graph')
    useTabs.getState().activate(a.id) // it is up where it stands: the canvas keeps its view
    expect(useTabs.getState().active).toBe('graph')
    close(a.id)
    expect(useTabs.getState().out).toEqual({ [b.id]: true })
    expect(JSON.stringify(useTabs.persist.getOptions().partialize!(useTabs.getState()))).not.toContain('"out"')
  })
  it('the last closed tab comes back; one that moved to another window does not', () => {
    while (hasClosed()) reopenClosed()
    useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph' })
    openFile('D:\\a.md'); openWeb('https://example.com/')
    const [, a, web] = useTabs.getState().tabs
    close(a.id); close(web.id); notClosed(web.id)
    reopenClosed()
    expect(useTabs.getState().tabs.slice(1).map(tabTitle)).toEqual(['a.md'])
    expect(hasClosed()).toBe(false)
  })
})
