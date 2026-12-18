// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SettingField } from '../src/shared/settings'
import { USED_METHODS } from '../src/shared/used-contract'
import { stop as stopSpeech, testVoice } from '../src/renderer/chat/speech'
import { useVoice } from '../src/renderer/chat/useVoice'
import { createLoop, freshVad, type Mic, type Snap, type Take, vadStep } from '../src/renderer/chat/voiceLoop'
import {
  audioConstraints,
  DEFAULT_HARDWARE_PREFS,
  isStopPhrase,
  parseVoicePrefs,
  useVoicePrefs,
  VOICE_FIELD_PRESETS,
  VOICE_PREFS_KEY
} from '../src/renderer/chat/voicePrefs'
import { VoiceProviderSection, VoiceSetupCards } from '../src/renderer/settings/VoiceSettings'
import { useSettings } from '../src/renderer/settings/useSettings'
import { openSettings, useTabs } from '../src/renderer/viewport/useTabs'

const readSrc = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n')

describe('rev 57: voicePrefs store, constraints, and stop-phrase matching', () => {
  beforeEach(() => {
    localStorage.clear()
    useVoicePrefs.setState({ prefs: parseVoicePrefs(null), muted: false })
  })

  it('parses and clamps hardware prefs while never restoring conversation:true at launch', () => {
    const parsed = parseVoicePrefs(JSON.stringify({
      readAloud: true,
      conversation: true,
      inputDeviceId: 'mic-1',
      inputDeviceLabel: 'Studio Mic',
      volume: 5,
      playbackRate: 0.1,
      silenceMs: 99999,
      stopPhrases: false
    }))
    expect(parsed.readAloud).toBe(true)
    expect(parsed.conversation).toBe(false)
    expect(parsed.inputDeviceId).toBe('mic-1')
    expect(parsed.inputDeviceLabel).toBe('Studio Mic')
    expect(parsed.volume).toBe(1)
    expect(parsed.playbackRate).toBe(0.75)
    expect(parsed.silenceMs).toBe(4000)
    expect(parsed.stopPhrases).toBe(false)
  })

  it('persists voice prefs without persisting conversation:true and builds ideal deviceId constraints', () => {
    useVoicePrefs.getState().set({ inputDeviceId: 'mic-1', inputDeviceLabel: 'Studio Mic', playbackRate: 1.25, conversation: true })
    expect(useVoicePrefs.getState().prefs.conversation).toBe(true)
    const stored = JSON.parse(localStorage.getItem(VOICE_PREFS_KEY)!)
    expect(stored.conversation).toBe(false)
    expect(stored.inputDeviceId).toBe('mic-1')
    expect(stored.playbackRate).toBe(1.25)

    expect(audioConstraints()).toEqual({ echoCancellation: true, noiseSuppression: true })
    expect(audioConstraints('mic-1')).toEqual({ echoCancellation: true, noiseSuppression: true, deviceId: { ideal: 'mic-1' } })
  })

  it('matches bare spoken stop phrases cleanly without false-tripping normal sentences', () => {
    expect(isStopPhrase('Stop.')).toBe(true)
    expect(isStopPhrase('  end conversation! ')).toBe(true)
    expect(isStopPhrase('Stop listening')).toBe(true)
    expect(isStopPhrase('Please do not stop working on the report')).toBe(false)
    expect(isStopPhrase('')).toBe(false)
  })
})

describe('rev 57: voiceLoop custom silence duration, stop phrases, mute, and sendNow', () => {
  it('vadStep honors custom endMs silence threshold', () => {
    let v = freshVad(0.01)
    // Start speech (>= 120ms) and speak >= 400ms
    for (let t = 0; t <= 600; t += 100) v = vadStep(v, 0.3, t, 800).vad
    expect(v.speaking).toBe(true)
    // 700ms silence -> still waiting under 800ms
    let ev: string | null = null
    for (let t = 700; t <= 1300; t += 100) {
      const r = vadStep(v, 0.005, t, 800)
      v = r.vad
      ev = r.event
    }
    expect(ev).toBeNull()
    // 800ms silence -> ends immediately (sooner than default 1200ms)
    expect(vadStep(v, 0.005, 1400, 800).event).toBe('end')
  })

  it('createLoop stops cleanly on spoken stop phrase without calling send, and wires setMuted + sendNow', async () => {
    let resolveTake!: (t: { blob: Blob | null; long: boolean }) => void
    let onHearing!: () => void
    const finishNow = vi.fn(() => resolveTake({ blob: new Blob(['a']), long: true }))
    const setMuted = vi.fn()
    const take: Take = {
      done: new Promise(r => { resolveTake = r }),
      cancel: vi.fn(),
      join: vi.fn(),
      roll: vi.fn(),
      finishNow
    }
    const mic: Mic = {
      take: on => { onHearing = on.hearing; return take },
      level: () => 0,
      setMuted,
      release: vi.fn()
    }
    const send = vi.fn(async () => true)
    const tell = vi.fn()
    const snap = (): Snap => ({ sessionId: 's1', busy: false, asking: false, rows: [] })
    const loop = createLoop({
      open: async () => mic,
      transcribe: async () => 'Stop.',
      send,
      speak: async () => {},
      hush: () => {},
      shouldStop: isStopPhrase,
      snap,
      watch: () => () => {},
      onChange: () => {},
      tell
    })

    await loop.start()
    loop.setMuted(true)
    expect(setMuted).toHaveBeenCalledWith(true)
    onHearing()
    expect(loop.get().phase).toBe('hearing')
    loop.sendNow()
    expect(finishNow).toHaveBeenCalledTimes(1)

    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(send).not.toHaveBeenCalled()
    expect(tell).toHaveBeenCalledWith('Voice chat ended.')
    expect(loop.get().phase).toBe('idle')
  })
})

describe('rev 57: speech testVoice applies volume, playbackRate, and outputDeviceId', () => {
  const origAudio = globalThis.Audio
  const origVoice = (window as any).voice

  afterEach(() => {
    globalThis.Audio = origAudio
    ;(window as any).voice = origVoice
  })

  it('applies saved volume, speed, and setSinkId when auditioning TTS', async () => {
    useVoicePrefs.setState({ prefs: { ...parseVoicePrefs(null), ...DEFAULT_HARDWARE_PREFS, volume: 0.65, playbackRate: 1.25, outputDeviceId: 'spk-2' }, muted: false })
    const setSinkId = vi.fn(async () => {})
    const created: any[] = []
    ;(globalThis as any).Audio = class FakeAudio {
      volume = 1
      playbackRate = 1
      onended: (() => void) | null = null
      onerror: (() => void) | null = null
      setSinkId = setSinkId
      constructor(public src: string) { created.push(this) }
      play() { queueMicrotask(() => this.onended?.()); return Promise.resolve() }
      pause() {}
    }
    ;(window as any).voice = { speak: vi.fn(async () => ({ ok: true, data_url: 'data:audio/wav;base64,AA==', provider: 'gemini' })) }

    const res = await testVoice('Check one two.')
    expect(res).toEqual({ provider: 'gemini' })
    expect(created).toHaveLength(1)
    expect(created[0].volume).toBe(0.65)
    expect(created[0].playbackRate).toBe(1.25)
    expect(setSinkId).toHaveBeenCalledWith('spk-2')
  })

  it('never starts playback if stop() runs while setSinkId is pending, and testVoice settles cleanly', async () => {
    useVoicePrefs.setState({ prefs: { ...parseVoicePrefs(null), ...DEFAULT_HARDWARE_PREFS, outputDeviceId: 'spk-slow' }, muted: false })
    let finishSink!: () => void
    const playSpy = vi.fn(() => Promise.resolve())
    ;(globalThis as any).Audio = class SlowSinkAudio {
      volume = 1
      playbackRate = 1
      onended: (() => void) | null = null
      onerror: (() => void) | null = null
      setSinkId = () => new Promise<void>(r => { finishSink = r })
      play = playSpy
      pause() {}
    }
    ;(window as any).voice = { speak: vi.fn(async () => ({ ok: true, data_url: 'data:audio/wav;base64,AA==', provider: 'edge' })) }

    const pending = testVoice('Cancelled mid-sink.')
    await Promise.resolve()
    await Promise.resolve()
    stopSpeech()
    finishSink()
    const res = await pending
    expect(res).toEqual({ provider: 'edge' })
    expect(playSpy).not.toHaveBeenCalled()
  })
})

describe('rev 57: Settings -> Voice hub, mic-test leak guard, Alt+Shift+V shortcut, and Composer cleanup', () => {
  const origMedia = navigator.mediaDevices

  beforeEach(() => {
    localStorage.clear()
    useVoicePrefs.setState({ prefs: parseVoicePrefs(null), muted: false, dictating: false, hasMic: true })
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        enumerateDevices: vi.fn(async () => [
          { kind: 'audioinput', deviceId: 'mic-id', label: 'Studio Mic' },
          { kind: 'audioinput', deviceId: 'krisp-id', label: 'Krisp Audio' },
          { kind: 'audiooutput', deviceId: 'spk-id', label: 'Speakers' }
        ]),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      }
    })
  })

  afterEach(() => {
    cleanup()
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: origMedia })
  })

  it('VoiceSetupCards lists connected mics, saves selection, toggles behavior switches, and shows real STT/TTS/model pipeline', async () => {
    const fields: SettingField[] = [
      { key: 'auxiliary.voice_chat.model', category: 'auxiliary', type: 'string', value: 'z-ai/glm-5.3-flashx', fallback: '', changed: true, known: true, secret: false, hasValue: true, description: '' },
      { key: 'auxiliary.voice_chat.provider', category: 'auxiliary', type: 'string', value: 'openrouter', fallback: '', changed: true, known: true, secret: false, hasValue: true, description: '' },
      { key: 'tts.provider', category: 'tts', type: 'select', value: 'gemini', fallback: 'edge', changed: true, known: true, secret: false, hasValue: true, description: '', options: ['edge', 'gemini'] },
      { key: 'stt.provider', category: 'stt', type: 'select', value: 'groq', fallback: 'local', changed: true, known: true, secret: false, hasValue: true, description: '', options: ['local', 'groq'] },
      { key: 'stt.groq.model', category: 'stt', type: 'select', value: 'whisper-large-v3-turbo', fallback: '', changed: true, known: true, secret: false, hasValue: true, description: '', options: ['whisper-large-v3-turbo'] }
    ]
    const { getByLabelText, getByText } = render(<VoiceSetupCards fields={fields} />)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })

    const micTrigger = getByLabelText('Microphone')
    fireEvent.click(micTrigger)
    fireEvent.click(getByText('Studio Mic'))
    expect(useVoicePrefs.getState().prefs.inputDeviceId).toBe('mic-id')
    expect(useVoicePrefs.getState().prefs.inputDeviceLabel).toBe('Studio Mic')

    fireEvent.click(getByLabelText('Read replies aloud'))
    expect(useVoicePrefs.getState().prefs.readAloud).toBe(true)

    expect(getByText(/z-ai\/glm-5\.3-flashx/)).not.toBeNull()
    expect(getByText(/groq · whisper-large-v3-turbo/)).not.toBeNull()
    expect(getByText('gemini')).not.toBeNull()
  })

  it('Test mic immediately stops tracks if VoiceSetupCards unmounts while getUserMedia is still pending', async () => {
    let resolveStream!: (s: any) => void
    const stopTrack = vi.fn()
    ;(navigator.mediaDevices as any).getUserMedia = vi.fn(() => new Promise(r => { resolveStream = r }))
    const { getByText, unmount } = render(<VoiceSetupCards fields={[]} />)
    fireEvent.click(getByText('Test mic'))
    expect((getByText('Opening…').closest('button') as HTMLButtonElement).disabled).toBe(true)
    unmount()
    await act(async () => {
      resolveStream({ getTracks: () => [{ stop: stopTrack }], getAudioTracks: () => [{ stop: stopTrack, addEventListener: vi.fn(), removeEventListener: vi.fn() }] })
      await Promise.resolve()
    })
    expect(stopTrack).toHaveBeenCalledTimes(1)
  })

  it('VoiceProviderSection renders Test voice on TTS and shows stt.provider SettingRow when provided', () => {
    const fields: SettingField[] = [
      { key: 'stt.enabled', category: 'stt', type: 'boolean', value: true, fallback: true, changed: false, known: true, secret: false, hasValue: true, description: '' },
      { key: 'stt.provider', category: 'stt', type: 'select', value: 'local', fallback: 'local', changed: false, known: true, secret: false, hasValue: true, description: '', options: ['local', 'groq'] },
      { key: 'tts.provider', category: 'tts', type: 'select', value: 'gemini', fallback: 'edge', changed: true, known: true, secret: false, hasValue: true, description: '', options: ['edge', 'gemini'] }
    ]
    const rStt = render(<VoiceProviderSection kind="stt" fields={fields} changedOnly={false} />)
    expect(rStt.container.querySelector('[data-setting="stt.provider"]')).not.toBeNull()
    rStt.unmount()

    const rTts = render(<VoiceProviderSection kind="tts" fields={fields} changedOnly={false} />)
    expect(rTts.getByText('Test voice')).not.toBeNull()
  })

  it('Alt+Shift+V ignores inputs and modals, leaves Ctrl+Shift+V untouched, and drops unused gateway methods', () => {
    function Harness() {
      useVoice(async () => true, () => {}, false)
      return <textarea aria-label="box" />
    }
    const { getByLabelText } = render(<Harness />)

    // Ctrl+Shift+V (plain-text paste) must never toggle voice chat.
    fireEvent.keyDown(window, { key: 'V', ctrlKey: true, shiftKey: true })
    expect(useVoicePrefs.getState().prefs.conversation).toBe(false)

    // Alt+Shift+V inside a textarea must be ignored.
    fireEvent.keyDown(getByLabelText('box'), { key: 'V', altKey: true, shiftKey: true })
    expect(useVoicePrefs.getState().prefs.conversation).toBe(false)

    // Alt+Shift+V while dictating must be ignored.
    useVoicePrefs.getState().setDictationMeta({ dictating: true })
    fireEvent.keyDown(window, { key: 'V', altKey: true, shiftKey: true })
    expect(useVoicePrefs.getState().prefs.conversation).toBe(false)

    openSettings('voice', 'conversation')
    expect(useSettings.getState().page).toBe('voice')
    expect(useSettings.getState().subpage).toBe('conversation')
    expect(useTabs.getState().active).toBe('settings')

    expect(USED_METHODS).not.toContain('voice.toggle')
    expect(USED_METHODS).toContain('wake.status')
    expect(USED_METHODS).toContain('wake.start')
    const composer = readSrc('src/renderer/chat/Composer.tsx')
    expect(composer).not.toContain('Hermes has seen no microphone')
    expect(composer).not.toContain('voice.toggle')
    expect(composer).toContain('data-start-voice-btn')
    expect(composer).toContain("openSettings('voice', 'conversation')")
    expect(VOICE_FIELD_PRESETS['tts.gemini.voice']).toContain('Kore')
  })
})
