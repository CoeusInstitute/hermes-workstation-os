// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { classifyWindowOpen } from '../src/main/browser'
import { createBrowserPermissions, deviceGrantKey, isSafeExternalUrl } from '../src/main/browserPermissions'
import { registerFileIpc } from '../src/main/files-ipc'
import { createPopouts } from '../src/main/popouts'
import { cleanPopoutTab, cleanRemoteTabs } from '../src/shared/popout'
import { clearSessionTabCache, useChat } from '../src/renderer/chat/useChat'
import { Orb } from '../src/renderer/context/Orb'
import { useOpenTabs } from '../src/renderer/sessions/openTabs'
import { useSessions } from '../src/renderer/sessions/useSessions'
import { handleBridgeRequest, holdMovedTab, pilotTabs, setRemoteTabs } from '../src/renderer/viewport/bridgeHost'
import { buildAddressSuggestions, type HistoryEntry } from '../src/renderer/viewport/browserHistory'
import { useTabs } from '../src/renderer/viewport/useTabs'

const readSrc = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8')

describe('Rev 73 QoL improvements (items 1–7)', () => {
  afterEach(() => {
    cleanup()
    clearSessionTabCache()
    setRemoteTabs({})
  })

  describe('1. Active & semi-active right-panel session tabs stay warm in RAM without forced reload', () => {
    beforeEach(() => {
      clearSessionTabCache()
      useOpenTabs.getState().set([])
      useSessions.setState({
        rows: [
          { session_id: 's1', title: 'Alpha', message_count: 2, running: false } as any,
          { session_id: 's2', title: 'Beta', message_count: 2, running: false } as any,
          { session_id: 's3', title: 'Inactive Sidebar', message_count: 2, running: false } as any
        ],
        selected: null, loading: false, error: null
      })
      useChat.setState({ sessionId: null, rows: [], loading: false, error: null, cost: null, standing: null })
    })

    it('switches instantly between open right-panel session tabs with zero redundant transcript refetch, while still unloading closed/sidebar sessions', async () => {
      const transcripts: string[] = []
      ;(window as any).gw = {
        request: vi.fn(async (method: string, params: any) => {
          if (method === 'session.transcript') {
            transcripts.push(params.session_id)
            return { rows: [{ role: 'user', text: `hi ${params.session_id}`, row_id: 1 }, { role: 'assistant', text: `reply ${params.session_id}`, row_id: 2 }], next_cursor: null }
          }
          if (method === 'session.control.read') throw new Error('not_found')
          return {}
        })
      }
      ;(window as any).shell = {
        ...(window as any).shell,
        sessionCost: vi.fn(async (id: string) => (id === 's1' ? 0.12 : 0.34)),
        sessionFigures: vi.fn(async () => ({ calls: 2 }))
      }

      // Open s1 and s2 as active tabs in the right-hand SessionTabs strip.
      useOpenTabs.getState().set(['s1', 's2'])
      await useChat.getState().open('s1')
      expect(transcripts).toEqual(['s1'])
      expect(useChat.getState().rows).toHaveLength(2)

      await useChat.getState().open('s2')
      expect(transcripts).toEqual(['s1', 's2'])

      // Tabbing back to s1 restores immediately from RAM with ZERO second session.transcript call.
      await useChat.getState().open('s1')
      expect(transcripts).toEqual(['s1', 's2'])
      expect(useChat.getState().loading).toBe(false)
      expect(useChat.getState().rows[0]?.text).toBe('hi s1')
      expect(useChat.getState().cost).toBe(0.12)

      // Positive control: closing s2 from SessionTabs evicts it from RAM immediately, so re-opening reloads from gateway.
      useOpenTabs.getState().set(['s1'])
      await useChat.getState().open('s2')
      expect(transcripts).toEqual(['s1', 's2', 's2'])

      // Positive control: a session not in SessionTabs (s3) is NOT cached when leaving it.
      await useChat.getState().open('s3')
      await useChat.getState().open('s1')
      await useChat.getState().open('s3')
      expect(transcripts.filter(id => id === 's3')).toHaveLength(2)
    })

    it('keeps live background turn events in cache for a right-panel tab and reconciles silently without blanking on return', async () => {
      let s1Calls = 0
      ;(window as any).gw = {
        request: vi.fn(async (method: string, params: any) => {
          if (method === 'session.transcript') {
            if (params.session_id === 's1') {
              s1Calls += 1
              return {
                rows: s1Calls === 1
                  ? [{ role: 'user', text: 'first', row_id: 1 }]
                  : [{ role: 'user', text: 'first', row_id: 1 }, { role: 'assistant', text: 'finished while tabbed away', row_id: 2 }],
                next_cursor: null
              }
            }
            return { rows: [{ role: 'user', text: 'beta', row_id: 1 }], next_cursor: null }
          }
          if (method === 'session.control.read') throw new Error('not_found')
          return {}
        })
      }
      ;(window as any).shell = {
        ...(window as any).shell,
        sessionCost: vi.fn(async () => 0.05),
        sessionFigures: vi.fn(async () => ({}))
      }

      useOpenTabs.getState().set(['s1', 's2'])
      await useChat.getState().open('s1')
      await useChat.getState().open('s2')

      // Background events arrive for s1 while User is looking at s2.
      useChat.getState().onEvent({ type: 'message.start', session_id: 's1' })
      useChat.getState().onEvent({ type: 'message.delta', session_id: 's1', payload: { text: 'finished while tabbed away' } })
      useChat.getState().onEvent({ type: 'message.complete', session_id: 's1', payload: { text: 'finished while tabbed away' } })

      // Returning to s1 shows the completed reply immediately (never loading/blank) and silently reconciles row_ids.
      await useChat.getState().open('s1')
      expect(useChat.getState().loading).toBe(false)
      expect(useChat.getState().rows.some(r => r.text === 'finished while tabbed away')).toBe(true)
      await vi.waitFor(() => expect(s1Calls).toBe(2))
    })
  })

  describe('2. Address bar active suggestions from keystrokes, history & bookmarks', () => {
    const history: HistoryEntry[] = [
      { id: '1', url: 'https://config.hardware.example/#/not-connect', title: 'Hardware Configurator', at: 3000 },
      { id: '2', url: 'https://supabase.com/dashboard/projects', title: 'Supabase Dashboard', at: 2000 },
      { id: '3', url: 'https://github.com/example-org/hermes-workstation-os', title: 'hermes-workstation · GitHub', at: 1000 }
    ]
    const bookmarks = [
      { kind: 'link', title: 'Hardware Q1 HE Launcher', url: 'https://config.hardware.example/#/not-connect' },
      { kind: 'link', title: 'OpenRouter Keys', url: 'https://openrouter.ai/settings/keys' }
    ]

    it('ranks host/title matches, deduplicates bookmarked history, and provides direct URL or search fallback', () => {
      const keyMatches = buildAddressSuggestions('hard', history, bookmarks)
      expect(keyMatches[0]?.url).toBe('https://config.hardware.example/#/not-connect')
      expect(keyMatches[0]?.kind).toBe('bookmark')
      // Deduplicated: hardware URL appears once, not twice.
      expect(keyMatches.filter(s => s.url.includes('hardware.example'))).toHaveLength(1)
      // Non-URL query ends with DuckDuckGo search fallback.
      expect(keyMatches[keyMatches.length - 1]?.kind).toBe('search')

      const multiWord = buildAddressSuggestions('supabase dash', history, bookmarks)
      expect(multiWord[0]?.url).toBe('https://supabase.com/dashboard/projects')

      const addrFallback = buildAddressSuggestions('example.org/docs', history, bookmarks)
      expect(addrFallback[0]).toMatchObject({ kind: 'url', url: 'https://example.org/docs' })

      const recent = buildAddressSuggestions('', history, bookmarks, 3)
      expect(recent.map(r => r.url)).toEqual([
        'https://config.hardware.example/#/not-connect',
        'https://supabase.com/dashboard/projects',
        'https://github.com/example-org/hermes-workstation-os'
      ])
    })
  })

  describe('3. Clicking a saved bookmark opens a new tab', () => {
    it('routes left-click bookmarks to openWeb(url, false, true), background click to openWeb(url, true), and preserves file: boundary', () => {
      const src = readSrc('src/renderer/viewport/BrowserTab.tsx')
      expect(src).toContain('const openBookmarkTab = (url: string, background = false, targetProfile?: BrowserProfile) =>')
      expect(src).toContain('if (background) useTabs.getState().openWeb(url, true, false, undefined, prof)')
      expect(src).toContain('else useTabs.getState().openWeb(url, false, true, undefined, prof)')
      expect(src).toContain('onOpen={url => openBookmarkTab(url, false)}')
      expect(src).toContain('onOpenBookmark={openBookmarkTab}')
      const dock = readSrc('src/renderer/viewport/BrowserDock.tsx')
      expect(dock).toContain('if (onOpenBookmark) onOpenBookmark(node.url, e.ctrlKey || e.metaKey)')
    })
  })

  describe('4. Thinking Orbs stay rendered when OS window loses focus while still visible', () => {
    it('keeps live orb canvas when unfocused (document.hidden=false), and rests as .orb-still only when document.hidden=true', () => {
      const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
        fillStyle: '',
        fillRect: () => {},
        clearRect: () => {},
        getImageData: () => ({ data: new Uint8ClampedArray([200, 195, 184, 255]) }),
        beginPath: () => {},
        arc: () => {},
        fill: () => {},
        save: () => {},
        restore: () => {},
        scale: () => {},
        setTransform: () => {}
      } as any)
      document.documentElement.style.setProperty('--tx2', '#c8c3b8')
      document.documentElement.style.setProperty('--ac', '#e8853c')
      let hidden = false
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
      vi.spyOn(document, 'hasFocus').mockReturnValue(false)

      const { container } = render(<Orb loop="vortex" size={64} speed={0.28} />)
      // Unfocused OS window, still visible on screen -> NOT .orb-still!
      expect(container.querySelector('.orb-still')).toBeNull()
      expect(container.querySelector('.orb')).not.toBeNull()

      // Positive control: actually minimized/hidden -> pauses into .orb-still!
      act(() => {
        hidden = true
        document.dispatchEvent(new Event('visibilitychange'))
      })
      expect(container.querySelector('.orb-still')).not.toBeNull()
      ctxSpy.mockRestore()
    })
  })

  describe('5. Edge-class browser permissions, WebHID/USB/Serial device pickers, blob: popups & external schemes', () => {
    function makeFakeSession() {
      const ee = new EventEmitter() as any
      ee.requestHandler = null
      ee.checkHandler = null
      ee.deviceHandler = null
      ee.displayHandler = null
      ee.setPermissionRequestHandler = (fn: any) => { ee.requestHandler = fn }
      ee.setPermissionCheckHandler = (fn: any) => { ee.checkHandler = fn }
      ee.setDevicePermissionHandler = (fn: any) => { ee.deviceHandler = fn }
      ee.setDisplayMediaRequestHandler = (fn: any) => { ee.displayHandler = fn }
      return ee
    }

    it('handles Hardware WebHID select-hid-device, persists per-origin device grant, gates sensitive permissions behind prompt, and locks down hw-file-pages', async () => {
      const host = new EventEmitter() as any
      const sent: Array<{ channel: string; payload: any }> = []
      host.isDestroyed = () => false
      host.send = (channel: string, payload: any) => sent.push({ channel, payload })
      const ipcHandlers = new Map<string, any>()
      const ipcMain = { handle: (ch: string, fn: any) => ipcHandlers.set(ch, fn) } as any

      const perms = createBrowserPermissions({ resolveHost: () => host })
      perms.registerIpc(ipcMain)

      const browserSes = makeFakeSession()
      const fileSes = makeFakeSession()
      perms.attachSession(browserSes, false)
      perms.attachSession(fileSes, true)

      // Default checks: hid/usb/serial check allowed (picker-gated); sensitive perms denied by default; file partition denies all except clipboard-sanitized-write.
      expect(browserSes.checkHandler(null, 'hid', 'https://config.hardware.example')).toBe(true)
      expect(browserSes.checkHandler(null, 'usb', 'https://config.hardware.example')).toBe(true)
      expect(browserSes.checkHandler(null, 'serial', 'https://config.hardware.example')).toBe(true)
      expect(browserSes.checkHandler(null, 'media', 'https://meet.google.com')).toBe(false)
      expect(browserSes.checkHandler(null, 'clipboard-read', 'https://figma.com')).toBe(false)
      expect(fileSes.checkHandler(null, 'hid', 'file:///test.html')).toBe(false)
      expect(fileSes.checkHandler(null, 'fullscreen', 'file:///test.html')).toBe(false)
      expect(fileSes.checkHandler(null, 'clipboard-sanitized-write', 'file:///test.html')).toBe(true)

      // Hardware clicks "Connect" -> select-hid-device fires -> prompt sent to host -> user picks Hardware Q1 HE.
      let prevented = false
      let chosenId: string | undefined
      const hardwareDevice = { deviceId: 'hid-1', name: 'Hardware Q1 HE', vendorId: 0x3434, productId: 0x0b10, serialNumber: 'KC01' }
      browserSes.emit(
        'select-hid-device',
        { preventDefault: () => { prevented = true } },
        { deviceList: [hardwareDevice], frame: { origin: 'https://config.hardware.example', url: 'https://config.hardware.example/#/not-connect' } },
        (id?: string) => { chosenId = id }
      )
      expect(prevented).toBe(true)
      const promptMsg = sent.find(m => m.channel === 'browser:device-prompt')
      expect(promptMsg?.payload.kind).toBe('hid')
      expect(promptMsg?.payload.devices[0].name).toBe('Hardware Q1 HE')

      // Positive control: wrong sender cannot answer the picker.
      expect(await ipcHandlers.get('browser:device-respond')({ sender: {} }, promptMsg!.payload.id, 'hid-1')).toBe(false)
      // Owning host approves hid-1.
      expect(await ipcHandlers.get('browser:device-respond')({ sender: host }, promptMsg!.payload.id, 'hid-1')).toBe(true)
      expect(chosenId).toBe('hid-1')

      // Device permission handler remembers grant for Hardware origin ONLY (positive control: another origin is denied).
      expect(browserSes.deviceHandler({ deviceType: 'hid', origin: 'https://config.hardware.example', device: hardwareDevice })).toBe(true)
      expect(browserSes.deviceHandler({ deviceType: 'hid', origin: 'https://evil.example', device: hardwareDevice })).toBe(false)
      expect(deviceGrantKey('hid', hardwareDevice)).toBe('hid:13364:2832:KC01')

      // Interactive site permission prompt (clipboard-read): denied until approved, remembered per-origin on Allow.
      let permGranted: boolean | null = null
      browserSes.requestHandler(null, 'clipboard-read', (ok: boolean) => { permGranted = ok }, { requestingUrl: 'https://app.example/editor' })
      const permMsg = sent.find(m => m.channel === 'browser:permission-prompt')
      expect(permMsg?.payload.permission).toBe('clipboard-read')
      await ipcHandlers.get('browser:permission-respond')({ sender: host }, permMsg!.payload.id, 'allow')
      await vi.waitFor(() => expect(permGranted).toBe(true))
      expect(browserSes.checkHandler(null, 'clipboard-read', 'https://app.example')).toBe(true)
      expect(browserSes.checkHandler(null, 'clipboard-read', 'https://other.example')).toBe(false)
    })

    it('allows blob:http(s) popups and safe external app schemes while blocking dangerous schemes and hw-file-pages', () => {
      expect(classifyWindowOpen({ url: 'blob:https://dashboard.stripe.com/abc-123' })).toBe('popup')
      expect(classifyWindowOpen({ url: 'blob:https://dashboard.stripe.com/abc-123', isFilePartition: true })).toBe('deny')
      expect(classifyWindowOpen({ url: 'mailto:support@example.com' })).toBe('external')
      expect(classifyWindowOpen({ url: 'zoommtg://zoom.us/join?confno=123' })).toBe('external')
      expect(classifyWindowOpen({ url: 'javascript:alert(1)' })).toBe('deny')
      expect(classifyWindowOpen({ url: 'file:///C:/Windows/win.ini' })).toBe('deny')
      expect(isSafeExternalUrl('ms-msdt:/id')).toBe(false)
      expect(isSafeExternalUrl('search-ms:query=test')).toBe(false)
      expect(isSafeExternalUrl('obsidian://open?vault=Hermes')).toBe(true)
    })
  })

  describe('6. Canvas tab numbers reuse lowest free integer instead of climbing forever', () => {
    it('keeps open tabs stable, frees closed tab numbers, ignores settings tabs, and preserves numbers across popout moves', () => {
      useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph', dirty: {}, owner: {}, warm: {} })
      const a = useTabs.getState().openWeb('https://a.example', false, true)
      const b = useTabs.getState().openWeb('https://b.example', false, true)
      const c = useTabs.getState().openWeb('https://c.example', false, true)
      const nums = () => Object.fromEntries(pilotTabs().map(t => [t.id, t.n]))
      expect(nums()).toEqual({ graph: 1, [a]: 2, [b]: 3, [c]: 4 })

      // Opening hidden settings tab does not eat a number.
      useTabs.getState().openSettings()
      expect(nums()[c]).toBe(4)

      // Closing B frees 3 while A stays 2 and C stays 4; next tab D takes 3 (NOT 5!).
      useTabs.getState().close(b)
      expect(nums()[a]).toBe(2)
      expect(nums()[c]).toBe(4)
      const d = useTabs.getState().openWeb('https://d.example', false, true)
      expect(nums()[d]).toBe(3)

      // Moving C to a popout window holds its number 4 cleanly with no shift.
      holdMovedTab(c)
      useTabs.getState().close(c)
      setRemoteTabs({ '1': [{ id: c, kind: 'web', url: 'https://c.example', active: true }] })
      expect(nums()[c]).toBe(4)

      // Closing all non-graph tabs resets next tab back to 2.
      setRemoteTabs({})
      useTabs.getState().close(a)
      useTabs.getState().close(d)
      const e = useTabs.getState().openWeb('https://e.example', false, true)
      expect(nums()[e]).toBe(2)
    })
  })

  describe('7. Popout canvas tabs are fully operational, theme-synced & agent-drivable', () => {
    it('preserves session owner across popout/dock serialization and allows a background session to drive its own popped-out tab', async () => {
      const id = '11111111-2222-4333-8444-555555555555'
      const owned = cleanPopoutTab({ kind: 'web', url: 'https://example.com', id, owner: 'sess-bg-1' })
      expect(owned?.owner).toBe('sess-bg-1')
      // Invalid owner characters are stripped.
      expect(cleanPopoutTab({ kind: 'web', url: 'https://example.com', id, owner: 'bad owner/../../' })?.owner).toBeUndefined()

      const remote = cleanRemoteTabs([{ kind: 'web', url: 'https://example.com', id, active: true, owner: 'sess-bg-1' }])
      expect(remote[0]?.owner).toBe('sess-bg-1')

      // Background session sess-bg-1 can drive its own popped-out tab; a different background session is still refused.
      useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph', dirty: {}, owner: {}, warm: {} })
      useChat.setState({ sessionId: 'sess-fg' })
      setRemoteTabs({ '1': remote })
      const ask = vi.fn(async () => ({ ok: true, text: 'hello from popout' }))
      ;(window as any).shell = { ...(window as any).shell, popout: { ask } }

      const okRes = await handleBridgeRequest({ id: '1', action: 'act', args: { session: 'sess-bg-1', tab: id, action: 'click', target: 'Connect' } })
      expect(ask).toHaveBeenCalledTimes(1)
      expect(okRes).toMatchObject({ ok: true, window: '1' })

      // Different background session is refused (pilot lock / ownership).
      await expect(handleBridgeRequest({ id: '2', action: 'act', args: { session: 'sess-other', tab: id, action: 'click', target: 'Connect' } }))
        .rejects.toThrow(/another Hermes session|another conversation|only change a tab/i)
      // Unowned popped-out tab is still refused for background sessions.
      const unownedId = '22222222-3333-4444-8555-666666666666'
      setRemoteTabs({ '1': cleanRemoteTabs([{ kind: 'web', url: 'https://example.com', id: unownedId, active: true }]) })
      await expect(handleBridgeRequest({ id: '3', action: 'act', args: { session: 'sess-other', tab: unownedId, action: 'click', target: 'Connect' } }))
        .rejects.toThrow(/opened|conversation/i)
    })

    it('seeds popout tabs immediately via opened() callback and wires appearance sync, BrowserPrompts, and file:reveal for popouts', async () => {
      const seeded: Array<{ slot: string; tab: any }> = []
      const fakeWin = () => {
        const w = new EventEmitter() as any
        w.isDestroyed = () => false
        w.getNormalBounds = () => ({ x: 0, y: 0, width: 800, height: 600 })
        w.isMaximized = () => false
        w.webContents = {}
        return w
      }
      let store: Record<string, any> = {}
      const popouts = createPopouts({
        create: fakeWin,
        load: () => {},
        read: () => store,
        write: next => { store = next },
        opened: (slot, tab) => seeded.push({ slot, tab })
      })
      const id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
      expect(popouts.openTab({ kind: 'web', url: 'https://example.com', id })).toBe(true)
      expect(seeded).toEqual([{ slot: '1', tab: { kind: 'web', url: 'https://example.com', id } }])

      // PopoutApp syncs theme changes and renders BrowserPrompts.
      const popoutSrc = readSrc('src/renderer/PopoutApp.tsx')
      expect(popoutSrc).toContain("import './ui/appearance'")
      expect(popoutSrc).toContain('<BrowserPrompts />')

      // file:pick stays strictly main-window only while popped-out file tabs share guarded read/reveal channels (rejecting untrusted stranger senders).
      const mainWc = { id: 1 } as any
      const popoutWc = { id: 2 } as any
      const strangerWc = { id: 99 } as any
      const handlers = new Map<string, any>()
      registerFileIpc(
        { handle: (ch: string, fn: any) => handlers.set(ch, fn) } as any,
        () => ({ isDestroyed: () => false, webContents: mainWc }) as any,
        sender => sender === mainWc || sender === popoutWc
      )
      await expect(handlers.get('file:pick')({ sender: popoutWc })).rejects.toThrow(/workstation window only/i)
      expect(() => handlers.get('file:read')({ sender: strangerWc }, 'C:/test.txt')).toThrow(/workstation window only/i)
      // Positive control: file:reveal accepts popoutWc and reaches assertSafeLocalPath (throwing path error, NOT sender error).
      expect(() => handlers.get('file:reveal')({ sender: popoutWc }, '\\\\evil-smb\\share\\x.txt')).not.toThrow(/workstation window only/i)
    })
  })
})
