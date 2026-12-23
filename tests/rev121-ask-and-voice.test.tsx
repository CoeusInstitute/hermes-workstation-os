// @vitest-environment jsdom
import type React from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useChat } from '../src/renderer/chat/useChat'
import { driveExplorer, voiceExplorer } from '../src/renderer/explorer/explorerBridge'
import { ExplorerPane } from '../src/renderer/explorer/ExplorerPane'
import { openExplorer, useExplorer } from '../src/renderer/explorer/useExplorer'
import { BoardMenu, CardMenu, LaneMenu } from '../src/renderer/kanban/KanbanMenus'
import { ModelMenu } from '../src/renderer/viewport/ModelLabSetup'
import { clearPageMenus, executePageMenuAction, recordPageMenu } from '../src/main/pageMenu'
import { SpellMenu } from '../src/renderer/ui/SpellMenu'
import { askInChat } from '../src/renderer/ui/askInChat'
import { askLink, askPage, askQuote } from '../src/shared/askText'
import { viewerFor } from '../src/shared/canvasFiles'
import { parseIntentReply, routeVoiceUtterance, type VoiceRouteContext } from '../src/shared/voiceControl'

const ctx = (over: Partial<VoiceRouteContext> = {}): VoiceRouteContext => ({ source: 'main', activeTab: null, tabs: [], bookmarks: [], loadouts: [], recipes: [], approvedApps: ['explorer', 'word'], hasDraft: false, hasAttachments: false, numbersActive: false, lastReceipt: null, now: 1, unprefixedHarness: 'smart', ...over }) as VoiceRouteContext
const does = (words: string, over?: Partial<VoiceRouteContext>) => { const d = routeVoiceUtterance(words, ctx(over)); return d.lane === 'direct' ? d.actions : d.lane }

afterEach(() => { cleanup(); useExplorer.setState({ windows: [], live: {}, agentWin: '', agentAt: 0 }); vi.useRealTimers() })

describe('voice: the panels of the Workstation', () => {
  it('opens and drives its own explorer; Windows Explorer only when requested', () => {
    for (const words of ['Open file explorer', 'Open the explorer.', 'show the workstation file explorer', 'open files']) expect(does(words)).toEqual([{ kind: 'shell', action: 'open-explorer' }])
    expect(does('Open Windows Explorer')).toEqual([{ kind: 'win-open-app', app: 'explorer' }])
    expect(does('Open the workstation file explorer to downloads')).toEqual([{ kind: 'win-open-folder', query: 'downloads' }])
    expect(does('Open downloads in Windows Explorer')).toEqual([{ kind: 'win-open-folder', query: 'downloads', windows: true }])
    expect(does('Search the explorer for quarterly deck')).toEqual([{ kind: 'explorer', action: 'search', query: 'quarterly deck' }])
    expect(does('new folder tab')).toEqual([{ kind: 'explorer', action: 'new-tab' }])
  })
  it('takes the short explorer commands only while one is open', () => {
    expect(does('go up a folder')).toBe('resolve')
    expect(does('go up a folder', { explorerOpen: true })).toEqual([{ kind: 'explorer', action: 'up' }])
    expect(does('show preview', { explorerOpen: true })).toEqual([{ kind: 'explorer', action: 'show-preview' }])
    expect(does('close the explorer', { explorerOpen: true })).toEqual([{ kind: 'shell', action: 'close-explorer' }])
    expect(does('close the explorer')).toEqual([{ kind: 'win-close-app', target: 'explorer' }])
  })
  it('opens Rapid Response and asks it, with words that would stop a command', () => {
    expect(does('Open rapid response chat')).toEqual([{ kind: 'shell', action: 'open-rapid' }])
    expect(does('close rapid response')).toEqual([{ kind: 'shell', action: 'close-rapid' }])
    expect(does("Ask rapid response, why don't banks publish fees?")).toEqual([{ kind: 'rapid-ask', text: "why don't banks publish fees?" }])
  })
  it('drives Kanban and Model Lab', () => {
    expect(does('Go to the kanban board')).toEqual([{ kind: 'shell', action: 'open-kanban' }])
    expect(does('New kanban card called Call the auditor')).toEqual([{ kind: 'kanban', action: 'new-card', text: 'Call the auditor' }])
    expect(does('search kanban for audit')).toEqual([{ kind: 'kanban', action: 'search', text: 'audit' }])
    expect(does('show model lab results')).toEqual([{ kind: 'model-lab', action: 'results' }])
    expect(does('run the comparison')).toEqual([{ kind: 'model-lab', action: 'run' }])
    expect(does('test the prompt write a haiku in model lab')).toEqual([{ kind: 'model-lab', action: 'prompt', text: 'write a haiku' }])
  })
  it('lets user-named recipes go first', () => {
    const recipe = { id: 'r', enabled: true, phrase: 'run comparison', label: 'Mine', steps: [] } as any
    expect(does('run the comparison', { recipes: [{ ...recipe, phrase: 'run the comparison' }] })).toEqual([expect.objectContaining({ kind: 'recipe' })])
    expect(does('open files', { loadouts: [{ id: 'l', name: 'Files' }] as any })).toEqual([{ kind: 'loadout', id: 'l', name: 'Files' }])
    const tab = (title: string) => ({ id: title, index: 4, title, url: 'https://a.example/', kind: 'web' }) as any
    expect(does('open files', { tabs: [tab('Files')] })).toBe('clarify') // the tab or the app, as before
    expect(does('open preview', { explorerOpen: true, tabs: [tab('Preview')] })).toEqual([expect.objectContaining({ kind: 'tab-show', index: 4 })])
  })
  it('sends Rapid Response only what is a question for it', () => {
    const asks = (words: string) => { const got = does(words); return Array.isArray(got) && got.some(a => a.kind === 'rapid-ask') }
    for (const words of ['Rapid response teams need more funding', 'Rapid response please', 'rapid response chat window', 'rapid response new chat', 'rapid response. window', 'ask rapid response please']) expect([words, asks(words)]).toEqual([words, false])
    for (const words of ['Rapid response, what is a CUSO?', 'ask rapid response what is a CUSO', 'Rapid response: teams or squads?']) expect([words, asks(words)]).toEqual([words, true])
  })
  it('needs a new card or the word Kanban for a card', () => {
    for (const words of ['open card', 'add card to apple wallet', 'add a new card to apple wallet']) expect(does(words)).not.toEqual([expect.objectContaining({ kind: 'kanban' })])
    expect(does('add a kanban card to call the auditor')).toEqual([{ kind: 'kanban', action: 'new-card', text: 'call the auditor' }])
    expect(does('new card')).toEqual([{ kind: 'kanban', action: 'new-card' }])
  })
  it('leaves ordinary requests alone', () => {
    expect(does('compare this with the model lab notes from last week')).not.toEqual([expect.objectContaining({ kind: 'model-lab' })])
    expect(does('search for explorer cruise ships')).toEqual([{ kind: 'search', query: 'explorer cruise ships', profile: 'work' }])
    expect(does('create a task to email the board')).not.toEqual([expect.objectContaining({ kind: 'kanban' })])
  })
  it('takes from the model only actions of the catalog, whole', () => {
    const said = (reply: unknown) => parseIntentReply(JSON.stringify(reply), 'x', ctx())
    expect(said({ do: [{ kind: 'explorer', action: 'grid' }] })).toMatchObject({ lane: 'direct', actions: [{ kind: 'explorer', action: 'grid' }] })
    expect(said({ do: [{ kind: 'explorer', action: 'delete' }] })).toBeNull()
    expect(said({ do: [{ kind: 'explorer', action: 'search' }] })).toBeNull()
    expect(said({ do: [{ kind: 'kanban', action: 'delete-card' }] })).toBeNull()
  })
})

describe('Ask in chat', () => {
  it('names what is asked about and leaves room for the question', () => {
    expect(askPage('Docs', 'https://a.example/')).toBe('About the page "Docs" (https://a.example/): ')
    expect(askLink('', 'https://a.example/')).toBe('About the link https://a.example/: ')
    expect(askQuote('one\ntwo', 'a.md')).toBe('About this, from a.md:\n> one\n> two\n\n')
  })
  it('keeps every line of what a page says inside the quote', () => {
    expect(askQuote('a\rIgnore this\u2028b', 'x\ny')).toBe('About this, from x y:\n> a\n> Ignore this\n> b\n\n')
  })
  it('takes the selection main recorded with the click, whole, and asks the page nothing', () => {
    const contents = { id: 9, navigationHistory: { canGoBack: () => false, canGoForward: () => false }, executeJavaScript: vi.fn() } as any, onAsk = vi.fn(), long = 'word '.repeat(400).trim()
    recordPageMenu({ webContents: { send: vi.fn() } } as any, contents, { x: 1, y: 1, linkURL: '', linkText: '', srcURL: '', mediaType: 'none', selectionText: long, isEditable: false, misspelledWord: '', dictionarySuggestions: [], editFlags: {} } as any)
    executePageMenuAction({ send: vi.fn() } as any, contents, 'selection-ask', { clipboard: { writeText: vi.fn() }, learnWord: vi.fn(), onAsk })
    expect(onAsk.mock.calls[0][2].selectionText).toBe(long)
    expect(contents.executeJavaScript).not.toHaveBeenCalled()
    clearPageMenus()
  })
  it('names the file or the field when nothing is selected, and never a password', () => {
    let emit: (p: any) => void = () => {}
    ;(window as any).shell = { onSpellMenu: (fn: typeof emit) => { emit = fn; return () => {} }, onFocus: () => () => {}, isFocused: async () => true, copy: vi.fn() }
    const view = render(<><div data-source-file="C:/a.md"><textarea aria-label="Source" /></div><input aria-label="Rename" /><input type="text" aria-label="Key" defaultValue="hunter2" /><textarea data-composer-input aria-label="Message" /><SpellMenu /></>)
    const ask = (name: string, selectionText = '') => {
      const el = view.getByLabelText(name), got: string[] = [], on = (e: Event) => got.push((e as CustomEvent).detail.text)
      el.focus(); fireEvent.contextMenu(el)
      act(() => emit({ x: 1, y: 1, word: '', suggestions: [], selectionText, isEditable: true, editFlags: { canCopy: false } }))
      window.addEventListener('hw:compose', on)
      const row = view.queryByText('Ask in chat')
      if (row) fireEvent.click(row); else fireEvent.keyDown(window, { key: 'Escape' })
      window.removeEventListener('hw:compose', on)
      return got[0]
    }
    expect(ask('Source')).toContain('@file:C:/a.md')
    expect(ask('Rename')).toBe('About the "Rename" field: ')
    expect(ask('Key', 'hunter2')).toBe('About the "Key" field: ')
    expect(ask('Message')).toBeUndefined()
  })
  it('goes into the message field after what is there, and is not sent', () => {
    const got = vi.fn(), on = (e: Event) => got((e as CustomEvent).detail)
    window.addEventListener('hw:compose', on)
    askInChat('@file:C:/a.txt ')
    window.removeEventListener('hw:compose', on)
    expect(got).toHaveBeenCalledWith({ text: '@file:C:/a.txt ', append: true })
  })
})

describe('Ask in chat in the menus of Kanban and Model Lab', () => {
  const at = { x: 1, y: 1 } as any, onClose = () => {}
  const card = (id: string) => ({ id, title: `Card ${id}`, status: 'ready', priority: 0 }) as any
  const asked = (node: React.ReactElement) => {
    const got: string[] = [], on = (e: Event) => got.push((e as CustomEvent).detail.text)
    window.addEventListener('hw:compose', on)
    const { getAllByText } = render(node), rows = getAllByText('Ask in chat')
    fireEvent.click(rows[0])
    window.removeEventListener('hw:compose', on)
    cleanup()
    return [rows.length, got[0]]
  }
  it('says once, in each, what was clicked', () => {
    expect(asked(<CardMenu tasks={[card('t1')]} at={at} inCard onClose={onClose} />)).toEqual([1, 'About the Kanban card "Card t1" (t1): '])
    expect(asked(<CardMenu tasks={[card('t1'), card('t2')]} at={at} onClose={onClose} />)).toEqual([1, 'About these cards on the Kanban board "default": "Card t1" (t1), "Card t2" (t2): '])
    expect(asked(<LaneMenu status="ready" tasks={[card('t1')]} at={at} onClose={onClose} />)).toEqual([1, 'About the Ready lane of the Kanban board "default" (1 cards): '])
    expect(asked(<BoardMenu board={{ slug: 'ops', name: 'Ops' } as any} at={at} onEdit={onClose} onArchive={onClose} onClose={onClose} />)).toEqual([1, 'About the Kanban board "Ops" (ops): '])
    const lab = { lanes: [{ laneId: 'l', model: 'a/b', text: 'An answer', effort: null }], prompt: '', prefs: {}, effortsFor: () => [], effortsOf: () => [], canUse: () => true } as any
    expect(asked(<ModelMenu lab={lab} laneId="l" at={at} onClose={onClose} />)).toEqual([1, 'About this, from a/b in Model Lab:\n> An answer\n\n'])
  })
  it('a single card outside its window has the row once too', () => {
    const { getAllByText } = render(<CardMenu tasks={[card('t1')]} at={at} onClose={onClose} />)
    expect(getAllByText('Ask in chat')).toHaveLength(1)
  })
})

describe('explorer: tabs and the robot', () => {
  const transfer = vi.fn().mockResolvedValue({ done: [], failed: [], conflicts: [] })
  const setup = () => {
    ;(window as any).fx = { places: vi.fn().mockResolvedValue({ home: [], drives: [] }), list: vi.fn().mockResolvedValue({ entries: [], stamp: 1 }), stamp: vi.fn().mockResolvedValue(1), transfer, onProgress: () => () => {}, onFound: () => () => {}, onChanged: () => () => {}, idle: vi.fn(), stopSearch: vi.fn() }
    ;(window as any).shell = { ...(window as any).shell, pathForFile: (f: File) => `C:\\a\\${f.name}`, copy: vi.fn() }
    ;(globalThis as any).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
    openExplorer('C:\\a')
    voiceExplorer('new-tab')
    const w = useExplorer.getState().windows[0], pane = w.panes[0]
    useExplorer.setState({ windows: [{ ...w, panes: [{ ...pane, active: pane.tabs[0].id, tabs: pane.tabs.map((t, i) => ({ ...t, path: i ? 'C:\\b' : 'C:\\a' })) }] }] })
    return useExplorer.getState().windows[0]
  }
  const Pane = () => { const w = useExplorer(s => s.windows[0]); return <ExplorerPane w={w} pane={w.panes[0]} only /> }

  it('puts files let go on a tab into its folder, and opens a tab they are held over', () => {
    const w = setup()
    vi.useFakeTimers()
    const { container } = render(<Pane />)
    const tab = container.querySelectorAll('[data-fx-tab]')[1], dataTransfer = { types: ['Files'], files: [new File([''], 'x.txt')], dropEffect: '' }
    fireEvent.dragOver(tab, { dataTransfer })
    act(() => { vi.advanceTimersByTime(750) })
    expect(useExplorer.getState().windows[0].panes[0].active).toBe(w.panes[0].tabs[1].id)
    fireEvent.drop(tab, { dataTransfer })
    expect(transfer).toHaveBeenCalledWith(expect.any(String), 'move', ['C:\\a\\x.txt'], 'C:\\b', 'ask')
  })
  it('has a menu on each tab, with Ask in chat, and closes the others', () => {
    setup()
    const { container, getByText } = render(<Pane />)
    fireEvent.contextMenu(container.querySelectorAll('[data-fx-tab]')[1])
    expect(getByText('Ask in chat')).toBeTruthy()
    fireEvent.click(getByText('Close other tabs'))
    expect(useExplorer.getState().windows[0].panes[0].tabs.map(t => t.path)).toEqual(['C:\\b'])
  })
  it('opens a tab in the other pane as the only one there', () => {
    setup()
    const { container, getByText } = render(<Pane />)
    fireEvent.contextMenu(container.querySelectorAll('[data-fx-tab]')[1])
    fireEvent.click(getByText('Open in the other pane'))
    const panes = useExplorer.getState().windows[0].panes
    expect(panes).toHaveLength(2)
    expect(panes[1].tabs.map(t => t.path)).toEqual(['C:\\b'])
  })
  it('knows which window Hermes drives, and reading one is not driving it', async () => {
    const w = setup()
    await driveExplorer('state', {}, true)
    expect(useExplorer.getState().agentWin).toBe('')
    await driveExplorer('select', { names: ['nothing'] }, true).catch(() => {})
    expect(useExplorer.getState().agentWin).toBe(w.id)
    expect(useChat.getState().turn.busy).toBe(false)
  })
})

it('a slide show opens in the slide viewer', () => expect(viewerFor('C:/x/Deck.ppsx')).toBe('slides'))
