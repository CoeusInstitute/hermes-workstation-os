// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/renderer/context/Orb', () => ({ Orb: () => null }))

import { createClipboardHistory, MAX_CLIPBOARD_HISTORY } from '../src/main/clipboardHistory'
import { isAllowedCloudUrl, parseBotPeersYaml, parseCloudMachines, readSseStream, registerInstancesIpc, toPublicSnapshot } from '../src/main/instances'
import { Composer } from '../src/renderer/chat/Composer'
import { NEW_SESSION_DRAFT_KEY, resetDrafts, useDrafts } from '../src/renderer/chat/drafts'
import { EMPTY_TURN } from '../src/renderer/chat/reduceTurn'
import { clearSessionTabCache, useChat } from '../src/renderer/chat/useChat'
import { Sidebar } from '../src/renderer/sessions/Sidebar'
import { resetInstancesStore, useInstances } from '../src/renderer/sessions/useInstances'
import { useSessions } from '../src/renderer/sessions/useSessions'
import { ProvidersSubpage } from '../src/renderer/settings/DesktopExtraPages'
import { StatusBar } from '../src/renderer/shell/StatusBar'
import { STATUSBAR_DEFAULT_HIDDEN, useStatusBarPrefs } from '../src/renderer/shell/statusBarPrefs'
import { useTabs } from '../src/renderer/viewport/useTabs'
import type { ClipboardHistoryEntry } from '../src/shared/types'

afterEach(() => {
  cleanup()
  resetDrafts()
  resetInstancesStore()
  clearSessionTabCache()
})

describe('Rev 107 Item 1: OpenRouter & Nous starred with account links on Settings -> Providers', () => {
  function setupSettingsMocks(env: Record<string, any>) {
    ;(window as any).settings = {
      oauthList: vi.fn().mockResolvedValue({
        providers: [
          { id: 'openai-codex', name: 'OpenAI Codex', flow: 'pkce', status: { logged_in: false } },
          { id: 'nous', name: 'Nous Portal', flow: 'device_code', docs_url: 'https://portal.nousresearch.com', status: { logged_in: false } },
          { id: 'xai-oauth', name: 'xAI Grok', flow: 'device_code', status: { logged_in: true } }
        ]
      }),
      envList: vi.fn().mockResolvedValue(env),
      customEndpointsList: vi.fn().mockResolvedValue([]),
      envSet: vi.fn().mockResolvedValue(env),
      providerValidate: vi.fn().mockResolvedValue({ valid: true, message: 'OK' })
    }
    ;(window as any).gw = {
      request: vi.fn().mockResolvedValue({}),
      status: vi.fn().mockResolvedValue({ state: 'ready' }),
      onStatus: () => () => {},
      onEvent: () => () => {}
    }
    useTabs.setState({ tabs: [], active: 'graph' })
  }

  it('lists OpenRouter first (starred) and Nous Portal second (starred) on Accounts with clickable sign-up links and inline key editor', async () => {
    setupSettingsMocks({
      OPENROUTER_API_KEY: {
        is_set: false,
        category: 'provider',
        provider: 'openrouter',
        provider_label: 'OpenRouter',
        url: 'https://openrouter.ai/keys',
        is_password: true,
        advanced: true,
        provider_primary: true
      }
    })
    const { container } = render(<ProvidersSubpage subpage="accounts" />)
    await waitFor(() => expect(container.querySelectorAll('[data-provider-row]').length).toBeGreaterThanOrEqual(4))

    const rows = [...container.querySelectorAll('[data-provider-row]')]
    expect(rows.map(r => r.getAttribute('data-provider-row'))).toEqual(['openrouter', 'nous', 'openai-codex', 'xai-oauth'])
    expect(rows[0].getAttribute('data-provider-starred')).toBe('true')
    expect(rows[1].getAttribute('data-provider-starred')).toBe('true')
    expect(rows[2].getAttribute('data-provider-starred')).toBeNull()

    // Clicking the sign-up buttons opens OpenRouter & Nous Portal in Canvas browser tabs.
    fireEvent.click(container.querySelector('[data-provider-signup="openrouter"]')!)
    fireEvent.click(container.querySelector('[data-provider-signup="nous"]')!)
    const webUrls = useTabs.getState().tabs.filter(t => t.kind === 'web').map(t => (t as any).url)
    expect(webUrls).toContain('https://openrouter.ai/keys')
    expect(webUrls).toContain('https://portal.nousresearch.com')

    // Clicking Set API key expands the inline OPENROUTER_API_KEY editor right on the Accounts view.
    fireEvent.click(container.querySelector('[data-openrouter-key-toggle]')!)
    expect(screen.getByText('OPENROUTER_API_KEY')).toBeTruthy()
  })

  it('orders OpenRouter #1 and Nous Portal #2 (both starred) on API Keys ahead of alphabetical providers', async () => {
    setupSettingsMocks({
      ANTHROPIC_API_KEY: { is_set: true, category: 'provider', provider: 'anthropic', provider_label: 'Anthropic', is_password: true },
      OPENROUTER_API_KEY: { is_set: false, category: 'provider', provider: 'openrouter', provider_label: 'OpenRouter', is_password: true, advanced: true, provider_primary: true },
      NOUS_BASE_URL: { is_set: false, category: 'provider', provider: '', provider_label: '', is_password: false }
    })
    const { container } = render(<ProvidersSubpage subpage="keys" />)
    await waitFor(() => expect(container.querySelectorAll('[data-provider-key-group]').length).toBe(3))

    const groups = [...container.querySelectorAll('[data-provider-key-group]')]
    expect(groups.map(g => g.getAttribute('data-provider-key-group'))).toEqual(['OpenRouter', 'Nous Portal', 'Anthropic'])
    expect(groups[0].getAttribute('data-provider-starred')).toBe('true')
    expect(groups[1].getAttribute('data-provider-starred')).toBe('true')
    expect(groups[2].getAttribute('data-provider-starred')).toBeNull()
    // provider_primary key is visible without opening Advanced options even when marked advanced:true.
    expect(screen.getByText('OPENROUTER_API_KEY')).toBeTruthy()
  })
})

describe('Rev 107 Item 2: Instances section above Sessions (Nous Cloud + Home LAN)', () => {
  it('validates Nous Cloud machines and LAN bot_peers while rejecting untrusted URLs (positive control)', () => {
    expect(isAllowedCloudUrl('https://demo-agent-1.agents.nousresearch.com')).toBe(true)
    expect(isAllowedCloudUrl('http://demo-agent-1.agents.nousresearch.com')).toBe(false)
    expect(isAllowedCloudUrl('https://evil.example.com')).toBe(false)

    const machines = parseCloudMachines({
      accounts: [{
        account: { id: 'acc-1' },
        machines: [
          { id: 'm-1', name: 'Cloud-Agent-1', dashboardUrl: 'https://demo-agent-1.agents.nousresearch.com/', status: 'RUNNING', asleep: true, health: 'HEALTHY' },
          { id: 'm-self', name: 'Self', self: true, dashboardUrl: 'https://self.agents.nousresearch.com' },
          { id: 'm-bad', name: 'Evil', dashboardUrl: 'https://evil.example.com', status: 'RUNNING' }
        ]
      }]
    })
    expect(machines).toHaveLength(1)
    expect(machines[0]).toMatchObject({ id: 'cloud:m-1', name: 'Cloud-Agent-1', asleep: true, accountId: 'acc-1' })

    const peers = parseBotPeersYaml(`
bot_peers:
  laptop:
    url: http://LanPeer:8642/
    note: Travel laptop
  evil-scheme:
    url: file:///etc/passwd
  "../traversal":
    url: http://127.0.0.1:8642
`)
    expect(peers).toEqual([{ peerName: 'laptop', url: 'http://lanpeer:8642', note: 'Travel laptop' }])

    const snap = toPublicSnapshot(
      [
        { kind: 'local', id: 'local', name: 'This device', detail: 'Local workstation' },
        machines[0],
        { kind: 'lan', id: 'lan:laptop', name: 'laptop', peerName: 'laptop', url: 'http://lanpeer:8642', envKey: 'HERMES_PEER_LAPTOP_KEY', detail: 'Home network', reachable: true }
      ],
      'local',
      'ready',
      null
    )
    expect(snap.instances.map(i => `${i.id}:${i.state}`)).toEqual(['local:online', 'cloud:m-1:asleep', 'lan:laptop:online'])
  })

  it('parses LAN api_server SSE frames cleanly', async () => {
    const enc = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode('event: assistant.delta\ndata: {"delta":"Hel"}\n\nevent: assistant.delta\ndata: {"delta":"lo"}\n\nevent: assistant.completed\ndata: {"content":"Hello"}\n\n'))
        controller.close()
      }
    })
    const events: Array<{ event: string; data: unknown }> = []
    for await (const frame of readSseStream(stream)) events.push(frame)
    expect(events).toEqual([
      { event: 'assistant.delta', data: { delta: 'Hel' } },
      { event: 'assistant.delta', data: { delta: 'lo' } },
      { event: 'assistant.completed', data: { content: 'Hello' } }
    ])
  })

  it('registerInstancesIpc refuses callers outside the main Workstation window', async () => {
    const handlers = new Map<string, (e: any, ...a: any[]) => any>()
    const mainSender = { id: 1 }
    const win = { isDestroyed: () => false, webContents: Object.assign(mainSender, { send: vi.fn() }) } as any
    const host = {
      getActiveInstanceId: () => 'local',
      getLocalStatus: () => ({ state: 'ready' as const }),
      getRemoteAdapter: () => null,
      setRemoteAdapter: vi.fn(),
      emitRemoteEvent: vi.fn(),
      emitRemoteStatus: vi.fn()
    } as any
    registerInstancesIpc({ handle: (ch: string, fn: any) => { handlers.set(ch, fn) } }, () => win, host, '1.0.0')
    expect(() => handlers.get('instances:list')!({ sender: { id: 2 } })).toThrow(/workstation window only/)
    expect(() => handlers.get('instances:select')!({ sender: { id: 2 } }, 'local')).toThrow(/workstation window only/)
    expect(() => handlers.get('instances:wake')!({ sender: { id: 2 } }, 'lan:laptop')).toThrow(/workstation window only/)
  })

  it('toPublicSnapshot shows connecting while an instance is waking or checking without switching activeId', () => {
    const snap = toPublicSnapshot([
      { kind: 'local', id: 'local', name: 'This device', detail: 'Local workstation' },
      { kind: 'cloud', id: 'cloud:m-1', name: 'Cloud-Agent-1', machineId: 'm-1', accountId: '', dashboardUrl: 'https://demo-agent-1.agents.nousresearch.com', status: 'STOPPED', asleep: true, health: 'UNKNOWN', detail: 'Nous Cloud' },
      { kind: 'lan', id: 'lan:peer', name: 'lan-peer', peerName: 'lan-peer', url: 'http://lanpeer.local:8642', envKey: 'HERMES_PEER_LAN_PEER_KEY', detail: 'Home network', reachable: false }
    ], 'local', 'ready', null, undefined, new Set(['cloud:m-1', 'lan:peer']))
    expect(snap.instances.map(i => `${i.id}:${i.state}`)).toEqual(['local:online', 'cloud:m-1:connecting', 'lan:peer:connecting'])
  })

  it('Sidebar renders Instances above Sessions, switches to Cloud-Agent-1, supports inline Quick Send, and offers right-click context menu', async () => {
    const selectMock = vi.fn(async (id: string) => ({ ok: true, activeId: id }))
    const wakeMock = vi.fn(async () => ({ ok: true, state: 'online' as const }))
    const quickSendMock = vi.fn(async (_id: string, msg: string) => ({ ok: true, reply: `Ack: ${msg}`, sessionId: 'bot-1' }))
    ;(window as any).instances = {
      list: vi.fn().mockResolvedValue({
        activeId: 'local',
        instances: [
          { id: 'local', name: 'This device', kind: 'local', state: 'online', detail: 'Local workstation' },
          { id: 'cloud:m-1', name: 'Cloud-Agent-1', kind: 'cloud', state: 'asleep', detail: 'Nous Cloud', dashboardUrl: 'https://demo-agent-1.agents.nousresearch.com' },
          { id: 'lan:laptop', name: 'laptop', kind: 'lan', state: 'online', detail: 'Home network · lanpeer:8642' }
        ]
      }),
      select: selectMock,
      wake: wakeMock,
      quickSend: quickSendMock,
      onChanged: () => () => {}
    }
    ;(window as any).gw = {
      request: vi.fn().mockResolvedValue({ sessions: [], jobs: [], active: [] }),
      status: vi.fn().mockResolvedValue({ state: 'ready' }),
      onStatus: () => () => {},
      onEvent: () => () => {}
    }
    ;(window as any).shell = {
      openNative: vi.fn().mockResolvedValue(''),
      sessionCosts: vi.fn().mockResolvedValue({}),
      sessionCost: vi.fn().mockResolvedValue(null),
      sessionCostBreakdown: vi.fn().mockResolvedValue(null),
      sessionFigures: vi.fn().mockResolvedValue({}),
      sessionFiles: vi.fn().mockResolvedValue({ uploaded: [], generated: [], maxRowId: 0, maxTimestamp: 0 })
    }
    useInstances.setState({
      activeId: 'local',
      instances: [
        { id: 'local', name: 'This device', kind: 'local', state: 'online', detail: 'Local workstation' },
        { id: 'cloud:m-1', name: 'Cloud-Agent-1', kind: 'cloud', state: 'asleep', detail: 'Nous Cloud', dashboardUrl: 'https://demo-agent-1.agents.nousresearch.com' },
        { id: 'lan:laptop', name: 'laptop', kind: 'lan', state: 'online', detail: 'Home network · lanpeer:8642' }
      ]
    })
    useSessions.setState({ rows: [], selected: null, jobs: [], delegated: [], loading: false, error: null })
    const { container } = render(<Sidebar />)

    const instEl = container.querySelector('[data-instances-section]')!
    const sessionsHead = [...container.querySelectorAll('h2, .sb-label')].find(el => el.textContent?.trim() === 'Sessions')!
    // Instances must sit ABOVE Sessions in DOM order.
    expect(instEl.compareDocumentPosition(sessionsHead) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(container.querySelector('[data-instance="cloud:m-1"]')?.textContent).toContain('Cloud-Agent-1')
    expect(container.querySelector('[data-instance="cloud:m-1"]')?.textContent).toContain('Asleep')
    expect(container.querySelector('[data-instance="lan:laptop"]')?.textContent).toContain('laptop')
    // Connected instances (Local, Online, Awake) use accent-blue status text; asleep/offline stay muted.
    expect(container.querySelector('[data-instance-badge="local"]')?.className).toContain('inst-status-connected')
    expect(container.querySelector('[data-instance-badge="lan:laptop"]')?.className).toContain('inst-status-connected')
    expect(container.querySelector('[data-instance-badge="cloud:m-1"]')?.className).not.toContain('inst-status-connected')
    // Remote row action wrappers use .inst-acts (hidden at rest so every status badge aligns on one right edge).
    expect(container.querySelector('[data-instance="cloud:m-1"] .inst-acts')).toBeTruthy()
    expect(container.querySelector('[data-instance="lan:laptop"] .inst-acts')).toBeTruthy()
    expect(container.querySelector('[data-instance="local"] .inst-acts')).toBeNull()
    // Verify Awake cloud instance gets connected accent-blue class while Offline LAN instance does not.
    const css = readFileSync(resolve(__dirname, '../src/renderer/styles/base.css'), 'utf8')
    expect(css).toContain('.row[data-instance] .inst-status-connected { color: var(--g-new); font-weight: 500; }')
    expect(css).toContain('.inst-acts { display: none;')

    // Click Cloud-Agent-1 -> selects remote instance and updates Sessions header with Local quick-return button.
    fireEvent.click(container.querySelector('[data-instance="cloud:m-1"] button')!)
    await waitFor(() => expect(selectMock).toHaveBeenCalledWith('cloud:m-1'))
    await waitFor(() => expect(container.querySelector('[data-back-to-local]')).toBeTruthy())

    // Quick-send inline Bot Chat message to Cloud-Agent-1.
    fireEvent.click(container.querySelector('[data-instance-quick="cloud:m-1"]')!)
    const input = container.querySelector('[data-instance-quick-form="cloud:m-1"] input') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'ping mobile' } })
    fireEvent.submit(container.querySelector('[data-instance-quick-form="cloud:m-1"]')!)
    await waitFor(() => expect(quickSendMock).toHaveBeenCalledWith('cloud:m-1', 'ping mobile'))
    await waitFor(() => expect(container.textContent).toContain('Ack: ping mobile'))

    // Right-click menu on cloud instance offers Wake & connect / Disconnect, Wake up, Quick message, Dashboard, Refresh.
    fireEvent.contextMenu(container.querySelector('[data-instance="cloud:m-1"]')!, { clientX: 80, clientY: 120 })
    const cloudMenu = container.querySelector('[data-instance-menu="cloud:m-1"]')!
    expect(cloudMenu).toBeTruthy()
    expect(cloudMenu.textContent).toContain('Disconnect (back to Local)')
    expect(cloudMenu.textContent).toContain('Wake up')
    expect(cloudMenu.textContent).toContain('Open cloud dashboard')
    fireEvent.click(cloudMenu.querySelector('[data-instance-menu-action="wake"]')!)
    await waitFor(() => expect(wakeMock).toHaveBeenCalledWith('cloud:m-1'))
    expect(container.querySelector('[data-instance-menu="cloud:m-1"]')).toBeNull()

    // Right-click menu on LAN instance offers Connect and Check connection.
    fireEvent.contextMenu(container.querySelector('[data-instance="lan:laptop"]')!, { clientX: 80, clientY: 150 })
    const lanMenu = container.querySelector('[data-instance-menu="lan:laptop"]')!
    expect(lanMenu.textContent).toContain('Connect')
    expect(lanMenu.textContent).toContain('Check connection')
    fireEvent.click(lanMenu.querySelector('[data-instance-menu-action="wake"]')!)
    await waitFor(() => expect(wakeMock).toHaveBeenCalledWith('lan:laptop'))
  })
})

describe('Rev 107 Item 3: Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y undo & redo in Composer', () => {
  it('coalesces typed word bursts, undoes programmatic updates & full-clear rescues, and isolates undo per session', () => {
    const store = useDrafts.getState()
    // Word 1 ("hello") typed quickly, then space, then word 2 ("world").
    store.setDraft('s1', 'h', { prevCaret: 0, discrete: false, now: 100 })
    store.setDraft('s1', 'he', { prevCaret: 1, discrete: false, now: 150 })
    store.setDraft('s1', 'hello ', { prevCaret: 2, discrete: false, now: 200 })
    store.setDraft('s1', 'hello w', { prevCaret: 6, discrete: false, now: 250 })
    store.setDraft('s1', 'hello world', { prevCaret: 7, discrete: false, now: 300 })

    // Programmatic update (like Spell check all or Prompt Library) creates a discrete checkpoint.
    store.setDraft('s1', 'Hello, world!', { prevCaret: 11, discrete: true, now: 350 })
    // Accidentally wiping the entire draft via Ctrl+A + Backspace must remain undoable.
    store.setDraft('s1', '', { prevCaret: 13, discrete: false, now: 400 })
    expect(useDrafts.getState().drafts.s1).toBeUndefined()

    expect(useDrafts.getState().undoDraft('s1', 0)).toEqual({ text: 'Hello, world!', caret: 13 })
    expect(useDrafts.getState().drafts.s1).toBe('Hello, world!')
    expect(useDrafts.getState().undoDraft('s1', 13)).toEqual({ text: 'hello world', caret: 11 })
    expect(useDrafts.getState().redoDraft('s1', 11)).toEqual({ text: 'Hello, world!', caret: 13 })

    // Session s2 has a completely isolated undo stack; migrating warm draft keeps history.
    useDrafts.getState().setDraft(NEW_SESSION_DRAFT_KEY, 'first draft', { discrete: true })
    useDrafts.getState().setDraft(NEW_SESSION_DRAFT_KEY, 'second draft', { discrete: true })
    useDrafts.getState().migrateDraft(NEW_SESSION_DRAFT_KEY, 's-graduated')
    expect(useDrafts.getState().undoDraft('s-graduated')).toEqual({ text: 'first draft', caret: 11 })
  })

  it('Composer handles Ctrl+Z and Ctrl+Y / Ctrl+Shift+Z across typed text and hw:compose insertions', async () => {
    ;(window as any).gw = {
      request: vi.fn().mockResolvedValue({}),
      status: vi.fn().mockResolvedValue({ state: 'ready' }),
      onStatus: () => () => {},
      onEvent: () => () => {}
    }
    ;(window as any).shell = {
      copy: vi.fn(),
      pasteImage: vi.fn(),
      spellCheckAll: vi.fn(),
      sessionCost: vi.fn().mockResolvedValue(null),
      sessionCostBreakdown: vi.fn().mockResolvedValue(null),
      sessionFigures: vi.fn().mockResolvedValue({}),
      sessionFiles: vi.fn().mockResolvedValue({ uploaded: [], generated: [], maxRowId: 0, maxTimestamp: 0 })
    }
    useChat.setState({ sessionId: 'sess-undo', warm: null, turn: EMPTY_TURN, attachments: [], suggestion: undefined })
    const { container } = render(<Composer />)
    const ta = container.querySelector('[data-composer-input]') as HTMLTextAreaElement

    fireEvent.change(ta, { target: { value: 'initial draft', selectionStart: 13 } })
    expect(ta.value).toBe('initial draft')

    // Programmatic insertion via hw:compose (Clipboard paste / Prompt library / Rewind).
    act(() => {
      window.dispatchEvent(new CustomEvent('hw:compose', { detail: { text: 'appended note', append: true } }))
    })
    await waitFor(() => expect(ta.value).toBe('initial draft\n\nappended note'))

    // Ctrl+Z cleanly undoes the programmatic insertion.
    fireEvent.keyDown(ta, { key: 'z', code: 'KeyZ', ctrlKey: true })
    await waitFor(() => expect(ta.value).toBe('initial draft'))

    // Second Ctrl+Z undoes the initial typed draft.
    fireEvent.keyDown(ta, { key: 'z', code: 'KeyZ', ctrlKey: true })
    await waitFor(() => expect(ta.value).toBe(''))

    // Ctrl+Y redoes back to 'initial draft', Ctrl+Shift+Z redoes back to 'initial draft\n\nappended note'.
    fireEvent.keyDown(ta, { key: 'y', code: 'KeyY', ctrlKey: true })
    await waitFor(() => expect(ta.value).toBe('initial draft'))
    fireEvent.keyDown(ta, { key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true })
    await waitFor(() => expect(ta.value).toBe('initial draft\n\nappended note'))
  })
})

describe('Rev 107 Item 4: Clipboard 10-item ring cycle & right-aligned row buttons', () => {
  it('retains 10 copied items and replaces the oldest on the 11th copy', async () => {
    expect(MAX_CLIPBOARD_HISTORY).toBe(10)
    let cur = ''
    let tick = 0
    let seq = 0
    const ctrl = createClipboardHistory({
      has: async mime => mime === 'text/plain',
      readFlagDword: async () => null,
      readText: async () => cur,
      readImagePng: async () => null,
      inspectImage: () => null,
      writeText: async t => { cur = t },
      writeImagePng: async () => {},
      onChange: () => {},
      now: () => (tick += 100),
      makeId: () => `c-${++seq}`
    })

    for (let i = 1; i <= 10; i++) {
      cur = `clip-${i}`
      await ctrl.sample()
    }
    expect(ctrl.list()).toHaveLength(10)
    expect(ctrl.list()[0].preview).toBe('clip-10')
    expect(ctrl.list()[9].preview).toBe('clip-1')

    // 11th copy replaces the oldest ('clip-1') while keeping clip-11..clip-2.
    cur = 'clip-11'
    await ctrl.sample()
    expect(ctrl.list()).toHaveLength(10)
    expect(ctrl.list()[0].preview).toBe('clip-11')
    expect(ctrl.list()[9].preview).toBe('clip-2')
    expect(ctrl.list().some(e => e.preview === 'clip-1')).toBe(false)
  })

  it('StatusBar Clipboard popover shows / 10 cap and right-aligns action buttons across short and long rows', async () => {
    const entries: ClipboardHistoryEntry[] = [
      { id: 'short', kind: 'text', copiedAt: Date.now() - 5_000, preview: 'hi', charCount: 2, lineCount: 1 },
      { id: 'long', kind: 'text', copiedAt: Date.now() - 90_000, preview: 'A much longer clipboard entry spanning multiple words and metadata characters', charCount: 99999, lineCount: 42 }
    ]
    useStatusBarPrefs.setState({ visible: true, hidden: [...STATUSBAR_DEFAULT_HIDDEN] })
    useSessions.setState({ rows: [], selected: null, delegated: [], jobs: [] })
    useTabs.setState({ active: 'graph' })
    ;(window as any).ops = { systemResources: vi.fn().mockResolvedValue(null), status: vi.fn().mockResolvedValue(null) }
    ;(window as any).gw = { status: vi.fn().mockResolvedValue({ state: 'ready' }), onStatus: () => () => {}, onEvent: () => () => {} }
    ;(window as any).shell = {
      isFocused: vi.fn().mockResolvedValue(true),
      onFocus: () => () => {},
      copy: vi.fn().mockResolvedValue(true),
      editAction: vi.fn().mockResolvedValue(undefined),
      popout: { open: vi.fn().mockResolvedValue(true) },
      clipboardHistory: {
        list: vi.fn().mockResolvedValue(entries),
        onChange: () => () => {},
        recopy: vi.fn().mockResolvedValue(true),
        readEntry: vi.fn().mockResolvedValue({ kind: 'text', text: 'hi' }),
        remove: vi.fn().mockResolvedValue(true),
        clear: vi.fn().mockResolvedValue(true)
      }
    }

    const { container } = render(<StatusBar />)
    await waitFor(() => expect(container.querySelector('[data-statusbar-item="clipboard"]')?.textContent).toContain('2'))
    fireEvent.click(container.querySelector('[data-statusbar-item="clipboard"] button')!)

    const panel = await waitFor(() => document.querySelector('[data-clipboard-panel]')!)
    expect(panel.textContent).toContain('2 / 10')
    const footers = [...panel.querySelectorAll('[data-clipboard-row-footer]')]
    expect(footers).toHaveLength(2)
    for (const footer of footers) {
      expect(footer.className).not.toContain('flex-wrap')
      expect(footer.className).toContain('justify-between')
      const actions = footer.querySelector('[data-clipboard-actions]')!
      expect(actions.className).toContain('ml-auto')
      expect(actions.className).toContain('shrink-0')
    }
  })
})
