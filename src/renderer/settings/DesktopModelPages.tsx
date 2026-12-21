import { ArrowUpRight, ChevronDown, ChevronRight, Plus, ShieldCheck, SlidersHorizontal, Star, Trash2, Zap } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AUX_ROUTE_GROUPS, auxTaskDetail } from '../../shared/help'
import {
  AUX_EFFORT_OPTIONS, nativeProviderForModel, pinnedProviderRoutes, routeProviderFor, type SettingField, subgroups
} from '../../shared/settings'
import { ModelPicker, ThinkingPicker, useModelCatalog } from '../chat/ModelMenus'
import { useRapidAsk } from '../chat/useRapidAsk'
import { alignModelForProvider, clampEffort, effortsFor, findProvider, platforms } from '../chat/models'
import { useGatewayEpoch } from '../shell/ConnectionBanner'
import { GlassSelect } from '../ui/GlassSelect'
import { ipcMessage } from '../ui/ipcMessage'
import { useTwoClick } from '../ui/twoClick'
import { SettingRow } from './SettingRow'
import { useSettings } from './useSettings'

const AUX_ORDER = ['provider', 'model', 'reasoning_effort', 'timeout', 'base_url', 'api_key']
const auxRank = (k: string) => { const i = AUX_ORDER.indexOf(k.split('.').pop() ?? ''); return i < 0 ? AUX_ORDER.length : i }
const DELEGATION_CORE = ['delegation.provider', 'delegation.model', 'delegation.reasoning_effort', 'delegation.fallback_providers', 'delegation.max_concurrent_children', 'delegation.max_iterations', 'delegation.child_timeout_seconds']
const changedIn = (fields: SettingField[]) => fields.filter(f => f.changed && f.known && !f.secret).length

function FieldCard({ title, blurb, badge, fields, extra }: {
  title: string; blurb?: string; badge?: string; fields: SettingField[]; extra?: React.ReactNode
}) {
  const changed = changedIn(fields)
  return (
    <section className="set-card" aria-label={title}>
      <div className="set-card-head">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-medium text-tx">{title}</h3>
            {badge ? <span className="set-chip bg-sf3 text-tx2">{badge}</span> : null}
          </div>
          {blurb ? <p className="mt-1 text-xs leading-5 text-tx2">{blurb}</p> : null}
        </div>
        <span className="num shrink-0 pt-0.5 text-xs text-tx3">{fields.length} settings{changed ? <span className="text-ac">, {changed} changed</span> : null}</span>
      </div>
      {fields.map(f => <SettingRow key={f.key} field={f} />)}
      {extra}
    </section>
  )
}

function RapidAskSettingsCard() {
  const loaded = useRapidAsk(s => s.loaded)
  const settings = useRapidAsk(s => s.settings)
  const load = useRapidAsk(s => s.load)
  const saveSettings = useRapidAsk(s => s.saveSettings)
  const openWindow = useRapidAsk(s => s.openWindow)
  const options = useModelCatalog(s => s.options)
  const catalog = useModelCatalog(s => s.catalog)
  const offered = useMemo(() => platforms(options?.providers ?? []), [options])
  const openRouterPlatform = useMemo(() => findProvider(offered, 'openrouter'), [offered])

  const [promptDraft, setPromptDraft] = useState(settings.systemPrompt)
  const [status, setStatus] = useState<string | null>(null)

  useEffect(() => { if (!loaded) void load() }, [loaded, load])
  useEffect(() => { setPromptDraft(settings.systemPrompt) }, [settings.systemPrompt])

  const flash = (msg: string) => {
    setStatus(msg)
    setTimeout(() => setStatus(cur => (cur === msg ? null : cur)), 2000)
  }

  const pickModel = (nextModel: string) => {
    if (!nextModel) return
    const efforts = effortsFor(nextModel, openRouterPlatform, catalog)
    const nextEffort = efforts.length === 0
      ? ''
      : settings.effort
        ? clampEffort(settings.effort, efforts) ?? efforts[0]
        : efforts[0]
    void saveSettings({ model: nextModel, effort: nextEffort }).then(() => flash('Saved Rapid Response model')).catch(() => {})
  }

  const promptDirty = promptDraft.trim() !== settings.systemPrompt.trim()

  return (
    <section className="set-card" aria-label="Rapid Response Model" data-rapid-ask-settings>
      <div className="set-card-head">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Zap size={15} strokeWidth={1.7} className="shrink-0 text-ac" aria-hidden="true" />
            <h3 className="text-base font-medium text-tx">Rapid Response</h3>
            <span className="set-chip bg-ac/15 text-ac">Direct OpenRouter</span>
          </div>
          <p className="mt-1 text-xs leading-5 text-tx2">
            Default model, thinking level, and behavior for the floating Rapid Response window (lightning button right of Prompt Library, or Ctrl+Shift+Q). Bypasses Hermes skills, tools, and your main session cache while keeping its own saved tabs.
          </p>
        </div>
        <button type="button" className="btn btn-quiet !h-7 shrink-0 text-xs" onClick={openWindow}>
          Open window
        </button>
      </div>

      <div className="set-row flex flex-wrap items-start gap-x-8 gap-y-2.5" data-setting="rapid-ask.model">
        <div className="min-w-[240px] flex-1">
          <span className="text-sm font-medium text-tx">Default Model &amp; Thinking Level</span>
          <p className="mt-1 text-xs leading-5 text-tx2">
            New Rapid Response tabs start on this OpenRouter model and thinking level. You can still override either per tab inside the popup.
          </p>
          <div className="num mt-1 text-xs text-tx3">
            {settings.model}{settings.effort ? ` · thinking: ${settings.effort}` : ''}
          </div>
        </div>
        <div className="flex w-[420px] max-w-full flex-col gap-2">
          <div className="flex items-center gap-2">
            <ModelPicker
              className="min-w-0 flex-1"
              value={settings.model}
              providerSlug="openrouter"
              allowCustom
              title="Pick the default OpenRouter model for Rapid Response tabs"
              placeholder="Select Rapid Response model"
              onSelect={pickModel}
            />
            <ThinkingPicker
              align="right"
              model={settings.model}
              providerSlug="openrouter"
              value={settings.effort}
              title="Default thinking level for Rapid Response"
              onSelect={level => { void saveSettings({ effort: level }).then(() => flash('Saved thinking level')).catch(() => {}) }}
            />
          </div>
          {status ? <span className="text-xs text-ps" role="status">{status}</span> : null}
        </div>
      </div>

      <div className="set-row flex flex-wrap items-center justify-between gap-4" data-setting="rapid-ask.policy">
        <div className="min-w-[240px] flex-1">
          <span className="text-sm font-medium text-tx">Respect OpenRouter Routing Policy</span>
          <p className="mt-1 text-xs leading-5 text-tx2">
            Pin requests for models in your OpenRouter routing policy strictly to their first-party native provider.
          </p>
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-xs text-tx">
          <input
            type="checkbox"
            checked={settings.enforcePolicy}
            onChange={e => { void saveSettings({ enforcePolicy: e.target.checked }).then(() => flash('Saved routing policy')).catch(() => {}) }}
          />
          <span>{settings.enforcePolicy ? 'Enabled' : 'Disabled'}</span>
        </label>
      </div>

      <div className="set-row flex flex-wrap items-start gap-x-8 gap-y-2.5" data-setting="rapid-ask.system">
        <div className="min-w-[240px] flex-1">
          <span className="text-sm font-medium text-tx">System Prompt</span>
          <p className="mt-1 text-xs leading-5 text-tx2">
            Short standalone instruction prepended to Rapid Response tabs (kept lean so answers stay fast and inexpensive).
          </p>
        </div>
        <div className="flex w-[420px] max-w-full flex-col gap-2">
          <textarea
            rows={2}
            className="input resize-y text-xs leading-5"
            aria-label="Rapid Response system prompt"
            value={promptDraft}
            onChange={e => setPromptDraft(e.target.value)}
          />
          <div className="flex items-center gap-2">
            {promptDirty ? (
              <>
                <button
                  type="button"
                  className="btn btn-primary !h-6 text-xs"
                  onClick={() => { void saveSettings({ systemPrompt: promptDraft.trim() }).then(() => flash('Saved system prompt')).catch(() => {}) }}
                >
                  Save prompt
                </button>
                <button
                  type="button"
                  className="btn btn-quiet !h-6 text-xs"
                  onClick={() => setPromptDraft(settings.systemPrompt)}
                >
                  Cancel
                </button>
              </>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  )
}

export function ModelMainSubpage({ fields }: { fields: SettingField[] }) {
  const reload = useSettings(s => s.load)
  const options = useModelCatalog(s => s.options)
  const catalog = useModelCatalog(s => s.catalog)
  const ensureCatalog = useModelCatalog(s => s.ensure)
  const restKeys = ['model_context_length', 'agent.reasoning_effort', 'agent.service_tier']
  const restFields = restKeys.map(k => fields.find(f => f.key === k)).filter((f): f is SettingField => Boolean(f))
  const providerFields = fields.filter(f => f.known && ['openrouter.', 'provider_routing.', 'prompt_caching.'].some(p => f.key.startsWith(p)))
  const pins = useMemo(() => pinnedProviderRoutes(fields), [fields])
  const currentModel = String(fields.find(f => f.key === 'model')?.value ?? '')
  const currentProvider = String(fields.find(f => f.key === 'model.provider')?.value ?? 'openrouter') || 'openrouter'
  const [provider, setProvider] = useState(currentProvider)
  const [model, setModel] = useState(currentModel)
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null)
  const [confirmMsg, setConfirmMsg] = useState<string | null>(null)

  useEffect(() => { setProvider(currentProvider) }, [currentProvider])
  useEffect(() => { setModel(currentModel) }, [currentModel])
  useEffect(() => { ensureCatalog() }, [ensureCatalog])
  const offeredPlatforms = useMemo(() => platforms(options?.providers ?? []), [options])
  const platformOptions = useMemo(() => offeredPlatforms.map(p => p.slug), [offeredPlatforms])
  const providerLabels = useMemo(() => new Map(offeredPlatforms.map(p => [p.slug, p.name])), [offeredPlatforms])
  const matchedProvider = findProvider(offeredPlatforms, provider)
  const providerValue = matchedProvider?.slug ?? provider

  const providersList = useMemo(() => {
    const base = new Set(['openrouter', 'anthropic', 'openai', 'google', 'nous', 'xai', 'deepseek', 'fireworks', ...platformOptions])
    if (providerValue) base.add(providerValue)
    return [...base].sort()
  }, [platformOptions, providerValue])

  const saveMain = async (nextProvider: string, nextModel: string, confirmExpensive = false) => {
    if (!nextModel.trim() || saving) return
    setSaving(true); setStatus(null); setConfirmMsg(null)
    try {
      const targetRow = findProvider(offeredPlatforms, nextProvider)
      const res = await window.settings.modelSet({
        scope: 'main', provider: targetRow?.slug ?? nextProvider, model: nextModel.trim(),
        ...(targetRow?.api_url ? { base_url: targetRow.api_url } : {}),
        ...(confirmExpensive ? { confirm_expensive_model: true } : {})
      })
      if (res?.confirm_required) {
        setConfirmMsg(String(res.confirm_message || 'This model selection requires confirmation.'))
        return
      }
      if (res?.ok === false) {
        setStatus({ ok: false, text: String(res.detail || res.message || 'Model assignment refused') })
        return
      }
      await reload(true)
      setStatus({ ok: true, text: 'Saved default model & provider' })
    } catch (err) {
      setStatus({ ok: false, text: ipcMessage(err) })
    } finally {
      setSaving(false)
    }
  }

  const currentProviderValue = findProvider(offeredPlatforms, currentProvider)?.slug ?? currentProvider
  const changed = providerValue !== currentProviderValue || model !== currentModel

  return (
    <div className="space-y-5">
      <section className="set-card" aria-label="Default Chat Model">
        <div className="set-card-head">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-medium text-tx">Default Chat Model</h3>
              <span className="set-chip num bg-sf3 text-tx2">Provider: {currentProvider}</span>
              {catalog?.models.length ? <span className="set-chip num bg-sf3 text-tx3">{catalog.models.length} OpenRouter models</span> : null}
            </div>
            <p className="mt-1 text-xs leading-5 text-tx2">Primary model and provider for new conversations, context window override, default thinking effort, and speed tier. Any auxiliary route left on auto inherits this model.</p>
          </div>
          <span className="num shrink-0 pt-0.5 text-xs text-tx3">{restFields.length + 2} settings</span>
        </div>
        <div className="set-row flex flex-wrap items-start gap-x-8 gap-y-2.5" data-setting="model">
          <div className="min-w-[240px] flex-1">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium text-tx">Default Model & Provider</span>
              {changed ? <span className="set-chip bg-ac/10 text-ac">Unsaved</span> : null}
            </div>
            <p className="mt-1 text-xs leading-5 text-tx2">Select both provider and model via Hermes's model switcher (`POST /api/model/set`). New sessions start on this route.</p>
            <div className="num mt-1 text-xs text-tx3">{currentProvider} · {currentModel || 'unset'}</div>
          </div>
          <div className="flex w-[420px] max-w-full flex-col gap-2">
            <div className="flex items-center gap-2">
              <select className="input !h-8 w-[140px] shrink-0 !px-2 !py-1 text-xs" aria-label="Default provider" value={providerValue} disabled={saving}
                onChange={e => {
                  const next = e.target.value
                  setProvider(next)
                  setModel(alignModelForProvider(model, matchedProvider, findProvider(offeredPlatforms, next)))
                }}>
                {providersList.map(p => <option key={p} value={p}>{providerLabels.get(p) ?? p}</option>)}
              </select>
              <ModelPicker className="min-w-0 flex-1" value={model} providerSlug={providerValue} allowCustom disabled={saving}
                title={model ? `Pick another default model. It is ${model} now. A change is saved at once unless you also changed the platform.` : 'Pick the default model'} placeholder="Select default model"
                onSelect={id => { setModel(id); if (id && providerValue === (findProvider(offeredPlatforms, currentProvider)?.slug ?? currentProvider)) void saveMain(providerValue, id) }} />
            </div>
            <div className="flex min-h-[20px] items-center gap-2">
              {changed ? (
                <>
                  <button type="button" className="btn btn-primary !h-6 text-xs" disabled={saving || !model.trim()} title={saving ? 'Hermes is saving the route' : !model.trim() ? 'Pick a model first' : 'Save this platform and model as the default for Hermes'} onClick={() => void saveMain(provider, model)}>
                    {saving ? 'Saving...' : 'Apply route'}
                  </button>
                  <button type="button" className="btn btn-quiet !h-6 text-xs" disabled={saving} onClick={() => { setProvider(currentProvider); setModel(currentModel) }}>Cancel</button>
                </>
              ) : null}
              {status ? <span className={`text-xs ${status.ok ? 'text-ps' : 'text-rk'}`} role="status">{status.text}</span> : null}
            </div>
            {confirmMsg ? (
              <div className="space-y-1.5 rounded-md bg-bg3 p-2.5 text-xs" role="alert">
                <p className="text-tx2">{confirmMsg}</p>
                <div className="flex items-center gap-2">
                  <button type="button" className="btn btn-primary !h-6 text-xs" disabled={saving} onClick={() => void saveMain(provider, model, true)}>Confirm &amp; apply</button>
                  <button type="button" className="btn btn-quiet !h-6 text-xs" disabled={saving} onClick={() => setConfirmMsg(null)}>Cancel</button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
        {restFields.map(f => <SettingRow key={f.key} field={f} />)}
      </section>
      <RapidAskSettingsCard />
      {pins.length > 0 ? (
        <section className="set-card" aria-label="OpenRouter native-provider pins">
          <details className="set-fold">
            <summary className="flex cursor-default select-none items-center gap-2 px-4 py-3 hover:bg-sf2">
              <ChevronRight size={14} className="set-caret shrink-0" />
              <ShieldCheck size={14} strokeWidth={1.5} className="shrink-0 text-ps" />
              <span className="text-sm font-medium text-tx">OpenRouter native-provider pins</span>
              <span className="text-xs text-tx3">Strict first-party endpoint whitelist (provider_routing.models)</span>
              <span className="num ml-auto shrink-0 text-xs text-tx3">{pins.length} models</span>
            </summary>
            <div className="bg-bg3 px-[18px] py-3">
              <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-1.5 text-xs">
                {pins.map(pin => (
                  <div key={pin.model} className="contents">
                    <dt className="num truncate text-tx2">{pin.model}</dt>
                    <dd className="num text-tx3">only: <span className="text-ps">{pin.only.join(', ')}</span></dd>
                  </div>
                ))}
              </dl>
            </div>
          </details>
        </section>
      ) : null}
      {providerFields.length > 0 ? (
        <FieldCard title="Provider & Caching Options" blurb="OpenRouter routing and prompt caching settings." fields={providerFields} />
      ) : null}
    </div>
  )
}

export function ModelFallbacksSubpage({ fields }: { fields: SettingField[] }) {
  const list = fields.filter(f => f.key === 'fallback_providers' || (f.known && f.key.startsWith('fallback.')))
  return (
    <FieldCard
      title="Fallback Models"
      blurb="Backup models tried in order when the main model hits rate limits (429), overload (529), server errors (503), or connection drops. Hermes restores the primary automatically once recovered."
      fields={list}
    />
  )
}

/** Editable auxiliary text-LLM route row (reused in Settings -> Model -> Auxiliary and Settings -> Voice). */
export function AuxTaskRow({ name, taskFields, allFields, compact = false }: {
  name: string; taskFields: SettingField[]; allFields: SettingField[]; compact?: boolean
}) {
  const store = useSettings(s => s.set)
  const reset = useSettings(s => s.reset)
  const writes = useSettings(s => s.writes)
  const options = useModelCatalog(s => s.options)
  const ensureCatalog = useModelCatalog(s => s.ensure)
  const [expanded, setExpanded] = useState(false)
  const twoClick = useTwoClick()

  useEffect(() => { ensureCatalog() }, [ensureCatalog])
  const offeredPlatforms = useMemo(() => platforms(options?.providers ?? []), [options])

  const detail = auxTaskDetail(name)
  const ordered = useMemo(() => [...taskFields].sort((a, b) => auxRank(a.key) - auxRank(b.key) || a.key.localeCompare(b.key)), [taskFields])
  const modelField = ordered.find(f => f.key.endsWith('.model'))
  const providerField = ordered.find(f => f.key.endsWith('.provider'))
  const effortField = ordered.find(f => f.key.endsWith('.reasoning_effort'))
  const changed = changedIn(ordered)
  const providerVal = typeof providerField?.value === 'string' ? providerField.value : 'auto'
  const matchedProv = findProvider(offeredPlatforms, providerVal)
  const providerSelectVal = !providerVal || providerVal === 'auto' || providerVal === 'main' ? 'auto' : (matchedProv?.slug ?? providerVal)
  const modelVal = typeof modelField?.value === 'string' ? modelField.value : ''
  const effortVal = typeof effortField?.value === 'string' ? effortField.value : ''
  const pickerProvider = modelField ? routeProviderFor(modelField.key, allFields) : 'openrouter'
  const activeWrite = ordered.map(f => writes[f.key]).find(w => w?.state === 'saving')
    ?? ordered.map(f => writes[f.key]).find(w => w?.state === 'error')
    ?? ordered.map(f => writes[f.key]).find(w => w?.state === 'saved')
  const saving = activeWrite?.state === 'saving'
  const effortChoices = effortVal && !(AUX_EFFORT_OPTIONS as readonly string[]).includes(effortVal) ? [effortVal, ...AUX_EFFORT_OPTIONS] : [...AUX_EFFORT_OPTIONS]
  const providerOptions = useMemo(() => {
    const items = [
      { value: 'auto', label: 'auto (main)' },
      ...offeredPlatforms.map(p => ({ value: p.slug, label: p.name }))
    ]
    if (!items.some(i => i.value === 'openrouter')) items.splice(1, 0, { value: 'openrouter', label: 'OpenRouter' })
    if (providerSelectVal && !items.some(i => i.value === providerSelectVal)) {
      items.push({ value: providerSelectVal, label: providerSelectVal })
    }
    return items
  }, [offeredPlatforms, providerSelectVal])
  const routeSummary = (!providerVal || providerVal === 'auto') && !modelVal
    ? 'auto · inherits main model'
    : `${matchedProv?.name ?? (providerVal || 'auto')}${modelVal ? ` · ${modelVal}` : ' · provider default'}${effortVal ? ` · effort ${effortVal}` : ''}`
  // B12: surface any auxiliary task extra_body.provider.only pin (stored in config.yaml, so check allFields not just schema-known fields)
  // and flag mismatches with the chosen model's native OpenRouter provider in alert red.
  const onlyField = allFields.find(f => f.key === `auxiliary.${name}.extra_body.provider.only`)
  const pinnedOnly = Array.isArray(onlyField?.value) ? onlyField.value.map(String).filter(Boolean) : []
  const isOpenRouter = pickerProvider.toLowerCase() === 'openrouter'
  const expectedProvider = isOpenRouter ? nativeProviderForModel(modelVal) : null
  const pinMismatch = Boolean(pinnedOnly.length && (!isOpenRouter || (expectedProvider && !pinnedOnly.some(p => p.toLowerCase() === expectedProvider))))

  const onProviderChange = async (nextProv: string) => {
    if (!providerField?.known || nextProv === providerSelectVal) return
    await store(providerField.key, nextProv)
    if (useSettings.getState().writes[providerField.key]?.state === 'error') return
    if (!modelField?.known) return
    const nextRow = !nextProv || nextProv === 'auto' ? undefined : findProvider(offeredPlatforms, nextProv)
    const nextModel = alignModelForProvider(modelVal, matchedProv, nextRow)
    if (nextModel !== modelVal) await store(modelField.key, nextModel)
  }

  const canUseMain = Boolean((modelField?.changed || (providerField?.changed && providerSelectVal !== 'auto')) && !saving)
  const resetKey = modelField?.key ?? providerField?.key ?? `auxiliary.${name}`
  const confirmReset = twoClick.armed === resetKey
  const resetToMain = async () => {
    if (providerField?.known && providerSelectVal !== 'auto') await reset(providerField.key)
    if (modelField?.known && modelField.changed) await reset(modelField.key)
  }

  return (
    <div className="set-row" data-aux-task={name} data-changed={changed ? 'true' : undefined}>
      <div className="flex flex-wrap items-start gap-x-8 gap-y-2.5">
        <div className="min-w-[240px] flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-medium text-tx">{detail.label}</span>
            {detail.hint ? <span className="set-chip bg-sf3 text-tx2">{detail.hint}</span> : null}
            {pinnedOnly.length ? (
              <span className={`set-chip num ${pinMismatch ? 'bg-rk/10 text-tx ring-1 ring-rk/50' : 'bg-ps/15 text-ps'}`}
                title={pinMismatch
                  ? (!isOpenRouter
                    ? `Stale OpenRouter provider pin (${pinnedOnly.join(', ')}) on non-OpenRouter provider "${pickerProvider}".`
                    : `The provider pin (${pinnedOnly.join(', ')}) does not match the expected provider "${expectedProvider}". OpenRouter will reject these calls with a 404.`)
                  : `Pinned OpenRouter provider: ${pinnedOnly.join(', ')}`}>
                {pinMismatch ? <><span className="mr-1 inline-block h-1.5 w-1.5 rounded-full bg-rk align-middle" />Pin mismatch: {pinnedOnly.join(', ')}</> : `Pin: ${pinnedOnly.join(', ')}`}
              </span>
            ) : null}
            {changed ? <span className="set-chip bg-ac/10 text-ac">Changed</span> : null}
          </div>
          {!compact && detail.description ? <p className="mt-1 text-xs leading-5 text-tx2">{detail.description}</p> : null}
          <div className="num mt-1 text-xs text-tx3 [overflow-wrap:anywhere]">{routeSummary}</div>
        </div>
        <div className={`flex max-w-full flex-col gap-1.5 ${compact ? 'w-[460px]' : 'w-[520px]'}`}>
          <div className="flex flex-wrap items-center gap-1.5 sm:flex-nowrap">
            {providerField?.known ? (
              <div className="w-[140px] shrink-0">
                <GlassSelect
                  label={`${detail.label} provider`}
                  value={providerSelectVal}
                  disabled={saving}
                  className="!h-8 !py-1 text-xs"
                  options={providerOptions}
                  onChange={v => void onProviderChange(v)}
                />
              </div>
            ) : null}
            {modelField?.known ? (
              <ModelPicker className="min-w-[160px] flex-1" value={modelVal} providerSlug={pickerProvider} allowCustom
                clearLabel="Inherit main model (auto)" disabled={saving}
                title={modelVal ? `Pick another model for ${detail.label}. It uses ${modelVal} now.` : `Pick a model for ${detail.label}. It follows the main model now.`} placeholder="Inherit main model"
                onSelect={id => { if (id !== modelVal) void store(modelField.key, id) }} />
            ) : null}
            {effortField?.known ? (
              <div className="w-[118px] shrink-0">
                <GlassSelect
                  label={`${detail.label} reasoning effort`}
                  value={effortVal}
                  disabled={saving}
                  className="!h-8 !py-1 text-xs"
                  options={effortChoices.map(opt => ({ value: opt, label: opt === '' ? 'Effort: auto' : opt }))}
                  onChange={v => void store(effortField.key, v)}
                />
              </div>
            ) : null}
          </div>
          <div className="flex min-h-[20px] flex-wrap items-center gap-2">
            {activeWrite?.state === 'saving' ? <span className="num text-xs text-tx3" role="status">Saving...</span>
              : activeWrite?.state === 'error' ? <span className="text-xs text-rk" role="alert">Not saved: {activeWrite.text}</span>
                : activeWrite?.state === 'saved' ? <span className="num text-xs text-ps" role="status">Saved</span> : null}
            <span className="ml-auto flex items-center gap-1">
              {canUseMain ? (
                <button type="button" className={`btn btn-quiet !h-6 !px-1.5 text-xs ${confirmReset ? '!text-rk' : ''}`}
                  title={confirmReset ? `Click again to make ${detail.label} follow the main model` : `Make ${detail.label} follow the main model again. Takes a second click.`}
                  onClick={() => { if (twoClick.confirm(resetKey)) void resetToMain() }}>
                  {confirmReset ? 'Confirm reset' : 'Use main'}
                </button>
              ) : null}
              <button type="button" className="btn btn-quiet !h-6 !px-1.5 text-xs" aria-expanded={expanded} title={`${expanded ? 'Hide' : 'Show'} the other options of ${detail.label}`} onClick={() => setExpanded(v => !v)}>
                <SlidersHorizontal size={12} strokeWidth={1.6} />Options{expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              </button>
            </span>
          </div>
        </div>
      </div>
      {expanded ? (
        <div className="mt-3 rounded-md bg-bg3 shadow-[inset_0_0_0_1px_var(--ln-soft)]">
          {ordered.map(f => <SettingRow key={f.key} field={f} />)}
        </div>
      ) : null}
    </div>
  )
}

const VOICE_AUX_TASKS = new Set(['voice_chat', 'tts_audio_tags'])

export function ModelAuxiliarySubpage({ fields }: { fields: SettingField[] }) {
  const setPage = useSettings(s => s.setPage)
  const auxFields = useMemo(() => fields.filter(f => f.known && f.key.startsWith('auxiliary.')), [fields])
  const grouped = useMemo(() => {
    const subs = subgroups(auxFields)
    const globals = subs.find(s => s.name === '')?.fields ?? []
    const byTask = new Map(subs.filter(s => s.name !== '' && !VOICE_AUX_TASKS.has(s.name)).map(s => [s.name, s.fields]))
    const used = new Set<string>()
    const buckets: Array<{ id: string; title: string; blurb: string; tasks: Array<{ name: string; fields: SettingField[] }> }> = []
    for (const g of AUX_ROUTE_GROUPS) {
      if (g.id === 'voice') continue
      const items = g.tasks.filter(t => byTask.has(t)).map(t => { used.add(t); return { name: t, fields: byTask.get(t)! } })
      if (items.length) buckets.push({ id: g.id, title: g.title, blurb: g.blurb, tasks: items })
    }
    const rest = [...byTask.keys()].filter(n => !used.has(n)).map(n => ({ name: n, fields: byTask.get(n)! }))
    if (rest.length) buckets.push({ id: 'other', title: 'Other auxiliary tasks', blurb: 'Additional plugin or runtime side tasks.', tasks: rest })
    return { buckets, globals }
  }, [auxFields])

  return (
    <section className="set-card" aria-label="Auxiliary models">
      <div className="set-card-head">
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-medium text-tx">Auxiliary Task Models</h3>
          <p className="mt-1 text-xs leading-5 text-tx2">Specialized side jobs Hermes delegates off the main model (vision, compression, titles, approval, reviews). Leave on auto to inherit the main model.</p>
        </div>
        <span className="num shrink-0 pt-0.5 text-xs text-tx3">{auxFields.length} settings</span>
      </div>
      {grouped.buckets.map(b => (
        <div key={b.id} className="shadow-[inset_0_1px_0_var(--ln-soft)]">
          <div className="bg-bg3 px-[18px] py-2">
            <div className="label text-tx2">{b.title}</div>
            <p className="mt-0.5 text-xs text-tx3">{b.blurb}</p>
          </div>
          {b.tasks.map(t => <AuxTaskRow key={t.name} name={t.name} taskFields={t.fields} allFields={fields} />)}
        </div>
      ))}
      <div className="set-row flex flex-wrap items-center justify-between gap-3 bg-bg3/50">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-tx">Voice chat &amp; speech tag models</div>
          <p className="mt-0.5 text-xs text-tx2">Moved into Settings → Voice so all TTS, STT, speech tag, and voice chat controls live in one place.</p>
        </div>
        <button type="button" className="btn btn-quiet !h-7 shrink-0 px-2.5 text-xs" onClick={() => setPage('voice', 'tts')}>
          <span>Open Voice settings</span><ArrowUpRight size={13} strokeWidth={1.5} />
        </button>
      </div>
      {grouped.globals.length ? (
        <details className="set-fold">
          <summary className="flex cursor-default select-none items-center gap-2 px-4 py-2.5 shadow-[inset_0_1px_0_var(--ln-soft)] hover:bg-sf2">
            <ChevronRight size={14} className="set-caret shrink-0" />
            <span className="text-sm font-medium text-tx">Global auxiliary defaults</span>
            <span className="num ml-auto text-xs text-tx3">{grouped.globals.length} settings</span>
          </summary>
          <div className="bg-bg3">{grouped.globals.map(f => <SettingRow key={f.key} field={f} />)}</div>
        </details>
      ) : null}
    </section>
  )
}

interface DelegationRouteDraft { name: string; description: string; provider: string; model: string; reasoning_effort?: string }
interface DelegationRoutingData {
  configured: string; blocked_reason: string | null
  backends: Array<{ name: string; label: string; description: string; available: boolean; reason: string }>
  model_map: { options: DelegationRouteDraft[]; default: string | null }
}

export function ModelDelegationSubpage({ fields }: { fields: SettingField[] }) {
  const reloadSettings = useSettings(s => s.load)
  const options = useModelCatalog(s => s.options)
  const ensureCatalog = useModelCatalog(s => s.ensure)
  const [routing, setRouting] = useState<DelegationRoutingData | null>(null)
  const [routes, setRoutes] = useState<DelegationRouteDraft[]>([])
  const [defRoute, setDefRoute] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  const loadRouting = useCallback(async () => {
    try {
      const res = await window.settings.delegationGet() as DelegationRoutingData
      setRouting(res)
      setRoutes((res.model_map?.options ?? []).map(r => ({
        ...r,
        name: r.name ?? '', description: r.description ?? '', provider: r.provider ?? 'openrouter', model: r.model ?? '', reasoning_effort: r.reasoning_effort ?? ''
      })))
      setDefRoute(res.model_map?.default ?? null)
      setDirty(false)
    } catch (err) { setNotice({ ok: false, text: ipcMessage(err) }) }
  }, [])

  const gatewayEpoch = useGatewayEpoch()
  const dirtyRef = useRef(false)
  dirtyRef.current = dirty
  useEffect(() => { ensureCatalog(); if (!dirtyRef.current) void loadRouting() }, [ensureCatalog, loadRouting, gatewayEpoch])

  const offeredPlatforms = useMemo(() => platforms(options?.providers ?? []), [options])
  const providerLabels = useMemo(() => new Map(offeredPlatforms.map(p => [p.slug, p.name])), [offeredPlatforms])
  const slugs = useMemo(() => {
    const list = offeredPlatforms.map(p => p.slug)
    return list.includes('openrouter') ? list : ['openrouter', ...list]
  }, [offeredPlatforms])

  const changeBackend = async (backend: string) => {
    setBusy(true); setNotice(null)
    try {
      await window.settings.delegationBackend(backend)
      await loadRouting()
      await reloadSettings()
      setNotice({ ok: true, text: `Delegation backend set to ${backend}.` })
    } catch (err) { setNotice({ ok: false, text: ipcMessage(err) }) } finally { setBusy(false) }
  }

  const saveRoutes = async () => {
    setBusy(true); setNotice(null)
    try {
      // Preserve all non-UI fields on each route (base_url, fallbacks, service_tier, api_key) when saving (A14).
      const cleaned = routes.filter(r => r.name.trim()).map(r => {
        const next: Record<string, unknown> = {
          ...r,
          name: r.name.trim(),
          description: r.description.trim(),
          provider: r.provider || 'openrouter',
          model: r.model.trim()
        }
        if (r.reasoning_effort) next.reasoning_effort = r.reasoning_effort
        else delete next.reasoning_effort
        return next
      })
      await window.settings.delegationModelMap({ options: cleaned, default: defRoute })
      await loadRouting()
      await reloadSettings()
      setNotice({ ok: true, text: 'Specialist sub-agent routes saved.' })
    } catch (err) { setNotice({ ok: false, text: ipcMessage(err) }) } finally { setBusy(false) }
  }

  const delegFields = useMemo(() => fields.filter(f => f.known && f.key.startsWith('delegation.') && f.key !== 'delegation.backend'), [fields])
  const core = DELEGATION_CORE.map(k => delegFields.find(f => f.key === k)).filter((f): f is SettingField => Boolean(f))
  const more = delegFields.filter(f => !DELEGATION_CORE.includes(f.key))
  const cronFields = ['cron.model_provider', 'cron.model'].map(k => fields.find(f => f.key === k)).filter((f): f is SettingField => Boolean(f))

  return (
    <div className="space-y-5">
      {!routing && notice ? (
        <div className={`rounded-md bg-bg3 px-4 py-2.5 text-xs ${notice.ok ? 'text-ps' : 'text-rk'}`} role="alert">{notice.text}</div>
      ) : null}
      {routing ? (
        <section className="set-card" aria-label="Delegation backend">
          <div className="set-card-head">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <h3 className="text-base font-medium text-tx">Sub-agent Routing Backend</h3>
                <span className="set-chip bg-sf3 text-tx2">{routing.configured}</span>
              </div>
              <p className="mt-1 text-xs text-tx2">Choose how delegate_task routes sub-agents to models. Powered directly by Hermes's delegation API.</p>
            </div>
          </div>
          {routing.blocked_reason ? <div className="px-4 py-2 text-xs text-rk">{routing.blocked_reason}</div> : null}
          <div className="set-row flex flex-wrap gap-2">
            {(routing.backends ?? []).map(b => (
              <button key={b.name} type="button" disabled={busy || !b.available} title={!b.available ? 'Hermes reports this backend as not available' : routing.configured === b.name ? 'Hermes already routes sub-agents this way' : `Route sub-agents with ${b.label || b.name}. It is stored in Hermes at once.`}
                className={`btn !h-auto flex-col items-start gap-0.5 px-3 py-2 text-left ${routing.configured === b.name ? 'btn-primary' : ''}`}
                onClick={() => void changeBackend(b.name)}>
                <span className="text-xs font-medium">{b.label || b.name}</span>
                <span className={`text-xs font-normal ${routing.configured === b.name ? 'opacity-80' : 'text-tx3'}`}>{b.description}</span>
              </button>
            ))}
          </div>
          {notice ? <div className={`px-[18px] pb-3 text-xs ${notice.ok ? 'text-ps' : 'text-rk'}`}>{notice.text}</div> : null}
        </section>
      ) : null}

      {routing?.configured === 'model_map' || routes.length > 0 ? (
        <section className="set-card" aria-label="Specialist model_map routes">
          <div className="set-card-head items-center">
            <div className="min-w-0 flex-1">
              <h3 className="text-base font-medium text-tx">Specialist Sub-agent Routes ({routes.length})</h3>
              <p className="mt-0.5 text-xs text-tx2">Named options the main agent picks from when delegating tasks (`delegation.backends.model_map`).</p>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" className="btn !h-7 text-xs" title="Add an empty route to fill in. It is stored when you press Save routes." onClick={() => { setRoutes(r => [...r, { name: '', description: '', provider: 'openrouter', model: '', reasoning_effort: '' }]); setDirty(true) }}>
                <Plus size={12} strokeWidth={1.6} />Add route
              </button>
              {dirty ? (
                <button type="button" className="btn btn-primary !h-7 text-xs" disabled={busy} title={busy ? 'Hermes is saving the routes' : "Store these routes in Hermes's config. A route without a name is left out."} onClick={() => void saveRoutes()}>
                  {busy ? 'Saving...' : 'Save routes'}
                </button>
              ) : null}
            </div>
          </div>
          {routes.map((r, idx) => {
            const matched = findProvider(offeredPlatforms, r.provider)
            const provVal = matched?.slug ?? (r.provider || 'openrouter')
            return (
            <div key={idx} className="set-row space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <input className="input num !h-8 w-[180px] text-xs" aria-label={`Route ${idx + 1} name`} placeholder="Route name" value={r.name}
                  onChange={e => {
                    const v = e.target.value
                    const prevName = r.name
                    if (defRoute && prevName && defRoute === prevName) setDefRoute(v.trim() ? v : null)
                    setRoutes(list => list.map((x, i) => (i === idx ? { ...x, name: v } : x)))
                    setDirty(true)
                  }} />
                <select className="input !h-8 w-[140px] !px-2 !py-1 text-xs" value={provVal} aria-label={`Route ${idx + 1} provider`}
                  onChange={e => {
                    const v = e.target.value
                    const target = findProvider(offeredPlatforms, v)
                    setRoutes(list => list.map((x, i) => (i === idx ? { ...x, provider: v, model: alignModelForProvider(x.model, matched, target) } : x)))
                    setDirty(true)
                  }}>
                  {[...new Set([provVal, ...slugs])].map(s => <option key={s} value={s}>{providerLabels.get(s) ?? s}</option>)}
                </select>
                <ModelPicker className="min-w-[220px] flex-1" value={r.model} providerSlug={provVal} allowCustom
                  placeholder="Select model" title={r.model ? `Pick another model for this route. It uses ${r.model} now.` : 'Pick the model for this route'}
                  onSelect={model => { setRoutes(list => list.map((x, i) => (i === idx ? { ...x, model } : x))); setDirty(true) }} />
                <select className="input !h-8 w-[100px] !px-2 !py-1 text-xs" value={r.reasoning_effort ?? ''} aria-label={`Route ${idx + 1} effort`}
                  onChange={e => { const v = e.target.value; setRoutes(list => list.map((x, i) => (i === idx ? { ...x, reasoning_effort: v } : x))); setDirty(true) }}>
                  {AUX_EFFORT_OPTIONS.map(o => <option key={o} value={o}>{o || 'Effort: auto'}</option>)}
                </select>
                <button type="button" className={`icon-btn !h-7 !w-7 ${defRoute === r.name && r.name.trim() ? '!text-ac' : ''}`}
                  disabled={!r.name.trim()}
                  aria-label={defRoute === r.name && r.name.trim() ? `Unset ${r.name} as default` : `Set ${r.name || 'route'} as default`}
                  title={!r.name.trim() ? 'Type a route name first before setting it as default.' : defRoute === r.name ? 'Stop using this route as the default. It is stored when you press Save routes.' : 'Make this route the default. It is stored when you press Save routes.'}
                  onClick={() => { if (!r.name.trim()) return; setDefRoute(defRoute === r.name ? null : r.name); setDirty(true) }}>
                  <Star size={14} strokeWidth={1.5} className={defRoute === r.name && r.name.trim() ? 'fill-current' : ''} />
                </button>
                <button type="button" className="icon-btn icon-btn-close !h-7 !w-7" aria-label={`Remove route ${r.name || idx + 1}`} title="Remove this route from the list. It is stored when you press Save routes."
                  onClick={() => {
                    if (defRoute && r.name && defRoute === r.name) setDefRoute(null)
                    setRoutes(list => list.filter((_, i) => i !== idx))
                    setDirty(true)
                  }}>
                  <Trash2 size={13} strokeWidth={1.5} />
                </button>
              </div>
              <input className="input !h-7 text-xs" aria-label={`Route ${idx + 1} description`} placeholder="When should the main agent pick this route?" value={r.description}
                onChange={e => { const v = e.target.value; setRoutes(list => list.map((x, i) => (i === idx ? { ...x, description: v } : x))); setDirty(true) }} />
            </div>
            )
          })}
        </section>
      ) : null}

      <FieldCard
        title="Default Sub-agent Controls"
        blurb="Fallback model, concurrency, turn limits and timeout used when delegating tasks."
        fields={core}
        extra={more.length ? (
          <details className="set-fold">
            <summary className="flex cursor-default select-none items-center gap-2 px-4 py-2.5 shadow-[inset_0_1px_0_var(--ln-soft)] hover:bg-sf2">
              <ChevronRight size={14} className="set-caret shrink-0" />
              <span className="text-sm font-medium text-tx">More delegation settings</span>
              <span className="num ml-auto text-xs text-tx3">{more.length} settings</span>
            </summary>
            <div className="bg-bg3">{more.map(f => <SettingRow key={f.key} field={f} />)}</div>
          </details>
        ) : undefined}
      />

      {cronFields.length > 0 ? (
        <FieldCard title="Scheduled Jobs (Cron) Default Model" blurb="Default platform and model for scheduled jobs unless pinned per job." fields={cronFields} />
      ) : null}
    </div>
  )
}

interface MoaPreset {
  enabled?: boolean
  reference_models?: Array<{ provider?: string; model?: string; enabled?: boolean; reasoning_effort?: string }>
  aggregator?: { provider?: string; model?: string; reasoning_effort?: string }
  [key: string]: unknown
}
interface MoaData {
  default_preset?: string; active_preset?: string; enabled?: boolean
  aggregator?: { provider?: string; model?: string; reasoning_effort?: string }
  reference_models?: Array<{ provider?: string; model?: string; enabled?: boolean; reasoning_effort?: string }>
  presets?: Record<string, MoaPreset>
}

export function ModelMoaSubpage({ fields }: { fields: SettingField[] }) {
  const [moa, setMoa] = useState<MoaData | null>(null)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const moaFields = useMemo(() => fields.filter(f => f.known && f.key.startsWith('moa.')), [fields])

  const gatewayEpoch = useGatewayEpoch()
  const dirtyRef = useRef(false)
  dirtyRef.current = dirty
  const load = useCallback(async () => {
    try { setMoa(await window.settings.moaGet()); setDirty(false) } catch (err) { setNotice({ ok: false, text: ipcMessage(err) }) }
  }, [])
  useEffect(() => { if (!dirtyRef.current) void load() }, [load, gatewayEpoch])

  const save = async () => {
    if (!moa) return
    setBusy(true); setNotice(null)
    try {
      const saved = await window.settings.moaSave(moa as unknown as Record<string, unknown>)
      setMoa(saved); setDirty(false); setNotice({ ok: true, text: 'MoA presets saved.' })
      void useSettings.getState().load(true)
    } catch (err) { setNotice({ ok: false, text: ipcMessage(err) }) } finally { setBusy(false) }
  }

  const updatePreset = (name: string, patch: Partial<MoaPreset>) => {
    setMoa(cur => {
      if (!cur) return cur
      const nextPreset = { ...(cur.presets?.[name] ?? {}), ...patch }
      const isDefault = cur.default_preset === name
      return {
        ...cur,
        ...(isDefault && patch.aggregator ? { aggregator: patch.aggregator } : {}),
        ...(isDefault && patch.reference_models ? { reference_models: patch.reference_models } : {}),
        presets: { ...(cur.presets ?? {}), [name]: nextPreset }
      }
    })
    setDirty(true)
  }

  const presetEntries = Object.entries(moa?.presets ?? {})

  return (
    <div className="space-y-5">
      <section className="set-card" aria-label="Mixture of Agents presets">
        <div className="set-card-head items-center">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-medium text-tx">Mixture of Agents (MoA) Presets</h3>
            <p className="mt-0.5 text-xs text-tx2">Consult multiple reference models in parallel and synthesize their answers with an aggregator model.</p>
          </div>
          {dirty ? (
            <button type="button" className="btn btn-primary !h-7 text-xs" disabled={busy} title={busy ? 'Hermes is saving the presets' : "Store the MoA presets in Hermes's config"} onClick={() => void save()}>
              {busy ? 'Saving...' : 'Save MoA'}
            </button>
          ) : null}
        </div>
        {notice ? <div className={`px-[18px] py-2 text-xs ${notice.ok ? 'text-ps' : 'text-rk'}`}>{notice.text}</div> : null}
        {presetEntries.length === 0 ? (
          <p className="px-4 py-4 text-sm text-tx3">No MoA presets configured.</p>
        ) : presetEntries.map(([name, preset]) => {
          const refs = preset.reference_models ?? []
          const agg = preset.aggregator ?? { provider: 'openrouter', model: '' }
          return (
            <div key={name} className="set-row space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-tx">{name}</span>
                {moa?.default_preset === name ? <span className="set-chip bg-ac/15 text-ac">Default</span> : null}
                <label className="ml-auto flex items-center gap-1.5 text-xs text-tx2">
                  <input type="checkbox" checked={preset.enabled !== false} onChange={e => updatePreset(name, { enabled: e.target.checked })} />Enabled
                </label>
              </div>
              <div className="space-y-2 rounded-md bg-bg3 p-3">
                <div className="label">Aggregator model</div>
                <ModelPicker className="w-full" value={agg.model ?? ''} providerSlug={agg.provider || 'openrouter'} allowCustom
                  placeholder="Pick aggregator model" title={agg.model ? `Pick another aggregator model. It uses ${agg.model} now.` : 'Pick the aggregator model, which combines the reference answers'}
                  onSelect={model => updatePreset(name, { aggregator: { ...agg, model } })} />
                <div className="label pt-2">Reference models ({refs.length})</div>
                {refs.map((rm, idx) => (
                  <div key={idx} className="flex items-center gap-1.5">
                    <span className="num w-4 text-xs text-tx3">{idx + 1}.</span>
                    <ModelPicker className="min-w-0 flex-1" value={rm.model ?? ''} providerSlug={rm.provider || 'openrouter'} allowCustom
                      placeholder="Pick reference model" title={rm.model ? `Pick another model for reference ${idx + 1}. It uses ${rm.model} now.` : `Pick the model for reference ${idx + 1}`}
                      onSelect={model => updatePreset(name, { reference_models: refs.map((x, i) => (i === idx ? { ...x, model } : x)) })} />
                    <button type="button" className="icon-btn icon-btn-close !h-7 !w-7" aria-label={`Remove reference model ${idx + 1} from ${name}`} title={`Remove reference model ${idx + 1} from this preset. It is stored when you press Save MoA.`}
                      onClick={() => updatePreset(name, { reference_models: refs.filter((_, i) => i !== idx) })}>
                      <Trash2 size={13} strokeWidth={1.5} />
                    </button>
                  </div>
                ))}
                <button type="button" className="btn btn-quiet !h-6 !px-2 text-xs"
                  onClick={() => updatePreset(name, { reference_models: [...refs, { provider: 'openrouter', model: '', enabled: true }] })}>
                  <Plus size={12} strokeWidth={1.6} />Add reference model
                </button>
              </div>
            </div>
          )
        })}
      </section>
      {moaFields.length > 0 ? <FieldCard title="Additional MoA Parameters" fields={moaFields} /> : null}
    </div>
  )
}
