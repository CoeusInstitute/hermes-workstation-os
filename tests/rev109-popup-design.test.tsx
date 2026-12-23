// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { BackendPanel, formatBackendLogLine } from '../src/renderer/backend/Backend'
import { ModelPicker, useModelCatalog } from '../src/renderer/chat/ModelMenus'
import { useSessions } from '../src/renderer/sessions/useSessions'

const root = resolve(__dirname, '..')
const allRendererFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? allRendererFiles(join(dir, e.name)) : /\.(tsx?|html)$/.test(e.name) ? [join(dir, e.name)] : []
  )

afterEach(() => cleanup())

describe('Rev 109: Universal Elevated Solid Popup & Floating-Window Design Language', () => {
  it('removes radial gradients from .glass and .glass-menu/.menu-panel and keeps elevated solid surface tokens', () => {
    const base = readFileSync(join(root, 'src/renderer/styles/base.css'), 'utf8')
    const shell = readFileSync(join(root, 'src/renderer/styles/shell-tokens.css'), 'utf8')

    const glassRule = base.match(/\.glass \{[^}]*\}/)?.[0] ?? ''
    const menuRule = base.match(/\.glass-menu, \.menu-panel, \.tip-body \{[^}]*\}/)?.[0] ?? ''
    const activeItemRule = base.match(/\.menu-item\[aria-current='true'\] \{[^}]*\}/)?.[0] ?? ''
    const modalCardRule = base.match(/\.modal-card \{[^}]*\}/)?.[0] ?? ''
    const modalAccentRule = base.match(/\.modal-card\[data-modal-tone='accent'\] \{[^}]*\}/)?.[0] ?? ''

    expect(glassRule).toContain('var(--float-bg)')
    expect(glassRule).not.toContain('radial-gradient')
    expect(menuRule).toContain('var(--menu-bg)')
    expect(menuRule).not.toContain('radial-gradient')
    expect(activeItemRule).toContain('inset 0 0 0 1px')
    expect(activeItemRule).not.toContain('inset 2px 0 0')
    expect(modalCardRule).toContain('border-radius: var(--r-card)')
    expect(modalCardRule).toContain('border: 1px solid var(--float-border)')
    expect(modalAccentRule).toContain('var(--ac)')

    for (const token of ['--float-bg', '--float-chrome', '--float-card', '--float-well', '--float-border', '--menu-bg']) {
      expect(shell).toContain(token)
    }
  })

  it('never applies Tailwind /alpha opacity modifiers to non-triplet whole-colour tokens (prevents pure-white border fallback)', () => {
    const bad: string[] = []
    const re = /\b(?:bg|text|border(?:-[trblxyse])?|ring|divide|outline)-(?:ln-soft|rks|plate|well)\/\d+/g
    for (const file of allRendererFiles(join(root, 'src/renderer'))) {
      const content = readFileSync(file, 'utf8')
      for (const m of content.matchAll(re)) bad.push(`${file}: ${m[0]}`)
    }
    expect(bad).toEqual([])
  })

  it('ModelPicker reserves a fixed checkmark slot on every row so selected rows never shift right-aligned prices', async () => {
    useModelCatalog.setState({
      options: {
        provider: 'openrouter',
        model: 'google/gemini-4-neon',
        providers: [{
          slug: 'openrouter',
          name: 'OpenRouter',
          models: ['google/gemini-4-neon', 'google/gemini-4-hydrogen', 'anthropic/claude-opus-5.5']
        }]
      },
      catalog: {
        policy: ['google/gemini-4-neon', 'google/gemini-4-hydrogen'],
        models: [
          { id: 'google/gemini-4-neon', name: 'Gemini 4 Neon', in: 3, out: 15, context: 1_000_000 },
          { id: 'google/gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', in: 1.5, out: 7.5, context: 1_000_000 },
          { id: 'anthropic/claude-opus-5.5', name: 'Claude Opus 5.5', in: 4, out: 20, context: 200_000 }
        ]
      },
      priced: true
    })
    const { container } = render(
      <ModelPicker value="google/gemini-4-neon" providerSlug="openrouter" title="Pick model" onSelect={() => {}} />
    )
    fireEvent.click(container.querySelector('button')!)
    const menu = await waitFor(() => document.querySelector('[role="menu"]')!)
    const items = [...menu.querySelectorAll('[role="menuitem"]')]
    const checkSlots = [...menu.querySelectorAll('[data-model-check-slot]')]
    expect(items.length).toBeGreaterThanOrEqual(3)
    expect(checkSlots).toHaveLength(items.length)
    // Search input uses the real recessed .input container.
    expect(menu.querySelector('.input input[aria-label="Search models"]')).toBeTruthy()
  })

  it('BackendPanel formats verbose gateway logs cleanly, fixes 1 hit grammar, and renders structured health + disk bar', async () => {
    const parsed = formatBackendLogLine('10:12:30 inbound message: platform=local user=h:bde3db9b6b chat=h:413be83899 msg_len=2456 reply_to_id=None')
    expect(parsed.time).toBe('10:12:30')
    expect(parsed.summary).toBe('Inbound message')
    expect(parsed.meta).toBe('local · 2.4 KB')

    const parsedResp = formatBackendLogLine('10:16:48 response ready: platform=local chat=local-49880408e67a113e')
    expect(parsedResp).toMatchObject({ time: '10:16:48', summary: 'Response ready', meta: 'local' })

    const fallback = formatBackendLogLine('10:20:00 WARNING: socket retry 1')
    expect(fallback).toMatchObject({ time: '10:20:00', summary: 'WARNING: socket retry 1', meta: '' })

    ;(window as any).gw = { onEvent: () => () => {} }
    ;(window as any).ops = {
      status: vi.fn().mockResolvedValue({
        reachable: true,
        version: '1.0.8',
        sha: '5ed9f859d02d',
        state: 'running',
        since: '2026-12-21T19:07:00Z',
        components: { gateway: 'ok', dashboard: 'ok', storage: 'ok', platforms: 'ok' },
        platforms: [{ name: 'api_server', state: 'connected' }],
        diskUsedPercent: 47,
        log: [
          '10:12:30 inbound message: platform=local user=h:bde3db9b6b chat=h:413be83899 msg_len=2456 reply_to_id=None'
        ],
        logPath: 'C:/hermes/gateway.log'
      }),
      pulse: vi.fn().mockResolvedValue({ hitRatePct: 13, totalHits: 1, coalesced: 1 })
    }
    useSessions.setState({ rows: [], selected: null, jobs: [], delegated: [] })

    const { container } = render(<BackendPanel close={() => {}} conn={{ state: 'ready' }} />)
    await waitFor(() => expect(container.textContent).toContain('All ok (4/4)'))
    expect(container.textContent).toContain('Inbound message')
    expect(container.textContent).toContain('local · 2.4 KB')
    expect(container.textContent).toContain('13% cache (1 hit · 1 coalesced)')
    expect(container.textContent).toContain('47%')
  })
})
