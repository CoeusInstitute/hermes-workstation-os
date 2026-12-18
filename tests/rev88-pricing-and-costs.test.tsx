// @vitest-environment jsdom
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
vi.mock('../src/renderer/context/Orb', () => ({ Orb: () => null }))
import { applyPinnedEndpointPricing, shapeModel } from '../src/main/openrouter'
import { readSessionCost, readSessionCostBreakdown, readSessionCosts } from '../src/main/stats'
import { modelRows, priceLabel } from '../src/renderer/chat/models'
import { EMPTY_TURN, reduceTurn } from '../src/renderer/chat/reduceTurn'
import { clearSessionTabCache, createChat, useChat } from '../src/renderer/chat/useChat'
import { StatusBlock } from '../src/renderer/context/StatusBlock'
import { SubAgentWindow, useSubView } from '../src/renderer/context/SubAgentWindow'
import { useStatusPanel } from '../src/renderer/context/statusPanel'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  clearSessionTabCache()
})

describe('Rev 88: OpenRouter pricing accuracy & freshness', () => {
  it('shapeModel ignores negative sentinel prices (e.g. openrouter/auto "-1") and empty strings while keeping $0 free', () => {
    const auto = shapeModel({ id: 'openrouter/auto', pricing: { prompt: '-1', completion: '-1' } })
    expect(auto?.in).toBeUndefined()
    expect(auto?.out).toBeUndefined()
    expect(priceLabel(auto!)).toBe('')

    const empty = shapeModel({ id: 'vendor/blank', pricing: { prompt: '', completion: null } })
    expect(empty?.in).toBeUndefined()
    expect(empty?.out).toBeUndefined()

    const free = shapeModel({ id: 'vendor/free', pricing: { prompt: '0', completion: '0' } })
    expect(free?.in).toBe(0)
    expect(free?.out).toBe(0)
    expect(priceLabel(free!)).toBe('free')
  })

  it('applyPinnedEndpointPricing replaces reseller /models price with pinned native endpoint price and skips non-standard tiers', () => {
    const market = shapeModel({
      id: 'z-ai/glm-5.3-flash', name: 'Z.ai: GLM 5.3 Flash', context_length: 1_050_000,
      pricing: { prompt: '0.000000042', completion: '0.000000184' }
    })!
    const endpoints = [
      { tag: 'wafer/us', provider_name: 'Wafer', pricing: { prompt: '0.000000042', completion: '0.000000184' } },
      { tag: 'z-ai/fast', provider_name: 'Z.AI Fast', pricing: { prompt: '0.0000009', completion: '0.000003' } },
      { tag: 'z-ai/fp8', provider_name: 'Z.AI', pricing: { prompt: '0.00000015', completion: '0.0000005', input_cache_read: '0.00000003' } }
    ]
    const pinned = applyPinnedEndpointPricing(market, endpoints, ['z-ai'])
    expect(pinned.in).toBeCloseTo(0.15, 6)
    expect(pinned.out).toBeCloseTo(0.5, 6)
    expect(pinned.pinnedProvider).toBe('Z.AI')
    expect(pinned.marketIn).toBeCloseTo(0.042, 6)
    expect(pinned.marketOut).toBeCloseTo(0.184, 6)

    const rows = modelRows({ slug: 'openrouter', name: 'OpenRouter', models: [] }, { models: [pinned], policy: ['z-ai/glm-5.3-flash'] })
    expect(rows[0].price).toBe('$0.15 / $0.5')
    expect(rows[0].policy).toBe(true)
    expect(rows[0].hint).toContain('Cached input $0.03')
    expect(rows[0].hint).toContain('Pinned to Z.AI (OpenRouter catalog $0.042 / $0.184)')
  })

  it('applyPinnedEndpointPricing keeps timed peak overrides on pinned endpoint and falls back cleanly when no pin matches', () => {
    const ds = shapeModel({
      id: 'deepseek/deepseek-v4.1-flash-1214',
      pricing: { prompt: '0.000000036', completion: '0.00000038' }
    })!
    const pinned = applyPinnedEndpointPricing(ds, [
      {
        tag: 'deepseek', provider_name: 'DeepSeek',
        pricing: {
          prompt: '0.00000015', completion: '0.0000006', input_cache_read: '0.000000003',
          overrides: [{ utc_days: [1, 2, 3, 4, 5], prompt: '0.0000003', completion: '0.0000012', input_cache_read: '0.000000006' }]
        }
      }
    ], ['deepseek'])
    expect(priceLabel(pinned)).toBe('$0.15–$0.3 / $0.6–$1.2')
    expect(pinned.pinnedProvider).toBe('DeepSeek')
    const platform = { slug: 'openrouter', name: 'OpenRouter', models: [] }
    expect(modelRows(platform, { models: [pinned], policy: [ds.id] })[0].hint).toContain('Cached input $0.003–$0.006')
    expect(modelRows(platform, { models: [{ ...ds, pinUnavailable: true }], policy: [ds.id] })[0].price).toBe('n/a')
    const ranges = applyPinnedEndpointPricing(ds, [
      { tag: 'native/us', pricing: { prompt: '0.0000001', completion: '0.0000007' } },
      { tag: 'native/eu', pricing: { prompt: '0.0000002', completion: '0.0000008' } },
      { tag: 'native/fast', pricing: { prompt: '0.000001', completion: '0.000003' } },
      { tag: 'native', pricing: { prompt: false, completion: ' ' } }
    ], ['native'])
    expect(priceLabel(ranges)).toBe('$0.1–$0.2 / $0.7–$0.8')

    const unmatched = applyPinnedEndpointPricing(ds, [{ tag: 'other/fp8', pricing: { prompt: '0.000001', completion: '0.000002' } }], ['deepseek'])
    expect(unmatched).toBe(ds)
  })

  it('useModelCatalog.ensurePrices refreshes stale OpenRouter catalog & options after 15 minutes instead of staying frozen', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-15T10:00:00Z'))
    vi.resetModules()
    const modelCatalog = vi.fn()
      .mockResolvedValueOnce({ models: [{ id: 'z-ai/glm-5.3-flash', in: 0.07, out: 0.24 }], policy: [] })
      .mockResolvedValueOnce({ models: [{ id: 'z-ai/glm-5.3-flash', in: 0.15, out: 0.5 }], policy: [] })
    const request = vi.fn().mockResolvedValue({ providers: [{ slug: 'openrouter', name: 'OpenRouter', models: [] }], model: 'z-ai/glm-5.3-flash', provider: 'openrouter' })
    ;(window as any).shell = { modelCatalog }
    ;(window as any).gw = { request }

    const { useModelCatalog } = await import('../src/renderer/chat/ModelMenus')
    useModelCatalog.getState().ensurePrices()
    await vi.waitFor(() => expect(useModelCatalog.getState().catalog?.models[0].in).toBe(0.07))
    expect(modelCatalog).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledTimes(1)

    // Still fresh at +5 minutes: no redundant fetches.
    vi.advanceTimersByTime(5 * 60_000)
    useModelCatalog.getState().ensurePrices()
    expect(modelCatalog).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledTimes(1)

    // Past the 15-minute TTL: opening the picker refreshes both catalog and gateway options.
    vi.advanceTimersByTime(11 * 60_000)
    useModelCatalog.getState().ensurePrices()
    await vi.waitFor(() => expect(useModelCatalog.getState().catalog?.models[0].in).toBe(0.15))
    expect(modelCatalog).toHaveBeenCalledTimes(2)
    expect(request).toHaveBeenCalledTimes(2)

    request.mockRejectedValueOnce(new Error('offline'))
    modelCatalog.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ models: [], policy: [] })
    useModelCatalog.getState().refresh()
    await vi.advanceTimersByTimeAsync(1)
    expect(useModelCatalog.getState().catalog?.error).toBeTruthy()
    useModelCatalog.getState().ensurePrices()
    await vi.advanceTimersByTimeAsync(1)
    expect(modelCatalog).toHaveBeenCalledTimes(4)
    expect(request).toHaveBeenCalledTimes(4)
  })
})

describe('Rev 88: Session metrics total cost (main + aux models + sub-agents + compression lineage)', () => {
  it('sums main, all aux models, and nested sub-agents without double-counting voice/cache_warm or absorbing /branch children', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hw-rev88-'))
    const path = join(dir, 'state.db')
    const db = new DatabaseSync(path)
    db.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, source TEXT, parent_session_id TEXT, end_reason TEXT,
        actual_cost_usd REAL, estimated_cost_usd REAL
      );
      CREATE TABLE session_model_usage (
        session_id TEXT NOT NULL, billing_provider TEXT NOT NULL DEFAULT '', model TEXT NOT NULL,
        task TEXT NOT NULL DEFAULT '', estimated_cost_usd REAL DEFAULT 0.0, actual_cost_usd REAL DEFAULT 0.0,
        PRIMARY KEY (session_id, billing_provider, model, task)
      );
      -- Compression chain: old -> live
      INSERT INTO sessions VALUES
        ('old', 'gui', NULL, 'compression', NULL, 2.50),
        ('live', 'gui', 'old', NULL, NULL, 10.00),
        -- User /branch from live: NOT a subagent, must NOT be rolled into live
        ('branch1', 'gui', 'live', NULL, NULL, 7.00),
        -- Direct subagents of live and old, plus a nested grandchild subagent
        ('sub1', 'subagent', 'live', NULL, NULL, 4.00),
        ('sub_old', 'subagent', 'old', NULL, NULL, 1.50),
        ('sub_grand', 'subagent', 'sub1', NULL, NULL, 0.75),
        -- Legacy session with pre-v20 cost in sessions + a later vision aux call
        ('legacy', 'gui', NULL, NULL, NULL, 5.00);

      -- Main + turn-included aux (already inside sessions.estimated_cost_usd = 10.00: 9.00 main + 0.60 cache_warm + 0.40 voice_chat)
      INSERT INTO session_model_usage VALUES
        ('live', 'openrouter', 'anthropic/claude-fable-5.2', '', 9.00, 0.0),
        ('live', 'openrouter', 'anthropic/claude-fable-5.2', 'cache_warm', 0.60, 0.0),
        ('live', 'openrouter', 'google/gemini-4-neon', 'voice_chat', 0.40, 0.0),
        -- Auxiliary-only tasks (NEVER written to sessions table)
        ('live', 'openrouter', 'google/gemini-4-neon', 'vision', 0.30, 0.0),
        ('live', 'openrouter', 'google/gemini-4-neon', 'background_review', 1.20, 0.0),
        ('live', 'openrouter', 'deepseek/deepseek-v4.1-flash-1214', 'title_generation', 0.01, 0.0),
        ('old', 'openrouter', 'anthropic/claude-fable-5.2', '', 2.50, 0.0),
        ('old', 'openrouter', 'google/gemini-4-neon', 'compression', 0.25, 0.0),
        -- Subagent main + subagent's own compression aux call
        ('sub1', 'openrouter', 'anthropic/claude-opus-5.5', '', 4.00, 0.0),
        ('sub1', 'openrouter', 'google/gemini-4-neon', 'compression', 0.20, 0.0),
        ('sub_old', 'openrouter', 'anthropic/claude-opus-5.5', '', 1.50, 0.0),
        ('sub_grand', 'openrouter', 'anthropic/claude-haiku-5.5', '', 0.75, 0.0),
        -- Legacy session got a new aux call after upgrade
        ('legacy', 'openrouter', 'google/gemini-4-neon', 'vision', 0.50, 0.0);
    `)
    db.close()

    try {
      const live = readSessionCostBreakdown('live', path)!
      // Main: old (2.50) + live main (9.00) = 11.50
      // Aux: live cache_warm (0.60) + voice_chat (0.40) + vision (0.30) + background_review (1.20) + title (0.01) + old compression (0.25) = 2.76
      // Sub-agents: sub1 (4.00 + 0.20 aux) + sub_old (1.50) + sub_grand (0.75) = 6.45
      // Total: 11.50 + 2.76 + 6.45 = 20.71 (branch1's 7.00 excluded; voice_chat/cache_warm NOT double-counted)
      expect(live.main).toBeCloseTo(11.5, 6)
      expect(live.aux).toBeCloseTo(2.76, 6)
      expect(live.subagents).toBeCloseTo(6.45, 6)
      expect(live.total).toBeCloseTo(20.71, 6)
      expect(live.main + live.aux + live.subagents).toBeCloseTo(live.total, 6)
      expect(readSessionCost('live', path)).toBeCloseTo(20.71, 6)

      // Branch session sees ONLY its own cost (not live's)
      expect(readSessionCost('branch1', path)).toBeCloseTo(7.0, 6)

      // Subagent session sees its own cost + own aux + grandchild subagent, never parent live
      const sub = readSessionCostBreakdown('sub1', path)!
      expect(sub.main).toBeCloseTo(4.0, 6)
      expect(sub.aux).toBeCloseTo(0.2, 6)
      expect(sub.subagents).toBeCloseTo(0.75, 6)
      expect(sub.total).toBeCloseTo(4.95, 6)

      // Legacy session keeps pre-v20 cost + new aux row
      const leg = readSessionCostBreakdown('legacy', path)!
      expect(leg.main).toBeCloseTo(5.0, 6)
      expect(leg.aux).toBeCloseTo(0.5, 6)
      expect(leg.total).toBeCloseTo(5.5, 6)

      // Bulk readSessionCosts agrees with readSessionCost for every session
      const all = readSessionCosts(path)
      for (const id of ['old', 'live', 'branch1', 'sub1', 'sub_old', 'sub_grand', 'legacy']) {
        expect(all[id]).toBeCloseTo(readSessionCost(id, path)!, 6)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('prefers per-call data to a rolled-up parent, respects actual zero and keeps compression forks separate', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hw-cost-tree-'))
    const path = join(dir, 'state.db')
    try {
      const db = new DatabaseSync(path)
      db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, created_source TEXT, parent_session_id TEXT, end_reason TEXT,
         model_config TEXT, actual_cost_usd REAL, estimated_cost_usd REAL, api_call_count INTEGER);
        CREATE TABLE session_model_usage(session_id TEXT, task TEXT, estimated_cost_usd REAL, actual_cost_usd REAL, api_call_count INTEGER);
        INSERT INTO sessions VALUES
          ('p','local',NULL,NULL,'compression','bad json',NULL,12,2),
          ('worker','peer','subagent','p',NULL,'{"_delegate_from":"p"}',NULL,7,1),
          ('b','local',NULL,'p','compression','{"_branched_from":"p"}',NULL,3,1),
          ('b2','local',NULL,'b',NULL,'{"_branched_from":"p"}',NULL,1,1),
          ('r','local',NULL,'p',NULL,'{"_reset_from":"p"}',NULL,2,1),
          ('zero','local',NULL,NULL,NULL,NULL,0,1,1);
        INSERT INTO session_model_usage VALUES
          ('p','',5,0,2),('p','tts_audio_tags',0.000003,0,1),('worker','',8,7,1),('zero','',1,0,1)`)
      db.close()
      const all = readSessionCosts(path)
      expect(all.p).toBeCloseTo(12.000003, 7)
      expect(all.worker).toBe(7)
      expect(all.b2).toBe(4)
      expect(all.r).toBe(2)
      expect(all.zero).toBe(0)
      expect(readSessionCost('p', path)).toBe(all.p)
      expect(readSessionCost('gone', path)).toBeNull()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('narrates against the initiating session and refreshes only that session', async () => {
    const { narrateForSession } = await import('../src/renderer/chat/narrator')
    const narrate = vi.fn().mockResolvedValue({ text: 'ready' })
    ;(window as any).voice = { narrate }
    const refreshCost = vi.fn()
    const snapshot = { sessionId: 'owner', rows: [], turn: EMPTY_TURN, refreshCost }
    const result = narrateForSession(snapshot, { kind: 'prompt' })
    snapshot.sessionId = 'other'
    await result
    expect(narrate).toHaveBeenCalledWith({ kind: 'prompt', sessionId: 'owner' })
    expect(refreshCost).toHaveBeenCalledWith('owner')
  })

  it('useChat refreshes cost on session.usage, subagent.complete, review.summary, and review_end, and StatusBlock shows breakdown tooltip', async () => {
    vi.useFakeTimers()
    const breakdown = { total: 56.78, main: 13.12, aux: 0.04, subagents: 43.62 }
    const sessionCostBreakdown = vi.fn().mockResolvedValue(breakdown)
    ;(window as any).shell = { sessionCost: vi.fn().mockResolvedValue(56.78), sessionCostBreakdown, sessionFigures: vi.fn().mockResolvedValue({}) }
    ;(window as any).gw = { request: vi.fn().mockResolvedValue({ rows: [] }) }

    const store = createChat('main')
    store.setState({ sessionId: 's1', subscriptionId: 'sub1', turn: { ...EMPTY_TURN, busy: true } })

    store.getState().onEvent({ type: 'session.usage', session_id: 's1', payload: { api_calls: 2, input_tokens: 100 } })
    vi.advanceTimersByTime(500)
    await vi.waitFor(() => expect(sessionCostBreakdown).toHaveBeenCalledTimes(1))
    expect(store.getState().cost).toBe(56.78)
    expect(store.getState().costBreakdown).toEqual(breakdown)

    store.getState().onEvent({ type: 'subagent.complete', session_id: 's1', payload: { subagent_id: 'c1', status: 'completed', cost_usd: 1.93 } })
    vi.advanceTimersByTime(500)
    await vi.waitFor(() => expect(sessionCostBreakdown).toHaveBeenCalledTimes(2))

    store.getState().onEvent({ type: 'review.summary', session_id: 's1', payload: { text: 'Saved memory' } })
    vi.advanceTimersByTime(350)
    await vi.waitFor(() => expect(sessionCostBreakdown).toHaveBeenCalledTimes(3))

    store.getState().onEvent({ type: 'status.update', session_id: 's1', payload: { kind: 'review_end' } })
    vi.advanceTimersByTime(500)
    await vi.waitFor(() => expect(sessionCostBreakdown).toHaveBeenCalledTimes(4))

    store.setState({ turn: EMPTY_TURN })
    store.getState().onEvent({ type: 'message.complete', session_id: 's1', payload: {} })
    expect(sessionCostBreakdown).toHaveBeenCalledTimes(5)
    await vi.advanceTimersByTimeAsync(1300)
    expect(sessionCostBreakdown).toHaveBeenCalledTimes(6)

    // Render StatusBlock open & collapsed to verify total + rich glass Cost hover popover
    const richBreakdown = {
      ...breakdown,
      models: [
        { model: 'anthropic/claude-opus-5.5', provider: 'openrouter', role: 'subagent' as const, cost: 43.62, calls: 42 },
        { model: 'google/gemini-4-neon', provider: 'openrouter', role: 'main' as const, cost: 13.12, calls: 15 },
        { model: 'deepseek/deepseek-v4.1-flash-1214', provider: 'openrouter', role: 'aux' as const, cost: 0.04, calls: 4, tasks: ['vision', 'title_generation'] }
      ]
    }
    useChat.setState({ sessionId: 's1', cost: 56.78, costBreakdown: richBreakdown, turn: EMPTY_TURN })
    useStatusPanel.setState({ collapsed: false })
    const openView = render(<StatusBlock />)
    expect(openView.getByText('$56.78')).toBeTruthy()
    const openAnchor = openView.container.querySelector('[data-cost-anchor]')!
    expect(openAnchor).toBeTruthy()
    act(() => { openAnchor.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    const openPop = document.querySelector('[data-cost-popover]')!
    expect(openPop).toBeTruthy()
    expect(openPop.textContent).toContain('$13.12')
    expect(openPop.textContent).toContain('$0.04')
    expect(openPop.textContent).toContain('$43.62')
    expect(openPop.textContent).toContain('claude-opus-5.5')
    expect(openPop.textContent).toContain('gemini-4-neon')
    expect(openPop.textContent).toContain('deepseek-v4.1-flash-1214')
    openView.unmount()

    useStatusPanel.setState({ collapsed: true })
    const collapsedView = render(<StatusBlock />)
    expect(collapsedView.getByText('$56.78')).toBeTruthy()
    const colAnchor = collapsedView.container.querySelector('[data-cost-anchor]')!
    act(() => { colAnchor.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    const colPop = document.querySelector('[data-cost-popover]')!
    expect(colPop).toBeTruthy()
    expect(colPop.textContent).toContain('$43.62')
    expect(colPop.textContent).toContain('claude-opus-5.5')
    collapsedView.unmount()
  })

  it('reduceTurn extracts subagent cost_usd and SubAgentWindow renders it', () => {
    const next = reduceTurn(EMPTY_TURN, {
      type: 'subagent.complete',
      payload: { subagent_id: 'child-1', status: 'completed', duration_seconds: 12, api_calls: 4, input_tokens: 5000, output_tokens: 1200, cost_usd: 1.93 }
    })
    expect(next.subs[0].costUsd).toBe(1.93)
    useChat.setState({ sessionId: 's1', turn: next })
    const view = render(<SubAgentWindow />)
    act(() => { useSubView.getState().open('child-1') })
    expect(document.body.textContent).toContain('$1.93')
    view.unmount()
    useSubView.setState({ id: null })
  })
})
