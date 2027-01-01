import { Check, ChevronDown, Search, ShieldCheck, Star } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import type { ModelCatalog } from '../../shared/types'
import { Menu } from '../ui/Menu'
import { clampEffort, effortsFor, findProvider, type GwProvider, groupRows, modelRows, platforms, providerMatches } from './models'
import { useChatStore } from './ChatContext'
import { ipcMessage } from '../ui/ipcMessage'

export const shortModel = (slug: string | null | undefined) => (slug ?? '').split('/').pop() ?? ''
const cap = (s: string) => (s === 'xhigh' ? 'Extra high' : s.charAt(0).toUpperCase() + s.slice(1))
const ICON = { size: 14, strokeWidth: 1.5 }
const FAV_KEY = 'hermes-workstation:v1:fav-models'
const readFavourites = (): string[] => {
  try {
    const v = JSON.parse(typeof localStorage !== 'undefined' ? localStorage.getItem(FAV_KEY) || '[]' : '[]')
    return Array.isArray(v) ? v.filter(x => typeof x === 'string') : []
  } catch { return [] }
}

interface Options { providers: GwProvider[]; model: string; provider: string }

interface ModelCatalogStore {
  options: Options | null
  catalog: ModelCatalog | null
  priced: boolean
  favourites: string[]
  ensure(onError?: (text: string) => void): void
  ensurePrices(onError?: (text: string) => void): void
  refresh(onError?: (text: string) => void): Promise<{ ok: boolean; count: number }>
  toggleFavourite(id: string): void
}

const CATALOG_STALE_MS = 15 * 60_000
let loadingOptions = false
let loadingCatalog = false
let optionsGen = 0
let catalogGen = 0
let pricingOptions = false
let optionsPricedAt = 0
let catalogFetchedAt = 0

/** Shared model catalog + favourites store so Composer and Settings use one OpenRouter list and keep stars in sync. */
export const useModelCatalog = create<ModelCatalogStore>((set, get) => {
  const fetchOptions = (refresh: boolean, onError?: (text: string) => void) => {
    const gen = ++optionsGen
    if (refresh) pricingOptions = true
    return window.gw.request<Options>('model.options', refresh ? { refresh: true } : {})
      .then(r => {
        if (gen !== optionsGen) return { ok: false, count: 0 }
        if (refresh) optionsPricedAt = Date.now()
        const providers = r.providers ?? []
        set({ options: { providers, model: r.model ?? '', provider: r.provider ?? '' } })
        return { ok: true, count: providers.reduce((n, p) => n + (p.models?.length ?? 0), 0) }
      })
      .catch(e => {
        if (gen !== optionsGen) return { ok: false, count: 0 }
        if (refresh) optionsPricedAt = 0
        onError?.(`Models did not load: ${ipcMessage(e)}`)
        return { ok: false, count: 0 }
      })
      .finally(() => { if (gen === optionsGen) pricingOptions = false })
  }

  const fetchCatalog = (force: boolean) => {
    if (typeof window === 'undefined' || typeof window.shell?.modelCatalog !== 'function') return Promise.resolve()
    const gen = ++catalogGen
    return window.shell.modelCatalog(force)
      .then(catalog => {
        if (gen !== catalogGen) return
        catalogFetchedAt = catalog?.error ? 0 : catalog.fetchedAt ?? Date.now()
        set({ catalog })
      })
      .catch(() => {
        if (gen !== catalogGen) return
        catalogFetchedAt = 0
        set({ catalog: { ...(get().catalog ?? { models: [], policy: [] }), error: 'Catalog request failed' } })
      })
  }

  return {
    options: null,
    catalog: null,
    priced: false,
    favourites: readFavourites(),
    ensure: onError => {
      if (!get().options && !pricingOptions && !loadingOptions && typeof window !== 'undefined' && typeof window.gw?.request === 'function') {
        loadingOptions = true
        void fetchOptions(false, onError).finally(() => { loadingOptions = false })
      }
      if (!get().catalog && !loadingCatalog) {
        loadingCatalog = true
        void fetchCatalog(false).finally(() => { loadingCatalog = false })
      }
    },
    ensurePrices: onError => {
      if (typeof window === 'undefined') return
      const now = Date.now()
      // Main enforces a 15-minute cache on OpenRouter pricing; re-asking when stale ensures long-lived windows never stay frozen on boot-time prices.
      if (!loadingCatalog && (!get().catalog || now - catalogFetchedAt >= CATALOG_STALE_MS)) {
        loadingCatalog = true
        void fetchCatalog(false).finally(() => { loadingCatalog = false })
      }
      if ((!get().priced || now - optionsPricedAt >= CATALOG_STALE_MS) && !pricingOptions && typeof window.gw?.request === 'function') {
        set({ priced: true })
        void fetchOptions(true, onError)
      }
    },
    refresh: onError => {
      if (typeof window === 'undefined') return Promise.resolve({ ok: false, count: 0 })
      void fetchCatalog(true)
      if (typeof window.gw?.request !== 'function') return Promise.resolve({ ok: false, count: 0 })
      set({ priced: true })
      return fetchOptions(true, onError)
    },
    toggleFavourite: id => set(state => {
      const next = state.favourites.includes(id) ? state.favourites.filter(x => x !== id) : [...state.favourites, id]
      try { localStorage.setItem(FAV_KEY, JSON.stringify(next)) } catch { /* a full store only loses the star */ }
      return { favourites: next }
    })
  }
})

/** Reusable searchable model selector (OpenRouter catalogue with search, favourites, routing-policy shields and prices,
 *  or the chosen platform's own list). Used by both the composer and Settings so every model slot shares one picker. */
export function ModelPicker({
  value, providerSlug, onSelect, title, placeholder = 'Pick a model', disabled = false,
  up = false, align = 'right', width = 440, allowCustom = false, clearLabel, onError, label, trigger, className
}: {
  value: string | null | undefined
  providerSlug: string | null | undefined
  onSelect(modelId: string): void
  title: string
  placeholder?: string
  disabled?: boolean
  up?: boolean
  align?: 'left' | 'right'
  width?: number
  /** When true, typing a model id absent from the catalogue offers a one-click "Use <id>" row (Settings custom ids). */
  allowCustom?: boolean
  /** Optional top option that clears the stored override (sets empty string, e.g. "Inherit main model"). */
  clearLabel?: string
  onError?(text: string): void
  label?: ReactNode
  trigger?: string
  className?: string
}) {
  const options = useModelCatalog(s => s.options)
  const catalog = useModelCatalog(s => s.catalog)
  const favourites = useModelCatalog(s => s.favourites)
  const ensure = useModelCatalog(s => s.ensure)
  const ensurePrices = useModelCatalog(s => s.ensurePrices)
  const refreshModels = useModelCatalog(s => s.refresh)
  const toggleFavourite = useModelCatalog(s => s.toggleFavourite)
  const [query, setQuery] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [refreshed, setRefreshed] = useState<string | null>(null)

  useEffect(() => { ensure(onError) }, [ensure, onError])

  const offered = useMemo(() => platforms(options?.providers ?? []), [options])
  const resolvedSlug = !providerSlug || providerSlug === 'auto' || providerSlug === 'main'
    ? (options?.provider || 'openrouter') : providerSlug
  const platform = useMemo(() => {
    const found = findProvider(offered, resolvedSlug)
    if (found) return found
    if (resolvedSlug === 'openrouter' && catalog?.models.length) return { slug: 'openrouter', name: 'OpenRouter', models: [] } as GwProvider
    return offered.find(p => p.slug === 'openrouter')
  }, [offered, resolvedSlug, catalog])

  const rows = useMemo(() => modelRows(platform, catalog), [platform, catalog])
  const groups = useMemo(() => groupRows(rows, query, favourites), [rows, query, favourites])
  const trimmed = query.trim()
  const exactHit = Boolean(trimmed && rows.some(r => r.id.toLowerCase() === trimmed.toLowerCase()))
  const active = value ?? ''
  const openList = () => ensurePrices(onError)
  // Once per open: a search or a star remounts the current row, and the list must not jump under the user then.
  const showCurrent = useCallback((row: HTMLElement | null) => {
    const list = row?.closest<HTMLElement>('[data-model-list]')
    if (!row || !list || list.dataset.placed) return
    list.dataset.placed = '1'
    list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - (list.clientHeight - row.clientHeight) / 2
  }, [])

  const defaultLabel = label ?? (
    <span className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
      <span className={`min-w-0 flex-1 truncate ${active ? 'num text-tx' : 'text-tx3'}`}>{active || placeholder}</span>
      <ChevronDown size={14} strokeWidth={1.5} className="shrink-0 text-tx3" />
    </span>
  )

  return (
    <span className={className} onMouseDown={openList} onKeyDown={openList}>
      <Menu up={up} flipHeight={up ? undefined : 490} align={align} width={width} title={title} disabled={disabled}
        trigger={trigger ?? (label ? undefined : 'input flex h-8 w-full items-center gap-2 !py-1 text-sm text-left disabled:opacity-60 hover:bg-sf3')}
        label={defaultLabel}>
        {close => (
          <div>
            <div className="p-1 pb-2">
              <div className="input flex h-8 items-center gap-2 !px-2.5 !py-0">
                <Search {...ICON} className="shrink-0 text-tx2" />
                <input autoFocus className="w-full bg-transparent text-sm text-tx outline-none placeholder:text-tx3"
                  placeholder={`Search ${rows.length} ${platform?.name ?? ''} models`} value={query}
                  onChange={e => setQuery(e.target.value)} aria-label="Search models" />
              </div>
            </div>
            <div className="divider" />
            <div className="max-h-[380px] overflow-y-auto py-1" data-model-list>
              {clearLabel ? (
                <>
                  <button type="button" role="menuitem" className="menu-item" aria-current={!active}
                    onClick={() => { close(); setQuery(''); onSelect('') }}>
                    <span className="min-w-0 flex-1 truncate text-tx2">{clearLabel}</span>
                    <span className="inline-flex w-4 shrink-0 justify-end">{!active ? <Check {...ICON} className="text-ac" /> : null}</span>
                  </button>
                  <div className="divider my-1" />
                </>
              ) : null}
              {options === null && !catalog?.models.length ? <p className="px-2 py-2 text-xs text-tx2">Loading models</p> : null}
              {platform?.slug === 'openrouter' && catalog?.error ? <p className="px-2 py-1 text-xs text-ng">OpenRouter's list did not load ({catalog.error}). {catalog.models.length ? 'Showing the last saved rates.' : 'Showing the models Hermes knows.'}</p> : null}
              {groups.map(group => (
                <div key={group.title}>
                  <div className="label px-2.5 pb-1 pt-2.5 !text-tx2">{group.title}</div>
                  {group.rows.map(row => {
                    const current = Boolean(active) && row.id === active
                    const starred = favourites.includes(row.id)
                    return (
                      <div key={row.id} className="flex items-center gap-0.5">
                        <button type="button" className="icon-btn !h-7 !w-6 shrink-0" aria-pressed={starred}
                          aria-label={`${starred ? 'Remove' : 'Add'} ${row.id} ${starred ? 'from' : 'to'} favourites`}
                          title={starred ? 'Remove this model from your favourites' : 'Add this model to your favourites, listed first in this menu'} onClick={() => toggleFavourite(row.id)}>
                          <Star size={12} strokeWidth={1.5} className={starred ? 'fill-current text-ac' : 'text-tx3'} />
                        </button>
                        <button ref={current ? showCurrent : undefined} type="button" role="menuitem" className="menu-item min-w-0 flex-1 !gap-2 !py-1.5" aria-current={current} title={row.hint || row.id}
                          onClick={() => { close(); setQuery(''); onSelect(row.id) }}>
                          <span className="min-w-0 flex-1 truncate text-tx">{shortModel(row.id)}</span>
                          {row.price ? <span className="num shrink-0 text-right text-xs text-tx2">{row.price}</span> : null}
                          <span className="inline-flex w-4 shrink-0 justify-center" data-model-shield-slot>
                            {row.policy ? <span title="In your OpenRouter routing policy" className="flex"><ShieldCheck size={13} strokeWidth={1.6} className="text-ps" /></span> : null}
                          </span>
                          <span className="inline-flex w-4 shrink-0 justify-end" data-model-check-slot>
                            {current ? <Check {...ICON} className="text-ac" /> : null}
                          </span>
                        </button>
                      </div>
                    )
                  })}
                </div>
              ))}
              {allowCustom && trimmed && !exactHit ? (
                <button type="button" role="menuitem" className="menu-item mt-1"
                  onClick={() => { close(); setQuery(''); onSelect(trimmed) }}>
                  <span className="min-w-0 flex-1 truncate">Use custom id: <span className="num text-tx">{trimmed}</span></span>
                </button>
              ) : null}
              {(options !== null || Boolean(catalog?.models.length)) && groups.length === 0 && !(allowCustom && trimmed) ? <p className="px-2 py-2 text-xs text-tx2">No model matches.</p> : null}
            </div>
            <div className="divider" />
            <div className="flex items-center gap-2 px-2.5 py-1.5 text-xs text-tx2">
              <button type="button" className="btn btn-quiet !h-6 !px-1.5 text-xs" disabled={refreshing}
                title="Ask Hermes for the current model list and prices again"
                onClick={async () => {
                  setRefreshing(true); setRefreshed(null)
                  let errorText = ''
                  const res = await refreshModels(text => { errorText = text; onError?.(text) })
                  setRefreshing(false)
                  setRefreshed(res.ok ? `Models refreshed: ${res.count} listed.` : (errorText || 'Models did not refresh.'))
                }}>
                {refreshing ? 'Refreshing…' : 'Refresh models'}
              </button>
              {refreshed ? <span role="status" className="min-w-0 flex-1 truncate text-xs text-tx3">{refreshed}</span> : null}
            </div>
            <p className="px-2.5 py-1.5 text-xs text-tx2">
              {platform?.is_user_defined && !rows.some(r => r.price)
                ? `Local or custom endpoint${platform.api_url ? ` (${platform.api_url})` : ''}.`
                : `Price per million tokens, input / output.${platform?.slug === 'openrouter' && rows.some(row => row.policy) ? ' Shield marks policy-pinned models.' : ''}`}
            </p>
          </div>
        )}
      </Menu>
    </span>
  )
}

/** Reusable thinking/reasoning effort selector matching the exact ladder & capabilities logic of `ModelControls`. */
export function ThinkingPicker({
  model, providerSlug = 'openrouter', value, onSelect, title = 'Thinking level', tip, placeholder = 'Thinking',
  disabled = false, up = false, align = 'left', width = 220, trigger, className
}: {
  model: string | null | undefined
  providerSlug?: string | null | undefined
  value: string | null | undefined
  onSelect(level: string): void
  title?: string
  tip?: string
  /** What the button says while no level is set. */
  placeholder?: string
  disabled?: boolean
  up?: boolean
  align?: 'left' | 'right'
  width?: number
  trigger?: string
  className?: string
}) {
  const options = useModelCatalog(s => s.options)
  const catalog = useModelCatalog(s => s.catalog)
  const ensure = useModelCatalog(s => s.ensure)
  useEffect(() => { ensure() }, [ensure])

  const offered = useMemo(() => platforms(options?.providers ?? []), [options])
  const platform = useMemo(() => findProvider(offered, providerSlug || 'openrouter'), [offered, providerSlug])
  const efforts = useMemo(() => effortsFor(model ?? null, platform, catalog), [model, platform, catalog])
  const effort = value ?? ''
  const sent = effort ? clampEffort(effort, efforts) : null

  if (efforts.length === 0) {
    return (
      <button type="button" className={trigger ?? `menu-btn disabled:opacity-60 ${className ?? ''}`} disabled
        title={model ? 'This model has no thinking levels to choose' : 'Pick a model first'}>
        {!model ? placeholder : 'No thinking'}
      </button>
    )
  }

  return (
    <span className={className}>
      <Menu up={up} align={align} width={width} title={title} tip={tip ?? title} disabled={disabled} trigger={trigger}
        label={effort ? cap(effort) : placeholder}>
        {close => (
          <div>
            {efforts.map(level => (
              <button key={level} type="button" role="menuitem" className="menu-item" aria-current={level === effort}
                onClick={() => { close(); onSelect(level) }}>
                <span className="flex-1">{cap(level)}</span>
                {level === effort ? <Check {...ICON} className="text-ac" /> : null}
              </button>
            ))}
            {effort && sent && sent !== effort ? <p className="px-2 pb-1 pt-2 text-xs text-tx3">{cap(effort)} is not offered by this model. OpenRouter uses {cap(sent)} instead.</p> : null}
          </div>
        )}
      </Menu>
    </span>
  )
}

/** Platform, model and thinking level: three dropdowns that depend on each other, left to right.
 *  The platform decides who serves and bills the session; the model list is that platform's; the levels are that model's. */
export function ModelControls({ onError }: { onError(text: string): void }) {
  const useChat = useChatStore()
  const sessionId = useChat(s => s.sessionId)
  const hasTurns = useChat(s => s.rows.length > 0)
  const model = useChat(s => s.turn.model)
  const provider = useChat(s => s.turn.provider)
  const effort = useChat(s => s.turn.effort)
  const setModel = useChat(s => s.setModel)
  const setEffort = useChat(s => s.setEffort)
  const options = useModelCatalog(s => s.options)
  const catalog = useModelCatalog(s => s.catalog)
  const ensure = useModelCatalog(s => s.ensure)
  const [chosen, setChosen] = useState<string | null>(null) // a platform picked but not yet confirmed by picking a model
  const [pendingConfirm, setPendingConfirm] = useState<{ sessionId: string | null; model: string; provider: string; token: string } | null>(null)

  useEffect(() => { ensure(onError) }, [ensure, onError])
  const prevSessionRef = useRef(sessionId)
  useEffect(() => {
    const prev = prevSessionRef.current
    prevSessionRef.current = sessionId
    // A new conversation graduating from null to its warm id on first keystroke is the same conversation: keep an in-progress platform pick.
    const graduated = prev === null && sessionId !== null && useChat.getState().warm === sessionId
    if (!graduated) setChosen(null)
    setPendingConfirm(null)
  }, [sessionId, provider, useChat])

  const applyModel = (modelId: string, slug: string, confirmToken?: string) => {
    const at = useChat.getState().sessionId
    const hadConfirm = Boolean(pendingConfirm)
    setPendingConfirm(null)
    const call = confirmToken ? setModel(modelId, slug, confirmToken) : setModel(modelId, slug)
    call.then(
      () => {
        const nowId = useChat.getState().sessionId
        if (hadConfirm && (nowId === at || (at === null && nowId !== null && useChat.getState().warm === nowId))) onError('')
      },
      e => {
        // Bind confirmation/errors strictly to the owning session id (attached by `setModel`) so switching sessions mid-create never leaks a prompt across chats.
        const owner = (e as { sessionId?: string | null })?.sessionId ?? at
        const nowId = useChat.getState().sessionId
        if (nowId !== owner) return
        const nextToken = (e as { confirmToken?: string })?.confirmToken
        if (nextToken) {
          setPendingConfirm({ sessionId: owner, model: modelId, provider: slug, token: nextToken })
          onError((e as Error).message)
        } else {
          onError(`Model not changed: ${(e as Error).message}`)
        }
      }
    )
  }

  const offered = useMemo(() => platforms(options?.providers ?? []), [options])
  // A session that has not started uses Hermes's configured default until something else is picked.
  const activeProvider = provider ?? (sessionId ? null : options?.provider ?? null)
  const activeModel = model ?? (sessionId ? null : options?.model ?? null)
  const platformSlug = chosen ?? activeProvider ?? options?.provider ?? null
  const platform = findProvider(offered, platformSlug)
  const activePlatform = findProvider(offered, activeProvider)
  const pending = Boolean(chosen && !(activePlatform ? providerMatches(activePlatform, chosen) : chosen === activeProvider))
  const efforts = useMemo(() => effortsFor(pending ? null : activeModel, activePlatform, catalog), [pending, activeModel, activePlatform, catalog])
  const sent = effort ? clampEffort(effort, efforts) : null

  return (
    <>
      <Menu up title="Platform that serves and bills this session" tip="Change the platform that serves and bills this session" label={platform?.name ?? 'Platform'} width={260}>
        {close => (
          <div>
            {offered.map(p => {
              const selected = providerMatches(p, platformSlug)
              return (
                <button key={p.slug} type="button" role="menuitem" className="menu-item" aria-current={selected}
                  onClick={() => { close(); setPendingConfirm(null); setChosen(activePlatform && providerMatches(p, activePlatform.slug) ? null : p.slug) }}>
                  <span className="flex-1">{p.name}</span>
                  <span className="num text-xs text-tx3">{p.slug === 'openrouter' && catalog?.models.length ? catalog.models.length : p.models.length} models</span>
                  {selected ? <Check {...ICON} className="text-ac" /> : null}
                </button>
              )
            })}
            {options === null ? <p className="px-2 py-2 text-xs text-tx3">Loading platforms</p> : null}
            <p className="px-2 pb-1 pt-2 text-xs text-tx3">Nothing changes until you pick a model from the platform.</p>
            {/* Seen on a real session: thinking history from two platforms cannot be read back by either, and every later turn fails with HTTP 400. */}
            {hasTurns ? <p className="px-2 pb-1 text-xs text-ng">This session already has turns. Changing platform mid-session can mix encrypted thinking that no provider can read back, and the session then stops answering. A new session is the safe way to switch.</p> : null}
          </div>
        )}
      </Menu>

      <ModelPicker up value={pending ? '' : activeModel} providerSlug={platform?.slug ?? platformSlug} allowCustom={Boolean(platform?.is_user_defined)} onError={onError}
        title={pending ? `Pick a ${platform?.name ?? ''} model for this session` : 'Change the model of this session'}
        label={<span className={`model-label truncate ${pending ? 'text-ac' : ''}`}>{pending ? 'Pick a model' : shortModel(activeModel) || 'Model'}</span>}
        onSelect={id => {
          if (!platform) return onError(options === null ? 'The platforms are still loading. Try again in a moment.' : "This conversation's platform is not signed in, so its model cannot be changed here. Choose a platform first.")
          applyModel(id, platform.slug)
        }} />

      {pendingConfirm && pendingConfirm.sessionId === sessionId ? (
        <span className="inline-flex items-center gap-1" data-model-confirm>
          <button type="button" className="btn btn-primary !h-6 !px-2 text-xs"
            title={`Confirm switching this session to ${pendingConfirm.model}`}
            onClick={() => applyModel(pendingConfirm.model, pendingConfirm.provider, pendingConfirm.token)}>
            Confirm switch
          </button>
          <button type="button" className="btn btn-quiet !h-6 !px-1.5 text-xs"
            title="Cancel the guarded model switch"
            onClick={() => { setPendingConfirm(null); onError('') }}>
            Cancel
          </button>
        </span>
      ) : null}

      {efforts.length === 0 ? (
        <button type="button" className="menu-btn disabled:opacity-60" disabled title={pending ? 'Pick a model first, then choose its thinking level' : activeModel ? 'This model has no thinking levels to choose' : 'No model is selected yet. Pick one first'}>
          {pending || !activeModel ? 'Thinking' : 'No thinking'}
        </button>
      ) : (
        <Menu up title="Thinking level for this session" tip="Change the thinking level of this session" label={effort ? cap(effort) : 'Thinking'} width={220}>
          {close => (
            <div>
              {efforts.map(level => (
                <button key={level} type="button" role="menuitem" className="menu-item" aria-current={level === effort}
                  onClick={() => {
                    close()
                    const at = useChat.getState().sessionId
                    setEffort(level).catch(e => {
                      const nowId = useChat.getState().sessionId
                      if (nowId === at || (at === null && nowId !== null && useChat.getState().warm === nowId)) {
                        onError(`Thinking level not changed: ${e.message}`)
                      }
                    })
                  }}>
                  <span className="flex-1">{cap(level)}</span>
                  {level === effort ? <Check {...ICON} className="text-ac" /> : null}
                </button>
              ))}
              {effort && sent && sent !== effort ? <p className="px-2 pb-1 pt-2 text-xs text-tx3">{cap(effort)} is not offered by this model. Hermes sends {cap(sent)} instead.</p> : null}
            </div>
          )}
        </Menu>
      )}
    </>
  )
}
