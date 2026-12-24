// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UA_OVERRIDE_URLS } from '../src/main/browser'
import { EMPTY_TURN } from '../src/renderer/chat/reduceTurn'
import {
  INLINE_THUMB_MAX_CHARS,
  MAX_CACHED_ROWS,
  MAX_TAB_CACHE,
  clearSessionTabCache,
  sessionTabCacheSize,
  useChat
} from '../src/renderer/chat/useChat'
import { useVoicePrefs, parseVoicePrefs } from '../src/renderer/chat/voicePrefs'
import { useWakeWord } from '../src/renderer/chat/useWakeWord'
import { StatusBlock } from '../src/renderer/context/StatusBlock'
import { useStatusPanel } from '../src/renderer/context/statusPanel'
import { ObsidianTab, VAULT_GRAPH_IDLE_RELEASE_MS } from '../src/renderer/plugins/ObsidianTab'
import { useOpenTabs } from '../src/renderer/sessions/openTabs'
import {
  IDLE_SLEEP_MS,
  MAX_HOT_PAGE_TABS,
  canSleepTab,
  isDefaultKeepAwake,
  isTabKeptAwake,
  overflowTabsToSleep
} from '../src/renderer/viewport/activated'
import { useTabs } from '../src/renderer/viewport/useTabs'

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n')
// jsdom has no canvas: whether the lazy graph mounted inside test 2 was a matter of timing, and when it did, its palette read threw.
vi.mock('../src/renderer/plugins/VaultGraph3D', () => ({ default: () => null }))

const tempDirs: string[] = []

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  clearSessionTabCache()
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('Rev 90: Workstation memory, VRAM & preload optimization pass', () => {
  it('1. Enforces LRU hot-tab budget (MAX_HOT_PAGE_TABS=5), 12-min idle sleep, warm grace, and default/explicit keep-awake pins', () => {
    expect(IDLE_SLEEP_MS).toBe(12 * 60_000)
    expect(MAX_HOT_PAGE_TABS).toBe(5)

    // Mail tabs and Gmail/Outlook web tabs stay awake by default unless explicitly opted out.
    expect(isDefaultKeepAwake({ kind: 'mail' })).toBe(true)
    expect(isDefaultKeepAwake({ kind: 'web', url: 'https://mail.google.com/mail/u/0/' })).toBe(true)
    expect(isDefaultKeepAwake({ kind: 'web', url: 'https://outlook.cloud.microsoft/mail/inbox' })).toBe(true)
    expect(isDefaultKeepAwake({ kind: 'web', url: 'https://github.com/CoeusInstitute/hermes-workstation-os' })).toBe(false)

    expect(isTabKeptAwake({ kind: 'web', url: 'https://mail.google.com/mail/u/0/' })).toBe(true)
    expect(isTabKeptAwake({ kind: 'web', url: 'https://mail.google.com/mail/u/0/', keepAwake: false })).toBe(false)
    expect(isTabKeptAwake({ kind: 'web', url: 'https://github.com/', keepAwake: true })).toBe(true)

    const tabs = [
      { id: 'graph', kind: 'graph' },
      { id: 'gmail', kind: 'web', url: 'https://mail.google.com/mail/u/0/' },
      { id: 'outlook', kind: 'web', url: 'https://outlook.cloud.microsoft/mail/inbox' },
      { id: 'gh', kind: 'web', url: 'https://github.com/' },
      { id: 'supa', kind: 'web', url: 'https://supabase.com/' },
      { id: 'vercel', kind: 'web', url: 'https://vercel.com/' },
      { id: 'x', kind: 'web', url: 'https://x.com/home' },
      { id: 'azure', kind: 'web', url: 'https://portal.azure.com/' }
    ]
    const mounted = new Set(tabs.map(t => t.id))
    const lastActiveAt: Record<string, number> = {
      gmail: 100,
      outlook: 110,
      gh: 120,
      supa: 130,
      vercel: 140,
      x: 150,
      azure: 200
    }
    const guard = {
      active: 'azure',
      isPinned: (id: string) => isTabKeptAwake(tabs.find(t => t.id === id)!)
    }

    // 7 mounted page tabs exceed MAX_HOT_PAGE_TABS=5 by 2 -> evict the 2 oldest non-pinned tabs (gh, supa), preserving gmail/outlook & active azure.
    expect(canSleepTab(tabs[1], guard)).toBe(false)
    expect(canSleepTab(tabs[3], guard)).toBe(true)
    expect(overflowTabsToSleep(tabs, id => mounted.has(id), lastActiveAt, MAX_HOT_PAGE_TABS, guard)).toEqual(['gh', 'supa'])

    // Newly warmed tab (protected via isHeld) is never self-evicted even when pinned + active fill MAX_HOT_PAGE_TABS.
    const guardWithHeld = { ...guard, isHeld: (id: string) => id === 'gh' }
    expect(overflowTabsToSleep(tabs, id => mounted.has(id), lastActiveAt, MAX_HOT_PAGE_TABS, guardWithHeld)).toEqual(['supa', 'vercel'])
    expect(read('src/renderer/viewport/Viewport.tsx')).toContain('WARM_GRACE_MS')

    // Explicit opt-out on Gmail allows it to sleep via LRU.
    const optedOut = tabs.map(t => (t.id === 'gmail' ? { ...t, keepAwake: false } : t))
    const guard2 = {
      active: 'azure',
      isPinned: (id: string) => isTabKeptAwake(optedOut.find(t => t.id === id)!)
    }
    expect(overflowTabsToSleep(optedOut, id => mounted.has(id), lastActiveAt, MAX_HOT_PAGE_TABS, guard2)).toEqual(['gmail', 'gh'])

    // useTabs.patchTab stores keepAwake cleanly.
    useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }, { id: 'w1', kind: 'web', url: 'https://github.com/' }], active: 'w1', dirty: {}, fresh: {}, rev: {}, owner: {}, warm: {} })
    useTabs.getState().patchTab('w1', { keepAwake: true })
    expect((useTabs.getState().tabs[1] as { keepAwake?: boolean }).keepAwake).toBe(true)
  })

  it('2. Uses native-capped dpr=[1, 2] without premature parent WebGL disposal, and idle-releases Obsidian VaultGraph3D', async () => {
    const globe = read('src/renderer/graph/Globe.tsx')
    const vault3d = read('src/renderer/plugins/VaultGraph3D.tsx')
    const obsTab = read('src/renderer/plugins/ObsidianTab.tsx')
    const viewport = read('src/renderer/viewport/Viewport.tsx')

    expect(globe).toContain('dpr={[1, 2]}')
    expect(globe).not.toContain('forceContextLoss') // R3F v9 disposeRenderer handles ordered teardown on unmount
    expect(vault3d).toContain('dpr={[1, 2]}')
    expect(vault3d).not.toContain('forceContextLoss')
    expect(VAULT_GRAPH_IDLE_RELEASE_MS).toBe(30_000)
    expect(obsTab).toContain('VAULT_GRAPH_IDLE_RELEASE_MS')
    expect(viewport).toContain('<ObsidianTab active={inView(tab.id)} />')

    vi.useFakeTimers()
    ;(window as any).plugins = { rest: vi.fn(async () => []) }
    ;(window as any).gw = { status: vi.fn(async () => ({ state: 'ready' })), onStatus: vi.fn(() => () => {}), onEvent: vi.fn(() => () => {}), request: vi.fn(async () => ({})) }
    const view = render(<ObsidianTab active />)
    expect(view.container.textContent).toContain('Obsidian Vaults')
    view.rerender(<ObsidianTab active={false} />)
    await act(async () => { vi.advanceTimersByTime(VAULT_GRAPH_IDLE_RELEASE_MS + 100) })
    view.rerender(<ObsidianTab active />)
    expect(view.container.textContent).toContain('Obsidian Vaults')
    view.unmount()
  })

  it('3. Starts ticket sidecar on demand, respects PATH precedence/file checks, handles spawn error, and retires on 60 s idle TTL', async () => {
    expect(read('src/main/gateway.ts')).not.toContain('warmTickets')
    expect(read('src/main/index.ts')).not.toContain('warmTickets')

    const { resolveHermesExe, TICKET_IDLE_MS } = await import('../src/main/hermesHttp')
    expect(TICKET_IDLE_MS).toBe(60_000)

    const root = mkdtempSync(join(tmpdir(), 'hw-hermes-exe-'))
    tempDirs.push(root)
    const dirWithSubdir = join(root, 'dir-only')
    const dirWithCmd = join(root, 'cmd-first')
    const dirWithExe = join(root, 'exe-dir')
    mkdirSync(join(dirWithSubdir, 'hermes.exe'), { recursive: true })
    mkdirSync(dirWithCmd, { recursive: true })
    mkdirSync(dirWithExe, { recursive: true })
    writeFileSync(join(dirWithCmd, 'hermes.cmd'), '@echo off')
    const fakeExe = join(dirWithExe, 'hermes.exe')
    writeFileSync(fakeExe, '')

    // Directory named hermes.exe must NOT match; earlier PATH entry with hermes.cmd must return null (shell fallback).
    expect(resolveHermesExe({ PATH: dirWithSubdir })).toBeNull()
    expect(resolveHermesExe({ PATH: `${dirWithCmd}${delimiter}${dirWithExe}` })).toBeNull()
    if (process.platform === 'win32') {
      // Lowercase `path` key is honored and regular file matches.
      expect(resolveHermesExe({ path: `${dirWithSubdir}${delimiter}${dirWithExe}` })).toBe(fakeExe)
    }

    // Exercise idle retirement AND spawn error handling (no uncaught exception on ENOENT).
    vi.resetModules()
    vi.useFakeTimers()
    const children: any[] = []
    vi.doMock('node:child_process', () => ({
      exec: vi.fn(),
      spawn: vi.fn(() => {
        const stdin = new PassThrough()
        const stdout = new PassThrough()
        const stderr = new PassThrough()
        const endSpy = vi.spyOn(stdin, 'end')
        const child: any = Object.assign(new EventEmitter(), { stdin, stdout, stderr, exitCode: null, killed: false, kill: vi.fn(), endSpy })
        children.push(child)
        return child
      })
    }))
    try {
      const { warmTickets, hermesFetchJson, stopTickets } = await import('../src/main/hermesHttp')
      warmTickets()
      expect(children).toHaveLength(1)
      const child = children[0]
      child.stdout.write('{"type":"hello","endpoint":{"api_origin":"http://127.0.0.1:8642"}}\n')
      await act(async () => { await Promise.resolve(); await Promise.resolve() })

      // Before TICKET_IDLE_MS, worker stays warm.
      vi.advanceTimersByTime(TICKET_IDLE_MS - 1000)
      expect(child.endSpy).not.toHaveBeenCalled()

      // At TICKET_IDLE_MS with zero in-flight requests, worker retires cleanly.
      vi.advanceTimersByTime(1500)
      expect(child.endSpy).toHaveBeenCalledTimes(1)

      // Spawn ENOENT emits 'error' without crashing main and rejects caller immediately (no 25 s hang).
      const req = hermesFetchJson('/api/config')
      const settled = req.catch((e: unknown) => e)
      expect(children).toHaveLength(2)
      children[1].emit('error', new Error('spawn ENOENT'))
      const err = await settled
      expect(err).toBeInstanceOf(Error)
      expect((err as Error).message).toMatch(/ENOENT/)
      stopTickets()
    } finally {
      vi.doUnmock('node:child_process')
      vi.resetModules()
    }
  })

  it('4. Strips large base64 thumbs when staged on disk, bounds tabCache (MAX_CACHED_ROWS=200), and preserves staged attachments across eviction', async () => {
    expect(MAX_TAB_CACHE).toBe(4)
    expect(MAX_CACHED_ROWS).toBe(200)
    expect(INLINE_THUMB_MAX_CHARS).toBe(65_536)
    expect(read('src/renderer/chat/Composer.tsx')).toContain('mediaUrl(a.path)')
    // Ensure .flow never clips UserMessage hover toolbars (-bottom-3) with content-visibility: auto.
    expect(read('src/renderer/styles/base.css')).not.toContain('content-visibility: auto')

    const bigBase64 = 'A'.repeat(INLINE_THUMB_MAX_CHARS + 500)
    const smallBase64 = 'AAAA'
    ;(window as any).gw = {
      request: vi.fn(async (method: string, params: any) => {
        if (method === 'session.create') return { session_id: 's-img', revision: 1, generation: 1 }
        if (method === 'image.attach_bytes') {
          if (params.filename === 'staged-big.png') return { path: 'C:/cache/staged-big.png', mime: 'image/png' }
          if (params.filename === 'staged-small.png') return { path: 'C:/cache/staged-small.png', mime: 'image/png' }
          return { mime: 'image/png' }
        }
        if (method === 'session.transcript') return { rows: [{ row_id: 1, role: 'user', text: 'hi' }], next_cursor: null }
        if (method === 'session.control.read') return {}
        return {}
      }),
      status: vi.fn(async () => ({ state: 'ready' })),
      onStatus: vi.fn(() => () => {}),
      onEvent: vi.fn(() => () => {})
    }
    ;(window as any).shell = {
      sessionCostBreakdown: vi.fn(async () => null),
      sessionFiles: vi.fn(async () => ({ uploaded: [], generated: [] })),
      sessionFigures: vi.fn(async () => ({}))
    }

    clearSessionTabCache()
    useChat.setState({ sessionId: 's-img', subscriptionId: null, rows: [], attachments: [], loading: false, error: null, warm: null, turn: EMPTY_TURN })
    await useChat.getState().attachBlob('staged-big.png', bigBase64, bigBase64.length)
    await useChat.getState().attachBlob('staged-small.png', smallBase64, 4)
    await useChat.getState().attachBlob('unstaged.png', bigBase64, bigBase64.length)

    const atts = useChat.getState().attachments
    expect(atts[0].thumb).toBeUndefined()
    expect(atts[0].path).toBe('C:/cache/staged-big.png')
    expect(atts[1].thumb).toContain('data:image/png;base64,AAAA')
    expect(atts[2].thumb).toContain('data:image/png;base64,')

    // LRU cap: cycling through 6 open tabs keeps at most MAX_TAB_CACHE (4) snapshots in RAM, while preserving staged attachments even after eviction.
    const ids = ['s1', 's2', 's3', 's4', 's5', 's6']
    useOpenTabs.setState({ ids })
    useChat.setState({
      sessionId: 's1',
      rows: [{ row_id: 1, role: 'user', text: 'hi' }],
      attachments: [
        { name: 'staged.png', size: 100, image: true, path: 'C:/cache/staged.png', thumb: 'data:image/png;base64,AAAA' },
        { name: 'unstaged.png', size: 100, image: true, thumb: 'data:image/png;base64,BBBB' }
      ],
      loading: false,
      error: null,
      warm: null
    })
    for (const id of ids.slice(1)) await useChat.getState().open(id)
    expect(sessionTabCacheSize()).toBeLessThanOrEqual(MAX_TAB_CACHE)

    // Return to s1 (evicted from tabCache!): its staged attachments survived AND unstaged kept its thumb while staged stripped its thumb.
    await useChat.getState().open('s1')
    expect(useChat.getState().attachments).toHaveLength(2)
    expect(useChat.getState().attachments[0].thumb).toBeUndefined()
    expect(useChat.getState().attachments[0].path).toBe('C:/cache/staged.png')
    expect(useChat.getState().attachments[1].thumb).toBe('data:image/png;base64,BBBB')

    // Oversized session (> MAX_CACHED_ROWS = 200) is skipped from tabCache, yet still retains staged attachments on return.
    clearSessionTabCache()
    const hugeRows = Array.from({ length: MAX_CACHED_ROWS + 5 }, (_, i) => ({ row_id: i + 1, role: 'user' as const, text: `m${i}` }))
    useChat.setState({
      sessionId: 's1',
      rows: hugeRows,
      attachments: [{ name: 'keep.png', size: 50, image: true, path: 'C:/cache/keep.png' }],
      loading: false,
      error: null,
      warm: null
    })
    await useChat.getState().open('s2')
    expect(sessionTabCacheSize()).toBe(0)
    await useChat.getState().open('s1')
    expect(useChat.getState().attachments).toHaveLength(1)
    expect(useChat.getState().attachments[0].path).toBe('C:/cache/keep.png')
  })

  it('5. Scopes onBeforeSendHeaders to the 7 auth/Teams hosts and uses adaptive two-mode MutationObserver + unfocused Alt+wheel zoom in guest.ts', () => {
    const browserSrc = read('src/main/browser.ts')
    expect(browserSrc).not.toContain("urls: ['https://*/*']")
    expect(browserSrc).toContain('urls: [...UA_OVERRIDE_URLS, ...[...refusing]') // and the sites that refused Electron (revision 127)
    expect(UA_OVERRIDE_URLS).toHaveLength(7)
    expect(UA_OVERRIDE_URLS).toEqual(expect.arrayContaining([
      'https://accounts.google.com/*',
      'https://login.microsoftonline.com/*',
      'https://teams.microsoft.com/*'
    ]))

    const guestSrc = read('src/preload/guest.ts')
    expect(guestSrc).toContain('syncObserverMode')
    expect(guestSrc).toContain("wanted === 'full' ? ['type', 'style', 'class', 'hidden'] : ['type']")
    expect(guestSrc).toContain('mutationAffectsPasswordForm')
    expect(guestSrc).toContain("window.addEventListener('wheel'")
  })

  it('6. Does not mount VoiceVisualizer canvas when voice is inactive and uses zero-alloc buffers in ThinkingOrbsPill', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      setTransform: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([200, 150, 80, 255]) })),
      createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(4 * w * h) }),
      putImageData: vi.fn()
    } as unknown as CanvasRenderingContext2D)

    useStatusPanel.setState({ collapsed: false })
    useVoicePrefs.setState({ prefs: parseVoicePrefs(null), muted: false, dictating: false, hasMic: true, pttSpeech: null })
    useWakeWord.setState({ enabled: false, listening: false, paused: false, available: true, ownedByUs: false, phrase: 'hey hermes', provider: '', hint: '', pending: false, audioSilent: false })
    useChat.setState({ sessionId: 's1', subscriptionId: 'sub1', rows: [], cost: 0.1, turn: { ...EMPTY_TURN, busy: false, model: 'google/gemini-4-neon' } })
    ;(window as any).gw = { request: vi.fn(async () => ({})), status: vi.fn(async () => ({ state: 'ready' })), onStatus: vi.fn(() => () => {}), onEvent: vi.fn(() => () => {}) }
    ;(window as any).shell = { onWindowFocus: vi.fn(() => () => {}), isFocused: vi.fn(async () => true), sessionFigures: vi.fn(async () => ({})) } // the last: deferred by the session-cache test above, due here

    const { container } = render(<StatusBlock />)
    const voiceLayer = container.querySelector('[data-voice-layer]') as HTMLElement
    expect(voiceLayer.dataset.visible).toBe('false')
    expect(voiceLayer.querySelector('canvas')).toBeNull()
    expect(voiceLayer.querySelector('[data-voice-visualizer]')).toBeNull()

    // Activating voice mounts VoiceVisualizer immediately.
    act(() => { useVoicePrefs.setState({ dictating: true }) })
    expect(voiceLayer.dataset.visible).toBe('true')
    expect(voiceLayer.querySelector('[data-voice-visualizer]')).not.toBeNull()

    const pill = read('src/renderer/vendor/ThinkingOrbsPill.tsx')
    expect(pill).toContain('orbDotsInto')
    expect(pill).toContain('fibCache')
    expect(read('src/renderer/context/Orb.tsx')).toContain('maxFps={speed <= 0.35 ? 15 : 30}')
  })
})
