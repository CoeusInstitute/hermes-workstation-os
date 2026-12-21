// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/renderer/context/Orb', () => ({ Orb: () => null }))

import { buildRapidAskMessages, createRapidAskService, DEFAULT_RAPID_ASK_SETTINGS, deriveTabTitle, registerRapidAskIpc } from '../src/main/rapidAsk'
import { Composer } from '../src/renderer/chat/Composer'
import { resetDrafts } from '../src/renderer/chat/drafts'
import { useModelCatalog } from '../src/renderer/chat/ModelMenus'
import { EMPTY_TURN } from '../src/renderer/chat/reduceTurn'
import { RapidAskWindow } from '../src/renderer/chat/RapidAskWindow'
import { useChat } from '../src/renderer/chat/useChat'
import { resetRapidAskStore, useRapidAsk } from '../src/renderer/chat/useRapidAsk'
import { ModelMainSubpage } from '../src/renderer/settings/DesktopModelPages'
import type { RapidAskDeltaEvent, RapidAskState } from '../src/shared/types'

const tempDirs: string[] = []
const makeTempFile = () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw-rapid-'))
  tempDirs.push(dir)
  return join(dir, 'rapid-ask.json')
}

function makeSseResponse(lines: string[], status = 200): Response {
  const enc = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) controller.enqueue(enc.encode(`${line}\n`))
      controller.close()
    }
  })
  return new Response(stream, { status, headers: { 'Content-Type': 'text/event-stream' } })
}

afterEach(() => {
  cleanup()
  resetDrafts()
  resetRapidAskStore()
  while (tempDirs.length) {
    try { rmSync(tempDirs.pop()!, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

describe('Rev 108: Rapid Response backend service, mini session cache & persistence', () => {
  it('persists multi-tab threads to disk, keeps per-tab session cache isolated, pins policy, and reloads across restarts', async () => {
    const storeFile = makeTempFile()
    const deltas: RapidAskDeltaEvent[] = []
    const states: RapidAskState[] = []
    const sentBodies: any[] = []

    const fakeFetch = vi.fn(async (_url: any, init: any) => {
      const body = JSON.parse(init.body)
      sentBodies.push(body)
      const turnNum = sentBodies.length
      return makeSseResponse([
        `data: ${JSON.stringify({ provider: 'google-vertex', choices: [{ delta: { reasoning: `thought-${turnNum}` } }] })}`,
        `data: ${JSON.stringify({ provider: 'google-vertex', choices: [{ delta: { content: `Answer ${turnNum}` } }] })}`,
        `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 40, completion_tokens: 12, cost: 0.0002 } })}`,
        'data: [DONE]'
      ])
    })

    const svc = createRapidAskService(
      ev => deltas.push(ev),
      st => states.push(st),
      {
        storeFile,
        fetchFn: fakeFetch as any,
        getApiKey: async () => 'sk-or-secret-test-key-9999',
        getPolicy: async () => ({ onlyByModel: { 'google/gemini-4-hydrogen': ['google-vertex'] }, ids: new Set(['google/gemini-4-hydrogen']) })
      }
    )

    const initial = await svc.load()
    expect(initial.tabs).toHaveLength(1)
    expect(initial.settings.model).toBe(DEFAULT_RAPID_ASK_SETTINGS.model)
    const tabA = initial.tabs[0].id

    // Turn 1 in Tab A -> auto-titles tab and pins policy provider.
    const res1 = await svc.send({ tabId: tabA, prompt: 'What is RRF in hybrid search?' })
    expect(res1.ok).toBe(true)
    expect(sentBodies[0].provider).toEqual({ only: ['google-vertex'], allow_fallbacks: false })
    expect(sentBodies[0].reasoning).toEqual({ effort: 'low' })
    expect(sentBodies[0].messages).toHaveLength(2)

    // Turn 2 in Tab A -> carries Tab A's own mini session history (system + u1 + a1 + u2).
    await svc.updateTabModel(tabA, 'google/gemini-4-hydrogen', 'medium')
    const res2 = await svc.send({ tabId: tabA, prompt: 'Give a 1-line formula.' })
    expect(res2.ok).toBe(true)
    expect(sentBodies[1].reasoning).toEqual({ effort: 'medium' })
    expect(sentBodies[1].messages.map((m: any) => m.role)).toEqual(['system', 'user', 'assistant', 'user'])

    // Turn 1 in Tab B -> completely isolated from Tab A's history.
    const withB = await svc.createTab({ title: 'Side math' })
    const tabB = withB.activeTabId
    await svc.send({ tabId: tabB, prompt: 'What is 17 * 23?' })
    expect(sentBodies[2].messages.map((m: any) => m.role)).toEqual(['system', 'user'])

    // Regenerate replaces only the last assistant reply in Tab B.
    await svc.send({ tabId: tabB, regenerate: true })
    expect(sentBodies[3].messages.map((m: any) => m.role)).toEqual(['system', 'user'])

    // Verify JSON persisted on disk is readable directly by Hermes agents and survives a fresh service instance.
    const disk = JSON.parse(readFileSync(storeFile, 'utf8'))
    expect(disk.tabs).toHaveLength(2)
    expect(disk.tabs[0].title).toBe(deriveTabTitle('What is RRF in hybrid search?'))
    expect(disk.tabs[0].messages).toHaveLength(4)
    expect(disk.tabs[0].messages[1].reasoning).toBe('thought-1')
    expect(disk.tabs[1].title).toBe('Side math')
    expect(disk.tabs[1].messages).toHaveLength(2)
    expect(disk.tabs[1].messages[1].content).toBe('Answer 4')

    const reloadedSvc = createRapidAskService(() => {}, () => {}, { storeFile })
    const reloaded = await reloadedSvc.load()
    expect(reloaded.tabs).toHaveLength(2)
    expect(reloaded.tabs[0].messages[0].content).toBe('What is RRF in hybrid search?')
  })

  it('redacts API keys from OpenRouter errors and refuses IPC outside the main Workstation window (positive controls)', async () => {
    const storeFile = makeTempFile()
    const deltas: RapidAskDeltaEvent[] = []
    const svc = createRapidAskService(
      ev => deltas.push(ev),
      () => {},
      {
        storeFile,
        fetchFn: (async () => new Response('Failed with key sk-or-super-secret-123456', { status: 401 })) as any,
        getApiKey: async () => 'sk-or-super-secret-123456',
        getPolicy: async () => ({ onlyByModel: {}, ids: new Set() })
      }
    )
    const st = await svc.load()
    const r = await svc.send({ tabId: st.activeTabId, prompt: 'test error' })
    expect(r.ok).toBe(false)
    const errEv = deltas.find(d => d.type === 'error')
    expect(errEv?.error).toContain('[REDACTED]')
    expect(errEv?.error).not.toContain('sk-or-super-secret-123456')

    // Context bounding helper drops oldest messages beyond cap while keeping system prompt.
    const longHistory = Array.from({ length: 50 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `msg-${i}`
    }))
    const bounded = buildRapidAskMessages('sys', longHistory)
    expect(bounded[0]).toEqual({ role: 'system', content: 'sys' })
    expect(bounded.length).toBeLessThanOrEqual(41)

    // IPC caller gate rejects foreign webContents.
    const handlers = new Map<string, (e: any, ...a: any[]) => any>()
    const mainSender = { id: 1 }
    const win = { isDestroyed: () => false, webContents: Object.assign(mainSender, { send: vi.fn() }) } as any
    registerRapidAskIpc({ handle: (ch: string, fn: any) => { handlers.set(ch, fn) } }, () => win)
    expect(() => handlers.get('rapid-ask:load')!({ sender: { id: 99 } })).toThrow(/workstation window only/)
    expect(() => handlers.get('rapid-ask:send')!({ sender: { id: 99 } }, { tabId: 'x', prompt: 'hi' })).toThrow(/workstation window only/)
  })
})

describe('Rev 108: Rapid Response Composer button, floating multi-tab window & Settings card', () => {
  function setupUiMocks() {
    const initialState: RapidAskState = {
      version: 1,
      storagePath: 'C:/Users/user/AppData/Local/hermes/workstation/rapid-ask.json',
      settings: { ...DEFAULT_RAPID_ASK_SETTINGS },
      activeTabId: 'ra-1',
      tabs: [
        {
          id: 'ra-1',
          title: 'Quick TS question',
          model: 'google/gemini-4-hydrogen',
          effort: 'none',
          createdAt: 1000,
          updatedAt: 2000,
          messages: [
            { id: 'u1', role: 'user', content: 'What does ReturnType<T> do?', createdAt: 1000 },
            { id: 'a1', role: 'assistant', content: 'Extracts the return type of a function type.', model: 'google/gemini-4-hydrogen', ttftMs: 320, tokensPerSec: 112, costUsd: 0.0002, createdAt: 2000 }
          ]
        }
      ]
    }
    let cur = initialState
    const copy = vi.fn().mockResolvedValue(true)
    const sendMock = vi.fn().mockResolvedValue({ ok: true, tabId: 'ra-1', messageId: 'a2' })
    const saveSettingsMock = vi.fn(async (patch: any) => {
      cur = { ...cur, settings: { ...cur.settings, ...patch } }
      return cur
    })
    const createTabMock = vi.fn(async () => {
      const next = { id: 'ra-2', title: 'New thread', model: cur.settings.model, effort: cur.settings.effort, createdAt: 3000, updatedAt: 3000, messages: [] }
      cur = { ...cur, tabs: [...cur.tabs, next], activeTabId: next.id }
      return cur
    })
    const deleteTabMock = vi.fn(async (tabId: string) => {
      const left = cur.tabs.filter(t => t.id !== tabId)
      cur = { ...cur, tabs: left.length ? left : [{ id: 'ra-fresh', title: 'New thread', model: cur.settings.model, effort: cur.settings.effort, createdAt: 4000, updatedAt: 4000, messages: [] }], activeTabId: left[0]?.id ?? 'ra-fresh' }
      return cur
    })

    ;(window as any).rapidAsk = {
      load: vi.fn(async () => cur),
      saveSettings: saveSettingsMock,
      createTab: createTabMock,
      selectTab: vi.fn(async (id: string) => { cur = { ...cur, activeTabId: id }; return cur }),
      renameTab: vi.fn(async (id: string, title: string) => { cur = { ...cur, tabs: cur.tabs.map(t => (t.id === id ? { ...t, title } : t)) }; return cur }),
      updateTabModel: vi.fn(async (id: string, model: string, effort?: string) => { cur = { ...cur, tabs: cur.tabs.map(t => (t.id === id ? { ...t, model, effort: effort ?? t.effort } : t)) }; return cur }),
      clearTab: vi.fn(async (id: string) => { cur = { ...cur, tabs: cur.tabs.map(t => (t.id === id ? { ...t, messages: [] } : t)) }; return cur }),
      deleteTab: deleteTabMock,
      send: sendMock,
      cancel: vi.fn().mockResolvedValue(true),
      onDelta: () => () => {},
      onState: () => () => {}
    }
    ;(window as any).gw = {
      request: vi.fn().mockResolvedValue({
        provider: 'openrouter',
        model: 'google/gemini-4-neon',
        providers: [{
          slug: 'openrouter',
          name: 'OpenRouter',
          models: ['google/gemini-4-hydrogen', 'google/gemini-4-neon'],
          capabilities: {
            'google/gemini-4-hydrogen': { reasoning: true, reasoning_efforts: ['none', 'low', 'medium', 'high'] },
            'google/gemini-4-neon': { reasoning: true, reasoning_efforts: ['low', 'medium', 'high'] }
          }
        }]
      }),
      status: vi.fn().mockResolvedValue({ state: 'ready' }),
      onStatus: () => () => {},
      onEvent: () => () => {}
    }
    ;(window as any).shell = {
      copy,
      pasteImage: vi.fn(),
      spellCheckAll: vi.fn(),
      sessionCost: vi.fn().mockResolvedValue(null),
      sessionCostBreakdown: vi.fn().mockResolvedValue(null),
      sessionFigures: vi.fn().mockResolvedValue({}),
      sessionFiles: vi.fn().mockResolvedValue({ uploaded: [], generated: [], maxRowId: 0, maxTimestamp: 0 }),
      modelCatalog: vi.fn().mockResolvedValue({ models: [], policy: [] })
    }
    useModelCatalog.setState({
      options: {
        provider: 'openrouter',
        model: 'google/gemini-4-neon',
        providers: [{
          slug: 'openrouter',
          name: 'OpenRouter',
          models: ['google/gemini-4-hydrogen', 'google/gemini-4-neon'],
          capabilities: {
            'google/gemini-4-hydrogen': { reasoning: true, reasoning_efforts: ['none', 'low', 'medium', 'high'] },
            'google/gemini-4-neon': { reasoning: true, reasoning_efforts: ['low', 'medium', 'high'] }
          }
        }]
      },
      catalog: { models: [], policy: [] },
      priced: true
    })
    return { copy, sendMock, saveSettingsMock, createTabMock, deleteTabMock }
  }

  it('places Rapid Response button right of Prompt Library, opens persistent multi-tab chat, copies & hands off to Hermes chat', async () => {
    const { copy, createTabMock, deleteTabMock, sendMock } = setupUiMocks()
    useChat.setState({ sessionId: 'main-1', warm: null, turn: EMPTY_TURN, attachments: [], suggestion: undefined })
    const composed: any[] = []
    const onCompose = (e: Event) => composed.push((e as CustomEvent).detail)
    window.addEventListener('hw:compose', onCompose)

    try {
      const { container } = render(<><Composer /><RapidAskWindow /></>)
      const promptBtn = container.querySelector('[aria-label="Prompt Library"], button[title*="Prompt Library"]')!
      const rapidBtn = container.querySelector('[data-rapid-ask-btn]')!
      expect(promptBtn).toBeTruthy()
      expect(rapidBtn).toBeTruthy()
      // Rapid Response button sits immediately after Prompt Library in DOM order.
      expect(promptBtn.compareDocumentPosition(rapidBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

      // Click opens Rapid Response and loads saved thread.
      fireEvent.click(rapidBtn)
      await waitFor(() => expect(document.querySelector('[data-rapid-ask-window]')).toBeTruthy())
      await waitFor(() => expect(screen.getByText('What does ReturnType<T> do?')).toBeTruthy())
      expect(screen.getByText('Extracts the return type of a function type.')).toBeTruthy()

      // Copy answer & insert into main Hermes chat both work.
      fireEvent.click(document.querySelector('[data-rapid-copy="a1"]')!)
      expect(copy).toHaveBeenCalledWith('Extracts the return type of a function type.')
      fireEvent.click(document.querySelector('[data-rapid-handoff="a1"]')!)
      expect(composed).toEqual([{ text: 'Extracts the return type of a function type.', append: true }])

      // Ask a follow-up with Enter.
      const input = document.querySelector('[data-rapid-ask-input]') as HTMLTextAreaElement
      fireEvent.change(input, { target: { value: 'Show an example', selectionStart: 15 } })
      fireEvent.keyDown(input, { key: 'Enter' })
      await waitFor(() => expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({ tabId: 'ra-1', prompt: 'Show an example' })))

      // New tab & two-click delete of non-empty tab (immediate double-click is guarded by ARM_MS=600ms).
      fireEvent.click(document.querySelector('[data-rapid-ask-new-tab]')!)
      await waitFor(() => expect(createTabMock).toHaveBeenCalled())
      fireEvent.click(document.querySelector('[data-rapid-tab-delete="ra-1"]')!)
      expect(deleteTabMock).not.toHaveBeenCalled() // 1st click arms
      fireEvent.click(document.querySelector('[data-rapid-tab-delete="ra-1"]')!)
      expect(deleteTabMock).not.toHaveBeenCalled() // rapid double-click blocked
      await new Promise(r => setTimeout(r, 650))
      fireEvent.click(document.querySelector('[data-rapid-tab-delete="ra-1"]')!)
      await waitFor(() => expect(deleteTabMock).toHaveBeenCalledWith('ra-1'))

      // Closing and reopening preserves loaded threads.
      fireEvent.click(screen.getByRole('button', { name: 'Close Rapid Response' }))
      expect(document.querySelector('[data-rapid-ask-window]')).toBeNull()
      fireEvent.click(rapidBtn)
      await waitFor(() => expect(document.querySelector('[data-rapid-ask-window]')).toBeTruthy())
    } finally {
      window.removeEventListener('hw:compose', onCompose)
    }
  })

  it('Settings -> Model -> Main exposes Rapid Response default model, thinking level, policy and system prompt controls', async () => {
    const { saveSettingsMock } = setupUiMocks()
    render(<ModelMainSubpage fields={[]} />)
    await waitFor(() => expect(document.querySelector('[data-rapid-ask-settings]')).toBeTruthy())
    const card = document.querySelector('[data-rapid-ask-settings]')!
    expect(card.textContent).toContain('Rapid Response')
    expect(card.textContent).toContain('google/gemini-4-hydrogen')

    // Toggle routing policy saves immediately.
    const checkbox = card.querySelector('input[type="checkbox"]') as HTMLInputElement
    expect(checkbox.checked).toBe(true)
    fireEvent.click(checkbox)
    await waitFor(() => expect(saveSettingsMock).toHaveBeenCalledWith({ enforcePolicy: false }))
  })
})
