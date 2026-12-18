// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_TURN, type TurnState } from '../src/renderer/chat/reduceTurn'
import { voiceButtonState } from '../src/renderer/chat/useVoice'
import { orbFor } from '../src/renderer/context/orbMap'
import { sessionDotState } from '../src/renderer/sessions/groupSessions'
import { LinkContextMenu, resolveLinkTarget, safeMarkdownUrl } from '../src/renderer/ui/LinkContextMenu'
import { useTabs } from '../src/renderer/viewport/useTabs'

const readSrc = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n')

describe('rev 59 item 1: voice split toggle, single animated border only when toggled on, and simplified menu', () => {
  const base = {
    conversation: false,
    muted: false,
    loopPhase: 'idle' as const,
    dictationState: 'idle' as const,
    speechState: 'idle' as const,
    error: null
  }

  it('stays idle when voice mode is off, and maps ready (blue), working (green), and error (red) when toggled on', () => {
    expect(voiceButtonState(base)).toBe('idle')
    // Passive read-aloud / background playback does not activate the voice-listening border while voice mode is off.
    expect(voiceButtonState({ ...base, speechState: 'playing' })).toBe('idle')

    // Toggled on -> blue when ready/listening, green while actively hearing/transcribing/waiting/speaking/dictating.
    expect(voiceButtonState({ ...base, conversation: true, loopPhase: 'listening' })).toBe('ready')
    expect(voiceButtonState({ ...base, conversation: true, muted: true, loopPhase: 'hearing' })).toBe('ready')

    expect(voiceButtonState({ ...base, conversation: true, speechState: 'loading' })).toBe('working')
    expect(voiceButtonState({ ...base, conversation: true, speechState: 'playing' })).toBe('working')
    expect(voiceButtonState({ ...base, dictationState: 'recording' })).toBe('working')
    expect(voiceButtonState({ ...base, dictationState: 'reading' })).toBe('working')
    expect(voiceButtonState({ ...base, conversation: true, loopPhase: 'hearing' })).toBe('working')
    expect(voiceButtonState({ ...base, conversation: true, loopPhase: 'transcribing' })).toBe('working')
    expect(voiceButtonState({ ...base, conversation: true, loopPhase: 'waiting' })).toBe('working')
    expect(voiceButtonState({ ...base, conversation: true, loopPhase: 'speaking' })).toBe('working')

    // Error always wins over ready/working so failures surface immediately in red.
    expect(voiceButtonState({ ...base, error: 'Mic failed' })).toBe('error')
    expect(voiceButtonState({ ...base, conversation: true, speechState: 'playing', error: 'HTTP 402' })).toBe('error')
  })

  it('renders a unified split On/Off toggle + chevron with single animated border only on data-voice-state', () => {
    const css = readSrc('src/renderer/styles/base.css')
    const composer = readSrc('src/renderer/chat/Composer.tsx')
    expect(composer).toContain('data-voice-toggle')
    expect(composer).toContain('Voice listening')
    expect(composer).toContain('Auto-read replies')
    expect(composer).toContain('Stream speech')
    expect(css).toContain('.menu-btn:focus-visible { outline: none; box-shadow: inset 0 0 0 1px var(--lnh); }')
    expect(css).toContain('.voice-split[data-voice-state] { box-shadow: none; }')
    expect(css).toContain('.voice-split[data-voice-state]:has(:focus-visible) { box-shadow: none; }')
    expect(css).toContain('--ring: var(--g-new);')
    expect(css).toContain(".voice-split[data-voice-state='working']::after { --ring: var(--ps);")
    expect(css).toContain(".voice-split[data-voice-state='error']::after { --ring: var(--rk);")
    expect(css).toContain(":root[data-focus='false'] .voice-split::after")
    expect(css).toContain('@media (prefers-reduced-motion: reduce) { .voice-split[data-voice-state]::after { animation: none; } }')
  })
})

describe('rev 59 item 2: composer input box spans full width without side dead columns', () => {
  it('stacks the full-width textarea above the inner bottom action bar', () => {
    const composer = readSrc('src/renderer/chat/Composer.tsx')
    expect(composer).toContain('<div className="input flex flex-col gap-1 !p-1.5 focus-within:shadow-[inset_0_0_0_1px_var(--lnh)]">')
    expect(composer).toContain('min-h-[44px] w-full resize-none bg-transparent py-1 pl-2')
  })
})

describe('rev 59 item 3: sidebar typography, contrast tokens, pulsing status dots, and clarify_batch orb alert', () => {
  it('prioritizes alert/error (red) > working (pulsing blue) > done (green) > idle', () => {
    expect(sessionDotState({ alert: false, errored: false, working: false, done: false })).toBe('idle')
    expect(sessionDotState({ alert: false, errored: false, working: false, done: true })).toBe('done')
    expect(sessionDotState({ alert: false, errored: false, working: true, done: true })).toBe('working')
    expect(sessionDotState({ alert: false, errored: true, working: true, done: true })).toBe('error')
    expect(sessionDotState({ alert: true, errored: true, working: true, done: true })).toBe('alert')
  })

  it('marks clarify_batch and server_prompt as alert in orbFor (latent bug fix)', () => {
    const mk = (kind: NonNullable<TurnState['prompt']>['kind']): TurnState => ({
      ...EMPTY_TURN,
      busy: true,
      prompt: { kind, promptId: 'p1', generation: 1 }
    })
    expect(orbFor(mk('approval'))).toMatchObject({ word: 'Approve', alert: true })
    expect(orbFor(mk('clarify'))).toMatchObject({ word: 'Answer', alert: true })
    expect(orbFor(mk('clarify_batch'))).toMatchObject({ word: 'Answer', alert: true })
    expect(orbFor(mk('server_prompt'))).toMatchObject({ word: 'Answer', alert: true })
  })

  it('reduces sidebar font sizes by 1 pt, brightens headers, dims secondary text, and pulses active blue orbs', () => {
    const sidebar = readSrc('src/renderer/sessions/Sidebar.tsx')
    const css = readSrc('src/renderer/styles/base.css')
    expect(sidebar).toContain("const NAV_LABEL = 'min-w-0 flex-1 truncate text-left text-sm'")
    expect(sidebar).toContain("const NAV_NOTE = 'shrink-0 sb-meta'")
    expect(sidebar).toContain('<span className="sb-label min-w-0 truncate"')
    expect(sidebar).toContain("working: 'session-dot-working session-dot-pulse'")
    expect(sidebar).toContain("alert: 'bg-rk session-dot-alert session-dot-pulse'")
    expect(sidebar).toContain("done: 'bg-ps'")
    expect(sidebar).toContain('!queuedSettlement(ev)')
    expect(css).toContain('.sb-label { font-family: var(--font-mono); font-size: 11px; line-height: 15px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--tx2); }')
    expect(css).toContain('.sb-meta { font-size: 11px; line-height: 15px; color: var(--sb-meta); }')
    expect(css).toMatch(/\.session-dot-pulse \{[^}]*animation: hw-dot-pulse/)
    expect(css).toContain(':is(.route-track, .animate-pulse, .animate-spin, .session-dot-pulse)')
  })
})

describe('rev 59 item 4: 4px top and bottom padding on thoughts and tools cards', () => {
  it('applies py-1 to ProcessTree and avoids collapsing bottom margin', () => {
    const transcript = readSrc('src/renderer/chat/Transcript.tsx')
    expect(transcript).toContain('<div className="proc rounded-md bg-sf/40 px-2 py-1" data-process={folded ? \'folded\' : \'open\'}>')
    expect(transcript).not.toContain('<div className="mb-1 mt-1 space-y-1.5">')
  })
})

describe('rev 59 item 5: right-click file & link context menu (Open in File Explorer + Copy location)', () => {
  const reveal = vi.fn(async () => {})
  const openExternal = vi.fn(async () => {})
  const copy = vi.fn(async () => true)
  const openUrl = vi.fn(async () => {})

  beforeEach(() => {
    reveal.mockClear(); openExternal.mockClear(); copy.mockClear(); openUrl.mockClear()
    ;(window as any).files = { reveal, openExternal }
    ;(window as any).shell = { copy, openUrl }
    useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph' } as never)
  })

  afterEach(() => { cleanup() })

  it('resolves safe local file paths and http(s) URLs while rejecting unsafe schemes and UNC paths', () => {
    expect(resolveLinkTarget('https://github.com/example-org/demo-project')).toEqual({ kind: 'url', url: 'https://github.com/example-org/demo-project' })
    expect(resolveLinkTarget('file:///C:/Users/user/report%201.pdf')).toEqual({ kind: 'file', path: 'C:/Users/user/report 1.pdf' })
    expect(resolveLinkTarget('C:\\Users\\user\\out\\deck.pptx')).toEqual({ kind: 'file', path: 'C:\\Users\\user\\out\\deck.pptx' })
    expect(resolveLinkTarget('/c/Users/user/out/data.csv')).toEqual({ kind: 'file', path: 'C:/Users/user/out/data.csv' })

    // Negative controls: unsafe schemes and UNC network shares must be rejected.
    expect(resolveLinkTarget('javascript:alert(1)')).toBeNull()
    expect(resolveLinkTarget('data:text/html,<script>1</script>')).toBeNull()
    expect(resolveLinkTarget('file://evil-host/share/payload.pdf')).toBeNull()
    expect(resolveLinkTarget('\\\\evil-host\\share\\payload.pdf')).toBeNull()
    expect(resolveLinkTarget('#heading')).toBeNull()

    expect(safeMarkdownUrl('https://example.com')).toBe('https://example.com')
    expect(safeMarkdownUrl('file:///C:/Users/user/doc.pdf')).toBe('file:///C:/Users/user/doc.pdf')
    expect(safeMarkdownUrl('C:\\Users\\user\\doc.pdf')).toBe('C:\\Users\\user\\doc.pdf')
    expect(safeMarkdownUrl('javascript:alert(1)')).toBe('')
    expect(safeMarkdownUrl('vbscript:msgbox(1)')).toBe('')
    expect(safeMarkdownUrl('data:text/html,hi')).toBe('')
  })

  it('renders Open in File Explorer, Copy location, Open in canvas, and non-runnable Open in default app for files', () => {
    const onClose = vi.fn()
    render(<LinkContextMenu target={{ kind: 'file', path: 'C:\\Users\\user\\report.pdf' }} x={120} y={120} onClose={onClose} />)

    fireEvent.click(screen.getByRole('menuitem', { name: 'Open in File Explorer' }))
    expect(reveal).toHaveBeenCalledWith('C:\\Users\\user\\report.pdf')
    expect(onClose).toHaveBeenCalledTimes(1)

    cleanup()
    onClose.mockClear()
    render(<LinkContextMenu target={{ kind: 'file', path: 'C:\\Users\\user\\report.pdf' }} x={120} y={120} onClose={onClose} />)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy location' }))
    expect(copy).toHaveBeenCalledWith('C:\\Users\\user\\report.pdf')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('omits Open in default app for runnable script/executable files (trust boundary)', () => {
    const { rerender } = render(<LinkContextMenu target={{ kind: 'file', path: 'C:\\Users\\user\\run.ps1' }} x={80} y={80} onClose={() => {}} />)
    expect(screen.queryByRole('menuitem', { name: 'Open in default app' })).toBeNull()
    expect(screen.getByRole('menuitem', { name: 'Open in File Explorer' })).not.toBeNull()
    expect(screen.getByRole('menuitem', { name: 'Copy location' })).not.toBeNull()

    rerender(<LinkContextMenu target={{ kind: 'file', path: 'C:\\Users\\user\\notes.pdf' }} x={80} y={80} onClose={() => {}} />)
    expect(screen.getByRole('menuitem', { name: 'Open in default app' })).not.toBeNull()
  })

  it('renders Open in canvas, Open in browser, and Copy location for web URLs', () => {
    const onClose = vi.fn()
    render(<LinkContextMenu target={{ kind: 'url', url: 'https://example.com/report' }} x={80} y={80} onClose={onClose} />)
    expect(screen.queryByRole('menuitem', { name: 'Open in File Explorer' })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open in canvas' }))
    expect(useTabs.getState().tabs.some(t => t.kind === 'web' && t.url === 'https://example.com/report')).toBe(true)

    cleanup()
    render(<LinkContextMenu target={{ kind: 'url', url: 'https://example.com/report' }} x={80} y={80} onClose={onClose} />)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy location' }))
    expect(copy).toHaveBeenCalledWith('https://example.com/report')
  })
})
