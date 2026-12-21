// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/renderer/context/Orb', () => ({ Orb: () => null }))

import { createClipboardHistory, MAX_CLIPBOARD_HISTORY, MAX_IMAGE_BYTES, registerClipboardHistoryIpc, WINDOWS_CAN_CLOUD_MIME, WINDOWS_CAN_HISTORY_MIME, WINDOWS_EXCLUDE_MONITOR_MIME } from '../src/main/clipboardHistory'
import { readSessionCostBreakdown } from '../src/main/stats'
import { ChatProvider } from '../src/renderer/chat/ChatContext'
import { ModelControls, useModelCatalog } from '../src/renderer/chat/ModelMenus'
import { EMPTY_TURN, type SubRow } from '../src/renderer/chat/reduceTurn'
import { clearSessionTabCache, createChat, useChat } from '../src/renderer/chat/useChat'
import { StatusBlock } from '../src/renderer/context/StatusBlock'
import { useStatusPanel } from '../src/renderer/context/statusPanel'
import { SubAgentWindow, useSubView } from '../src/renderer/context/SubAgentWindow'
import { useSessions } from '../src/renderer/sessions/useSessions'
import { StatusBar } from '../src/renderer/shell/StatusBar'
import { STATUSBAR_DEFAULT_HIDDEN, useStatusBarPrefs } from '../src/renderer/shell/statusBarPrefs'
import { LinkContextMenu } from '../src/renderer/ui/LinkContextMenu'
import { pasteClipboardEntry, resetPasteTarget, watchPasteTarget } from '../src/renderer/ui/pasteTarget'
import { SpellMenu } from '../src/renderer/ui/SpellMenu'
import { registerTerminal } from '../src/renderer/viewport/terminalRegistry'
import { useTabs } from '../src/renderer/viewport/useTabs'
import type { ClipboardHistoryEntry, HostContextMenuPayload } from '../src/shared/types'

const flush = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve() }

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  clearSessionTabCache()
  resetPasteTarget()
  useSubView.setState({ id: null })
})

describe('Rev 89 Item 1: New-session model selection races & stale draft clearing', () => {
  function setupGateway(handlers: Record<string, (params: any) => any>) {
    const calls: Array<{ method: string; params: any }> = []
    ;(window as any).gw = {
      request: vi.fn(async (method: string, params: any) => {
        calls.push({ method, params })
        const h = handlers[method]
        if (!h) return {}
        return h(params)
      })
    }
    ;(window as any).shell = {
      sessionCost: vi.fn().mockResolvedValue(null),
      sessionCostBreakdown: vi.fn().mockResolvedValue(null),
      sessionFigures: vi.fn().mockResolvedValue({}),
      sessionFiles: vi.fn().mockResolvedValue({ uploaded: [], generated: [], maxRowId: 0, maxTimestamp: 0 })
    }
    return calls
  }

  it('clears stale draft model when opening a fresh new session so previous session pick never leaks', async () => {
    const calls = setupGateway({
      'session.create': params => ({
        session_id: `s-${calls.filter(c => c.method === 'session.create').length}`,
        subscription_id: 'sub1',
        revision: 1,
        execution_generation: 1,
        info: { model: params.model ?? 'google/gemini-4-neon', provider: params.provider ?? 'openrouter' }
      }),
      'prompt.submit': () => ({ status: 'started' })
    })
    const store = createChat('main')
    // New session 1: pick claude-opus-5.5 before typing, then send.
    await store.getState().setModel('anthropic/claude-opus-5.5', 'openrouter')
    await store.getState().send('first question')
    expect(calls.find(c => c.method === 'session.create')?.params).toMatchObject({ model: 'anthropic/claude-opus-5.5', provider: 'openrouter' })
    expect(store.getState().draft).toEqual({})

    // Open a brand new session 2 without picking a model: must NOT send opus-5.5 from session 1.
    await store.getState().open(null)
    expect(store.getState().draft).toEqual({})
    await store.getState().send('second question')
    const secondCreate = calls.filter(c => c.method === 'session.create')[1]
    expect(secondCreate.params.model).toBeUndefined()
    expect(secondCreate.params.provider).toBeUndefined()
    expect(store.getState().turn.model).toBe('google/gemini-4-neon')
  })

  it('preserves a model picked while prepare() session.create is in flight and mutates before prompt.submit', async () => {
    let finishCreate!: (v: any) => void
    let finishMutate!: (v: any) => void
    const order: string[] = []
    const calls = setupGateway({
      'session.create': () => new Promise(resolve => { finishCreate = resolve }),
      'session.mutate': params => {
        order.push(`mutate:${params.operation}:${params.payload.model}`)
        return new Promise(resolve => { finishMutate = resolve })
      },
      'prompt.submit': params => {
        order.push(`submit:${params.session_id}`)
        return { status: 'started' }
      }
    })
    const store = createChat('main')

    // User types first -> prepare() starts session.create with default model.
    store.getState().prepare()
    await flush()

    // While session.create is still in flight, user selects two models in succession -> only latest should mutate.
    const superseded = store.getState().setModel('openai/gpt-6.1-sol', 'openrouter')
    const chosen = store.getState().setModel('anthropic/claude-opus-5.5', 'openrouter')
    expect(store.getState().turn.model).toBe('anthropic/claude-opus-5.5')

    // User immediately submits before session.create resolves.
    const sending = store.getState().send('audit this code')
    await flush()

    // session.create resolves with the old default model.
    finishCreate({
      session_id: 'new-42',
      subscription_id: 'sub-42',
      revision: 1,
      execution_generation: 1,
      info: { model: 'google/gemini-4-neon', provider: 'openrouter' }
    })
    await flush()

    // Dropdown MUST NOT flash back to default model, and prompt.submit MUST wait for session.mutate.
    expect(store.getState().turn.model).toBe('anthropic/claude-opus-5.5')
    expect(order).toEqual(['mutate:model:anthropic/claude-opus-5.5'])

    finishMutate({ revision: 2, execution_generation: 1 })
    await Promise.all([superseded, chosen, sending])

    expect(order).toEqual(['mutate:model:anthropic/claude-opus-5.5', 'submit:new-42'])
    expect(calls.filter(c => c.method === 'session.mutate')).toHaveLength(1)
    expect(store.getState().turn.model).toBe('anthropic/claude-opus-5.5')
    expect(store.getState().revision).toBe(2)
  })

  it('reverts optimistic model and exposes confirmToken when a guarded model picked during creating needs confirmation', async () => {
    let finishCreate!: (v: any) => void
    setupGateway({
      'session.create': () => new Promise(resolve => { finishCreate = resolve }),
      'session.mutate': () => ({ status: 'confirmation_required', confirm: 'tok-77', confirm_message: 'Expensive model' })
    })
    const store = createChat('main')
    store.getState().prepare()
    await flush()

    const picking = store.getState().setModel('anthropic/claude-opus-5.5', 'openrouter')
    expect(store.getState().turn.model).toBe('anthropic/claude-opus-5.5')

    finishCreate({
      session_id: 'new-99',
      subscription_id: 'sub-99',
      revision: 1,
      execution_generation: 1,
      info: { model: 'google/gemini-4-neon', provider: 'openrouter' }
    })
    let err: any = null
    try { await picking } catch (e) { err = e }
    expect(err?.confirmToken).toBe('tok-77')
    expect(err?.sessionId).toBe('new-99')
    expect(store.getState().turn.model).toBe('google/gemini-4-neon')
  })

  it('does not leak a guarded-model confirmation prompt onto another loading session when switching mid-create', async () => {
    let finishCreate!: (v: any) => void
    setupGateway({
      'session.create': () => new Promise(resolve => { finishCreate = resolve }),
      'session.mutate': () => ({ status: 'confirmation_required', confirm: 'tok-wrong', confirm_message: 'Guarded switch' })
    })
    const store = createChat('main')
    useModelCatalog.setState({
      options: {
        model: 'google/gemini-4-neon',
        provider: 'openrouter',
        providers: [{ slug: 'openrouter', name: 'OpenRouter', models: ['google/gemini-4-neon', 'anthropic/claude-opus-5.5'], authenticated: true }]
      },
      catalog: { models: [{ id: 'google/gemini-4-neon', in: 1, out: 2 }, { id: 'anthropic/claude-opus-5.5', in: 5, out: 15 }], policy: [] },
      priced: true
    })
    const onError = vi.fn()
    const { getByTitle, getByText, queryByText } = render(
      <ChatProvider value={store}>
        <ModelControls onError={onError} />
      </ChatProvider>
    )
    store.getState().prepare()
    await flush()
    fireEvent.click(getByTitle('Change the model of this session'))
    fireEvent.click(getByText('claude-opus-5.5'))
    // Simulate user hitting send and immediately opening another still-loading session (rows: []).
    void store.getState().send('go')
    store.setState({ sessionId: 'other-session', rows: [], loading: true })

    finishCreate({
      session_id: 'new-77',
      subscription_id: 'sub-77',
      revision: 1,
      execution_generation: 1,
      info: { model: 'google/gemini-4-neon', provider: 'openrouter' }
    })
    await flush()
    expect(onError).not.toHaveBeenCalled()
    expect(queryByText('Confirm switch')).toBeNull()
  })

  it('ModelControls keeps an in-progress platform pick when a new session graduates to its warm id', async () => {
    const store = createChat('main')
    useModelCatalog.setState({
      options: {
        model: 'google/gemini-4-neon',
        provider: 'openrouter',
        providers: [
          { slug: 'openrouter', name: 'OpenRouter', models: ['google/gemini-4-neon'], authenticated: true },
          { slug: 'nous', name: 'Nous Portal', models: ['hermes-4'], authenticated: true }
        ]
      },
      catalog: { models: [{ id: 'google/gemini-4-neon', in: 1, out: 2 }], policy: [] },
      priced: true
    })
    const { getByTitle, getByText } = render(
      <ChatProvider value={store}>
        <ModelControls onError={() => {}} />
      </ChatProvider>
    )
    fireEvent.click(getByTitle('Change the platform that serves and bills this session'))
    fireEvent.click(getByText('Nous Portal'))
    expect(getByText('Pick a model')).toBeTruthy()

    // Simulate prepare() finishing while the user is choosing a Nous model.
    act(() => {
      store.setState({ sessionId: 'warm-1', warm: 'warm-1', turn: { ...EMPTY_TURN, model: 'google/gemini-4-neon', provider: 'openrouter' } })
    })
    expect(getByText('Pick a model')).toBeTruthy()
  })
})

describe('Rev 89 Item 2: Redesigned SubAgentWindow visibility & controls', () => {
  it('renders expandable long prompt, process filter, live highlight, copy actions, markdown outcome, files and metric chips', () => {
    const copy = vi.fn().mockResolvedValue(true)
    ;(window as any).shell = { copy }
    const longGoal = 'Audit every single cost accounting hook carefully. '.repeat(8) + 'Report at most 8 findings, highest severity first.'
    const sub: SubRow = {
      id: 'sub-1',
      index: 0,
      goal: longGoal,
      model: 'anthropic/claude-opus-5.5',
      tool: 'read_file',
      status: 'completed',
      startedAt: 1_700_000_000_000,
      log: [
        { kind: 'thought', text: 'Checking pricing reconciliation logic first', at: 1_700_000_004_000 },
        { kind: 'tool', tool: 'read_file', text: 'usage_pricing.py L1-80', at: 1_700_000_009_000 },
        { kind: 'tool', tool: 'terminal', text: 'git log --oneline -3', at: 1_700_000_014_000 }
      ],
      summary: '**Finding 1:** No double-counting detected.',
      seconds: 18.4,
      calls: 4,
      toolCount: 2,
      tokensIn: 12000,
      tokensOut: 2400,
      costUsd: 1.93,
      filesRead: ['C:/repo/usage_pricing.py'],
      filesWritten: ['C:/repo/report.md']
    }
    useChat.setState({ sessionId: 's1', turn: { ...EMPTY_TURN, subs: [sub] } })
    const { getByText, getByRole, getByLabelText, container } = render(<SubAgentWindow />)
    act(() => { useSubView.getState().open('sub-1') })

    // Long prompt has explicit expand/collapse control rather than silent mid-sentence truncation.
    const toggle = container.querySelector('[data-sub-goal-toggle]') as HTMLButtonElement
    expect(toggle).toBeTruthy()
    expect(toggle.textContent).toContain('Show full')
    fireEvent.click(toggle)
    expect(toggle.textContent).toContain('Collapse')

    // Process filter switches between All, Tools, and Thoughts cleanly.
    const logEl = container.querySelector('[data-sub-log]')!
    expect(logEl.textContent).toContain('Checking pricing reconciliation logic first')
    expect(logEl.textContent).toContain('usage_pricing.py')
    fireEvent.click(getByRole('button', { name: 'Tools' }))
    expect(logEl.textContent).not.toContain('Checking pricing reconciliation logic first')
    expect(logEl.textContent).toContain('usage_pricing.py')
    fireEvent.click(getByRole('button', { name: 'Thoughts' }))
    expect(logEl.textContent).toContain('Checking pricing reconciliation logic first')
    expect(logEl.textContent).not.toContain('usage_pricing.py')
    fireEvent.click(getByRole('button', { name: 'All' }))

    // Copy trace copies prompt + steps + outcome.
    fireEvent.click(getByLabelText('Copy sub-agent trace'))
    expect(copy).toHaveBeenCalledTimes(1)
    expect(copy.mock.calls[0][0]).toContain('Finding 1:')
    expect(copy.mock.calls[0][0]).toContain('usage_pricing.py')

    // Outcome renders markdown, files toggle exposes read/written files, and telemetry chips show cost.
    expect(container.textContent).toContain('Finding 1:')
    expect(container.textContent).toContain('$1.93')
    fireEvent.click(getByText('1 written · 1 read'))
    expect(container.textContent).toContain('C:/repo/report.md')
    expect(container.textContent).toContain('C:/repo/usage_pricing.py')
  })
})

describe('Rev 89 Item 3: Per-model session cost reconciliation & hover breakdown', () => {
  it('reconciles per-model spend exactly to total/main/aux/subagents including legacy sessions and actual discounts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hw-rev89-cost-'))
    const path = join(dir, 'state.db')
    const db = new DatabaseSync(path)
    db.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, source TEXT, parent_session_id TEXT, end_reason TEXT,
        model TEXT, billing_provider TEXT, actual_cost_usd REAL, estimated_cost_usd REAL, api_call_count INTEGER
      );
      CREATE TABLE session_model_usage (
        session_id TEXT NOT NULL, billing_provider TEXT NOT NULL DEFAULT '', model TEXT NOT NULL,
        task TEXT NOT NULL DEFAULT '', api_call_count INTEGER DEFAULT 0,
        estimated_cost_usd REAL DEFAULT 0.0, actual_cost_usd REAL DEFAULT 0.0
      );
      INSERT INTO sessions VALUES
        ('s1', 'gui', NULL, NULL, 'google/gemini-4-neon', 'openrouter', NULL, 5.00, 12),
        ('sub1', 'subagent', 's1', NULL, 'anthropic/claude-opus-5.5', 'openrouter', 2.00, 3.00, 5),
        ('legacy', 'gui', NULL, NULL, 'anthropic/claude-fable-5.2', 'openrouter', NULL, 4.25, 9);
      INSERT INTO session_model_usage VALUES
        ('s1', 'openrouter', 'google/gemini-4-neon', '', 10, 4.50, 0.0),
        ('s1', 'openrouter', 'google/gemini-4-neon', 'cache_warm', 2, 0.50, 0.0),
        ('s1', 'openrouter', 'deepseek/deepseek-v4.1-flash-1214', 'vision', 2, 0.08, 0.0),
        ('s1', 'openrouter', 'deepseek/deepseek-v4.1-flash-1214', 'background_review', 1, 0.02, 0.0),
        ('sub1', 'openrouter', 'anthropic/claude-opus-5.5', '', 5, 3.00, 0.0),
        ('legacy', 'openrouter', 'deepseek/deepseek-v4.1-flash-1214', 'title_generation', 1, 0.01, 0.0);
    `)
    db.close()

    try {
      const s1 = readSessionCostBreakdown('s1', path)!
      expect(s1.models).toBeTruthy()
      const sumAll = s1.models!.reduce((acc, m) => acc + m.cost, 0)
      const sumMain = s1.models!.filter(m => m.role === 'main').reduce((acc, m) => acc + m.cost, 0)
      const sumAux = s1.models!.filter(m => m.role === 'aux').reduce((acc, m) => acc + m.cost, 0)
      const sumSub = s1.models!.filter(m => m.role === 'subagent').reduce((acc, m) => acc + m.cost, 0)
      expect(sumAll).toBeCloseTo(s1.total, 6)
      expect(sumMain).toBeCloseTo(s1.main, 6)
      expect(sumAux).toBeCloseTo(s1.aux, 6)
      expect(sumSub).toBeCloseTo(s1.subagents, 6)
      // sub1's actual_cost_usd ($2.00) overrides its $3.00 estimate cleanly.
      expect(s1.models!.find(m => m.role === 'subagent')?.cost).toBeCloseTo(2.0, 6)
      expect(s1.models!.find(m => m.model === 'deepseek/deepseek-v4.1-flash-1214')?.tasks).toEqual(['background_review', 'vision'])

      // Legacy session attributes its unrecorded pre-v20 cost to sessions.model.
      const leg = readSessionCostBreakdown('legacy', path)!
      expect(leg.models!.reduce((acc, m) => acc + m.cost, 0)).toBeCloseTo(leg.total, 6)
      expect(leg.models!.find(m => m.role === 'main')?.model).toBe('anthropic/claude-fable-5.2')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('StatusBlock Cost hover popover lists models, roles, tasks, and shares', () => {
    useChat.setState({
      sessionId: 's1',
      cost: 7.10,
      costBreakdown: {
        total: 7.10,
        main: 4.50,
        aux: 0.60,
        subagents: 2.00,
        models: [
          { model: 'google/gemini-4-neon', provider: 'openrouter', role: 'main', cost: 4.50, calls: 10 },
          { model: 'anthropic/claude-opus-5.5', provider: 'openrouter', role: 'subagent', cost: 2.00, calls: 5 },
          { model: 'deepseek/deepseek-v4.1-flash-1214', provider: 'openrouter', role: 'aux', cost: 0.60, calls: 3, tasks: ['vision', 'background_review'] }
        ]
      },
      turn: EMPTY_TURN
    })
    useStatusPanel.setState({ collapsed: false })
    const { container } = render(<StatusBlock />)
    fireEvent.mouseEnter(container.querySelector('[data-cost-anchor]')!)
    const pop = document.querySelector('[data-cost-popover]')!
    expect(pop.querySelectorAll('[data-cost-model-row]')).toHaveLength(3)
    expect(pop.textContent).toContain('gemini-4-neon')
    expect(pop.textContent).toContain('claude-opus-5.5')
    expect(pop.textContent).toContain('vision, review')
    expect(pop.textContent).toContain('63%')
  })
})

describe('Rev 89 Item 4: Right-click text copy throughout workstation-ui', () => {
  it('SpellMenu offers Copy and Copy & insert in chat for non-editable highlighted text', () => {
    let emit!: (p: HostContextMenuPayload) => void
    const copy = vi.fn().mockResolvedValue(true)
    const composed: any[] = []
    const onCompose = (e: Event) => composed.push((e as CustomEvent).detail)
    window.addEventListener('hw:compose', onCompose)
    ;(window as any).shell = {
      onSpellMenu: (fn: typeof emit) => { emit = fn; return () => {} },
      copy,
      editAction: vi.fn(),
      spellReplace: vi.fn(),
      spellLearn: vi.fn()
    }
    try {
      const { getByText } = render(<SpellMenu />)
      act(() => emit({ x: 40, y: 40, word: '', suggestions: [], selectionText: 'highlighted snippet', isEditable: false }))
      fireEvent.click(getByText('Copy'))
      expect(copy).toHaveBeenCalledWith('highlighted snippet')

      act(() => emit({ x: 40, y: 40, word: '', suggestions: [], selectionText: 'quoted finding', isEditable: false }))
      fireEvent.click(getByText('Copy & insert in chat'))
      expect(copy).toHaveBeenCalledWith('quoted finding')
      expect(composed).toEqual([{ text: 'quoted finding', append: true }])
    } finally {
      window.removeEventListener('hw:compose', onCompose)
    }
  })

  it('SpellMenu offers Cut, Copy, Paste, Select all on editable fields with editFlags', () => {
    let emit!: (p: HostContextMenuPayload) => void
    const editAction = vi.fn().mockResolvedValue(undefined)
    ;(window as any).shell = {
      onSpellMenu: (fn: typeof emit) => { emit = fn; return () => {} },
      copy: vi.fn().mockResolvedValue(true),
      editAction,
      spellReplace: vi.fn(),
      spellLearn: vi.fn()
    }
    const { getByText } = render(<SpellMenu />)
    act(() => emit({
      x: 50, y: 50, word: '', suggestions: [], selectionText: '', isEditable: true,
      editFlags: { canCut: false, canCopy: false, canPaste: true, canSelectAll: true }
    }))
    expect(getByText('Cut').closest('button')!.disabled).toBe(true)
    expect(getByText('Copy').closest('button')!.disabled).toBe(true)
    expect(getByText('Paste').closest('button')!.disabled).toBe(false)
    fireEvent.click(getByText('Paste'))
    expect(editAction).toHaveBeenCalledWith('paste', undefined)
  })

  it('LinkContextMenu prepends Copy selected text when user highlighted text over a link', () => {
    const copy = vi.fn().mockResolvedValue(true)
    ;(window as any).shell = { copy }
    const selSpy = vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'selected over link' } as Selection)
    try {
      const onClose = vi.fn()
      const { getByText } = render(<LinkContextMenu target={{ kind: 'url', url: 'https://example.com' }} x={20} y={20} onClose={onClose} />)
      fireEvent.click(getByText('Copy selected text'))
      expect(copy).toHaveBeenCalledWith('selected over link')
      expect(onClose).toHaveBeenCalled()
    } finally {
      selSpy.mockRestore()
    }
  })
})

describe('Rev 89 Item 5: Status bar clipboard history (last 10 text/images, recopy & paste)', () => {
  it('captures up to 10 text/image items, dedupes, skips Windows secret flag, rejects oversized images, and recopies cleanly', async () => {
    let mimes = new Set<string>()
    let flags = new Map<string, number | null>()
    let curText = ''
    let curPng: Buffer | null = null
    let tick = 1000
    let idSeq = 0
    const writtenText: string[] = []
    const writtenImages: Buffer[] = []
    const changes: ClipboardHistoryEntry[][] = []
    const readImagePng = vi.fn(async () => curPng)
    const inspectImage = vi.fn((png: Buffer) => ({ width: 320, height: 180, thumbPng: Buffer.from(`thumb:${png.byteLength}`) }))
    let injectSecretDuringRead = false

    const ctrl = createClipboardHistory({
      has: async mime => (flags.has(mime) ? true : mimes.has(mime)),
      readFlagDword: async mime => flags.get(mime) ?? null,
      readText: async () => {
        if (injectSecretDuringRead) flags.set(WINDOWS_CAN_HISTORY_MIME, 0)
        return curText
      },
      readImagePng,
      inspectImage,
      writeText: async t => { curText = t; mimes = new Set(['text/plain']); flags.clear(); writtenText.push(t) },
      writeImagePng: async buf => { curPng = buf; mimes = new Set(['image/png']); flags.clear(); writtenImages.push(buf) },
      onChange: e => changes.push(e),
      now: () => (tick += 1000),
      makeId: () => `clip-${++idSeq}`
    })

    // All three Windows privacy markers + mid-read TOCTOU flag must NEVER be captured (positive controls).
    flags.set(WINDOWS_EXCLUDE_MONITOR_MIME, 1); mimes = new Set(['text/plain']); curText = 'pw-1'
    await ctrl.sample()
    expect(ctrl.list()).toEqual([])
    flags.clear()

    flags.set(WINDOWS_CAN_HISTORY_MIME, 0); curText = 'incognito-2'
    await ctrl.sample()
    expect(ctrl.list()).toEqual([])
    flags.clear()

    flags.set(WINDOWS_CAN_CLOUD_MIME, 0); curText = 'cloud-blocked-3'
    await ctrl.sample()
    expect(ctrl.list()).toEqual([])
    flags.clear()

    injectSecretDuringRead = true; curText = 'toctou-secret-4'
    await ctrl.sample()
    expect(ctrl.list()).toEqual([])
    injectSecretDuringRead = false; flags.clear()

    // Explicit CanIncludeInClipboardHistory = 1 is allowed and captured normally.
    flags.set(WINDOWS_CAN_HISTORY_MIME, 1); curText = 'allowed-copy'
    await ctrl.sample()
    expect(ctrl.list()).toHaveLength(1)
    flags.clear()
    ctrl.clear()

    // Capture 9 text items + 2 images (11 total) -> cap stays at 10, oldest ('alpha') evicted on 11th copy.
    for (const t of ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota']) {
      mimes = new Set(['text/plain']); curText = t; await ctrl.sample()
    }
    const img1 = Buffer.alloc(120, 65)
    mimes = new Set(['image/png']); curText = ''; curPng = img1
    // Text-only timer tick skips image reads completely.
    await ctrl.sample({ includeImages: false })
    expect(readImagePng).not.toHaveBeenCalled()

    await ctrl.sample({ includeImages: true })
    // Re-sampling the same screenshot does NOT re-inspect / re-encode thumbnail.
    await ctrl.sample({ includeImages: true })
    expect(inspectImage).toHaveBeenCalledTimes(1)

    // Oversized image (> MAX_IMAGE_BYTES) is skipped and lastSig prevents re-inspecting it.
    curPng = Buffer.alloc(MAX_IMAGE_BYTES + 10, 72)
    await ctrl.sample({ includeImages: true })
    expect(ctrl.list()).toHaveLength(MAX_CLIPBOARD_HISTORY)
    expect(inspectImage).toHaveBeenCalledTimes(1)

    // 11th unique item replaces the oldest ('alpha').
    curPng = Buffer.alloc(96, 66)
    await ctrl.sample()
    expect(ctrl.list()).toHaveLength(MAX_CLIPBOARD_HISTORY)
    expect(ctrl.list()[0].kind).toBe('image')
    expect(ctrl.list().some(e => e.preview === 'alpha')).toBe(false) // evicted
    expect(ctrl.list().some(e => e.preview === 'beta')).toBe(true) // next oldest survives

    // Recopy an older text item -> writes to OS clipboard and promotes to top without duplicating.
    const beta = ctrl.list().find(e => e.preview === 'beta')!
    expect(await ctrl.recopy(beta.id)).toBe(true)
    expect(writtenText).toEqual(['beta'])
    expect(ctrl.list()[0].id).toBe(beta.id)
    expect(ctrl.list()).toHaveLength(MAX_CLIPBOARD_HISTORY)

    // Recopy an image -> writes lossless PNG buffer back to OS clipboard.
    const imgEntry = ctrl.list().find(e => e.kind === 'image')!
    expect(await ctrl.recopy(imgEntry.id)).toBe(true)
    expect(writtenImages).toHaveLength(1)

    // Remove and clear leave unchanged clipboard un-readded on next sample.
    expect(ctrl.remove(beta.id)).toBe(true)
    expect(ctrl.list()).toHaveLength(MAX_CLIPBOARD_HISTORY - 1)
    expect(ctrl.clear()).toBe(true)
    expect(ctrl.list()).toEqual([])
    await ctrl.sample()
    expect(ctrl.list()).toEqual([])
  })

  it('registerClipboardHistoryIpc refuses callers outside the main Workstation window', async () => {
    const handlers = new Map<string, (e: any, ...a: any[]) => any>()
    const mainSender = { id: 1 }
    registerClipboardHistoryIpc(
      { handle: (ch: string, fn: any) => { handlers.set(ch, fn) } },
      event => { if (event.sender !== mainSender) throw new Error('action is for the workstation window only') },
      { has: async () => false, read: async () => [], readText: async () => '', write: async () => {}, writeText: async () => {} },
      items => items,
      () => ({ isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }), toPNG: () => Buffer.alloc(0), resize: () => ({ toPNG: () => Buffer.alloc(0) }) }),
      () => {}
    )
    await expect(handlers.get('clipboard:history-list')!({ sender: { id: 2 } })).rejects.toThrow(/workstation window only/)
    expect(await handlers.get('clipboard:history-list')!({ sender: mainSender })).toEqual([])
  })

  it('StatusBar Clipboard button opens popover with text & image entries, recopies, and pastes into Composer / active input', async () => {
    const entries: ClipboardHistoryEntry[] = [
      { id: 'c1', kind: 'text', copiedAt: Date.now() - 10_000, preview: 'Recent copied note', charCount: 18, lineCount: 1 },
      { id: 'c2', kind: 'image', copiedAt: Date.now() - 60_000, preview: '', thumbDataUrl: 'data:image/png;base64,AA==', width: 800, height: 600, bytes: 2048 }
    ]
    const recopy = vi.fn().mockResolvedValue(true)
    const readEntry = vi.fn(async (id: string) => (
      id === 'c1'
        ? { kind: 'text' as const, text: 'Recent copied note' }
        : { kind: 'image' as const, base64: 'AAAA', bytes: 2048 }
    ))
    const attachBlob = vi.fn().mockResolvedValue(undefined)
    useChat.setState({ attachBlob } as any)
    const composed: any[] = []
    const onCompose = (e: Event) => composed.push((e as CustomEvent).detail)
    window.addEventListener('hw:compose', onCompose)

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
        recopy,
        readEntry,
        remove: vi.fn().mockResolvedValue(true),
        clear: vi.fn().mockResolvedValue(true)
      }
    }

    const stopWatch = watchPasteTarget()
    try {
      const { container } = render(<StatusBar />)
      await waitFor(() => expect(container.querySelector('[data-statusbar-item="clipboard"]')?.textContent).toContain('2'))

      fireEvent.click(container.querySelector('[data-statusbar-item="clipboard"] button')!)
      const panel = document.querySelector('[data-clipboard-panel]')!
      expect(panel).toBeTruthy()
      expect(panel.textContent).toContain('Recent copied note')
      expect(panel.textContent).toContain('Active')
      expect(panel.textContent).toContain('800×600')

      // Recopy text item
      fireEvent.click(panel.querySelector('[data-clipboard-recopy="c1"]')!)
      await waitFor(() => expect(recopy).toHaveBeenCalledWith('c1'))

      // Paste text item (no input focused -> falls back to hw:compose)
      fireEvent.click(panel.querySelector('[data-clipboard-paste="c1"]')!)
      await waitFor(() => expect(composed).toEqual([{ text: 'Recent copied note', append: true }]))

      // Paste image item -> attaches blob into focused Composer
      const imgRes = await pasteClipboardEntry('c2')
      expect(imgRes.ok).toBe(true)
      expect(attachBlob).toHaveBeenCalledWith('clipboard-image.png', 'AAAA', 2048)

      // Hidden <webview> (inactive tab) must NOT receive paste; falls back to Composer.
      const hiddenWrap = document.createElement('div')
      hiddenWrap.hidden = true
      const hiddenWv = document.createElement('webview') as any
      hiddenWv.getWebContentsId = () => 777
      hiddenWrap.appendChild(hiddenWv)
      document.body.appendChild(hiddenWrap)
      try {
        hiddenWv.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
        const editSpy = (window as any).shell.editAction as ReturnType<typeof vi.fn>
        editSpy.mockClear()
        composed.length = 0
        const hiddenRes = await pasteClipboardEntry('c1')
        expect(hiddenRes.label).toBe('Pasted into message box')
        expect(editSpy).not.toHaveBeenCalled()
        expect(composed).toEqual([{ text: 'Recent copied note', append: true }])
      } finally {
        hiddenWrap.remove()
      }

      // Active terminal tab routes Paste through LiveTerminal.paste() (bracketed paste + CRLF handling).
      const termHost = document.createElement('div')
      termHost.className = 'term-host'
      termHost.setAttribute('data-terminal', 'term-1')
      const helper = document.createElement('textarea')
      termHost.appendChild(helper)
      document.body.appendChild(termHost)
      const termPaste = vi.fn()
      const termFocus = vi.fn()
      registerTerminal('term-1', { paste: termPaste, focus: termFocus } as any)
      useTabs.setState({ active: 'term-1' })
      try {
        helper.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
        const tRes = await pasteClipboardEntry('c1')
        expect(tRes.label).toBe('Pasted into terminal')
        expect(termFocus).toHaveBeenCalledTimes(1)
        expect(termPaste).toHaveBeenCalledTimes(1)
      } finally {
        registerTerminal('term-1', null)
        termHost.remove()
      }
    } finally {
      stopWatch()
      window.removeEventListener('hw:compose', onCompose)
    }
  })
})
