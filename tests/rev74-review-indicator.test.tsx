// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_TURN, reduceTurn } from '../src/renderer/chat/reduceTurn'
import { Transcript } from '../src/renderer/chat/Transcript'
import { clearSessionTabCache, useChat } from '../src/renderer/chat/useChat'
import { orbFor } from '../src/renderer/context/orbMap'
import { StatusBlock } from '../src/renderer/context/StatusBlock'
import { useStatusPanel } from '../src/renderer/context/statusPanel'
import { useOpenTabs } from '../src/renderer/sessions/openTabs'

describe('Rev 74: Self-improvement review active indicator', () => {
  let ctxSpy: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    const fakeCtx = new Proxy(
      {
        getImageData: () => ({ data: new Uint8ClampedArray([200, 195, 184, 255]) }),
        createRadialGradient: () => ({ addColorStop: () => {} }),
        createLinearGradient: () => ({ addColorStop: () => {} })
      } as Record<string, any>,
      { get: (t, k: string) => (k in t ? t[k] : () => {}), set: (t, k: string, v) => { t[k] = v; return true } }
    )
    ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeCtx as any)
    clearSessionTabCache()
    useOpenTabs.getState().set([])
    useStatusPanel.setState({ collapsed: false })
    useChat.setState({ sessionId: 's1', rows: [], turn: EMPTY_TURN, cost: 0.1, loading: false, error: null })
  })

  afterEach(() => { cleanup(); ctxSpy.mockRestore() })

  it('tracks review_start / review_end across turn completion, new turn preemption, error, and review.summary', () => {
    let t = reduceTurn(EMPTY_TURN, { type: 'message.start' })
    expect(t.reviewing).toBe(false)

    // Review thread can emit review_start slightly before message.complete settles; message.complete must preserve it.
    t = reduceTurn(t, { type: 'status.update', payload: { kind: 'review_start', text: 'Self-improvement review' } })
    expect(t.reviewing).toBe(true)
    t = reduceTurn(t, { type: 'message.complete', payload: { status: 'complete' } })
    expect(t.busy).toBe(false)
    expect(t.reviewing).toBe(true)

    // While idle + reviewing, orb animates with ratchet while keeping Ready word so User knows the user can send anytime.
    expect(orbFor(t)).toMatchObject({ loop: 'ratchet', speed: 0.7, word: 'Ready', alert: false })

    // review_end clears reviewing cleanly back to resting noise drift.
    t = reduceTurn(t, { type: 'status.update', payload: { kind: 'review_end', text: '' } })
    expect(t.reviewing).toBe(false)
    expect(orbFor(t)).toMatchObject({ loop: 'noise', speed: 0.3, word: 'Ready', alert: false })

    // A new turn starting (message.start) preempts any active review indicator.
    t = reduceTurn(t, { type: 'status.update', payload: { kind: 'review_start', text: '' } })
    expect(t.reviewing).toBe(true)
    t = reduceTurn(t, { type: 'message.start' })
    expect(t.reviewing).toBe(false)

    // review.summary on useChat appends the review note and clears reviewing even if it arrives ahead of review_end.
    useChat.setState({ sessionId: 's1', rows: [], turn: { ...EMPTY_TURN, reviewing: true } })
    useChat.getState().onEvent({ type: 'review.summary', session_id: 's1', payload: { text: '💾 Self-improvement review: Memory updated' } })
    expect(useChat.getState().turn.reviewing).toBe(false)
    expect(useChat.getState().rows.some(r => r.role === 'review')).toBe(true)
  })

  it('renders animated self-improvement review cues in both open and collapsed StatusBlock, and hides them when idle', () => {
    // Positive control: idle without review renders no review indicator.
    const idle = render(<StatusBlock />)
    expect(idle.container.querySelector('[data-review-indicator]')).toBeNull()
    idle.unmount()

    // Active review in open StatusBlock shows route rail + detail line.
    useChat.setState({ sessionId: 's1', turn: { ...EMPTY_TURN, reviewing: true, model: 'google/gemini-4-neon' } })
    const open = render(<StatusBlock />)
    expect(open.container.querySelector('[data-review-indicator="open"]')).not.toBeNull()
    expect(open.container.querySelector('.route-flow-review')).not.toBeNull()
    expect(open.container.textContent).toContain('Self-improvement review active')
    open.unmount()

    // Active review in collapsed StatusBlock shows compact pill.
    useStatusPanel.setState({ collapsed: true })
    const collapsed = render(<StatusBlock />)
    expect(collapsed.container.querySelector('[data-review-indicator="collapsed"]')).not.toBeNull()
    expect(collapsed.container.textContent).toContain('Reviewing')
    collapsed.unmount()

    // Transcript renders the live ReviewActive banner at the bottom when reviewing && !busy, and hides it when idle.
    const trActive = render(<Transcript />)
    expect(trActive.container.querySelector('[data-review-active]')).not.toBeNull()
    expect(trActive.container.textContent).toContain('Self-improvement review')
    trActive.unmount()

    useChat.setState({ sessionId: 's1', turn: { ...EMPTY_TURN, reviewing: false } })
    const trIdle = render(<Transcript />)
    expect(trIdle.container.querySelector('[data-review-active]')).toBeNull()
  })
})
