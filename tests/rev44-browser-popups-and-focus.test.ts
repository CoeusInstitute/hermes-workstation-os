// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { classifyWindowOpen } from '../src/main/browser'
import { subscribeWindowFocus } from '../src/renderer/ui/windowFocus'

const readSrc = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n')

describe('rev 44: canvas browser target=_blank / OAuth popups and OS-window focus', () => {
  it('routes normal target=_blank links to new Canvas tabs, allows hardened sized OAuth popups, and denies file-partition or non-http popups', () => {
    // Gmail's "Sign in" button (`target="_blank" rel="noopener noreferrer"` -> disposition foreground-tab).
    expect(classifyWindowOpen({
      url: 'https://accounts.google.com/AccountChooser/signinchooser?continue=https%3A%2F%2Fmail.google.com',
      disposition: 'foreground-tab',
      features: ''
    })).toBe('tab')

    // Explicit OAuth popup (`window.open(..., 'popup', 'width=500,height=600')`).
    expect(classifyWindowOpen({
      url: 'https://accounts.google.com/o/oauth2/v2/auth',
      disposition: 'new-window',
      features: 'width=500,height=650,menubar=no'
    })).toBe('popup')

    // Local `hw-file-pages` tabs must never open popups or tabs from untrusted delivered files.
    expect(classifyWindowOpen({
      url: 'https://example.com/',
      disposition: 'foreground-tab',
      features: '',
      isFilePartition: true
    })).toBe('deny')

    // Non-http schemes rejected.
    expect(classifyWindowOpen({ url: 'file:///C:/Windows/win.ini', disposition: 'foreground-tab', features: '' })).toBe('deny')
    expect(classifyWindowOpen({ url: 'javascript:alert(1)', disposition: 'new-window', features: 'width=400,height=400' })).toBe('deny')
  })

  it('keeps Thinking Orb / Globe / CSS animations alive while browsing inside a webview and pauses when OS window blurs', async () => {
    const emitFocus: { fn: ((focused: boolean) => void) | null } = { fn: null }
    const offFn = vi.fn()
    ;(window as any).shell = {
      isFocused: vi.fn().mockResolvedValue(true),
      onFocus: (cb: (focused: boolean) => void) => { emitFocus.fn = cb; return offFn }
    }

    const states: boolean[] = []
    const stop = subscribeWindowFocus(f => states.push(f))
    await Promise.resolve()
    expect(states[states.length - 1]).toBe(true)

    // Simulated DOM `window.blur` (what Electron fires when clicking inside a `<webview>`!) must NOT flip focus off while OS window is focused.
    window.dispatchEvent(new Event('blur'))
    expect(states[states.length - 1]).toBe(true)

    // Real OS window blur (Alt-Tab to another app) MUST pause immediately.
    emitFocus.fn?.(false)
    expect(states[states.length - 1]).toBe(false)

    // Returning OS focus resumes immediately.
    emitFocus.fn?.(true)
    expect(states[states.length - 1]).toBe(true)

    stop()
    expect(offFn).toHaveBeenCalled()
    delete (window as any).shell
  })

  it('wires allowpopups on BrowserTab webview only (never FileTab) and win:focus in main', () => {
    expect(readSrc('src/renderer/viewport/BrowserTab.tsx')).toContain('allowpopups=')
    expect(readSrc('src/renderer/viewport/FileTab.tsx')).not.toContain('allowpopups')
    expect(readSrc('src/main/index.ts')).toContain("win.on('focus', () => win?.webContents.send('win:focus', true))")
    expect(readSrc('src/main/index.ts')).toContain("win.on('blur', () => win?.webContents.send('win:focus', false))")
    // Rev 73: Thinking Orbs stay visible when unfocused on screen (pausing on document.hidden); Globe still pauses on OS blur.
    expect(readSrc('src/renderer/context/Orb.tsx')).toContain('visibilitychange')
    expect(readSrc('src/renderer/graph/Globe.tsx')).toContain('subscribeWindowFocus')
  })
})
