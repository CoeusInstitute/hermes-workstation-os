// @vitest-environment jsdom
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearFaviconCache, faviconKeyFor, faviconResponse, registerFaviconUrl, setFaviconDir } from '../src/main/favicons'
import { clearPageMenus, recordPageMenu, registerPageMenuIpc } from '../src/main/pageMenu'
import { persistableFavicon, rememberHostFavicon } from '../src/shared/favicon'
import { pageMenuModel, type PageMenuPayload, searchUrl } from '../src/shared/pageMenu'
import { dropIndex, knownFavicon, rememberFavicon, useTabs } from '../src/renderer/viewport/useTabs'

const readSrc = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n')
const root = mkdtempSync(join(tmpdir(), 'hw-rev51-B-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const png = (n = 8) => new Response(new Uint8Array(n).fill(7), { status: 200, headers: { 'content-type': 'image/png' } })
const keyOf = (reg: string | null) => reg!.split('/').pop()!
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

describe('rev 51 B, favicons kept on disk', () => {
  let dir = ''
  beforeEach(() => { dir = mkdtempSync(join(root, 'f-')); setFaviconDir(dir); clearFaviconCache() })
  afterEach(() => { setFaviconDir(null); clearFaviconCache() })

  it('after a restart a registered key is answered from disk with no fetch, and so is a key that is not registered this run', async () => {
    const url = 'https://example.com/favicon.png'
    const reg = registerFaviconUrl(url)!
    const first = vi.fn(async () => png())
    expect((await faviconResponse(reg, first)).status).toBe(200)
    expect(first).toHaveBeenCalledTimes(1)
    expect(readdirSync(dir)).toEqual([`${faviconKeyFor(url)}.json`])

    clearFaviconCache() // a fresh process: no memory, no registrations, same folder
    const none = vi.fn(async () => png())
    const unregistered = await faviconResponse(reg, none)
    expect(unregistered.status).toBe(200)
    expect(unregistered.headers.get('content-type')).toBe('image/png')
    expect(unregistered.headers.get('content-security-policy')).toBe('sandbox')
    expect(unregistered.headers.get('x-content-type-options')).toBe('nosniff')
    expect(new Uint8Array(await unregistered.arrayBuffer())).toEqual(new Uint8Array(8).fill(7))
    clearFaviconCache()
    registerFaviconUrl(url)
    expect((await faviconResponse(reg, none)).status).toBe(200)
    expect(none).not.toHaveBeenCalled()
    // An unknown key with nothing on disk is still refused, and nothing is fetched for it.
    expect((await faviconResponse('hw-file://favicon/0123456789abcdef', none)).status).toBe(404)
    expect(none).not.toHaveBeenCalled()
  })

  it('never writes an oversized, empty, non-image or failed answer', async () => {
    const big = registerFaviconUrl('https://example.com/big.png')!
    const html = registerFaviconUrl('https://example.com/page.png')!
    const empty = registerFaviconUrl('https://example.com/empty.png')!
    const down = registerFaviconUrl('https://example.com/down.png')!
    expect((await faviconResponse(big, async () => png(300 * 1024))).status).toBe(404)
    expect((await faviconResponse(html, async () => new Response('<html>', { headers: { 'content-type': 'text/html' } }))).status).toBe(404)
    expect((await faviconResponse(empty, async () => png(0))).status).toBe(404)
    expect((await faviconResponse(down, async () => { throw new Error('offline') })).status).toBe(404)
    expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([])
  })

  it('a damaged or unsafe file on disk is ignored and the network path runs', async () => {
    const url = 'https://example.com/odd.png'
    const reg = registerFaviconUrl(url)!
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(dir, `${keyOf(reg)}.json`), JSON.stringify({ type: 'text/html', data: Buffer.from('<script>').toString('base64') }))
    const fetcher = vi.fn(async () => png())
    expect((await faviconResponse(reg, fetcher)).headers.get('content-type')).toBe('image/png')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('the folder holds at most 400 entries and drops the oldest by modified time', async () => {
    const first = registerFaviconUrl('data:image/png;base64,AAAA0')!
    await faviconResponse(first, async () => png())
    const firstFile = join(dir, `${keyOf(first)}.json`)
    const past = new Date(Date.now() - 86_400_000)
    utimesSync(firstFile, past, past) // the oldest of them all
    for (let i = 1; i <= 405; i++) await faviconResponse(registerFaviconUrl(`data:image/png;base64,AAAA${i}`)!, async () => png())
    const files = (await readdir(dir)).filter(n => n.endsWith('.json'))
    expect(files.length).toBe(400)
    expect(existsSync(firstFile)).toBe(false)
  }, 30_000)

  it('a stale entry is served at once and fetched again once, however many ask', async () => {
    const url = 'https://example.com/stale.png'
    const reg = registerFaviconUrl(url)!
    await faviconResponse(reg, async () => png())
    const file = join(dir, `${keyOf(reg)}.json`)
    const old = new Date(Date.now() - 8 * 86_400_000)
    utimesSync(file, old, old)
    clearFaviconCache()
    registerFaviconUrl(url)
    let release: () => void = () => {}
    const gate = new Promise<void>(r => { release = r })
    const fetcher = vi.fn(async () => { await gate; return new Response(new Uint8Array(4).fill(9), { headers: { 'content-type': 'image/png' } }) })
    const [a, b] = await Promise.all([faviconResponse(reg, fetcher), faviconResponse(reg, fetcher)])
    for (const res of [a, b]) expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array(8).fill(7)) // the old bytes answer now, before the fetch ends
    release()
    await vi.waitFor(async () => expect((await stat(file)).mtimeMs).toBeGreaterThan(old.getTime() + 86_400_000))
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(JSON.parse(readFileSync(file, 'utf8')).data).toBe(Buffer.from(new Uint8Array(4).fill(9)).toString('base64'))
  })

  it('a failed refetch keeps the old file and answers with it', async () => {
    const url = 'https://example.com/keep.png'
    const reg = registerFaviconUrl(url)!
    await faviconResponse(reg, async () => png())
    const file = join(dir, `${keyOf(reg)}.json`)
    const old = new Date(Date.now() - 9 * 86_400_000)
    utimesSync(file, old, old)
    clearFaviconCache()
    registerFaviconUrl(url)
    const fetcher = vi.fn(async () => { throw new Error('offline') })
    expect((await faviconResponse(reg, fetcher)).status).toBe(200)
    await wait(20)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(existsSync(file)).toBe(true)
  })

  it('no folder set means memory only and never throws', async () => {
    setFaviconDir(null)
    const reg = registerFaviconUrl('https://example.com/mem.png')!
    expect((await faviconResponse(reg, async () => png())).status).toBe(200)
  })
})

describe('rev 51 B, tab icons before the page loads', () => {
  beforeEach(() => { localStorage.clear(); useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph', dirty: {} }) })

  it('persistableFavicon keeps https and loopback addresses of at most 2,048 characters and never a data: address', () => {
    expect(persistableFavicon('https://example.com/favicon.ico')).toBe('https://example.com/favicon.ico')
    expect(persistableFavicon('http://127.0.0.1:3000/f.ico', 'http://127.0.0.1:3000/')).toBe('http://127.0.0.1:3000/f.ico')
    expect(persistableFavicon('http://127.0.0.1:3000/f.ico')).toBeUndefined()
    expect(persistableFavicon('data:image/png;base64,AAAA')).toBeUndefined()
    expect(persistableFavicon('http://example.com/f.ico')).toBeUndefined()
    expect(persistableFavicon(`https://example.com/${'a'.repeat(2048)}`)).toBeUndefined()
    expect(persistableFavicon(undefined)).toBeUndefined()
  })

  it('the stored tabs carry a web or mail tab\'s icon address but not an inline image', () => {
    const { openWeb, openMail, patchTab } = useTabs.getState()
    const web = openWeb('https://example.com/')
    const inline = openWeb('https://data.example/')
    const mail = openMail('gmail')
    patchTab(web, { favicon: 'https://example.com/favicon.ico', title: 'Secret title' })
    patchTab(inline, { favicon: 'data:image/png;base64,AAAA' })
    patchTab(mail, { favicon: 'https://ssl.gstatic.com/ui/v1/icons/mail/rfr/gmail.ico' })
    const saved = JSON.parse(localStorage.getItem('hermes-workstation:v1:tabs')!).state.tabs as Array<Record<string, unknown>>
    expect(saved.find(t => t.id === web)).toEqual({ id: web, kind: 'web', url: 'https://example.com/', favicon: 'https://example.com/favicon.ico' })
    expect(saved.find(t => t.id === inline)).toEqual({ id: inline, kind: 'web', url: 'https://data.example/' })
    expect(saved.find(t => t.id === mail)).toEqual({ id: mail, kind: 'mail', account: 'gmail', favicon: 'https://ssl.gstatic.com/ui/v1/icons/mail/rfr/gmail.ico' })
  })

  it('remembers the newest 300 hosts and survives a reload of the module state through localStorage', () => {
    let map: Record<string, string> = {}
    for (let i = 0; i < 305; i++) map = rememberHostFavicon(map, `h${i}.example`, `https://h${i}.example/f.ico`)
    expect(Object.keys(map)).toHaveLength(300)
    expect(map['h0.example']).toBeUndefined()
    expect(map['h304.example']).toBe('https://h304.example/f.ico')
    expect(Object.keys(rememberHostFavicon(map, 'h10.example', 'https://h10.example/f.ico')).at(-1)).toBe('h10.example') // a seen host moves to the newest place
    expect(rememberHostFavicon(map, 'x.example', 'data:image/png;base64,AAAA')).toBe(map)
    rememberFavicon('news.example', 'https://news.example/favicon.ico')
    expect(knownFavicon('news.example')).toBe('https://news.example/favicon.ico')
    expect(JSON.parse(localStorage.getItem('hermes-workstation:v1:favicons')!)['news.example']).toBe('https://news.example/favicon.ico')
    expect(knownFavicon('constructor')).toBeUndefined()
    expect(knownFavicon('')).toBeUndefined()
  })
})

describe('rev 51 B, tab rearranging', () => {
  const ids = () => useTabs.getState().tabs.map(t => t.id)
  beforeEach(() => {
    useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }, ...['a', 'b', 'c', 'd'].map(id => ({ id, kind: 'web' as const, url: `https://${id}.example/` }))], active: 'a', dirty: {} })
  })

  it('moves a tab to an index and keeps the graph first', () => {
    const { move } = useTabs.getState()
    move('a', 3); expect(ids()).toEqual(['graph', 'b', 'c', 'a', 'd'])
    move('d', 0); expect(ids()).toEqual(['graph', 'd', 'b', 'c', 'a']) // index 0 is clamped to 1
    move('graph', 3); expect(ids()).toEqual(['graph', 'd', 'b', 'c', 'a']) // the graph cannot be moved
    move('c', 99); expect(ids()).toEqual(['graph', 'd', 'b', 'a', 'c'])
    move('b', Number.NaN); expect(ids()).toEqual(['graph', 'd', 'b', 'a', 'c'])
    move('nope', 2); expect(ids()).toEqual(['graph', 'd', 'b', 'a', 'c'])
    expect(useTabs.getState().active).toBe('a')
    expect(JSON.parse(localStorage.getItem('hermes-workstation:v1:tabs')!).state.tabs.map((t: { id: string }) => t.id)).toEqual(ids()) // the order is the stored order
  })

  it('dropIndex turns the half of the tab under the pointer into the final index', () => {
    // strip: graph(0) a(1) b(2) c(3) d(4); dragging b (2)
    expect(dropIndex(2, 4, false)).toBe(3) // left half of d: ends before d, after c
    expect(dropIndex(2, 4, true)).toBe(4) // right half of d: the end
    expect(dropIndex(2, 1, false)).toBe(1) // left half of a
    expect(dropIndex(2, 1, true)).toBe(2) // right half of a: where it already is
    expect(dropIndex(2, 0, true)).toBe(1) // right of the graph: first place after it
  })

  it('wires the strip: draggable tabs, the private drag type, the insertion mark, no drag from a button, the two chords', async () => {
    const vp = readSrc('src/renderer/viewport/Viewport.tsx')
    expect(vp).toContain("const TAB_DRAG = 'application/x-hw-tab'")
    expect(vp).toContain("draggable={tab.kind !== 'graph'}")
    expect(vp).toContain("e.dataTransfer.types.includes(TAB_DRAG)")
    expect(vp).toContain('shadow-[inset_2px_0_0_var(--ac)]')
    expect(vp).toContain('shadow-[inset_-2px_0_0_var(--ac)]')
    expect(vp).toMatch(/\.closest\('button'\)/)
    expect(vp).toMatch(/onDragEnd=\{e => \{\n\s*dragId\.current = null\n\s*setMark\(null\)/) // the drag always ends clean; a tab let go outside the window then moves out
    expect(vp).toMatch(/key === 'shift\+pageup' \|\| key === 'shift\+pagedown'/)
    const { shortcutKey } = await import('../src/main/browser')
    const k = (key: string, o: object = {}) => ({ type: 'keyDown', control: true, alt: false, shift: true, key, ...o })
    expect(shortcutKey(k('PageUp'))).toBe('shift+pageup')
    expect(shortcutKey(k('PageDown'))).toBe('shift+pagedown')
    expect(shortcutKey(k('PageUp', { shift: false }))).toBeNull() // plain Ctrl+PageUp stays the page's
    expect(shortcutKey(k('PageUp', { control: false }))).toBeNull()
    expect(shortcutKey(k('PageUp', { alt: true }))).toBeNull()
    expect(shortcutKey(k('Tab'))).toBe('shift+tab')
  })
})

const base: PageMenuPayload = {
  x: 10, y: 20, contentsId: 7, linkURL: '', linkText: '', srcURL: '', mediaType: 'none', selectionText: '', isEditable: false,
  misspelledWord: '', suggestions: [], editFlags: { canCut: false, canCopy: false, canPaste: false, canSelectAll: false }, canGoBack: true, canGoForward: false
}
const ids = (p: Partial<PageMenuPayload>) => pageMenuModel({ ...base, ...p }).map(section => section.map(i => i.id))

describe('rev 51 B, the page menu model', () => {
  it('a click on nothing offers the page rows, Back and Forward following the history', () => {
    expect(ids({})).toEqual([['page-back', 'page-forward', 'page-reload', 'page-copy-url', 'page-clip'], ['page-ask']])
    const [back, forward] = pageMenuModel(base)[0]
    expect([back.disabled, forward.disabled]).toEqual([false, true])
  })

  it('a link, with its text when there is some, and never for a non-web address', () => {
    expect(ids({ linkURL: 'https://a.example/x', linkText: 'A link' })).toEqual([['link-open', 'link-open-window', 'link-copy', 'link-copy-text', 'link-clip', 'link-save'], ['link-ask']])
    expect(ids({ linkURL: 'https://a.example/x', linkText: '  ' })).toEqual([['link-open', 'link-open-window', 'link-copy', 'link-clip', 'link-save'], ['link-ask']])
    expect(ids({ linkURL: 'javascript:alert(1)' })).toEqual([['page-back', 'page-forward', 'page-reload', 'page-copy-url', 'page-clip'], ['page-ask']])
    expect(ids({ linkURL: 'mailto:a@b.c' })[0][0]).toBe('page-back')
  })

  it('an image, a video and an audio element', () => {
    expect(ids({ mediaType: 'image', srcURL: 'https://a.example/i.png' })).toEqual([['image-open', 'image-save', 'image-copy', 'image-copy-address'], ['image-ask']])
    expect(ids({ mediaType: 'image', srcURL: 'data:image/png;base64,AAAA' })).toEqual([['image-copy'], ['page-ask']]) // no address a tab or a download could use
    expect(ids({ mediaType: 'video', srcURL: 'https://a.example/v.mp4' })).toEqual([['media-open', 'media-save', 'media-copy-address'], ['page-ask']])
    expect(pageMenuModel({ ...base, mediaType: 'audio', srcURL: 'https://a.example/a.mp3' })[0].map(i => i.label)).toEqual(['Open audio in new tab', 'Save audio as...', 'Copy audio address'])
    expect(pageMenuModel({ ...base, mediaType: 'video', srcURL: 'https://a.example/v.mp4' })[0].map(i => i.label)).toEqual(['Open video in new tab', 'Save video as...', 'Copy video address'])
    expect(ids({ mediaType: 'video', srcURL: 'blob:https://a.example/1' })).toEqual([['page-back', 'page-forward', 'page-reload', 'page-copy-url', 'page-clip'], ['page-ask']])
  })

  it('a selection: Copy and a search whose label is cut at 40 characters, the query at 200', () => {
    const text = `${'word '.repeat(20)}end`
    const [[copy, search]] = pageMenuModel({ ...base, selectionText: text })
    expect(copy.id).toBe('selection-copy')
    expect(search.label).toBe(`Search the web for \u201c${text.replace(/\s+/g, ' ').slice(0, 40)}\u2026\u201d`)
    expect(search.label.length).toBeLessThan(70)
    expect(pageMenuModel({ ...base, selectionText: 'cats' })[0][1].label).toBe('Search the web for \u201ccats\u201d')
    expect(decodeURIComponent(searchUrl('x'.repeat(500)).split('q=')[1])).toHaveLength(200)
    expect(searchUrl('a b&c')).toBe('https://duckduckgo.com/?q=a%20b%26c')
    expect(ids({ selectionText: '   ' })[0][0]).toBe('page-back')
  })

  it('an editable field: spelling first (six suggestions, then learn), then Cut, Copy, Paste, Select all by the edit flags; no selection section', () => {
    const model = pageMenuModel({
      ...base, isEditable: true, misspelledWord: 'teh', selectionText: 'teh', suggestions: ['the', 'ten', 'tea', 'tee', 'tec', 'tel', 'tet', 'tex'],
      editFlags: { canCut: true, canCopy: true, canPaste: false, canSelectAll: true }
    })
    expect(model).toHaveLength(3)
    expect(model[2].map(i => i.id)).toEqual(['selection-ask'])
    expect(ids({ isEditable: true, selectionText: 'secret' }).at(-1)).toEqual(['page-ask']) // a password field: what cannot be copied is not asked about
    expect(model[0].map(i => i.id)).toEqual(['spell-replace:0', 'spell-replace:1', 'spell-replace:2', 'spell-replace:3', 'spell-replace:4', 'spell-replace:5', 'spell-learn'])
    expect(model[0].at(-1)!.label).toBe('Add \u201cteh\u201d to the dictionary')
    expect(model[1].map(i => [i.id, !!i.disabled])).toEqual([['edit-cut', false], ['edit-copy', false], ['edit-paste', true], ['edit-select-all', false]])
    expect(ids({ isEditable: false, misspelledWord: 'teh', suggestions: ['the'] })[0][0]).toBe('page-back') // spelling only inside a field
  })

  it('keeps the order: spelling, link, image, media, selection, field, page', () => {
    const all = ids({ isEditable: true, misspelledWord: 'x', suggestions: ['y'], linkURL: 'https://a.example/', linkText: 't', mediaType: 'image', srcURL: 'https://a.example/i.png', selectionText: 's' }).map(s => s[0])
    expect(all).toEqual(['spell-replace:0', 'link-open', 'image-open', 'edit-cut', 'link-ask'])
    const sel = ids({ linkURL: 'https://a.example/', linkText: 't', selectionText: 's' }).map(s => s[0])
    expect(sel).toEqual(['link-open', 'selection-copy', 'selection-ask'])
  })
})

describe('rev 51 B, the page menu handler in main', () => {
  const rec = (over: Partial<Parameters<typeof recordPageMenu>[2]> = {}) => ({
    x: 30, y: 40, linkURL: '', linkText: '', srcURL: '', mediaType: 'none' as const, selectionText: '', isEditable: false, misspelledWord: '', dictionarySuggestions: [] as string[],
    editFlags: { canCut: false, canCopy: false, canPaste: false, canSelectAll: false }, ...over
  })
  const setup = () => {
    const sent: Array<[string, unknown]> = []
    const winContents = { send: (channel: string, value: unknown) => sent.push([channel, value]) }
    const win = { webContents: winContents, isDestroyed: () => false } as never
    const guest = {
      id: 7,
      navigationHistory: { canGoBack: () => true, canGoForward: () => false, goBack: vi.fn(), goForward: vi.fn() },
      downloadURL: vi.fn(), copyImageAt: vi.fn(), copy: vi.fn(), cut: vi.fn(), paste: vi.fn(), selectAll: vi.fn(), reload: vi.fn(), replaceMisspelling: vi.fn(),
      getURL: () => 'https://page.example/now'
    }
    const written: string[] = []
    const learn = vi.fn(() => true)
    let handler: (event: unknown, ...args: unknown[]) => unknown = () => undefined
    const guestPage = vi.fn((id: unknown) => { if (id !== 7) throw new Error('that page is not open'); return guest as never })
    registerPageMenuIpc({ handle: (channel: string, fn: typeof handler) => { expect(channel).toBe('page:menu-action'); handler = fn } } as never, (sender: unknown) => sender === winContents, guestPage, { writeText: (t: string) => { written.push(t) } }, learn)
    const asWindow = (...args: unknown[]) => handler({ sender: winContents }, ...args)
    return { sent, win, guest, written, learn, asWindow, handler: (...a: Parameters<typeof handler>) => handler(...a), guestPage }
  }
  beforeEach(() => clearPageMenus())

  it('sends the window one page:menu event with the fields the model needs, and records only web addresses', () => {
    const t = setup()
    recordPageMenu(t.win, t.guest as never, rec({ linkURL: 'https://a.example/x', linkText: 'A', srcURL: 'blob:https://a.example/1', mediaType: 'video', selectionText: 'sel' }))
    expect(t.sent).toHaveLength(1)
    expect(t.sent[0][0]).toBe('page:menu')
    expect(t.sent[0][1]).toMatchObject({ x: 30, y: 40, contentsId: 7, linkURL: 'https://a.example/x', linkText: 'A', srcURL: '', mediaType: 'video', selectionText: 'sel', canGoBack: true, canGoForward: false })
  })

  it('refuses a sender that is not the window, an unknown action and a page that is not a guest', async () => {
    const t = setup()
    recordPageMenu(t.win, t.guest as never, rec({ linkURL: 'https://a.example/x' }))
    expect(() => t.handler({ sender: {} }, 7, 'link-copy')).toThrow(/workstation window only/)
    expect(t.written).toEqual([])
    expect(() => t.asWindow(7, 'rm-rf')).toThrow(/unknown page menu action/)
    expect(() => t.asWindow(7, 'constructor')).toThrow(/unknown page menu action/)
    expect(() => t.asWindow(7, 42)).toThrow(/unknown page menu action/)
    expect(() => t.asWindow(8, 'link-copy')).toThrow(/not open/)
    expect(() => t.asWindow('7', 'link-copy')).toThrow(/not open/)
    expect(t.written).toEqual([])
  })

  it('a link action uses the address main recorded, even when the window passes another', () => {
    const t = setup()
    recordPageMenu(t.win, t.guest as never, rec({ linkURL: 'https://real.example/a', linkText: 'Real text' }))
    t.sent.length = 0
    expect(t.asWindow(7, 'link-open', 'https://evil.example/')).toBe(true)
    expect(t.sent).toEqual([['browser:open-tab', { url: 'https://real.example/a', from: 7, background: false, always: true }]])
    t.asWindow(7, 'link-copy', 'https://evil.example/')
    t.asWindow(7, 'link-copy-text', 'evil')
    expect(t.written).toEqual(['https://real.example/a', 'Real text'])
    t.asWindow(7, 'link-save', { url: 'https://evil.example/' })
    expect(t.guest.downloadURL).toHaveBeenCalledWith('https://real.example/a')
  })

  it('only an action the recorded menu offers (and enables) runs', () => {
    const t = setup()
    recordPageMenu(t.win, t.guest as never, rec({})) // a click on nothing
    expect(t.asWindow(7, 'link-open')).toBe(false)
    expect(t.asWindow(7, 'edit-paste')).toBe(false)
    expect(t.asWindow(7, 'image-copy')).toBe(false)
    expect(t.asWindow(7, 'page-forward')).toBe(false) // disabled: no forward history
    expect(t.asWindow(7, 'page-back')).toBe(true)
    expect(t.guest.navigationHistory.goBack).toHaveBeenCalledTimes(1)
    expect(t.guest.navigationHistory.goForward).not.toHaveBeenCalled()
    expect(t.asWindow(7, 'page-reload')).toBe(true)
    expect(t.asWindow(7, 'page-copy-url')).toBe(true)
    expect(t.written).toEqual(['https://page.example/now'])
    clearPageMenus() // nothing recorded for the page: nothing runs
    expect(t.asWindow(7, 'page-reload')).toBe(false)
    expect(t.guest.reload).toHaveBeenCalledTimes(1)
  })

  it('image, media, selection, field and spelling actions', () => {
    const t = setup()
    recordPageMenu(t.win, t.guest as never, rec({ mediaType: 'image', srcURL: 'https://a.example/i.png' }))
    // Copy image uses the point main recorded for the click (x 30, y 40), never one the window sends.
    expect(t.asWindow(7, 'image-copy', { x: 999, y: 999 })).toBe(true)
    expect(t.guest.copyImageAt).toHaveBeenCalledWith(30, 40)
    expect(t.guest.copyImageAt).toHaveBeenCalledTimes(1)
    t.asWindow(7, 'image-save'); t.asWindow(7, 'image-copy-address', 'https://evil.example/')
    expect(t.guest.downloadURL).toHaveBeenCalledWith('https://a.example/i.png')
    expect(t.written).toEqual(['https://a.example/i.png'])

    recordPageMenu(t.win, t.guest as never, rec({ mediaType: 'audio', srcURL: 'https://a.example/a.mp3' }))
    t.sent.length = 0
    t.asWindow(7, 'media-open')
    expect(t.sent[0][1]).toMatchObject({ url: 'https://a.example/a.mp3' })

    recordPageMenu(t.win, t.guest as never, rec({ selectionText: 'find me & more' }))
    t.sent.length = 0
    t.asWindow(7, 'selection-search', 'other')
    expect(t.sent[0][1]).toMatchObject({ url: 'https://duckduckgo.com/?q=find%20me%20%26%20more', background: false })
    t.asWindow(7, 'selection-copy')
    expect(t.guest.copy).toHaveBeenCalledTimes(1)

    recordPageMenu(t.win, t.guest as never, rec({ isEditable: true, misspelledWord: 'teh', dictionarySuggestions: ['the', 'ten'], editFlags: { canCut: true, canCopy: false, canPaste: true, canSelectAll: true } }))
    expect(t.asWindow(7, 'spell-replace:1', 'evil')).toBe(true)
    expect(t.guest.replaceMisspelling).toHaveBeenCalledWith('ten')
    expect(t.asWindow(7, 'spell-replace:5')).toBe(false) // no sixth suggestion was offered
    expect(t.asWindow(7, 'spell-learn', 'evil')).toBe(true)
    expect(t.learn).toHaveBeenCalledWith(t.guest, 'teh')
    expect(t.asWindow(7, 'edit-cut')).toBe(true)
    expect(t.asWindow(7, 'edit-copy')).toBe(false) // disabled by the field's flags
    expect(t.asWindow(7, 'edit-paste')).toBe(true)
    expect(t.asWindow(7, 'edit-select-all')).toBe(true)
    expect([t.guest.cut, t.guest.paste, t.guest.selectAll].map(f => f.mock.calls.length)).toEqual([1, 1, 1])
  })
})

describe('rev 51 B, wiring', () => {
  it('main sends the page menu only for the browser session and forgets a guest when it goes; the window\'s own fields keep spell:menu', () => {
    const browser = readSrc('src/main/browser.ts')
    expect(browser).toContain('if (prof) { recordPageMenu({ webContents: host }, contents, params, prof); return }')
    expect(browser).toContain("contents.once('destroyed', () => forgetPageMenu(contents.id))")
    const main = readSrc('src/main/index.ts')
    expect(main).toContain("win?.webContents.send('spell:menu'")
    expect(main).toContain('registerPageMenuIpc(ipcMain, isAppWindow, guestPage, clipboard, learnWord,')
    expect(main).toContain("setFaviconDir(join(app.getPath('userData'), 'favicons'))")
    expect(readSrc('src/preload/index.ts')).toContain("ipcRenderer.invoke('page:menu-action', contentsId, actionId)")
    expect(readSrc('src/renderer/App.tsx')).toMatch(/<SpellMenu \/><\/ErrorBoundary>\n\s*<ErrorBoundary name="Page menu" resetKey=\{selected\} quiet><PageMenu \/><\/ErrorBoundary>/)
    const handler = readSrc('src/main/pageMenu.ts')
    expect(handler).not.toMatch(/^import (?!type).*from 'electron'/m) // type imports only: the module runs under Node tests
    expect(handler).toContain("import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron'")
  })
})
