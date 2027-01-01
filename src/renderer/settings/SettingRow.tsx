import { Check, ChevronDown, KeyRound, Plus, Search, X } from 'lucide-react'
import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { create } from 'zustand'
import { useTwoClick } from '../ui/twoClick'
import { explain, SOURCE_NOTE, unitOf } from '../../shared/help'
import {
  AUX_EFFORT_OPTIONS, brief, cannotReset, fromDraft, isEffortField, isModelField, isPlainList, isProviderField, isRouteListField,
  parseRouteList, PERSONALITY_CHOICES, type RouteEntry, routeListIncomplete, routeProviderFor, rowNotice, type SettingField, toDraft
} from '../../shared/settings'
import type { RealProfiles } from '../../shared/types'
import { ModelPicker, useModelCatalog } from '../chat/ModelMenus'
import { alignModelForProvider, findProvider, platforms } from '../chat/models'
import { OPENAI_SPEECH_ONLY_VOICES, OPENAI_TTS1_VOICES, VOICE_FIELD_PRESETS, VOICE_PRESET_NOTES } from '../chat/voicePrefs'
import { useConnection, useGatewayEpoch } from '../shell/ConnectionBanner'
import { GlassSelect } from '../ui/GlassSelect'
import { menuKeys, panelPlace } from '../ui/Menu'
import { Tip } from '../ui/Tip'
import { useSettings } from './useSettings'

export interface ElevenlabsVoiceItem { voice_id: string; name: string; label: string }

/** Cached live ElevenLabs voices fetched server-side through Hermes (`/api/audio/elevenlabs/voices`), refreshed on gateway restart or API key save. */
export const useElevenlabsVoices = create<{
  voices: ElevenlabsVoiceItem[]
  available: boolean
  loaded: boolean
  load(force?: boolean): Promise<void>
}>((set, get) => ({
  voices: [],
  available: false,
  loaded: false,
  load: async (force = false) => {
    if (!force && get().loaded) return
    const fn = window.settings?.elevenlabsVoices
    if (typeof fn !== 'function') return
    try {
      const res = await fn(force)
      const voices = Array.isArray(res?.voices) ? res.voices : []
      // Only lock `loaded` when Hermes actually answered with an available integration (avoids caching a pre-connect empty response).
      set({ available: res?.available === true, voices, loaded: res?.available === true && voices.length > 0 })
    } catch {
      set({ available: false, voices: [], loaded: false })
    }
  }
}))

export interface SliderSpec {
  min: number; max: number; step: number; fallback: number
  low: string; high: string
  format(value: number): string
}

const pct = (v: number) => `${Math.round(v * 100)}%`
const rate = (v: number) => `${v.toFixed(2)}×`

/** Bounded voice-tuning sliders rendered in place of raw number boxes on `SettingRow`. */
export const SLIDER_SPECS: Record<string, SliderSpec> = {
  'tts.elevenlabs.stability': { min: 0, max: 1, step: 0.05, fallback: 0.5, low: 'More expressive', high: 'More consistent', format: pct },
  'tts.elevenlabs.similarity_boost': { min: 0, max: 1, step: 0.05, fallback: 0.75, low: 'Low', high: 'High', format: pct },
  'tts.elevenlabs.style': { min: 0, max: 1, step: 0.05, fallback: 0, low: 'None (fastest)', high: 'Exaggerated', format: pct },
  'tts.elevenlabs.speed': { min: 0.7, max: 1.2, step: 0.05, fallback: 1, low: '0.70× slower', high: '1.20× faster', format: rate }
}

const clampSlider = (min: number, max: number, n: number) => Math.round(Math.max(min, Math.min(max, n)) * 100) / 100

/** Bounded range slider for voice-tuning numbers: updates smoothly while dragging and commits once on release or pause. */
function NumericSlider({ spec, value, disabled, label, writeFailed, onCommit }: {
  spec: SliderSpec; value: number; disabled: boolean; label: string; writeFailed?: boolean; onCommit(next: number): void
}) {
  const [local, setLocal] = useState(() => clampSlider(spec.min, spec.max, value))
  const pending = useRef<number | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const commitRef = useRef(onCommit)
  commitRef.current = onCommit

  useEffect(() => {
    setLocal(clampSlider(spec.min, spec.max, value))
    pending.current = null
    if (timer.current) { clearTimeout(timer.current); timer.current = null }
  }, [value, spec.min, spec.max, writeFailed])

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])

  const flush = () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null }
    if (pending.current !== null && pending.current !== clampSlider(spec.min, spec.max, value)) {
      const next = pending.current
      pending.current = null
      commitRef.current(next)
    } else {
      pending.current = null
    }
  }

  return (
    <div className="flex items-start gap-3" data-setting-slider>
      <div className="min-w-0 flex-1 space-y-1">
        <input
          type="range"
          min={spec.min}
          max={spec.max}
          step={spec.step}
          value={local}
          disabled={disabled}
          aria-label={label}
          aria-valuetext={spec.format(local)}
          className="block h-4 w-full accent-[var(--ac)]"
          onChange={e => {
            const next = clampSlider(spec.min, spec.max, Number(e.target.value))
            setLocal(next)
            pending.current = next
            if (timer.current) clearTimeout(timer.current)
            timer.current = setTimeout(flush, 180)
          }}
          onPointerUp={flush}
          onKeyUp={flush}
          onBlur={flush}
        />
        <div className="flex items-center justify-between text-xs text-tx3">
          <span>{spec.low}</span>
          <span>{spec.high}</span>
        </div>
      </div>
      <span className="num w-12 shrink-0 text-right text-xs leading-4 text-tx">{spec.format(local)}</span>
    </div>
  )
}

const TYPE_WORDS: Record<SettingField['type'], string> = { string: 'Text', number: 'Number', boolean: 'On or off', select: 'One of a list', list: 'List', json: 'Mapping, edited as JSON' }

/** Glass combobox for open-world voice/model/voice-id fields: always shows every preset when opened (never hiding options
 *  behind Chromium's `<datalist>` pre-fill filter), supports inline filtering on long lists (e.g. 30 Gemini voices), and still
 *  accepts any custom typed ID via Enter or Save. */
function PresetCombobox({ draft, stored, presets, labels, disabled, label, placeholder, onChange, onPick, onSave, onRevert }: {
  draft: string; stored: string; presets: readonly string[]; labels?: Record<string, string>; disabled: boolean; label: string; placeholder: string
  onChange(next: string): void; onPick(value: string): void; onSave(): void; onRevert(): void
}) {
  const [place, setPlace] = useState<CSSProperties | null>(null)
  const [filter, setFilter] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const open = place !== null

  const close = () => { setPlace(null); setFilter('') }
  const toggle = () => {
    if (disabled) return
    if (open || !box.current) return close()
    const rect = box.current.getBoundingClientRect()
    const view = { width: window.innerWidth, height: window.innerHeight }
    const openUp = rect.bottom + 260 > view.height && rect.top > view.height - rect.bottom
    const hasNotes = Boolean(labels) || presets.some(opt => Boolean(VOICE_PRESET_NOTES[opt]))
    setPlace(panelPlace(rect, view, Math.max(rect.width, hasNotes ? 400 : 280), openUp, 'left'))
  }

  useEffect(() => {
    if (!open) return
    if (presets.length > 6) requestAnimationFrame(() => searchRef.current?.focus())
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    const onDown = (e: MouseEvent) => { const t = e.target as Node; if (!box.current?.contains(t) && !panel.current?.contains(t)) close() }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onDown)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
    }
  }, [open, presets.length])

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return presets
    return presets.filter(opt =>
      opt.toLowerCase().includes(q)
      || (labels?.[opt] ?? '').toLowerCase().includes(q)
      || (VOICE_PRESET_NOTES[opt] ?? '').toLowerCase().includes(q)
    )
  }, [presets, labels, filter])

  return (
    <div ref={box} className="relative flex items-center" data-preset-combobox>
      <input
        className="input w-full !py-1.5 !pr-9 text-sm"
        type="text"
        value={draft}
        disabled={disabled}
        spellCheck={false}
        aria-label={label}
        placeholder={placeholder}
        onChange={e => onChange(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') onSave(); if (e.key === 'Escape') onRevert() }}
      />
      <button
        type="button"
        className="icon-btn absolute right-1 !h-7 !w-7 text-tx3 hover:text-tx"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Browse ${label} presets (${presets.length})`}
        title={`Browse all ${presets.length} presets for ${label}`}
        onClick={toggle}
      >
        <ChevronDown size={14} strokeWidth={1.6} className={open ? 'rotate-180 transition-transform' : 'transition-transform'} />
      </button>
      {place ? createPortal(
        <div ref={panel} role="menu" aria-label={`${label} presets`} data-preset-menu className="menu-panel no-drag z-[110] flex max-h-[280px] flex-col p-1.5" style={place} onKeyDown={e => menuKeys(e, close)}>
          {presets.length > 6 ? (
            <label className="mb-1 flex items-center gap-1.5 rounded bg-well px-2 py-1 text-xs">
              <Search size={12} strokeWidth={1.6} className="shrink-0 text-tx3" />
              <input ref={searchRef} className="w-full bg-transparent text-xs text-tx outline-none placeholder:text-tx3"
                placeholder={`Filter ${presets.length} presets...`} value={filter} onChange={e => setFilter(e.target.value)} aria-label={`Filter ${label}`} />
              {filter ? <button type="button" className="text-tx3 hover:text-tx" aria-label="Clear filter" onClick={() => setFilter('')}><X size={11} /></button> : null}
            </label>
          ) : null}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {filtered.length === 0 ? (
              <p className="px-2 py-2 text-xs text-tx3">No preset matches "{filter}". Type any custom value in the box and press Save.</p>
            ) : filtered.map(opt => {
              const active = opt === stored
              const friendly = labels?.[opt]
              const note = friendly ? opt : VOICE_PRESET_NOTES[opt]
              return (
                <button key={opt} type="button" role="menuitem" className={`menu-item ${active ? 'bg-tx/[0.08] text-tx' : ''}`}
                  onClick={() => { close(); onPick(opt) }}>
                  <span className={`${friendly ? '' : 'num '}min-w-0 flex-1 truncate`}>{friendly || opt}</span>
                  {note ? <span className={`${friendly ? 'num ' : ''}shrink-0 text-xs text-tx3`}>{note}</span> : null}
                  <span className="flex w-3.5 shrink-0 items-center justify-center">{active ? <Check size={13} strokeWidth={1.8} className="text-ac" /> : null}</span>
                </button>
              )
            })}
          </div>
        </div>,
        document.body
      ) : null}
    </div>
  )
}

// What points a route at one provider's own endpoint and key; none of it carries over to another provider.
const ROUTE_ENDPOINT_KEYS = ['base_url', 'api_key', 'api', 'key_env', 'api_key_env', 'api_mode', 'transport', 'reasoning_echo']

/** Structured editor for ordered `{ provider, model }` fallback lists, backed by the same JSON draft as the raw textarea. */
function FallbackRoutesEditor({ draft, disabled, onChange, onSave }: {
  draft: string; disabled: boolean; onChange(nextDraft: string): void; onSave(): void
}) {
  const options = useModelCatalog(s => s.options)
  const ensure = useModelCatalog(s => s.ensure)
  const [rawMode, setRawMode] = useState(false)
  useEffect(() => { ensure() }, [ensure])
  const offeredPlatforms = useMemo(() => platforms(options?.providers ?? []), [options])
  const providerLabels = useMemo(() => new Map(offeredPlatforms.map(p => [p.slug, p.name])), [offeredPlatforms])
  const slugs = useMemo(() => {
    const list = offeredPlatforms.map(p => p.slug)
    return list.includes('openrouter') ? list : ['openrouter', ...list]
  }, [offeredPlatforms])

  const parsed = useMemo(() => {
    try { return parseRouteList(draft.trim() ? JSON.parse(draft) : []) } catch { return null }
  }, [draft])

  if (rawMode || parsed === null) {
    return (
      <div className="flex flex-col gap-1.5">
        <textarea className="input num min-h-[72px] resize-y !py-1.5 text-xs" rows={Math.min(8, Math.max(3, draft.split('\n').length))}
          value={draft} disabled={disabled} spellCheck={false} aria-label="Fallback routes JSON" title="Edit the fallback routes as JSON. Nothing is stored until you save them (Ctrl+Enter)"
          onChange={e => onChange(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) onSave() }} />
        {parsed !== null ? <button type="button" className="btn btn-quiet self-start !h-6 !px-1.5 text-xs" onClick={() => setRawMode(false)}>Use model picker</button> : null}
      </div>
    )
  }

  const commit = (next: RouteEntry[]) => onChange(JSON.stringify(next, null, 2))
  const update = (index: number, patch: Partial<RouteEntry>) => commit(parsed.map((item, i) => (i === index ? { ...item, ...patch } : item)))
  const remove = (index: number) => commit(parsed.filter((_item, i) => i !== index))
  const add = () => commit([...parsed, { provider: options?.provider || 'openrouter', model: '' }])

  return (
    <div className="flex flex-col gap-2">
      {parsed.length === 0 ? <p className="text-xs text-tx3">No fallback models configured.</p> : parsed.map((entry, i) => {
        const matched = findProvider(offeredPlatforms, entry.provider)
        const provVal = matched?.slug ?? (entry.provider || 'openrouter')
        const providerChoices = provVal && !slugs.includes(provVal) ? [provVal, ...slugs] : slugs
        return (
          <div key={i} className="flex items-center gap-1.5">
            <span className="num w-4 shrink-0 text-xs text-tx3">{i + 1}.</span>
            <select className="input !h-8 w-[124px] shrink-0 !px-2 !py-1 text-xs" disabled={disabled} aria-label={`Fallback ${i + 1} provider`}
              value={provVal} onChange={e => {
                const nextProv = e.target.value
                // A row with no provider yet is only being completed, so it keeps what was written.
                const left = entry.provider ? Object.fromEntries(ROUTE_ENDPOINT_KEYS.map(k => [k, undefined])) : {}
                update(i, { ...left, provider: nextProv, model: alignModelForProvider(entry.model, matched, findProvider(offeredPlatforms, nextProv)) })
              }}>
              {providerChoices.map(slug => <option key={slug} value={slug}>{providerLabels.get(slug) ?? slug}</option>)}
            </select>
            <ModelPicker className="min-w-0 flex-1" value={entry.model} providerSlug={provVal} allowCustom disabled={disabled}
              title={entry.model ? `Pick another model for fallback ${i + 1}. It uses ${entry.model} now.` : `Pick the model for fallback ${i + 1}`} placeholder="Pick fallback model" onSelect={model => update(i, { model })} />
            <button type="button" className="icon-btn !h-7 !w-7 shrink-0" disabled={disabled} aria-label={`Remove fallback ${i + 1}`} title={`Remove fallback ${i + 1} from this list. It is stored when you press Save.`} onClick={() => remove(i)}>
              <X size={13} strokeWidth={1.5} />
            </button>
          </div>
        )
      })}
      <div className="flex items-center gap-2">
        <button type="button" className="btn !h-6 !px-2 text-xs" disabled={disabled} onClick={add}><Plus size={12} strokeWidth={1.6} />Add fallback</button>
        <button type="button" className="btn btn-quiet ml-auto !h-6 !px-1.5 text-xs" onClick={() => setRawMode(true)}>Edit JSON</button>
      </div>
    </div>
  )
}

/** What goes in an empty field, in words: the default when there is one, otherwise what kind of value is expected. */
export function placeholderFor(field: Pick<SettingField, 'key' | 'type' | 'value' | 'fallback'>): string {
  const leaf = field.key.split('.').pop() ?? ''
  if (field.type === 'list') return isPlainList(field.value) || field.value === null || field.value === undefined ? 'One entry per line' : 'JSON list'
  if (field.type === 'json') return 'JSON mapping'
  if (field.fallback !== null && field.fallback !== undefined && field.fallback !== '') return `Default: ${brief(field.fallback)}`
  if (leaf === 'model' || leaf.endsWith('_model')) return 'Model id, e.g. anthropic/claude-sonnet-5.5'
  if (leaf === 'provider') return 'auto, or a platform such as openrouter'
  if (/(^|_)url$/.test(leaf)) return 'https://...'
  if (/(^|_)(path|dir|cwd|file|root)$/.test(leaf)) return 'A folder or file path'
  if (field.type === 'number') return 'A number'
  return 'Empty'
}

const REAL_BROWSER = 'browser.real_profile_browser'
const REAL_PIN = 'browser.real_profile_pin'

/** Hermes's own list for the two real-profile rows, read again when either choice changes (its `error` speaks of the saved
 *  one). Null for every other row, and when Hermes cannot list them: the row then stays a text field. */
function useRealProfiles(key: string): RealProfiles | null {
  const wanted = key === REAL_BROWSER || key === REAL_PIN
  const choice = useSettings(s => (wanted ? JSON.stringify([REAL_BROWSER, REAL_PIN].map(k => s.fields.find(f => f.key === k)?.value)) : ''))
  const [data, setData] = useState<RealProfiles | null>(null)
  useEffect(() => {
    if (!wanted) return
    let on = true
    void window.settings?.realProfile?.().then(d => { if (on) setData(d?.supported && Array.isArray(d.browsers) ? d : null) }, () => {})
    return () => { on = false }
  }, [wanted, choice])
  return wanted ? data : null
}

/** Which browser, or which profile in it, Hermes borrows logins from. Only what a launch could use is offered. */
function RealProfileSelect({ field, data, label, disabled }: { field: SettingField; data: RealProfiles; label: string; disabled: boolean }) {
  const store = useSettings(s => s.set)
  const stored = (key: string) => String(useSettings.getState().fields.find(f => f.key === key)?.value ?? '')
  const value = String(field.value ?? '')
  const isBrowser = field.key === REAL_BROWSER
  const chosen = (isBrowser ? value : stored(REAL_BROWSER)).toLowerCase() || data.detected_default
  const active = data.browsers.find(b => b.key === chosen)
  const detected = data.browsers.find(b => b.key === data.detected_default)
  const lastUsed = active?.profiles.find(p => p.last_used)
  const options = isBrowser
    ? [{ value: '', label: detected ? `System default (${detected.label})` : 'System default' }, ...data.browsers.filter(b => b.installed && b.has_profile).map(b => ({ value: b.key, label: b.label }))]
    : [{ value: '', label: lastUsed ? `Last used (${lastUsed.name})` : 'Last used' }, ...(active?.profiles ?? []).map(p => ({ value: p.directory, label: p.name === p.directory ? p.name : `${p.name} (${p.directory})` }))]
  if (!options.some(o => o.value === value)) options.push({ value, label: `${value} (stored)` })
  // The launch refuses a choice it cannot use: the browser when none resolves, else the profile.
  const problem = data.error && isBrowser === !data.resolved_browser ? data.error : null
  const pick = async (next: string) => {
    await store(field.key, next)
    // A pinned profile names a folder inside one browser, so it never carries over to another.
    if (isBrowser && stored(REAL_PIN) && useSettings.getState().writes[field.key]?.state !== 'error') await store(REAL_PIN, '')
  }
  return (
    <>
      <GlassSelect label={label} value={value} disabled={disabled} options={options} onChange={v => void pick(v)} />
      {problem ? <p className="text-xs leading-5 text-ng">{problem}</p> : null}
    </>
  )
}

// A credential stored inside a side task's or a sub-agent's block is an override; the normal place for a key is the API keys page.
const isOverrideKey = (key: string) => /^(auxiliary|delegation|moa)\./.test(key)

/** One setting: what it is and what it does on the left, its control on the right. A switch or a choice is stored when
 *  clicked. Text, a number or a list is stored only on Enter or Save, never on leaving the field: every write changes
 *  Hermes's global configuration, so a half-typed value must not be stored by a stray click. */
export function SettingRow({ field, path }: { field: SettingField; path?: string }) {
  const fields = useSettings(s => s.fields)
  const write = useSettings(s => s.writes[field.key])
  const store = useSettings(s => s.set)
  const reset = useSettings(s => s.reset)
  const setPage = useSettings(s => s.setPage)
  const options = useModelCatalog(s => s.options)
  const ensureCatalog = useModelCatalog(s => s.ensure)
  const stored = toDraft(field)
  const [draft, setDraft] = useState(stored)
  const twoClick = useTwoClick()
  const confirming = twoClick.armed === field.key
  // The draft follows the stored value when that changes; another setting's write leaves what is being typed here alone.
  useEffect(() => setDraft(stored), [stored])

  const saving = write?.state === 'saving'
  const editable = field.known && !field.secret
  const sliderSpec = editable && field.type === 'number' ? SLIDER_SPECS[field.key] : undefined
  const dirty = !sliderSpec && draft !== stored
  const parsed = dirty ? fromDraft(field, draft) : null
  const modelControl = editable && field.type === 'string' && isModelField(field.key)
  const providerControl = editable && field.type === 'string' && isProviderField(field.key)
  const effortControl = editable && (field.type === 'select' || field.type === 'string') && isEffortField(field.key)
  const personalityControl = editable && field.key === 'display.personality' && field.type === 'string'
  const routeListControl = editable && field.type === 'list' && isRouteListField(field.key)
  const multiline = field.type === 'list' || field.type === 'json'
  const problem = parsed && 'problem' in parsed ? parsed.problem
    : routeListControl && parsed && 'value' in parsed && routeListIncomplete(parseRouteList(parsed.value)) ? 'Every fallback route needs a model' : null
  const save = () => { if (parsed && 'value' in parsed && !problem && !saving) void store(field.key, parsed.value) }
  const notice = rowNotice({ saving, dirty, problem, write })
  const help = explain(field.key, field.description)
  const unit = unitOf(field.key)
  const realProfiles = useRealProfiles(field.key)
  useEffect(() => { if (providerControl) ensureCatalog() }, [providerControl, ensureCatalog])
  const offeredPlatforms = useMemo(() => (providerControl ? platforms(options?.providers ?? []) : []), [providerControl, options])
  const providerLabels = useMemo(() => new Map(offeredPlatforms.map(p => [p.slug, p.name])), [offeredPlatforms])
  const providerSelectValue = useMemo(() => {
    const current = String(field.value ?? '')
    return findProvider(offeredPlatforms, current)?.slug ?? current
  }, [offeredPlatforms, field.value])
  const providerChoices = useMemo(() => {
    if (!providerControl) return []
    const base = field.key.startsWith('auxiliary.') ? ['auto'] : ['']
    const slugs = offeredPlatforms.map(p => p.slug)
    const all = [...new Set([...base, 'openrouter', ...slugs])]
    return providerSelectValue && !all.includes(providerSelectValue) ? [providerSelectValue, ...all] : all
  }, [providerControl, field.key, providerSelectValue, offeredPlatforms])
  const effortChoices = useMemo(() => {
    const base = field.options?.length ? field.options : [...AUX_EFFORT_OPTIONS]
    const current = String(field.value ?? '')
    return current && !base.includes(current) ? [current, ...base] : base
  }, [field.options, field.value])
  const isElevenlabsVoice = field.key === 'tts.elevenlabs.voice_id'
  const gatewayState = useConnection().state
  const gatewayEpoch = useGatewayEpoch()
  const elevenlabsVoices = useElevenlabsVoices(s => s.voices)
  const loadElevenlabsVoices = useElevenlabsVoices(s => s.load)
  useEffect(() => {
    if (isElevenlabsVoice && gatewayState === 'ready') void loadElevenlabsVoices(gatewayEpoch > 1)
  }, [isElevenlabsVoice, gatewayState, gatewayEpoch, loadElevenlabsVoices])
  const elevenlabsLabels = useMemo(() => {
    if (!isElevenlabsVoice || !elevenlabsVoices.length) return undefined
    return Object.fromEntries(elevenlabsVoices.map(v => [v.voice_id, v.label]))
  }, [isElevenlabsVoice, elevenlabsVoices])
  const voicePresets = useMemo(() => {
    if (isElevenlabsVoice) return elevenlabsVoices.length ? elevenlabsVoices.map(v => v.voice_id) : null
    const presets = VOICE_FIELD_PRESETS[field.key]
    if (!presets) return null
    const saved = String(field.value ?? '')
    if (field.options?.length) return presets.filter(v => field.options!.includes(v) || v === saved)
    if (field.key === 'tts.gemini.model') {
      const schemaDefault = String(fields.find(f => f.key === 'tts.gemini.model')?.fallback ?? '')
      if (schemaDefault && !/gemini-3\.8/i.test(schemaDefault)) return presets.filter(v => !/gemini-3\.8/i.test(v) || v === saved)
    }
    if (field.key === 'tts.openai.voice') {
      const oaiModel = String(fields.find(f => f.key === 'tts.openai.model')?.value ?? '')
      if (oaiModel === 'tts-1' || oaiModel === 'tts-1-hd') return presets.filter(v => OPENAI_TTS1_VOICES.has(v))
      if (oaiModel.startsWith('gpt-realtime')) return presets.filter(v => !OPENAI_SPEECH_ONLY_VOICES.has(v))
    }
    return presets
  }, [isElevenlabsVoice, elevenlabsVoices, field.key, field.value, field.options, fields])
  const selectOptions = useMemo(() => {
    const opts = [...(field.options ?? [])]
    // Managed speech is a valid selection even when the schema lists only direct providers.
    if (field.key === 'tts.provider' && !opts.includes('deepinfra')) opts.push('deepinfra')
    if ((field.key === 'tts.provider' || field.key === 'stt.provider') && !opts.includes('nous')) opts.push('nous')
    return opts
  }, [field.key, field.options])

  return (
    <div className="set-row flex flex-wrap items-start gap-x-8 gap-y-2" data-setting={field.key} data-changed={field.changed && editable ? 'true' : undefined}>
      <div className="min-w-[240px] flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-sm font-medium text-tx">{help.label}</span>
          <Tip label={`About ${help.label}`}>
            <span className="block text-sm font-medium text-tx">{help.label}</span>
            {help.text ? <span className="mt-1 block">{help.text}</span> : null}
            <span className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">
              <span className="text-tx3">Key</span><span className="num break-all text-tx">{field.key}</span>
              <span className="text-tx3">Value</span><span>{TYPE_WORDS[field.type]}{unit ? `, in ${unit}` : ''}</span>
              {!field.secret ? <><span className="text-tx3">Default</span><span className="num break-all">{field.fallback === null || field.fallback === undefined ? 'none' : sliderSpec && typeof field.fallback === 'number' ? sliderSpec.format(field.fallback) : brief(field.fallback)}</span></> : null}
              {field.options?.length ? <><span className="text-tx3">Choices</span><span className="num break-all">{field.options.map(o => o || 'not set').join(', ')}</span></> : null}
            </span>
            <span className="mt-2 block text-tx3">{SOURCE_NOTE[help.source]}</span>
          </Tip>
          {field.changed && editable ? <span className="set-chip bg-ac/10 text-ac">Changed</span> : null}
          {!field.known ? <span className="set-chip bg-sf3 text-tx3">Read only</span> : null}
        </div>
        {/* A long key breaks after a dot or an underscore, never mid-word: breaking anywhere left a single letter on its own line. */}
        <div className="num mt-0.5 text-xs text-tx3 [overflow-wrap:anywhere]" data-key>{path ? `${path} · ` : ''}{field.key.split(/(?<=[._])/).map((part, i) => <span key={i}>{part}<wbr /></span>)}</div>
        {help.text ? <p className="mt-1.5 text-xs leading-5 text-tx2">{help.text}</p> : null}
      </div>
      <div className={`flex max-w-full flex-col gap-1.5 ${routeListControl ? 'w-[440px]' : 'w-[360px]'}`}>
        {field.secret ? (
          isOverrideKey(field.key) ? (
            <div className="flex flex-col items-start gap-1.5">
              <p className="text-xs leading-5 text-tx2">{field.hasValue ? 'A separate key is stored for this one.' : 'No separate key. It uses the key saved for its platform.'}</p>
              <button type="button" className="btn btn-quiet !h-6 !px-1.5 text-xs" onClick={() => setPage('providers', 'keys')}><KeyRound size={13} strokeWidth={1.6} />Manage keys on Providers</button>
            </div>
          ) : <p className="text-xs leading-5 text-tx2">{field.hasValue ? 'A credential is stored.' : 'No credential stored.'} It is never shown here. This window cannot edit it: change it through Hermes (<code className="num">hermes config set</code>).</p>
        ) : !field.known ? (
          <>
            <code className="num block max-h-24 overflow-y-auto break-all rounded-sm bg-sunk px-2 py-1 text-xs text-tx2">{brief(field.value)}</code>
            <p className="text-xs leading-5 text-tx3">Hermes does not describe this value, so it is not edited here. To change it, use Hermes itself (<code className="num">hermes config set</code>).</p>
          </>
        ) : field.type === 'boolean' ? (
          <button type="button" role="switch" aria-checked={field.value === true} aria-label={help.label} disabled={saving} title={saving ? 'Hermes is storing the change' : `${field.value === true ? 'Turn off' : 'Turn on'} this setting. It is stored in Hermes at once.`}
            className="flex h-7 w-fit items-center gap-2 text-sm text-tx2 disabled:opacity-60" onClick={() => void store(field.key, field.value !== true)}>
            <span className={`relative inline-flex h-[18px] w-8 shrink-0 rounded-full transition-colors ${field.value === true ? 'bg-ac' : 'bg-sf4'}`}>
              <span className={`absolute top-[3px] h-3 w-3 rounded-full transition-[left] ${field.value === true ? 'left-[17px] bg-aci' : 'left-[3px] bg-tx3'}`} />
            </span>
            {field.value === true ? 'On' : 'Off'}
          </button>
        ) : modelControl ? (
          <ModelPicker className="w-full" value={String(field.value ?? '')} providerSlug={routeProviderFor(field.key, fields)}
            allowCustom clearLabel={field.key === 'model' ? undefined : 'Inherit main model (auto)'}
            disabled={saving} title="Pick the model for this setting. It is stored as soon as you pick it." placeholder={field.key === 'model' ? 'Pick default model' : 'Inherit main model'}
            onSelect={id => { if (id !== String(field.value ?? '')) void store(field.key, id) }} />
        ) : providerControl ? (
          <GlassSelect
            label={help.label}
            value={providerSelectValue}
            disabled={saving}
            options={providerChoices.map(option => ({
              value: option,
              label: option === '' ? 'Inherit main platform' : option === 'auto' ? 'auto (main platform)' : (providerLabels.get(option) ?? option)
            }))}
            onChange={v => void store(field.key, v)}
          />
        ) : effortControl ? (
          <GlassSelect
            label={help.label}
            value={String(field.value ?? '')}
            disabled={saving}
            options={effortChoices.map(opt => ({
              value: opt,
              label: opt === '' ? 'Not set (inherit default)' : opt
            }))}
            onChange={v => void store(field.key, v)}
          />
        ) : personalityControl ? (
          <GlassSelect
            label={help.label}
            value={String(field.value ?? '')}
            disabled={saving}
            options={[...new Set([String(field.value ?? ''), ...PERSONALITY_CHOICES])].map(opt => ({
              value: opt,
              label: opt === '' ? 'Default (neutral)' : opt
            }))}
            onChange={v => void store(field.key, v)}
          />
        ) : field.type === 'select' ? (
          <GlassSelect
            label={help.label}
            value={String(field.value ?? '')}
            disabled={saving}
            options={[
              ...(selectOptions.includes(String(field.value ?? '')) ? [] : [{ value: String(field.value ?? ''), label: `${brief(field.value)} (stored)` }]),
              ...selectOptions.map(option => ({ value: option, label: option === '' ? 'Not set' : option }))
            ]}
            onChange={v => void store(field.key, v)}
          />
        ) : realProfiles ? (
          <RealProfileSelect field={field} data={realProfiles} label={help.label} disabled={saving} />
        ) : routeListControl ? (
          <FallbackRoutesEditor draft={draft} disabled={saving} onChange={setDraft} onSave={save} />
        ) : sliderSpec ? (
          <NumericSlider
            spec={sliderSpec}
            value={typeof field.value === 'number' && Number.isFinite(field.value) ? field.value : sliderSpec.fallback}
            disabled={saving}
            label={help.label}
            writeFailed={write?.state === 'error'}
            onCommit={next => { if (!saving) void store(field.key, next) }}
          />
        ) : multiline ? (
          <textarea className="input num min-h-[72px] resize-y !py-1.5 text-xs" rows={Math.min(8, Math.max(3, draft.split('\n').length))} value={draft} disabled={saving} spellCheck={false}
            aria-label={help.label} placeholder={placeholderFor(field)} onChange={e => setDraft(e.target.value)}
            onKeyDown={e => { if (e.key === 'Escape') setDraft(stored) }} />
        ) : (
          <>
            <div className="relative">
              {voicePresets ? (
                <PresetCombobox
                  draft={draft}
                  stored={stored}
                  presets={voicePresets}
                  labels={elevenlabsLabels}
                  disabled={saving}
                  label={help.label}
                  placeholder={placeholderFor(field)}
                  onChange={setDraft}
                  onPick={val => { setDraft(val); if (val !== stored && !saving) void store(field.key, val) }}
                  onSave={save}
                  onRevert={() => setDraft(stored)}
                />
              ) : (
                <input className={`input !py-1.5 text-sm ${unit ? '!pr-14' : ''}`} type="text" inputMode={field.type === 'number' ? 'decimal' : 'text'} value={draft} disabled={saving} spellCheck={false}
                  aria-label={help.label} placeholder={placeholderFor(field)} onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setDraft(stored) }} />
              )}
              {unit ? <span className="num pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-tx3">{unit}</span> : null}
            </div>
            {elevenlabsLabels && elevenlabsLabels[draft] ? (
              <div className="text-xs text-tx2">{elevenlabsLabels[draft]}</div>
            ) : null}
          </>
        )}
        {editable ? (
          <div className="flex min-h-[20px] flex-wrap items-center gap-2">
            {dirty && !modelControl && !providerControl && !effortControl ? (
              <>
                <button type="button" className="btn btn-primary !h-6 text-xs" disabled={Boolean(problem) || saving}
                  title={saving ? 'Hermes is storing the value' : problem ? `Cannot store this yet: ${problem}` : routeListControl ? 'Store these fallback routes in Hermes' : multiline ? 'Store this value in Hermes' : 'Store this value in Hermes (Enter)'} onClick={save}>Save</button>
                <button type="button" className="btn btn-quiet !h-6 text-xs" disabled={saving} title={routeListControl ? 'Put back the value stored in Hermes' : 'Put back the value stored in Hermes (Esc)'} onClick={() => setDraft(stored)}>Revert</button>
              </>
            ) : null}
            {notice?.kind === 'saving' ? <span className="num text-xs text-tx3" role="status">Saving...</span>
              : notice?.kind === 'error' ? <span className="text-xs text-rk" role="alert">Not saved: {notice.text}</span>
                : notice?.kind === 'problem' ? <span className="text-xs text-rk" role="alert">{notice.text}</span>
                  : notice?.kind === 'unsaved' ? <span className="text-xs text-tx3">Not stored yet{multiline || routeListControl ? '' : '. Enter saves'}</span>
                    : notice?.kind === 'saved' ? <span className="num text-xs text-ps" role="status">Saved</span>
                      : field.changed ? <span className="num text-xs text-tx3">{field.fallback === null ? 'Hermes has no default' : field.fallback === '' ? 'Default: not set' : `Default: ${sliderSpec && typeof field.fallback === 'number' ? sliderSpec.format(field.fallback) : brief(field.fallback)}`}</span> : null}
            {field.changed && !dirty && !saving && !cannotReset(field.key, fields) ? (
              // Two clicks: a reset removes the stored value from Hermes's configuration, and a hand-built list cannot be undone.
              <button type="button" className={`btn btn-quiet ml-auto !h-6 text-xs ${confirming ? '!text-rk' : ''}`}
                title={confirming ? (field.fallback === null ? 'Click again to remove the stored value from Hermes. The value you set is lost.' : 'Click again to reset it now. The value you set is lost.')
                  : field.fallback === null ? "Remove this value from Hermes's config. Takes a second click." : "Put this setting back to Hermes's default. Takes a second click."}
                onClick={() => { if (twoClick.confirm(field.key)) void reset(field.key) }}>
                {confirming ? 'Click again to confirm' : field.fallback === null ? 'Remove stored value' : 'Reset to default'}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}