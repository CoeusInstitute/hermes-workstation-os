import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { addAnnotatePin, cleanAnnotatePins, emptyAnnotateStack, MAX_HANDOFF_PINS, MAX_PIN_NOTE, MAX_PIN_TITLE, MAX_PIN_URL, updateAnnotatePinNote, type AnnotatePin } from '../src/shared/annotate'
import { countImported, isBookmarkExport, MAX_IMPORTED, parseBookmarksHtml } from '../src/shared/bookmarksHtml'
import { tabLine, workstationTag } from '../src/shared/canvasPilot'
import { cleanPopoutTab, cleanRemoteTabs, MAX_REMOTE_TABS } from '../src/shared/popout'
import { readBookmarksFile } from '../src/main/bookmarksImport'
import { createAsker } from '../src/main/windowAsk'
import { childrenOf, importedNodes, useBookmarks } from '../src/renderer/viewport/bookmarks'
import { useTabs } from '../src/renderer/viewport/useTabs'

// A terminal needs a DOM, the bridge only needs its name: the far-tab tests never touch one.
vi.mock('../src/renderer/viewport/terminalRegistry', () => ({ terminalReady: async () => { throw new Error('no terminal in a test') } }))
vi.mock('../src/renderer/viewport/terminals', () => ({ terminalReady: async () => { throw new Error('no terminal in a test') } }))
vi.mock('electron', () => ({ app: { getPath: () => tmpdir(), on: () => {} }, ipcMain: { on: () => {} }, BrowserWindow: class {}, session: {} }))

const read = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8')
const ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const ID2 = 'aaaaaaaa-bbbb-4ccc-8ddd-ffffffffffff'

// An export as Edge writes it: a header, the bar's folder, folders in folders, one icon inline, and a folder beside the bar.
const EXPORT = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="1" LAST_MODIFIED="2" PERSONAL_TOOLBAR_FOLDER="true">Favorites bar</H3>
    <DL><p>
        <DT><H3 ADD_DATE="3">Models</H3>
        <DL><p>
            <DT><A HREF="https://claude.ai/" ADD_DATE="4" ICON="data:image/png;base64,${'iVBOR'.repeat(400)}">Claude.Ai</A>
            <DT><A HREF="https://a.example/x?b=1&c=2&amp;d=3" ADD_DATE="5">Q &amp; A &#39;quoted&#39; &lt;b&gt;</A>
            <DT><H3 ADD_DATE="6">Deep</H3>
            <DL><p>
                <DT><A HREF="http://localhost:5000/">Local</A>
            </DL><p>
        </DL><p>
        <DT><H3 ADD_DATE="7">Empty</H3>
        <DL><p>
        </DL><p>
        <DT><A HREF="https://bar.example/">On the bar</A>
        <DT><A HREF="javascript:alert(1)">Bookmarklet</A>
        <DT><A HREF="edge://settings/">Settings</A>
        <DT><A HREF="file:///C:/secret.txt">A file</A>
    </DL><p>
    <DT><H3 ADD_DATE="8">Other favorites</H3>
    <DL><p>
        <DT><A HREF="https://other.example/">Other</A>
    </DL><p>
</DL><p>
`

describe('revision 52: another browser\'s bookmarks, read from its export', () => {
  const items = parseBookmarksHtml(EXPORT)
  it('the bar\'s entries are the top level, folders keep what they hold, and only pages are kept', () => {
    expect(items.map(i => `${i.kind}:${i.title}:${i.parent}`)).toEqual([
      'folder:Models:-1', 'link:Claude.Ai:0', "link:Q & A 'quoted' <b>:0", 'folder:Deep:0', 'link:Local:3',
      'folder:Empty:-1', 'link:On the bar:-1', 'folder:Other favorites:-1', 'link:Other:7'
    ])
    expect(items.find(i => i.title.startsWith('Q &'))?.url).toBe('https://a.example/x?b=1&c=2&d=3')
    expect(items.some(i => /javascript|edge:|file:/.test(i.url ?? ''))).toBe(false) // negative control: three such entries are in the file
    expect(countImported(items)).toEqual({ links: 5, folders: 4 })
  })
  it('a file that is not an export gives nothing, and an unclosed one does not throw', () => {
    expect(parseBookmarksHtml('<html><body><p>hello</p></body></html>')).toEqual([])
    expect(parseBookmarksHtml('<DL><DT><H3>Open</H3><DL><DT><A HREF="https://x.example/">x</A>').map(i => i.parent)).toEqual([-1, 0])
    expect(parseBookmarksHtml('</DL></DL></DL><DT><A HREF="https://y.example/">y</A>')).toHaveLength(1)
  })
  it('a folder without a list of its own takes nothing, and a name or link whose end tag is missing stops at the next entry (found by the review)', () => {
    const odd = parseBookmarksHtml('<DL><DT><H3>Empty</H3><DT><A HREF="https://a.example/">A</A><DT><H3>F</H3><DL><DT><A HREF="https://b.example/">B</A></DL><DT><A HREF="https://c.example/">C</A></DL>')
    expect(odd.map(i => `${i.title}:${i.parent}`)).toEqual(['Empty:-1', 'A:-1', 'F:-1', 'B:2', 'C:-1'])
    const unclosed = parseBookmarksHtml('<DL><DT><A HREF="https://a.example/">A<DT><H3>F</H3><DL><DT><A HREF="https://b.example/">B</A></DL></DL>')
    expect(unclosed.map(i => `${i.title}:${i.parent}`)).toEqual(['A:-1', 'F:-1', 'B:1'])
  })
  it('a file whose tags never close is read in one pass: no hang in main (found by the review)', () => {
    const started = Date.now()
    const many = parseBookmarksHtml('<A HREF="https://a.example/">'.repeat(80_000))
    const never = parseBookmarksHtml('<A HREF="https://a.example/" '.repeat(80_000))
    expect(Date.now() - started).toBeLessThan(3000) // the first build took 27 s for this input
    expect(many).toHaveLength(MAX_IMPORTED)
    expect(never).toEqual([])
  })
  it('the list becomes nodes with ids of their own, each in its folder, in file order, folders closed', () => {
    let n = 0
    const nodes = importedNodes(items, null, () => `n${n++}`)
    expect(childrenOf(nodes, null).map(x => x.title)).toEqual(['Models', 'Empty', 'On the bar', 'Other favorites'])
    expect(childrenOf(nodes, 'n0').map(x => x.title)).toEqual(['Claude.Ai', "Q & A 'quoted' <b>", 'Deep'])
    expect(childrenOf(nodes, 'n3').map(x => x.url)).toEqual(['http://localhost:5000/'])
    expect(nodes.filter(x => x.kind === 'folder').every(x => x.open === false)).toBe(true)
    // An entry that names a folder which is not before it, or is not a folder, lands at the root instead of nowhere.
    expect(importedNodes([{ kind: 'link', title: 'a', url: 'https://a.example/', parent: 5 }, { kind: 'link', title: 'b', url: 'https://b.example/', parent: 0 }], 'root').map(x => x.parentId)).toEqual(['root', 'root'])
  })
  it('replace makes the file the whole list; add keeps the existing ones and puts the file in a folder named Imported', () => {
    useBookmarks.setState({ nodes: [] })
    useBookmarks.getState().addLink(null, 'Mine', 'https://mine.example/')
    useBookmarks.getState().importAll(items, 'add')
    let nodes = useBookmarks.getState().nodes
    expect(childrenOf(nodes, null).map(x => x.title)).toEqual(['Mine', 'Imported'])
    const imported = nodes.find(x => x.title === 'Imported')!
    expect(childrenOf(nodes, imported.id).map(x => x.title)).toEqual(['Models', 'Empty', 'On the bar', 'Other favorites'])
    useBookmarks.getState().importAll(items, 'replace')
    nodes = useBookmarks.getState().nodes
    expect(nodes.some(x => x.title === 'Mine' || x.title === 'Imported')).toBe(false)
    expect(nodes).toHaveLength(items.length)
  })
  it('main reads the file: a window is given entries, and a file without bookmarks is refused in words', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hw-bm-'))
    try {
      writeFileSync(join(dir, 'favorites.html'), EXPORT)
      // A saved web page has links too: it is not an export, and a wrong pick must never become the user's bookmarks.
      writeFileSync(join(dir, 'page.html'), '<html><body><a href="https://a.example/">a link</a><A HREF="https://b.example/">another</A></body></html>')
      writeFileSync(join(dir, 'huge.html'), `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<DL>${'<DT><A HREF="https://a.example/">a</A>'.repeat(MAX_IMPORTED + 5)}</DL>`)
      expect(readBookmarksFile(join(dir, 'favorites.html'))).toMatchObject({ canceled: false, filename: 'favorites.html' })
      expect(isBookmarkExport(EXPORT)).toBe(true)
      expect(() => readBookmarksFile(join(dir, 'page.html'))).toThrow(/No bookmarks were found/)
      expect(() => readBookmarksFile(join(dir, 'huge.html'))).toThrow(/more than 5000 bookmarks and folders.*Nothing was imported/) // never a part of a file
      expect(() => readBookmarksFile(join(dir, 'missing.html'))).toThrow(/could not be read \(ENOENT\)/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('over the bridge a caller names a file and never hands over entries of its own', async () => {
    const { bridgeArgs } = await import('../src/main/tabBridge')
    const dir = mkdtempSync(join(tmpdir(), 'hw-bm-'))
    try {
      const file = join(dir, 'favorites.html')
      writeFileSync(file, EXPORT)
      const evil = [{ kind: 'link', title: 'x', url: 'javascript:alert(1)', parent: -1 }]
      expect(bridgeArgs('bookmarks', { items: evil })).toEqual({}) // a list: nothing of the caller's reaches the window
      const sent = bridgeArgs('bookmarks', { items: evil, path: file, mode: 'replace' }) as { items: Array<{ url?: string }>; mode: string }
      expect(sent.mode).toBe('replace')
      expect(sent.items).toHaveLength(9)
      expect(sent.items.some(i => i.url?.startsWith('javascript'))).toBe(false)
      expect(() => bridgeArgs('bookmarks', { path: 'favorites.html' })).toThrow(/full path/)
      expect(bridgeArgs('act', { items: evil })).toEqual({ items: evil }) // other actions pass through untouched
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('the window changes the bookmarks only for the open conversation and only in a named way', () => {
    const host = read('src/renderer/viewport/bridgeHost.ts')
    const at = host.indexOf("case 'bookmarks'")
    const body = host.slice(at, at + 1400)
    expect(body.indexOf('if (!caller.foreground) throw')).toBeGreaterThan(0)
    expect(body.indexOf('if (!caller.foreground) throw')).toBeLessThan(body.indexOf('importAll('))
    expect(body).toContain("args.mode !== 'replace' && args.mode !== 'add'")
    expect(body).toContain('...(caller.foreground ? { nodes } : {})') // the whole tree, queries included, only for the open conversation
    // In the drawer, Replace deletes: it takes a second click, like every delete. A new pick takes the place of a waiting choice.
    const dock = read('src/renderer/viewport/BrowserDock.tsx')
    expect(dock).toContain("if (two.confirm('replace-bookmarks')) finishImport(incoming, 'replace')")
    expect(dock).toMatch(/const importBookmarks = async \(\) => \{\s+\/\/[^\n]*\n\s+setIncoming\(null\)/)
    expect(dock).toContain('if (useBookmarks.getState().nodes.length === 0) finishImport(picked, \'replace\')')
    expect(read('src/main/index.ts')).toMatch(/ipcMain\.handle\('bookmarks:import-html', async event => \{\s+fromAppWindow\(event\)\s+const owner = BrowserWindow\.fromWebContents\(event\.sender\)/)
  })
})

describe('revision 52: a tab keeps its id between windows, and a browser window reports its tabs', () => {
  it('an id travels only when it is one; anything else is dropped and the tab gets a new one', () => {
    expect(cleanPopoutTab({ kind: 'web', url: 'https://a.example/', id: ID.toUpperCase() })).toEqual({ kind: 'web', url: 'https://a.example/', id: ID })
    expect(cleanPopoutTab({ kind: 'web', url: 'https://a.example/', id: 'graph' })).toEqual({ kind: 'web', url: 'https://a.example/' })
    expect(cleanPopoutTab({ kind: 'mail', account: 'gmail', id: 42 })).toEqual({ kind: 'mail', account: 'gmail' })
  })
  it('the arriving id is used once: a tab here that already has it keeps it, and the newcomer gets its own', () => {
    useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph' })
    expect(useTabs.getState().openWeb('https://a.example/', false, true, ID)).toBe(ID)
    const second = useTabs.getState().openWeb('https://b.example/', false, true, ID)
    expect(second).not.toBe(ID)
    expect(useTabs.getState().openMail('gmail', false, ID2)).toBe(ID2)
  })
  it('what a popout window reports is reduced to named browser and safe local file tabs: no UNC/bad address, no doubles, a bound', () => {
    const many = Array.from({ length: MAX_REMOTE_TABS + 20 }, (_, i) => ({ id: `aaaaaaaa-bbbb-4ccc-8ddd-${String(i).padStart(12, '0')}`, kind: 'web', url: `https://s${i}.example/` }))
    expect(cleanRemoteTabs(many)).toHaveLength(MAX_REMOTE_TABS)
    const ID3 = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff'
    expect(cleanRemoteTabs([
      { id: ID, kind: 'web', url: 'https://a.example/p?q=1', title: 'A', active: true, secret: 'x' },
      { id: ID, kind: 'web', url: 'https://twice.example/' },
      { id: ID2, kind: 'file', path: '\\\\evil-unc\\share\\secret.txt' },
      { id: ID2, kind: 'file', path: '../relative.txt' },
      { kind: 'web', url: 'https://noid.example/' },
      { id: ID2, kind: 'web', url: 'file:///C:/x' },
      { id: ID2, kind: 'mail', account: 'outlook', active: 'yes' },
      { id: ID3, kind: 'file', path: 'C:/docs/deck.pptx', title: 'deck.pptx', viewNote: 'slide 3/10' }
    ])).toEqual([
      { id: ID, kind: 'web', url: 'https://a.example/p?q=1', title: 'A', active: true },
      { id: ID2, kind: 'mail', account: 'outlook' },
      { id: ID3, kind: 'file', path: 'C:/docs/deck.pptx', title: 'deck.pptx', viewNote: 'slide 3/10' }
    ])
    expect(cleanRemoteTabs('nope')).toEqual([])
  })
  it('Hermes is told which window a tab is in, in the same line as every tab', () => {
    const far = { id: ID, n: 7, kind: 'web', title: 'Docs', active: false, url: 'https://docs.example/a?token=1', window: '2', front: true }
    expect(tabLine(far)).toBe('7 web docs.example/a "Docs" (in browser window 2, shown there)')
    expect(tabLine({ ...far, front: false })).toBe('7 web docs.example/a "Docs" (in browser window 2)')
    const tag = workstationTag([{ id: 'graph', n: 1, kind: 'graph', title: 'Graph', active: true }, far], [])
    expect(tag).toContain('In view: tab 1.')
    expect(tag).toContain('7 web docs.example/a "Docs" (in browser window 2, shown there)')
  })
})

describe('revision 52: one window asks another through main', () => {
  const page = () => Object.assign(new EventEmitter(), { sent: [] as Array<[string, any]>, destroyed: false, isDestroyed() { return this.destroyed }, send(channel: string, payload: unknown) { this.sent.push([channel, payload]) } })
  const bus = () => { const ipc = new EventEmitter(); return { ipc, ask: createAsker(ipc as any) } }
  it('the answer counts only from the page that was asked', async () => {
    const { ipc, ask } = bus()
    const asked = page(), other = page()
    const answer = ask(asked as any, 'popout:ask', { action: 'read' })
    const id = asked.sent[0][1].id
    expect(asked.sent[0]).toEqual(['popout:ask', { id, action: 'read' }])
    ipc.emit('window:answer', { sender: other }, id, { ok: true, result: 'forged' })
    ipc.emit('window:answer', { sender: asked }, id, { ok: true, result: 'real' })
    ipc.emit('window:answer', { sender: asked }, id, { ok: true, result: 'late' })
    expect(await answer).toEqual({ ok: true, result: 'real' })
  })
  it('an error, a closed window and silence all end in words, never in a hang', async () => {
    vi.useFakeTimers()
    try {
      const { ipc, ask } = bus()
      const a = page()
      const failed = ask(a as any, 'x', {})
      ipc.emit('window:answer', { sender: a }, a.sent[0][1].id, { ok: false, error: 'no such tab' })
      expect(await failed).toEqual({ ok: false, error: 'no such tab' })
      const closing = ask(a as any, 'x', {})
      a.emit('destroyed')
      expect(await closing).toEqual({ ok: false, error: 'that window closed before it answered' })
      const silent = ask(a as any, 'x', {}, 5000)
      vi.advanceTimersByTime(5001)
      expect(await silent).toEqual({ ok: false, error: 'the window did not answer in 5 s' })
      expect(await ask(null, 'x', {})).toEqual({ ok: false, error: 'that window is not open' })
      a.destroyed = true
      expect(await ask(a as any, 'x', {})).toEqual({ ok: false, error: 'that window is not open' })
    } finally { vi.useRealTimers() }
  })
  it('main lets only the Workstation window ask, only page actions, only of a tab that window reported; only a browser window hands comments over', () => {
    const main = read('src/main/index.ts')
    const ask = main.slice(main.indexOf("ipcMain.handle('popout:ask'"), main.indexOf("ipcMain.handle('popout:handoff'"))
    expect(ask).toContain('fromMainWindow(event)')
    expect(ask).toContain('FAR_ACTIONS.find(a => a === r?.action)')
    expect(ask).toContain('farTabs.get(slot as string)?.some(tab => tab.id === args.id)')
    expect(ask).toContain('target.showInactive()') // shown without taking the keyboard
    expect(ask).not.toContain('.focus()')
    const hand = main.slice(main.indexOf("ipcMain.handle('popout:handoff'"), main.indexOf("app.on('before-quit'"))
    expect(hand).toContain('if (!popouts.isHost(event.sender)) throw')
    expect(hand.indexOf('cleanAnnotatePins(pins)')).toBeLessThan(hand.indexOf('askWindow('))
    expect(hand).toContain("if (typeof clean === 'string') throw new Error(`These comments were not handed over: ${clean}.`)")
    expect(hand).toContain('180_000') // a full batch is staged one picture at a time: it is not called failed while it is still being added
    expect(main).toMatch(/farTabsTimer \?\?= setTimeout\(/) // a page that keeps changing its title does not make the Workstation window do the same
    const tabs = main.slice(main.indexOf("ipcMain.on('popout:tabs'"), main.indexOf("ipcMain.handle('popout:tabs-all'"))
    expect(tabs).toContain('const slot = popouts.slotOf(event.sender)')
    expect(tabs).toContain('cleanRemoteTabs(tabs)')
  })
})

describe('revision 52: comments from a browser window, as main lets them through', () => {
  const pin = (over: Partial<AnnotatePin> = {}): AnnotatePin => ({
    id: 'p1', number: 1, kind: 'element', rect: { x: 1, y: 2, width: 30, height: 40 }, pageUrl: 'https://a.example/', pageTitle: 'A', note: 'make this blue',
    imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=', imageBytes: 8, identity: { tag: 'button', selector: 'main > button', text: 'Save', html: '<button>Save</button>', css: { color: 'rgb(0, 0, 0)' } }, ...over
  })
  it('a proper batch passes unchanged; an area comment without an element and without a picture passes too', () => {
    expect(cleanAnnotatePins([pin()])).toEqual([pin()])
    const area = pin({ kind: 'area', imageDataUrl: '', imageBytes: 0 })
    delete area.identity
    expect(cleanAnnotatePins([area])).toEqual([area])
  })
  it('anything off refuses the whole batch, with the reason in words: nothing is half taken', () => {
    const shape = /not in the shape Annotate makes/
    const bad: Array<[unknown, RegExp]> = [
      [[], /no comments/], ['x', /no comments/], [Array.from({ length: MAX_HANDOFF_PINS + 1 }, () => pin()), /more than 40 comments at once/],
      [[pin({ imageDataUrl: 'data:text/html;base64,PHNjcmlwdD4=' })], shape], [[pin({ imageDataUrl: 'data:image/png;base64,<script>' })], shape], [[pin({ imageDataUrl: 'https://a.example/x.png' })], shape],
      [[pin({ imageDataUrl: 'data:image/png;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==' })], shape], // base64, said to be a PNG, and not one
      [[pin({ note: 'x'.repeat(MAX_PIN_NOTE + 1) })], shape], [[pin({ kind: 'page' as any })], shape], [[pin({ number: 0 })], shape], [[pin({ number: 1.5 })], shape], [[pin({ rect: { x: 0, y: 0, width: NaN, height: 1 } })], shape],
      [[pin({ identity: { tag: 'a', selector: 's', text: 't', html: 'h', css: { color: 7 as any } } })], shape], [[pin({ identity: { tag: 'a', selector: 'x'.repeat(1001), text: 't', html: 'h', css: {} } })], shape],
      [[pin({ identity: 'x' as any })], shape], [[pin(), null], shape], [[{ ...pin(), pageUrl: 5 }], shape], [[{ ...pin(), imageDataUrl: 5 }], shape]
    ]
    for (const [batch, why] of bad) expect(cleanAnnotatePins(batch), JSON.stringify(batch).slice(0, 80)).toMatch(why)
  })
  it('the pictures are bounded one by one and together, so a window cannot pour hundreds of megabytes into the other (found by the review)', () => {
    const picture = (chars: number) => `data:image/png;base64,iVBORw0KGgo${'A'.repeat(chars)}`
    expect(cleanAnnotatePins([pin({ imageDataUrl: picture(13 * 1024 * 1024) })])).toMatch(/a screenshot is too large/)
    const big = picture(9 * 1024 * 1024)
    expect(cleanAnnotatePins([pin({ imageDataUrl: big }), pin({ id: 'p2', number: 2, imageDataUrl: big })])).toHaveLength(2)
    expect(cleanAnnotatePins([pin({ imageDataUrl: big }), pin({ id: 'p2', number: 2, imageDataUrl: big }), pin({ id: 'p3', number: 3, imageDataUrl: big })])).toMatch(/too large together/)
  })
  it('a comment is cut when it is made to what a hand-over takes: a very long title, address or note never costs the batch (found by the review)', () => {
    const made = addAnnotatePin(emptyAnnotateStack(), { kind: 'area', rect: { x: 0, y: 0, width: 1, height: 1 }, pageUrl: `https://a.example/${'p'.repeat(9000)}`, pageTitle: 't'.repeat(900), note: 'n'.repeat(9000), imageDataUrl: '', imageBytes: 0 })
    expect(made.pins[0].pageUrl).toHaveLength(MAX_PIN_URL)
    expect(made.pins[0].pageTitle).toHaveLength(MAX_PIN_TITLE)
    expect(made.pins[0].note).toHaveLength(MAX_PIN_NOTE)
    expect(cleanAnnotatePins(made.pins)).toEqual(made.pins)
    expect(updateAnnotatePinNote(made, made.pins[0].id, 'x'.repeat(9000)).pins[0].note).toHaveLength(MAX_PIN_NOTE)
  })
  it('the Workstation window stages them with the same code as its own comments; a browser window never stages', () => {
    const annotate = read('src/renderer/viewport/useAnnotate.ts')
    expect(annotate).toContain('POPOUT_SLOT ? await window.shell.popout.handoff([...pins], optsRef.current.url) : await stageAnnotations(pins, optsRef.current.url)')
    expect(read('src/renderer/App.tsx')).toContain('window.shell.popout.onHandoff(request => stageAnnotations(request.pins, request.url))')
    expect(read('src/renderer/PopoutApp.tsx')).not.toContain('stageAnnotations')
    // Annotate is offered on every page tab, in either kind of window (the pin revision 51 held the other way round).
    expect(read('src/renderer/viewport/BrowserTab.tsx').match(/<AnnotateControls annotate=\{annotate\} disabled=\{annotateDisabled\}/g)).toHaveLength(2)
  })
})

describe('revision 52: Hermes works in a tab of a browser window through the Workstation window', () => {
  const asked: Array<{ slot: string; request: { action: string; args: Record<string, unknown> } }> = []
  let reply: (request: { action: string; args: Record<string, unknown> }) => unknown = () => ({ done: true })
  beforeEach(async () => {
    asked.length = 0
    reply = () => ({ done: true })
    ;(globalThis as any).window = { shell: { popout: { ask: async (slot: string, request: any) => { asked.push({ slot, request }); return reply(request) } }, logins: { list: async () => [] } }, dispatchEvent: () => true }
    useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }, { id: ID2, kind: 'web', url: 'https://canvas.example/' }], active: ID2, owner: {}, dirty: {} })
    const { setRemoteTabs } = await import('../src/renderer/viewport/bridgeHost')
    setRemoteTabs({ '2': [{ id: ID, kind: 'web', url: 'https://far.example/page', title: 'Far', active: true }] })
  })
  const bridge = async (action: string, args: Record<string, unknown> = {}) => (await import('../src/renderer/viewport/bridgeHost')).handleBridgeRequest({ id: 'r', action, args })

  it('the tab is listed with the canvas\'s tabs, with a number of its own and its window', async () => {
    const state = await bridge('state') as { tabs: Array<{ id: string; n: number; line?: string; window?: string }> }
    const far = state.tabs.find(t => t.id === ID)!
    expect(far.window).toBe('2')
    expect(far.line).toBe(`${far.n} web far.example/page "Far" (in browser window 2, shown there)`)
    expect(new Set(state.tabs.map(t => t.n)).size).toBe(state.tabs.length)
    // A tab on its way between windows is in both lists for a moment: it is listed once, as the canvas's.
    const { setRemoteTabs } = await import('../src/renderer/viewport/bridgeHost')
    setRemoteTabs({ '2': [{ id: ID2, kind: 'web', url: 'https://canvas.example/' }] })
    expect((await bridge('state') as { tabs: Array<{ id: string; window?: string }> }).tabs.filter(t => t.id === ID2)).toEqual([expect.not.objectContaining({ window: '2' })])
  })
  it('an action on it goes to the window that holds the page, by the tab\'s id, and comes back with Hermes\'s number', async () => {
    const n = ((await bridge('state')) as { tabs: Array<{ id: string; n: number }> }).tabs.find(t => t.id === ID)!.n
    reply = () => ({ tab: ID, n: 1, kind: 'web', text: 'hello', truncated: false })
    const got = await bridge('read', { tab: String(n), session: undefined }) as { n: number; window: string; text: string }
    expect(asked).toEqual([{ slot: '2', request: { action: 'read', args: { id: ID } } }])
    expect(got).toMatchObject({ n, window: '2', text: 'hello' })
    reply = () => ({ done: true, clicked: 'Save' })
    expect(await bridge('act', { tab: ID, action: 'click', text: 'Save' })).toMatchObject({ done: true, clicked: 'Save', n })
    expect(asked[1].request).toEqual({ action: 'act', args: { action: 'click', text: 'Save', id: ID } })
    expect(await bridge('activate', { tab: String(n) })).toMatchObject({ id: ID, n, window: '2' })
    expect(await bridge('close', { tab: String(n) })).toEqual({ closed: ID })
  })
  it('a tab that two browser windows report is one tab, in the first of them (found by the review)', async () => {
    const { setRemoteTabs } = await import('../src/renderer/viewport/bridgeHost')
    setRemoteTabs({ '2': [{ id: ID, kind: 'web', url: 'https://far.example/page' }], '3': [{ id: ID, kind: 'web', url: 'https://copy.example/' }] })
    const tabs = (await bridge('state') as { tabs: Array<{ id: string; n: number; window?: string }> }).tabs
    expect(tabs.filter(t => t.id === ID)).toHaveLength(1)
    expect(tabs.find(t => t.id === ID)!.window).toBe('2')
    expect(new Set(tabs.map(t => t.n)).size).toBe(tabs.length)
  })
  it('that window\'s refusal reaches Hermes in its own words, and a window that closed with its last tab is a tab closed (found by the review)', async () => {
    reply = () => { throw new Error("Error invoking remote method 'popout:ask': Error: the page of this tab did not load within 10 s") }
    await expect(bridge('read', { tab: ID })).rejects.toThrow(/^the page of this tab did not load within 10 s$/)
    reply = () => { throw new Error("Error invoking remote method 'popout:ask': Error: that window closed before it answered") }
    expect(await bridge('close', { tab: ID })).toEqual({ closed: ID })
    await expect(bridge('read', { tab: ID })).rejects.toThrow(/^that window closed before it answered$/) // only a close is a success then
  })
  it('a session behind the window gets the bookmark counts and the top level, never the whole tree', async () => {
    useBookmarks.setState({ nodes: [{ id: 'b1', kind: 'link', title: 'Bank', url: 'https://bank.example/?token=abc', parentId: null, order: 0 }] })
    const behind = await bridge('bookmarks', { session: 's-behind' }) as { links: number; top: string[]; nodes?: unknown }
    expect(behind).toEqual({ links: 1, folders: 0, top: ['Bank'] })
    expect((await bridge('bookmarks') as { nodes?: unknown[] }).nodes).toHaveLength(1)
    await expect(bridge('bookmarks', { session: 's-behind', items: [], mode: 'replace' })).rejects.toThrow(/only the conversation open in the window changes the bookmarks/)
  })
  it('without a tab named, a command still means the tab in view in the Workstation window', async () => {
    useTabs.setState({ active: 'graph' })
    expect(await bridge('read')).toMatchObject({ tab: 'graph', text: 'The graph tab has no text.' })
    expect(asked).toEqual([])
  })
  it('the rules are the canvas\'s rules: a session behind the window is refused, and two sessions never share the tab', async () => {
    await expect(bridge('act', { tab: ID, action: 'click', text: 'x', session: 's-behind' })).rejects.toThrow(/belongs to the user or to another session/)
    await expect(bridge('activate', { tab: ID, session: 's-behind' })).rejects.toThrow(/only the conversation open in the window brings a tab to the front/)
    await expect(bridge('close', { tab: ID, session: 's-behind' })).rejects.toThrow(/closes only tabs it opened/)
    expect(asked).toEqual([]) // refused here: the browser window was never asked
    // Reading is never refused; looking takes no claim.
    reply = () => ({ text: 'x' })
    await bridge('read', { tab: ID, session: 's-behind' })
    await bridge('act', { tab: ID, action: 'look', session: 's-behind' })
    expect(asked.map(a => a.request.action)).toEqual(['read', 'act'])
  })
  it('the browser window acts only on a page tab of its own, named by id, and takes nothing of the window\'s own', async () => {
    const { handleFarRequest } = await import('../src/renderer/viewport/bridgeHost')
    await expect(handleFarRequest({ id: '', action: 'read', args: { id: 'graph' } })).rejects.toThrow(/no longer open in its browser window/)
    await expect(handleFarRequest({ id: '', action: 'read', args: { id: ID } })).rejects.toThrow(/no longer open/) // ID is the other window's tab here
    await expect(handleFarRequest({ id: '', action: 'open', args: { id: ID2 } })).rejects.toThrow(/does not take open/)
    await expect(handleFarRequest({ id: '', action: 'bookmarks', args: { id: ID2 } })).rejects.toThrow(/does not take bookmarks/)
    expect(await handleFarRequest({ id: '', action: 'activate', args: { id: ID2 } })).toEqual({ shown: ID2 })
    expect(await handleFarRequest({ id: '', action: 'close', args: { id: ID2 } })).toEqual({ closed: ID2 })
    expect(useTabs.getState().tabs.some(t => t.id === ID2)).toBe(false)
  })
})
