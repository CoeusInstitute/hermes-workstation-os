// @vitest-environment jsdom
import { EventEmitter } from 'node:events'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { composeInto } from '../src/renderer/palette/paletteLogic'
import { registerWorkflowRecordIpc, type RecordableGuest, type RecordDebugger } from '../src/main/workflowRecord'
import {
  BINDING_NAME,
  buildRecording,
  isIgnorableNavUrl,
  isSecretField,
  isSecretPlaceholder,
  learnPromptFor,
  maskValue,
  normalizeEvent,
  pickRecordableTab,
  recorderScript,
  RECORDING_VERSION,
  SKILL_REF,
  slugForUrl
} from '../src/shared/workflowRecord'

const readSrc = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n')

describe('rev 40: workflow-record shared model and secret masking', () => {
  it('masks password inputs and all secret autocomplete tokens, including space-separated lists', () => {
    expect(maskValue('hunter2', 'password', '', 'pw')).toBe('{SECRET:pw}')
    expect(maskValue('hunter2', 'password', '', '')).toBe('{SECRET:password}')
    for (const ac of ['current-password', 'new-password', 'one-time-code', 'cc-number', 'cc-csc']) {
      expect(maskValue('s3cr3t', 'text', ac, 'field')).toBe('{SECRET:field}')
    }
    for (const ac of ['username current-password', 'section-login new-password', '  One-Time-Code  ', 'cc-number cc-csc']) {
      expect(maskValue('999111', 'text', ac, 'otp')).toBe('{SECRET:otp}')
    }
    expect(maskValue('alice@example.com', 'email', 'username email', 'user')).toBe('alice@example.com')
    expect(maskValue('alice', 'text', 'current-password-extra', 'x')).toBe('alice')
    expect(maskValue('{SECRET:pw}', 'password', '', 'pw')).toBe('{SECRET:pw}')
    expect(isSecretPlaceholder('{SECRET:pw}')).toBe(true)
    expect(isSecretPlaceholder('hunter2')).toBe(false)
    expect(isSecretField('text', 'section-a one-time-code')).toBe(true)
  })

  it('normalizes events, strips form-field click text, and drops unknown or internal URLs', () => {
    expect(normalizeEvent({ t: 1000, type: 'click', selector: 'button', tag: 'button', text: 'Sign in' }))
      .toEqual({ t: 1000, type: 'click', selector: 'button', text: 'Sign in' })
    expect(normalizeEvent({ t: 1000, type: 'click', selector: 'input', tag: 'input', inputType: 'password', text: 'hunter2' }))
      .toEqual({ t: 1000, type: 'click', selector: 'input' })
    expect(normalizeEvent({ t: 1000, type: 'click', selector: 'textarea', tag: 'textarea', text: 'private note' }))
      .toEqual({ t: 1000, type: 'click', selector: 'textarea' })
    expect(normalizeEvent({ t: 1000, type: 'click', selector: 'input', tag: 'input', inputType: 'submit', text: 'Go' }))
      .toEqual({ t: 1000, type: 'click', selector: 'input', text: 'Go' })
    expect(normalizeEvent({ t: 2000, type: 'input', selector: 'input[name="pw"]', inputType: 'password', name: 'pw', value: 'hunter2' }))
      .toEqual({ t: 2000, type: 'input', selector: 'input[name="pw"]', value: '{SECRET:pw}' })
    expect(normalizeEvent({ t: 3000, type: 'enter', selector: 'input' })).toEqual({ t: 3000, type: 'enter', selector: 'input' })
    expect(normalizeEvent({ t: 4000, type: 'navigate', url: 'https://example.com/home' }))
      .toEqual({ t: 4000, type: 'navigate', url: 'https://example.com/home' })
    expect(normalizeEvent({ t: 4000, type: 'navigate', url: 'about:blank' })).toBeNull()
    expect(normalizeEvent({ t: 4000, type: 'navigate', url: 'chrome://settings' })).toBeNull()
    expect(normalizeEvent({ t: 4000, type: 'scroll' })).toBeNull()
    expect(isIgnorableNavUrl('devtools://devtools/bundled/inspector.html')).toBe(true)
  })

  it('sorts events, rebases epoch-ms timestamps to relative seconds, and upgrades about:blank start URL', () => {
    const rec = buildRecording('about:blank', '2026-11-28T12:00:00.000Z', [
      { t: 1_700_000_002_500, type: 'click', selector: 'button', tag: 'button', text: 'Go' },
      { t: 1_700_000_001_000, type: 'navigate', url: 'https://example.com/login' },
      { t: 1_700_000_001_750, type: 'input', selector: 'input[name="pw"]', inputType: 'password', name: 'pw', value: 'raw-secret' }
    ])
    expect(rec.version).toBe(RECORDING_VERSION)
    expect(rec.url).toBe('https://example.com/login')
    expect(rec.steps).toEqual([
      { t: 0, type: 'navigate', url: 'https://example.com/login' },
      { t: 0.75, type: 'input', selector: 'input[name="pw"]', value: '{SECRET:pw}' },
      { t: 1.5, type: 'click', selector: 'button', text: 'Go' }
    ])
    expect(JSON.stringify(rec)).not.toContain('raw-secret')
  })

  it('picks the active browser tab first, falls back to the last open browser tab, and returns null when none is open', () => {
    expect(pickRecordableTab([{ id: 'graph', kind: 'graph' }, { id: 't1', kind: 'terminal' }], 'graph')).toBeNull()
    const tabs = [
      { id: 'graph', kind: 'graph' },
      { id: 'w1', kind: 'web', url: 'https://a.test' },
      { id: 'm1', kind: 'mail', url: 'https://mail.google.com' }
    ]
    expect(pickRecordableTab(tabs, 'w1')?.id).toBe('w1')
    expect(pickRecordableTab(tabs, 'm1')?.id).toBe('m1')
    expect(pickRecordableTab(tabs, 'graph')?.id).toBe('m1')
  })

  it('formats slugs and /learn prompts cleanly with and without whitespace in paths', () => {
    expect(slugForUrl('https://www.GitHub.com/org/repo')).toBe('github-com')
    expect(slugForUrl('about:blank')).toBe('recording')
    expect(learnPromptFor('C:\\Users\\user\\recordings\\demo.json'))
      .toBe(`/learn the browser workflow recorded in C:\\Users\\user\\recordings\\demo.json (follow the ${SKILL_REF} skill; for Workstation use workstation-canvas references/recordings.md and canvas instead of browser tools)`)
    expect(learnPromptFor('C:\\Users\\user\\My Recordings\\demo.json'))
      .toBe(`/learn the browser workflow recorded in "C:\\Users\\user\\My Recordings\\demo.json" (follow the ${SKILL_REF} skill; for Workstation use workstation-canvas references/recordings.md and canvas instead of browser tools)`)
    const first = learnPromptFor('C:\\rec\\first.json')
    const second = learnPromptFor('C:\\rec\\second.json')
    expect(composeInto(first, second, false)).toBe(second)
    expect(composeInto(first.split('; for Workstation')[0] + ') keep this', second, false)).toBe(`${second} keep this`)
    expect(composeInto(`${first} save as billing-check`, second, false)).toBe(`${second} save as billing-check`)
  })

  it('executes recorderScript in a real DOM: masks passwords in-page, escapes quotes in selectors, flushes unblurred input, ignores annotate overlays, and tears down cleanly', () => {
    document.body.innerHTML = `
      <form>
        <input name='user"quoted' type="text" />
        <input name="pw" type="password" />
        <input name="otp" type="text" autocomplete="section-a one-time-code" />
        <button id="go" type="submit">Sign in</button>
      </form>
      <hermes-annotate><button id="overlay-btn">Pin</button></hermes-annotate>
    `
    // jsdom lacks CSS.escape and innerText; provide minimal stand-ins matching Chromium.
    ;(window as any).CSS = { escape: (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '\\$&') }
    const sent: string[] = []
    ;(window as any)[BINDING_NAME] = (payload: string) => sent.push(payload)

    try {
      // jsdom marks every dispatched event untrusted (the script now records trusted events only, audit48 A6): lift that one check here.
      window.eval(recorderScript().replace('const trusted = (e) => e.isTrusted', 'const trusted = () => true'))

      const user = document.querySelector('input[type="text"]') as HTMLInputElement
      const pw = document.querySelector('input[type="password"]') as HTMLInputElement
      const otp = document.querySelector('input[name="otp"]') as HTMLInputElement
      const btn = document.querySelector('#go') as HTMLButtonElement
      ;(btn as any).innerText = 'Sign in'
      const overlayBtn = document.querySelector('#overlay-btn') as HTMLButtonElement

      // Click inside Annotate overlay is ignored.
      overlayBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      expect(sent).toHaveLength(0)

      // Plain input via change + escaped quote in selector.
      user.value = 'alice'
      user.dispatchEvent(new Event('change', { bubbles: true }))

      // Password input via change: plaintext MUST NEVER appear in sent payload!
      pw.value = 'super-secret-password-99'
      pw.dispatchEvent(new Event('change', { bubbles: true }))

      // Unblurred OTP input typed without firing change -> captured via __hermesRecorderFlush()!
      otp.focus()
      otp.value = '847291'
      otp.dispatchEvent(new Event('input', { bubbles: true }))
      ;(window as any).__hermesRecorderFlush()

      // Click submit + Enter key.
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

      const joined = sent.join('\n')
      expect(joined).not.toContain('super-secret-password-99')
      expect(joined).not.toContain('847291')

      const parsed = sent.map(s => JSON.parse(s))
      expect(parsed.find(e => e.type === 'input' && e.value === 'alice')?.selector).toContain('user\\"quoted')
      expect(parsed.find(e => e.type === 'input' && e.name === 'pw')?.value).toBe('{SECRET:pw}')
      expect(parsed.find(e => e.type === 'input' && e.name === 'otp')?.value).toBe('{SECRET:otp}')
      expect(parsed.find(e => e.type === 'click')?.text).toBe('Sign in')
      expect(parsed.some(e => e.type === 'enter')).toBe(true)

      // Teardown removes listeners and resets installed flag so a second recording can start on the same page.
      ;(window as any).__hermesRecorderStop()
      expect((window as any).__hermesRecorderInstalled).toBeUndefined()
      const before = sent.length
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      expect(sent.length).toBe(before)
    } finally {
      ;(window as any).__hermesRecorderStop?.()
      delete (window as any)[BINDING_NAME]
      document.body.innerHTML = ''
    }
  })
})

describe('rev 40: main-process workflow recorder IPC and CDP lifecycle', () => {
  const dirs: string[] = []
  const makeDir = () => {
    const d = mkdtempSync(join(tmpdir(), 'hw-rec-'))
    dirs.push(d)
    return d
  }
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  function harness(opts?: { alreadyAttached?: boolean; failCommand?: string; flushPayload?: Record<string, unknown> }) {
    const handlers = new Map<string, (ev: any, ...args: any[]) => any>()
    const ipcMain = { handle: (ch: string, fn: any) => { handlers.set(ch, fn) } } as any
    const sentToWindow: Array<{ channel: string; payload: unknown }> = []
    const mainWebContents = { send: (channel: string, payload: unknown) => sentToWindow.push({ channel, payload }) }
    const win = { isDestroyed: () => false, webContents: mainWebContents } as any

    const dbgEmitter = new EventEmitter()
    const guestEmitter = new EventEmitter()
    let attached = opts?.alreadyAttached ?? false
    let destroyed = false
    const commands: Array<{ method: string; params?: Record<string, unknown> }> = []

    const dbg: RecordDebugger = Object.assign(dbgEmitter, {
      attach: vi.fn(() => { attached = true }),
      detach: vi.fn(() => { attached = false }),
      isAttached: () => attached,
      sendCommand: vi.fn(async (method: string, params?: Record<string, unknown>) => {
        commands.push({ method, params })
        if (opts?.failCommand === method) throw new Error(`${method} boom`)
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'MAIN_FRAME' } } }
        if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: 'SCRIPT_1' }
        if (method === 'Runtime.evaluate' && params?.expression === 'window.__hermesRecorderFlush?.()' && opts?.flushPayload) {
          dbgEmitter.emit('message', {}, 'Runtime.bindingCalled', {
            name: BINDING_NAME,
            payload: JSON.stringify(opts.flushPayload)
          })
        }
        return {}
      })
    }) as unknown as RecordDebugger

    const guest: RecordableGuest = Object.assign(guestEmitter, {
      debugger: dbg,
      getURL: () => 'https://portal.example.com/start',
      isDestroyed: () => destroyed
    }) as unknown as RecordableGuest

    const dir = makeDir()
    const controller = registerWorkflowRecordIpc(
      ipcMain,
      () => win,
      (id: unknown) => {
        if (id !== 42) throw new Error('that page is not open')
        return guest
      },
      () => dir
    )
    const invoke = (ch: string, ...args: any[]) => handlers.get(ch)!({ sender: mainWebContents }, ...args)
    const invokeAlien = (ch: string, ...args: any[]) => handlers.get(ch)!({ sender: {} }, ...args)

    return {
      dir,
      dbg,
      dbgEmitter,
      guest,
      guestEmitter,
      commands,
      sentToWindow,
      controller,
      invoke,
      invokeAlien,
      markDestroyed: () => { destroyed = true; guestEmitter.emit('destroyed') }
    }
  }

  it('rejects callers that are not the workstation main window', async () => {
    const h = harness()
    await expect(h.invokeAlien('record:start', 42)).rejects.toThrow(/workstation window only/)
    await expect(h.invokeAlien('record:stop')).rejects.toThrow(/workstation window only/)
    expect(() => h.invokeAlien('record:status')).toThrow(/workstation window only/)
  })

  it('records clicks, masked inputs, flushed final input, top-frame & SPA navigations, ignores iframes, and saves v1 JSON atomically', async () => {
    const h = harness({
      flushPayload: { t: 1_700_000_003_000, type: 'input', selector: 'input[name="note"]', tag: 'input', inputType: 'text', name: 'note', value: 'flushed before blur' }
    })

    const started = await h.invoke('record:start', 42)
    expect(started.ok).toBe(true)
    expect(h.dbg.attach).toHaveBeenCalledWith('1.3')

    // Emit click + unmasked password attempt (Layer 2 must mask!) + iframe nav (ignored) + top nav + SPA nav.
    h.dbgEmitter.emit('message', {}, 'Runtime.bindingCalled', {
      name: BINDING_NAME,
      payload: JSON.stringify({ t: 1_700_000_000_000, type: 'click', selector: 'button#login', tag: 'button', text: 'Sign in' })
    })
    h.dbgEmitter.emit('message', {}, 'Runtime.bindingCalled', {
      name: BINDING_NAME,
      payload: JSON.stringify({ t: 1_700_000_001_000, type: 'input', selector: 'input[name="pw"]', tag: 'input', inputType: 'password', name: 'pw', value: 'LEAK_CHECK_SECRET' })
    })
    h.dbgEmitter.emit('message', {}, 'Page.frameNavigated', { frame: { id: 'SUB', parentId: 'MAIN_FRAME', url: 'https://ads.example.com/frame' } })
    h.dbgEmitter.emit('message', {}, 'Page.frameNavigated', { frame: { id: 'MAIN_FRAME', url: 'https://portal.example.com/dashboard' } })
    h.dbgEmitter.emit('message', {}, 'Page.navigatedWithinDocument', { frameId: 'SUB', url: 'https://ads.example.com/sub-spa' })
    h.dbgEmitter.emit('message', {}, 'Page.navigatedWithinDocument', { frameId: 'MAIN_FRAME', url: 'https://portal.example.com/dashboard/reports' })

    expect(h.invoke('record:status')).toMatchObject({ recording: true, steps: 4 })
    expect(h.sentToWindow.filter(m => m.channel === 'record:step').map(m => (m.payload as any).steps)).toEqual([1, 2, 3, 4])

    const stopped = await h.invoke('record:stop')
    expect(stopped.saved).toBe(true)
    expect(stopped.steps).toBe(5) // 4 live + 1 flushed input!
    expect(stopped.prompt).toContain('/learn the browser workflow recorded in ')
    expect(stopped.prompt).toContain(SKILL_REF)

    // Verify cleanup commands and debugger detach ran.
    expect(h.commands.some(c => c.method === 'Page.removeScriptToEvaluateOnNewDocument' && c.params?.identifier === 'SCRIPT_1')).toBe(true)
    expect(h.commands.some(c => c.method === 'Runtime.removeBinding' && c.params?.name === BINDING_NAME)).toBe(true)
    expect(h.dbg.detach).toHaveBeenCalled()

    // Verify saved file contents on disk: valid v1 JSON and ZERO plaintext secret.
    const raw = readFileSync(stopped.path, 'utf8')
    expect(raw).not.toContain('LEAK_CHECK_SECRET')
    const doc = JSON.parse(raw)
    expect(doc.version).toBe(1)
    expect(doc.url).toBe('https://portal.example.com/start')
    expect(doc.steps.some((s: any) => s.type === 'input' && s.value === '{SECRET:pw}')).toBe(true)
    expect(doc.steps.some((s: any) => s.type === 'input' && s.value === 'flushed before blur')).toBe(true)
    expect(doc.steps.filter((s: any) => s.type === 'navigate').map((s: any) => s.url)).toEqual([
      'https://portal.example.com/dashboard',
      'https://portal.example.com/dashboard/reports'
    ])
  })

  it('does not write a file when zero actions were captured', async () => {
    const h = harness()
    await h.invoke('record:start', 42)
    const stopped = await h.invoke('record:stop')
    expect(stopped).toMatchObject({ saved: false, steps: 0 })
    expect(readdirSync(h.dir)).toEqual([])
  })

  it('saves captured steps and notifies the window if the tab closes mid-recording', async () => {
    const h = harness()
    await h.invoke('record:start', 42)
    h.dbgEmitter.emit('message', {}, 'Runtime.bindingCalled', {
      name: BINDING_NAME,
      payload: JSON.stringify({ t: 1_700_000_000_000, type: 'click', selector: 'a#next', tag: 'a', text: 'Next' })
    })
    h.markDestroyed()
    const ended = h.sentToWindow.find(m => m.channel === 'record:ended')?.payload as any
    expect(ended?.saved).toBe(true)
    expect(ended?.steps).toBe(1)
    expect(ended?.reason).toBe('tab_closed')
    expect(h.invoke('record:status').recording).toBe(false)
  })

  it('rolls back cleanly if startup CDP setup throws, and refuses if another debugger is attached', async () => {
    const failing = harness({ failCommand: 'Runtime.addBinding' })
    await expect(failing.invoke('record:start', 42)).rejects.toThrow(/Runtime\.addBinding boom/)
    expect(failing.dbg.detach).toHaveBeenCalled()
    expect(failing.invoke('record:status').recording).toBe(false)

    const busy = harness({ alreadyAttached: true })
    await expect(busy.invoke('record:start', 42)).rejects.toThrow(/another debugger is already attached/)
    expect(busy.dbg.attach).not.toHaveBeenCalled()
    expect(busy.dbg.detach).not.toHaveBeenCalled()
  })
})

describe('rev 40: workstation UI wiring pins', () => {
  it('places WorkflowRecordButton immediately left of ListeningMenu and respects split-pane and tooltip rules', () => {
    const composer = readSrc('src/renderer/chat/Composer.tsx')
    expect(composer).not.toMatch(/import \{[^}]*\buseChat\b[^}]*\} from '\.\/useChat'/)
    const recIdx = composer.indexOf('<WorkflowRecordButton')
    const voiceIdx = composer.indexOf('<ListeningMenu')
    expect(recIdx).toBeGreaterThan(0)
    expect(voiceIdx).toBeGreaterThan(recIdx)
    expect(composer).toContain('data-workflow-record={phase}')
    expect(composer).toContain('disabled={disabled}')
    expect(composer).toContain('Open a browser tab in the canvas first')
  })

  it('wires watcher in App.tsx, live tab indicator in Viewport.tsx, and responsive/disabled CSS in base.css', () => {
    expect(readSrc('src/renderer/App.tsx')).toContain('useEffect(() => watchWorkflowRecord(), [])')
    expect(readSrc('src/renderer/viewport/Viewport.tsx')).toContain('data-recording')
    const css = readSrc('src/renderer/styles/base.css')
    expect(css).toContain('.menu-btn:disabled')
    expect(css).toContain('.voice-label, .record-label { display: none; }')
  })
})
