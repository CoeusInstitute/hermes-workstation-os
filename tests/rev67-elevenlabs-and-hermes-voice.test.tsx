// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NARRATOR_INSTRUCTIONS } from '../src/main/voice'
import { createTurnNarrator } from '../src/renderer/chat/narrator'
import { SettingRow, useElevenlabsVoices } from '../src/renderer/settings/SettingRow'
import { useSettings } from '../src/renderer/settings/useSettings'
import { useGatewayStatus } from '../src/renderer/shell/ConnectionBanner'

const w = window as unknown as Record<string, unknown>

beforeEach(() => {
  useGatewayStatus.setState({ status: { state: 'ready' }, epoch: 1 })
  useElevenlabsVoices.setState({ voices: [], available: false, loaded: false })
  useSettings.setState({ fields: [], writes: {} })
})

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('rev 67: first-person Hermes narrator & live ElevenLabs voice picker', () => {
  it('NARRATOR_INSTRUCTIONS establishes first-person Hermes identity with short context for updates, alerts, and responses', () => {
    for (const kind of ['progress', 'final', 'prompt'] as const) {
      const prompt = NARRATOR_INSTRUCTIONS[kind]
      expect(prompt).toContain('You are Hermes')
      expect(prompt).toMatch(/first person/i)
      expect(prompt).toMatch(/Never speak in third person/i)
      expect(prompt).toMatch(/context/i)
    }
  })

  it('narrator passes active tool context on pause alerts and falls back in first person', async () => {
    const listeners = new Set<() => void>()
    const state = {
      sessionId: 's1',
      rows: [{ role: 'user', text: 'Deploy the latest release' }],
      turn: {
        busy: true,
        tools: [{ id: 't1', name: 'terminal', context: 'npm run release', status: 'running' as const }],
        subs: [],
        wait: '',
        phase: 'tool' as const,
        prompt: { kind: 'approval' as const, promptId: 'p1', generation: 1, command: 'npm run release', description: 'Run release script' }
      }
    }
    const narrate = vi.fn().mockResolvedValue({ text: '' })
    const speak = vi.fn().mockResolvedValue(undefined)

    const ctrl = createTurnNarrator({
      snap: () => state,
      watch: fn => { listeners.add(fn); return () => listeners.delete(fn) },
      shouldNarrate: () => true,
      handleFinal: () => true,
      narrate,
      speak,
      isSpeaking: () => false,
      now: () => 10_000
    })

    listeners.forEach(fn => fn())
    await waitFor(() => expect(narrate).toHaveBeenCalledOnce())
    expect(narrate).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'prompt',
      userQuery: 'Deploy the latest release',
      tools: expect.arrayContaining([expect.stringContaining('terminal (running)')])
    }))
    await waitFor(() => expect(speak).toHaveBeenCalledWith('I paused and need your input.'))
    ctrl.dispose()
  })

  it('SettingRow loads live ElevenLabs voices into PresetCombobox, filters by label, and saves chosen voice_id', async () => {
    const elevenlabsVoices = vi.fn().mockResolvedValue({
      available: true,
      voices: [
        { voice_id: 'ExamplePresetVoice01', name: 'Adam - Dominant, Firm', label: 'Adam - Dominant, Firm (premade)' },
        { voice_id: 'ExampleCustomVoice01', name: 'Custom Voice', label: 'Custom Voice (cloned)' }
      ]
    })
    const setSpy = vi.fn().mockResolvedValue(undefined)
    w.settings = { elevenlabsVoices }
    useSettings.setState({ set: setSpy as never })

    const field = {
      key: 'tts.elevenlabs.voice_id',
      value: 'ExamplePresetVoice01',
      fallback: 'ExamplePresetVoice01',
      type: 'string' as const,
      category: 'tts',
      known: true,
      changed: false,
      secret: false,
      hasValue: true,
      description: 'Adam'
    }

    render(createElement(SettingRow, { field }))
    await waitFor(() => expect(elevenlabsVoices).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByText('Adam - Dominant, Firm (premade)')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: /Browse .* presets \(2\)/i }))
    const workspaceItem = await screen.findByRole('menuitem', { name: /Custom Voice \(cloned\)/i })
    fireEvent.click(workspaceItem)
    expect(setSpy).toHaveBeenCalledWith('tts.elevenlabs.voice_id', 'ExampleCustomVoice01')
  })
})
