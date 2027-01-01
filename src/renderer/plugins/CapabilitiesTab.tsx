import { AlertCircle, ArrowRight, Atom, BookOpen, Bot, Brain, Check, ChevronRight, Code, Compass, Copy, Cpu, Download, ExternalLink, Film, FlaskConical, GitBranch, GitFork, Globe, House, Image, KeyRound, Landmark, ListChecks, Lock, Mail, MessageSquare, Mic, Monitor, NotebookPen, Package, Palette, Play, Plug, Plus, Power, Puzzle, RefreshCw, RotateCw, Scale, Search, Server, Share2, Shield, ShieldCheck, Sparkles, TextCursor, Timer, Trash2, type LucideIcon, Unlock, Wrench, Zap } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PLUGIN_CATEGORIES } from '../../../vendor/hermes-shared/src/catalog-browse'
import curation from '../../../vendor/hermes-shared/src/catalog-curation.json'
import {
  type CatalogEntry, type Notice, type Review, describeCheckUpdates, describeInstall, describeRemove, describeToggle, describeUpdate, describeUpdateAll,
  formatElapsed, hasWords, needsPluginRestart, planBatchUpdate, reviewOf
} from '../../shared/pluginOutcome'
import { isToolEnabled, toggleToolInServer } from '../../shared/mcpTools'
import { parseGatewayError } from '../chat/useChat'
import { useChatStore } from '../chat/ChatContext'
import { useConnection, useGatewayEpoch } from '../shell/ConnectionBanner'
import { ipcMessage } from '../ui/ipcMessage'
import { TerminalLoader, TerminalSpinner } from '../ui/TerminalLoader'
import { useTwoClick } from '../ui/twoClick'
import { useSlashCatalog } from '../chat/slashCatalog'
import { openFile, openPlugin, openWeb } from '../viewport/useTabs'
import { CapCard, CapModal, Chip, HeroCard, Shelf, Slider, Stars, capLabel, compact, officialArt, pluginArt } from './CapCards'
import { PLUGINS_CHANGED, PLUGIN_TABS, invalidatePluginCatalogCache, pluginCatalogGeneration, pluginTabById } from './registry'
import { copyText } from '../ui/rowMenu'
export { invalidatePluginCatalogCache }

export type CapSection = 'skills' | 'plugins' | 'connectors' | 'toolsets'

interface SkillItem {
  name: string; description?: string; category?: string; enabled?: boolean; locked?: boolean; usage?: number; path?: string; source?: string; provenance?: string
  /** The name `.hub/lock.json` records the install under (newer Hermes); update-one takes it. */
  hub_name?: string | null
}
interface ToolsetItem {
  name: string; label?: string; description?: string; enabled?: boolean; tools?: string[]; tool_count?: number; platform?: string
}
interface McpServer {
  name: string; enabled?: boolean; transport?: string; command?: string; args?: string[]; url?: string | null; status?: string
  /** `plugin` names the plugin a server comes with (Hermes supports toggling and OAuth on plugin servers; remove via the plugin). */
  source?: string; plugin?: string | null; auth?: string | null; description?: string | null
  /** Hermes holds a sign-in for this server; absent when the gateway could not say (Hermes 1.1.2 has no auth GET route). */
  signed_in?: boolean
  /** Per-tool include/exclude filter (`mcp_servers.<name>.tools` or the plugin override). */
  tools?: { include?: string[] | string; exclude?: string[] | string } | null
}
interface McpTestedTool {
  name: string; description?: string; schema_chars?: number | null
  annotations?: { readOnlyHint?: boolean | null; destructiveHint?: boolean | null; idempotentHint?: boolean | null; openWorldHint?: boolean | null } | null
}
interface AgentPlugin {
  name: string; key?: string; id?: string; enabled?: boolean; status?: string; version?: string; description?: string; tools?: string[]; source?: string; error?: string
  update_available?: boolean | null; catalog_tier?: string | null; catalog_name?: string | null
  /** The installer's record of a git or catalog install: where from, and the full commit it is at. */
  installed_source?: string | null; installed_sha?: string | null
  servers?: Array<{ name: string; state: string; sentence: string }>; settings_schema?: SettingField[] | null
}
/** One key of a plugin manifest's `config_schema`, with its current value (`PluginSettingField` in the gateway contract). */
interface SettingField {
  key: string; type: string; label?: string; description?: string; value?: unknown; default?: unknown
  choices?: string[] | null; env?: string | null; has_value?: boolean | null
}
const pluginsChanged = () => { useSlashCatalog.getState().invalidate(); window.dispatchEvent(new Event(PLUGINS_CHANGED)) }
/** Cards a filtered grid draws at first and adds per "Show more": the catalog holds about 2,600, so search and filters narrow it. */
const PAGE = 48
/** Cards one shelf shows before "See all": two rows of four. */
const SHELF = 8
/** The catalog as last read. It takes Hermes several seconds to build, so closing and reopening the tab does not ask again. */
let catalogCache: CatalogEntry[] = []
let catalogCacheGen = -1
const currentCatalogCache = (): CatalogEntry[] => (catalogCacheGen === pluginCatalogGeneration() ? catalogCache : [])

/** One plugin card: an installed plugin (`row`), a catalog entry (`entry`), or both when Hermes says the entry is installed. */
interface PluginItem {
  id: string; name: string; title: string; by: string; description: string; tier: string; category: string; version: string
  stars: number | null; art: string | null; featured: number; bundled: boolean; entry?: CatalogEntry; row?: AgentPlugin
}
type PluginTier = 'all' | 'installed' | 'updates' | 'official' | 'verified' | 'community'
interface PluginOpState { label: string; metric?: string; startedAt: number }
interface UpdateRunRow {
  name: string
  status: 'pending' | 'running' | 'updated' | 'current' | 'needs_review' | 'failed'
  detail?: string
  sha?: string
  review?: Review
  restart?: boolean
}
interface UpdateRunState {
  running: boolean
  phase: 'checking' | 'updating' | 'refreshing' | 'done'
  rows: UpdateRunRow[]
  manualSkipped: string[]
  otherSkipped: Array<{ name: string; reason: string }>
}

type Detail = { kind: 'plugin'; id: string; entry?: string } | { kind: 'skill'; name: string } | { kind: 'toolset'; name: string }

/** The icon of each kind comes before its words: catalog categories, the folders of bundled plugins, skill categories. */
const PLUGIN_ICONS: Record<string, LucideIcon> = {
  desktop: Monitor, memory: Brain, platform: MessageSquare, web: Globe, tools: Wrench, voice: Mic, automation: Timer, models: Sparkles,
  general: Package, platforms: MessageSquare, image_gen: Image, video_gen: Film, dashboard_auth: ShieldCheck, browser: Compass,
  cron_providers: Timer, delegation: GitFork
}
const SKILL_ICONS: Record<string, LucideIcon> = {
  'autonomous-ai-agents': Bot, 'software-development': Code, creative: Palette, devops: Server, email: Mail, github: GitBranch,
  productivity: ListChecks, research: FlaskConical, scientific: Atom, security: Shield, media: Play, mlops: Cpu, finance: Landmark,
  'note-taking': NotebookPen, 'smart-home': House, 'social-media': Share2, web: Globe, jev: Scale
}
/** Bundled plugins by the folder they ship in, in the order the folds are drawn; `general` takes the rest. */
const BUNDLED_GROUPS: Record<string, string> = {
  platforms: 'Messaging platforms', web: 'Web search and extraction', browser: 'Browser backends', image_gen: 'Image generation',
  video_gen: 'Video generation', dashboard_auth: 'Dashboard sign-in', cron_providers: 'Scheduling', delegation: 'Delegation',
  general: 'Other bundled plugins'
}
const pluginCategory = (category: string): string => (Object.hasOwn(PLUGIN_CATEGORIES, category) ? category : 'general')
const httpsOnly = (url?: string): string => (url && /^https:\/\//i.test(url) ? url : '')
/** Curated picks starting at this week's: the rotation of native Desktop and the website (catalog-featured.ts), so all three lead with the same one. */
function weekly<T>(picks: T[]): T[] {
  const start = picks.length ? Math.floor(Date.now() / (7 * 86_400_000)) % picks.length : 0
  return [...picks.slice(start), ...picks.slice(0, start)]
}
/** Split shell-like args respecting single/double quotes (so paths with spaces stay one arg). */
function splitArgs(raw: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote: '"' | "'" | null = null
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (quote) {
      if (ch === quote) quote = null
      else cur += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (cur) { out.push(cur); cur = '' }
    } else {
      cur += ch
    }
  }
  if (cur) out.push(cur)
  return out
}

function pluginKey(p: Pick<AgentPlugin, 'key' | 'name' | 'id'>): string {
  return p.key || p.name || p.id || ''
}

function hubPluginKey(h: { key?: string; path?: string; name?: string }): string {
  if (h.key) return h.key
  if (typeof h.path === 'string' && h.path) {
    // The key is what follows the LAST /plugins/: the Hermes folder's own path may hold one as well.
    const path = h.path.replace(/\\/g, '/')
    const at = path.toLowerCase().lastIndexOf('/plugins/')
    if (at >= 0 && path.length > at + 9) return path.slice(at + 9)
  }
  return h.name || ''
}

function Switch({ checked, disabled, busy, label, tip, onChange }: { checked: boolean; disabled?: boolean; busy?: boolean; label: string; tip?: string; onChange(next: boolean): void }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} aria-busy={busy || undefined} disabled={disabled} title={busy ? 'Hermes is applying the change' : tip}
      className="flex h-7 w-fit items-center gap-2 text-xs text-tx2 disabled:opacity-50" onClick={() => onChange(!checked)}>
      <span className={`relative inline-flex h-[18px] w-8 shrink-0 rounded-full transition-colors ${checked ? 'bg-ac' : 'bg-ln2'}`}>
        <span className={`absolute top-[3px] h-3 w-3 rounded-full transition-[left] ${checked ? 'left-[17px] bg-aci' : 'left-[3px] bg-sf'}`} />
      </span>
      <span className="inline-flex min-w-5 items-center gap-1">
        {busy ? <RotateCw size={11} strokeWidth={1.5} className="animate-spin text-tx3" /> : null}
        {checked ? 'On' : 'Off'}
      </span>
    </button>
  )
}

/** A plugin's own settings as its manifest declares them (`config_schema`). Hermes sends the fields with their values and
 *  checks every write against the same schema, so nothing here can write a key the plugin did not declare; a secret is
 *  never written here (Hermes refuses it): it is a key in Settings, Tools & Keys. */
/** A text or number setting is written on Enter or Save, never when focus leaves the field (the settings rule). */
function TextSetting({ field, label, current, busy, save, fail }: { field: SettingField; label: string; current: string; busy: boolean; save(field: SettingField, value: unknown): Promise<void>; fail(text: string): void }) {
  const [draft, setDraft] = useState(current)
  const raw = draft.trim()
  const commit = () => {
    if (raw === current) return
    if (field.type === 'number' && (raw === '' || !Number.isFinite(Number(raw)))) { fail(`${label} takes a number.`); return }
    void save(field, field.type === 'number' ? Number(raw) : raw)
  }
  return (
    <span className="flex items-center gap-2">
      <input className="input !h-7 w-40 text-xs" aria-label={label} value={draft} disabled={busy} inputMode={field.type === 'number' ? 'decimal' : undefined}
        onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') setDraft(current) }} />
      {raw !== current ? <button type="button" className="btn btn-primary !h-7 text-xs" aria-label={`Save ${label}`} title={`Save the new value of ${label} for this plugin (Enter)`} disabled={busy} onClick={commit}>Save</button> : null}
    </span>
  )
}

export function PluginSettings({ pluginId, fields, onSaved }: { pluginId: string; fields: SettingField[]; onSaved(row?: AgentPlugin): void }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const save = async (field: SettingField, value: unknown) => {
    setBusy(field.key); setError(null)
    try {
      const res = await window.gw.request<{ plugin?: AgentPlugin }>('plugins.manage', { action: 'settings', key: pluginId, values: { [field.key]: value } })
      onSaved(res?.plugin)
    } catch (err) { setError(ipcMessage(err)) } finally { setBusy(null) }
  }
  return (
    <div className="plate w-full space-y-2 rounded-md px-3 py-2" data-plugin-settings={pluginId}>
      {fields.map(f => {
        const label = f.label || f.key
        const current = f.value ?? f.default
        return (
          <div key={f.key} className="flex flex-wrap items-center gap-3 text-xs">
            <div className="min-w-[220px] flex-1">
              <div className="num text-tx">{label}</div>
              {f.description ? <p className="mt-0.5 leading-5 text-tx2">{f.description}</p> : null}
            </div>
            {f.type === 'boolean' ? (
              <Switch checked={current === true} disabled={busy === f.key} busy={busy === f.key} label={label} tip={`${current === true ? 'Turn off' : 'Turn on'} ${label} for this plugin`} onChange={next => void save(f, next)} />
            ) : f.type === 'enum' ? (
              <select className="input !h-7 !py-0 text-xs" aria-label={label} value={String(current ?? '')} disabled={busy === f.key} onChange={e => void save(f, e.target.value)}>
                {(f.choices ?? []).map(c => <option key={c} value={c}>{c}</option>)}
              </select>
            ) : f.type === 'string' || f.type === 'number' ? (
              <TextSetting key={`${f.key}:${String(current ?? '')}`} field={f} label={label} current={String(current ?? '')} busy={busy === f.key} save={save} fail={setError} />
            ) : f.type === 'secret' ? (
              <span className="text-tx3">{f.has_value ? 'Set' : 'Not set'}{f.env ? `: ${f.env}, in Settings, Tools & Keys` : ''}</span>
            ) : (
              <span className="num text-tx3" title="Change this value in Hermes's config. The window cannot edit a structured value">{JSON.stringify(current)}</span>
            )}
          </div>
        )
      })}
      {error ? <p className="text-xs text-rk" role="alert">{error}</p> : null}
    </div>
  )
}

export function CapabilitiesTab({ initialTab = 'skills' }: { initialTab?: CapSection }) {
  const [tab, setTab] = useState<CapSection>(initialTab)
  useEffect(() => { if (initialTab) setTab(initialTab) }, [initialTab])
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const gateway = useConnection().state
  const gatewayEpoch = useGatewayEpoch()

  const [skills, setSkills] = useState<SkillItem[]>([])
  const [toolsets, setToolsets] = useState<ToolsetItem[]>([])
  const [servers, setServers] = useState<McpServer[]>([])
  const [agentPlugins, setAgentPlugins] = useState<AgentPlugin[]>([])
  const [pluginStatus, setPluginStatus] = useState<Record<string, boolean>>({})

  const [busyKeys, setBusyKeys] = useState<ReadonlySet<string>>(() => new Set())
  const isBusy = (key: string) => busyKeys.has(key)
  const isBusyPrefix = (prefix: string) => {
    for (const k of busyKeys) if (k.startsWith(prefix)) return true
    return false
  }
  const setBusy = useCallback((key: string, on: boolean) => {
    setBusyKeys(prev => {
      if (on ? prev.has(key) : !prev.has(key)) return prev
      const next = new Set(prev)
      if (on) next.add(key); else next.delete(key)
      return next
    })
  }, [])
  const [category, setCategory] = useState<string>('all')
  const [skillDoc, setSkillDoc] = useState<{ name: string; content: string; path: string } | null>(null)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [tier, setTier] = useState<PluginTier>('all')
  const [pcat, setPcat] = useState<string>('all')
  const [shown, setShown] = useState(PAGE)
  useEffect(() => setShown(PAGE), [query, tier, pcat, category, tab])
  const [hubOpen, setHubOpen] = useState(false)
  const [hubQuery, setHubQuery] = useState('')
  const [hubResults, setHubResults] = useState<Array<{ name: string; identifier?: string; description?: string; source?: string; installed?: boolean; trust_level?: string }>>([])
  const [hubLoading, setHubLoading] = useState(false)
  const [hubNotice, setHubNotice] = useState<{ text: string; bad?: boolean } | null>(null)
  const [skillUpdates, setSkillUpdates] = useState<Array<{ name?: string; identifier?: string; source?: string }>>([])
  const [skillProviderErrors, setSkillProviderErrors] = useState<Array<{ source?: string; code?: string; message?: string }>>([])
  const [canUpdateOne, setCanUpdateOne] = useState(false)
  const updatesEpoch = useRef<number | null>(null)
  const [mcpTest, setMcpTest] = useState<Record<string, { loading?: boolean; ok?: boolean; text?: string; tools?: McpTestedTool[] }>>({})
  const [mcpAddOpen, setMcpAddOpen] = useState(false)
  const [mcpName, setMcpName] = useState('')
  const [mcpKind, setMcpKind] = useState<'http' | 'stdio'>('http')
  const [mcpUrl, setMcpUrl] = useState('')
  const [mcpAuthMode, setMcpAuthMode] = useState<'none' | 'oauth' | 'header'>('none')
  const [mcpToken, setMcpToken] = useState('')
  const [mcpCmd, setMcpCmd] = useState('')
  const [mcpArgs, setMcpArgs] = useState('')
  const [mcpNotice, setMcpNotice] = useState<{ text: string; bad?: boolean } | null>(null)
  const [mcpConfigChanged, setMcpConfigChanged] = useState(false)
  const chat = useChatStore()
  const openSessionId = chat(s => s.sessionId)
  const twoClick = useTwoClick()
  const wantedSkill = useRef('')

  const [pluginsLoading, setPluginsLoading] = useState(false)
  const [pluginHubMeta, setPluginHubMeta] = useState<Record<string, { source?: string; can_remove?: boolean; can_update_git?: boolean; runtime_status?: string }>>({})
  const [pluginAutoUpdate, setPluginAutoUpdate] = useState<boolean>(false)
  const [pluginInstallOpen, setPluginInstallOpen] = useState(false)
  const [pluginInstallRef, setPluginInstallRef] = useState('')
  // What Hermes wants looked at before it applies an install or update, with the call that answers it.
  const [pluginReview, setPluginReview] = useState<{ label: string; review: Review; retry(): void } | null>(null)
  const [pluginCatalog, setPluginCatalog] = useState<CatalogEntry[]>(() => currentCatalogCache())
  useEffect(() => {
    if (pluginCatalog.length > 0) {
      catalogCache = pluginCatalog
      catalogCacheGen = pluginCatalogGeneration()
    }
  }, [pluginCatalog])
  const catalogLoading = useRef(false)
  const aliveRef = useRef(true)
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false } }, [])
  const [pluginCatalogLoading, setPluginCatalogLoading] = useState(false)
  const [pluginNotice, setPluginNotice] = useState<Notice | null>(null)
  const [pluginOp, setPluginOp] = useState<PluginOpState | null>(null)
  const [opNow, setOpNow] = useState(0)
  const [updateRun, setUpdateRun] = useState<UpdateRunState | null>(null)
  useEffect(() => {
    if (!pluginOp) return
    setOpNow(Date.now())
    const id = window.setInterval(() => setOpNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [pluginOp])
  const [pluginErrors, setPluginErrors] = useState<Record<string, string>>({})
  const [pendingRestart, setPendingRestart] = useState<ReadonlySet<string>>(() => new Set())
  const markPendingRestart = useCallback((key: string, needed: boolean) => {
    if (!key) return
    setPendingRestart(prev => {
      if (needed ? prev.has(key) : !prev.has(key)) return prev
      const next = new Set(prev)
      if (needed) next.add(key); else next.delete(key)
      return next
    })
  }, [])
  // Track per-plugin mutation generations so an earlier in-flight load never overwrites a newer toggle.
  const opGenRef = useRef(0)
  const pluginGenRef = useRef<Map<string, number>>(new Map())

  const mergePlugins = useCallback((incoming: AgentPlugin[], startGen: number) => {
    setAgentPlugins(prev => {
      const prevByKey = new Map(prev.map(x => [pluginKey(x), x]))
      return incoming.map(row => {
        const k = pluginKey(row)
        if ((pluginGenRef.current.get(k) ?? 0) > startGen) {
          const existing = prevByKey.get(k)
          if (existing) return { ...row, enabled: existing.enabled, status: existing.status }
        }
        return row
      })
    })
  }, [])

  const loadAll = useCallback(async () => {
    setLoading(true)
    setPluginsLoading(true)
    setError(null)
    const startGen = ++opGenRef.current

    // Load fast endpoints independently so a slow plugins.manage RPC (~11s) never blocks Skills, Connectors or Toolsets.
    const fast = Promise.allSettled([
      window.capabilities.skills().then(v => { if (Array.isArray(v)) setSkills(v) }),
      window.capabilities.toolsets().then(v => { if (Array.isArray(v)) setToolsets(v) }),
      window.capabilities.mcpList().then(v => setServers(Array.isArray(v?.servers) ? v.servers : [])),
      window.plugins.status().then(v => { if (v) setPluginStatus(v) })
    ]).then(results => {
      const fails = results.slice(0, 3).filter(r => r.status === 'rejected')
      if (fails.length === 3) setError(ipcMessage((fails[0] as PromiseRejectedResult).reason))
    }).finally(() => setLoading(false))

    // Settle pluginsHub and plugins.manage independently: whichever resolves first paints the list immediately.
    let managedLoaded = false
    let managedError: unknown = null
    let hubError: unknown = null

    const autoUpP = window.capabilities.pluginsAutoUpdateGet()
      .then(v => setPluginAutoUpdate(Boolean(v?.auto_apply)))
      .catch(() => {})

    const hubP = window.capabilities.pluginsHub().then(hub => {
      const hubList = Array.isArray(hub?.plugins) ? hub.plugins : []
      const meta: Record<string, { source?: string; can_remove?: boolean; can_update_git?: boolean; runtime_status?: string }> = {}
      for (const h of hubList) {
        const k = hubPluginKey(h)
        if (k) meta[k] = h
        if (h?.name && !meta[h.name]) meta[h.name] = h
      }
      setPluginHubMeta(meta)
      if (!managedLoaded && hubList.length > 0) {
        mergePlugins(hubList.map((h: any) => ({
          name: h.name, key: hubPluginKey(h), version: h.version, description: h.description, source: h.source,
          enabled: h.runtime_status === 'enabled', status: h.runtime_status
        })), startGen)
        setPluginsLoading(false)
      }
    }).catch(err => { hubError = err })

    const managedP = window.gw.request<{ plugins?: AgentPlugin[]; entries?: AgentPlugin[] }>('plugins.manage', { action: 'list' }).then(managed => {
      const list = managed?.plugins ?? (managed as any)?.entries ?? []
      if (Array.isArray(list)) {
        managedLoaded = true
        // B3: plugins.manage rows report `status: 'enabled'|'disabled'` (not boolean `enabled`).
        mergePlugins(list.map(p => ({
          ...p,
          enabled: p.status !== undefined ? p.status === 'enabled' : Boolean(p.enabled)
        })), startGen)
        setPluginsLoading(false)
      }
    }).catch(err => { managedError = err })

    const slow = Promise.all([hubP, managedP, autoUpP]).finally(() => {
      if (managedError && hubError) {
        setPluginNotice({ text: `Could not load plugins: ${ipcMessage(hubError)}`, bad: true })
      }
      setPluginsLoading(false)
    })

    await Promise.all([fast, slow])
  }, [mergePlugins])

  useEffect(() => {
    if (gateway === 'ready') void loadAll()
  }, [gateway, gatewayEpoch, loadAll])

  // Skills with a newer version upstream. Read once per gateway connection when the Skills tab is shown; slow but read-only.
  const loadSkillUpdates = useCallback(async (force = false) => {
    if (typeof window.capabilities.skillsUpdates !== 'function') return
    if (!force && updatesEpoch.current === gatewayEpoch) return
    updatesEpoch.current = gatewayEpoch
    try {
      const res = await window.capabilities.skillsUpdates()
      if (!aliveRef.current) return
      setSkillUpdates(Array.isArray(res?.updates) ? res.updates : [])
      setSkillProviderErrors(Array.isArray(res?.provider_errors) ? res.provider_errors : [])
      setCanUpdateOne(res?.canUpdateOne === true)
    } catch { /* an older gateway has no updates route: no badges, nothing said */ }
  }, [gatewayEpoch])
  useEffect(() => {
    if (gateway === 'ready' && tab === 'skills') void loadSkillUpdates()
  }, [gateway, tab, loadSkillUpdates])

  const q = query.trim().toLowerCase()

  const categories = useMemo(() => {
    const set = new Set<string>()
    for (const s of skills) set.add(s.category || 'general')
    return ['all', ...[...set].sort()]
  }, [skills])

  const filteredSkills = useMemo(() => skills.filter(s => {
    if (category !== 'all' && (s.category || 'general') !== category) return false
    if (!q) return true
    return `${s.name} ${s.description ?? ''} ${s.category ?? ''}`.toLowerCase().includes(q)
  }).sort((a, b) => (b.usage ?? 0) - (a.usage ?? 0) || a.name.localeCompare(b.name)), [skills, category, q])

  const duplicatePluginNames = useMemo(() => {
    const counts = new Map<string, number>()
    for (const p of agentPlugins) counts.set(p.name, (counts.get(p.name) ?? 0) + 1)
    return new Set([...counts.entries()].filter(([, n]) => n > 1).map(([n]) => n))
  }, [agentPlugins])

  const filteredServers = useMemo(() => servers.filter(s => !q || `${s.name} ${s.description ?? ''} ${s.plugin ?? ''} ${s.command ?? ''} ${s.url ?? ''}`.toLowerCase().includes(q)), [servers, q])
  const filteredToolsets = useMemo(() => toolsets.filter(t => !q || `${t.name} ${t.label ?? ''} ${t.description ?? ''} ${(t.tools ?? []).join(' ')}`.toLowerCase().includes(q)), [toolsets, q])

  const toggleSkill = async (s: SkillItem, next: boolean) => {
    const k = `skill:${s.name}`
    setBusy(k, true)
    try {
      await window.capabilities.skillToggle(s.name, next)
      setSkills(list => list.map(x => (x.name === s.name ? { ...x, enabled: next } : x)))
      useSlashCatalog.getState().invalidate()
    } catch (err) { setError(ipcMessage(err)) } finally { setBusy(k, false) }
  }

  const toggleSkillLock = async (s: SkillItem) => {
    const k = `lock:${s.name}`
    setBusy(k, true)
    const next = !s.locked
    try {
      await window.capabilities.skillLock(s.name, next)
      setSkills(list => list.map(x => (x.name === s.name ? { ...x, locked: next } : x)))
    } catch (err) { setError(ipcMessage(err)) } finally { setBusy(k, false) }
  }

  const inspectSkill = async (name: string) => {
    setDetail({ kind: 'skill', name })
    wantedSkill.current = name
    let doc: { name: string; content: string; path: string }
    try {
      doc = { ...(await window.capabilities.skillContent(name)), name }
    } catch (err) { doc = { name, content: `Could not read SKILL.md: ${ipcMessage(err)}`, path: '' } }
    if (wantedSkill.current === name) setSkillDoc(doc)
  }

  const pollAction = async (res: any, label: string, fallbackActionName?: string, say: (notice: { text: string; bad?: boolean }) => void = setHubNotice) => {
    if (res?.ok === false) {
      say({ text: `${label} failed: ${res?.error || res?.message || 'refused'}`, bad: true })
      return
    }
    // B5: Hermes polls named background action logs at `/api/actions/{name}/status`.
    const actionName = typeof res?.name === 'string' && res.name ? res.name : fallbackActionName
    if (!actionName || res?.running === false) {
      say({ text: res?.message || `${label} completed.` })
      await loadAll()
      return
    }
    say({ text: `${label} running...` })
    let fails = 0
    for (let i = 0; i < 60; i += 1) {
      await new Promise(r => setTimeout(r, 1000))
      if (!aliveRef.current) return
      try {
        const st = await window.capabilities.actionStatus(actionName)
        if (!aliveRef.current) return
        fails = 0
        if (st?.running === true) continue
        const ok = st?.exit_code === 0 || st?.ok === true || String(st?.status ?? '').toLowerCase() === 'completed'
        const detail = Array.isArray(st?.lines) ? String(st.lines.filter((l: unknown) => String(l).trim()).at(-1) ?? '').trim() : String(st?.error || st?.stderr || st?.output || '').trim().split('\n').pop()
        say({ text: ok ? `${label} finished.${detail ? ` ${detail}` : ''}` : `${label} failed: ${detail || st?.error || 'check log'}`, bad: !ok })
        await loadAll()
        return
      } catch (err) {
        if (!aliveRef.current) return
        if (++fails >= 5) {
          say({ text: `${label} status check failed: ${ipcMessage(err)}`, bad: true })
          return
        }
      }
    }
    if (aliveRef.current) say({ text: `${label} is still running in the background. Click Refresh shortly.` })
  }

  const searchHub = async () => {
    setHubLoading(true); setHubNotice(null)
    try {
      if (!hubQuery.trim()) {
        const res = await window.capabilities.skillsOfficial()
        setHubResults(Array.isArray(res?.skills) ? res.skills : [])
      } else {
        const res = await window.capabilities.skillsSearch(hubQuery.trim())
        const found = Array.isArray(res?.results) ? res.results : Array.isArray(res?.skills) ? res.skills : []
        setHubResults(found)
        const late: string[] = Array.isArray(res?.timed_out) ? res.timed_out.map(String) : []
        if (late.length) setHubNotice({ text: `${found.length ? 'The list may be incomplete: ' : 'The search timed out: '}${late.join(', ')} did not answer in time. Search again to retry.`, bad: true })
      }
    } catch (err) { setHubNotice({ text: ipcMessage(err), bad: true }) } finally { setHubLoading(false) }
  }

  const installHubSkill = async (identifier: string) => {
    const k = `install:${identifier}`
    setBusy(k, true); setHubNotice(null)
    try {
      const res = await window.capabilities.skillsInstall(identifier)
      await pollAction(res, `Install ${identifier}`)
      useSlashCatalog.getState().invalidate()
    } catch (err) { setHubNotice({ text: ipcMessage(err), bad: true }) } finally { setBusy(k, false) }
  }

  const updateHubSkill = async (s: SkillItem, updateName?: string) => {
    const k = `hub-up:${s.name}`
    setBusy(k, true); setHubNotice(null)
    try {
      const res = await window.capabilities.skillsUpdateOne(updateName || s.hub_name || s.name)
      await pollAction(res, `Update ${s.name}`)
      useSlashCatalog.getState().invalidate()
      void loadSkillUpdates(true)
    } catch (err) { setHubNotice({ text: `Update ${s.name} failed: ${ipcMessage(err)}`, bad: true }) } finally { setBusy(k, false) }
  }

  const uninstallSkill = async (name: string) => {
    // Two clicks with dwell guard: there is no undo.
    if (!twoClick.confirm(`skill:${name}`)) return
    const k = `uninstall:${name}`
    setBusy(k, true)
    try {
      const res = await window.capabilities.skillsUninstall(name)
      await pollAction(res, `Uninstall ${name}`)
      useSlashCatalog.getState().invalidate()
    } catch (err) { setError(ipcMessage(err)) } finally { setBusy(k, false) }
  }

  const addMcpServer = async () => {
    if (!mcpName.trim()) return
    setBusy('mcp:add', true); setMcpNotice(null)
    try {
      const body: Record<string, unknown> = { name: mcpName.trim() }
      if (mcpKind === 'http') {
        if (!mcpUrl.trim()) throw new Error('Server URL is required')
        body.url = mcpUrl.trim()
        body.auth = mcpAuthMode
        if (mcpToken.trim()) body.bearer_token = mcpToken.trim()
      } else {
        if (!mcpCmd.trim()) throw new Error('Command is required')
        body.command = mcpCmd.trim()
        body.args = mcpArgs.trim() ? splitArgs(mcpArgs.trim()) : []
      }
      const res = await window.capabilities.mcpAdd(body)
      if (res?.ok === false || res?.error) throw new Error(String(res.error || res.message || 'MCP add refused'))
      setMcpNotice({ text: `Added MCP server ${mcpName.trim()}.` })
      setMcpConfigChanged(true)
      setMcpName(''); setMcpUrl(''); setMcpToken(''); setMcpCmd(''); setMcpArgs(''); setMcpAddOpen(false)
      await loadAll()
    } catch (err) { setMcpNotice({ text: ipcMessage(err), bad: true }) } finally { setBusy('mcp:add', false) }
  }

  const removeMcpServer = async (name: string) => {
    if (!twoClick.confirm(`mcp:${name}`)) return
    const k = `mcp-rm:${name}`
    setBusy(k, true); setMcpNotice(null)
    try {
      const res = await window.capabilities.mcpRemove(name)
      if (res?.ok === false || res?.error) throw new Error(String(res.error || res.message || 'Remove failed'))
      setMcpNotice({ text: `Removed MCP server ${name}.` })
      setMcpConfigChanged(true)
      await loadAll()
    } catch (err) { setMcpNotice({ text: ipcMessage(err), bad: true }) } finally { setBusy(k, false) }
  }

  const authMcpServer = async (name: string) => {
    const k = `mcp-auth:${name}`
    setBusy(k, true); setMcpNotice(null)
    try {
      const res = await window.capabilities.mcpAuth(name)
      // B7: check explicit failure before reporting auth started.
      if (res?.ok === false || res?.error) {
        setMcpNotice({ text: `Auth failed for ${name}: ${res.error || res.message || 'refused'}`, bad: true })
        return
      }
      const url = res?.auth_url || res?.authorization_url || res?.verification_url || res?.url
      if (url) { openWeb(url); setMcpNotice({ text: `Opened OAuth sign-in tab for ${name}. Complete sign-in there, then click Test.` }) }
      else setMcpNotice({ text: res?.message || `No OAuth URL returned for ${name}.`, bad: !res?.message })
    } catch (err) { setMcpNotice({ text: ipcMessage(err), bad: true }) } finally { setBusy(k, false) }
  }

  const signOutMcpServer = async (name: string) => {
    if (!twoClick.confirm(`mcp-out:${name}`)) return
    const k = `mcp-auth:${name}`
    setBusy(k, true); setMcpNotice(null)
    try {
      await window.capabilities.mcpSignOut(name)
      setMcpNotice({ text: `Signed out of ${name}. The server stays in the list; Auth signs in again.` })
      await loadAll()
    } catch (err) { setMcpNotice({ text: `Could not sign out of ${name}: ${ipcMessage(err)}`, bad: true }) } finally { setBusy(k, false) }
  }

  const loadPluginCatalog = useCallback(async (force = false) => {
    if (catalogLoading.current || (!force && currentCatalogCache().length > 0)) return
    catalogLoading.current = true
    setPluginCatalogLoading(true)
    try {
      const res = await window.capabilities.pluginsCatalog()
      setPluginCatalog(Array.isArray(res?.entries) ? res.entries : [])
    } catch (err) {
      setPluginNotice({ text: `Could not load the plugin catalog: ${ipcMessage(err)}`, bad: true })
    } finally { catalogLoading.current = false; setPluginCatalogLoading(false) }
  }, [])
  // The shelves are the catalog: read it when the Plugins tab is shown, not behind a button.
  useEffect(() => { if (gateway === 'ready' && tab === 'plugins') void loadPluginCatalog() }, [gateway, tab, loadPluginCatalog])
  // After a gateway restart, bust the plugin catalog cache and clear restart-required badges now that the gateway reloaded.
  const prevEpoch = useRef(gatewayEpoch)
  useEffect(() => {
    const before = prevEpoch.current
    if (gatewayEpoch === before) return
    prevEpoch.current = gatewayEpoch
    if (before === 0 || gateway !== 'ready') return
    invalidatePluginCatalogCache()
    catalogCache = []
    // shortcut: gatewayEpoch advances on any ready reconnect, not only a process restart; switch to gateway boot id if ConnStatus exposes one.
    setPendingRestart(new Set())
    if (tab === 'plugins') void loadPluginCatalog(true)
  }, [gateway, gatewayEpoch, tab, loadPluginCatalog])

  const syncUpdateRunRow = useCallback((name: string, patch: Partial<UpdateRunRow>) => {
    setUpdateRun(prev => (prev && prev.rows.some(r => r.name === name)
      ? { ...prev, rows: prev.rows.map(r => (r.name === name ? { ...r, ...patch } : r)) }
      : prev))
  }, [])

  const installPlugin = async (opts: { identifier?: string; catalog_name?: string; force?: boolean }) => {
    const label = opts.catalog_name || opts.identifier || ''
    if (!label.trim()) return
    // E3: require dwell-guarded two-click confirm before installing an arbitrary external URL/path.
    if (opts.identifier && !opts.catalog_name && !opts.force && !twoClick.confirm(`ext:${opts.identifier.trim()}`)) return
    const k = `plugin-install:${label}`
    setPluginReview(null)
    setBusy(k, true); setPluginNotice(null)
    setPluginOp({ label: `Installing ${label}`, metric: `Installing ${label}`, startedAt: Date.now() })
    try {
      const res = await window.capabilities.pluginsInstall({
        identifier: opts.identifier ?? '',
        ...(opts.catalog_name ? { catalog_name: opts.catalog_name } : {}),
        ...(opts.force ? { force: true } : {}),
        enable: true
      })
      const review = reviewOf(res)
      if (review) {
        setPluginReview({
          label: `Install ${label}`,
          review,
          retry: () => void installPlugin({ ...opts, force: true })
        })
        setPluginNotice({ text: `Install ${label} needs your review: ${review.reason}`, bad: true })
        return
      }
      if (res?.ok === false || res?.error) throw new Error(String(res.error || 'Install refused'))
      setPluginNotice(describeInstall(label, res))
      if (needsPluginRestart(res)) markPendingRestart(String(res?.activation?.key || res?.plugin_name || opts.catalog_name || label), true)
      setPluginInstallRef(''); setPluginInstallOpen(false)
      setPluginCatalog(list => list.map(e => (e.name === opts.catalog_name ? { ...e, installed: true } : e)))
      pluginsChanged()
      await loadAll()
    } catch (err) {
      // Hermes answers a refused install with its text only (HTTP 400): a caution scan or an existing copy is what force
      // answers; never offer force retry on a dangerous scan verdict.
      const [reason, ...lines] = ipcMessage(err).split('\n').map(l => l.trim()).filter(Boolean)
      const isDangerous = /\bdangerous\b/i.test([reason, ...lines].join(' '))
      if (!opts.force && /security scan blocked|already exists/i.test(reason ?? '')) {
        setPluginReview({
          label: `Install ${label}`,
          review: { reason: reason ?? 'Install blocked', lines, retry: isDangerous ? null : 'force' },
          retry: () => void installPlugin({ ...opts, force: true })
        })
      }
      setPluginNotice({ text: `Install ${label} failed: ${reason ?? 'refused'}`, bad: true })
    } finally { setBusy(k, false); setPluginOp(null) }
  }

  const updatePlugin = async (id: string, name: string, opts?: { accept_capabilities?: boolean; force?: boolean }) => {
    const k = `plugin-up:${id}`
    setPluginReview(null); setBusy(k, true); setPluginNotice(null)
    setPluginOp({ label: `Updating ${name}`, metric: `Updating ${name}`, startedAt: Date.now() })
    syncUpdateRunRow(name, { status: 'running', detail: 'Downloading, scanning & applying...', review: undefined })
    try {
      const res = await window.capabilities.pluginsUpdate(id, opts)
      const review = reviewOf(res)
      if (review) {
        // Nothing changed: Hermes waits for the answer to what it shows (added capabilities, or scan findings).
        setPluginReview({
          label: `Update ${name}`, review,
          retry: () => void updatePlugin(id, name, review.retry === 'force' ? { force: true } : { accept_capabilities: true })
        })
        syncUpdateRunRow(name, { status: 'needs_review', detail: review.reason, review })
        setPluginNotice({ text: `Update ${name} needs your review: ${review.reason}`, bad: true })
        return
      }
      if (res?.ok === false || res?.error) throw new Error(String(res.error || 'Update refused'))
      const restart = needsPluginRestart(res)
      setPluginNotice(describeUpdate(name, res))
      syncUpdateRunRow(name, {
        status: res?.unchanged ? 'current' : 'updated',
        sha: typeof res?.sha === 'string' ? res.sha.slice(0, 8) : undefined,
        detail: res?.unchanged ? 'Already up to date' : undefined,
        restart
      })
      if (restart) markPendingRestart(id, true)
      pluginsChanged()
      await loadAll()
    } catch (err) {
      const msg = ipcMessage(err)
      syncUpdateRunRow(name, { status: 'failed', detail: msg })
      setPluginNotice({ text: `Update ${name} failed: ${msg}`, bad: true })
    } finally { setBusy(k, false); setPluginOp(null) }
  }

  const checkPluginUpdates = async () => {
    setBusy('plugin-check', true); setPluginReview(null); setPluginNotice(null); setUpdateRun(null)
    setPluginOp({ label: 'Checking installed plugins for updates', metric: 'Checking plugins', startedAt: Date.now() })
    const startGen = ++opGenRef.current
    try {
      const res = await window.gw.request<{ check_results?: unknown[]; plugins?: AgentPlugin[] }>('plugins.manage', { action: 'check' })
        .catch(err => { throw parseGatewayError(err) })
      if (Array.isArray(res?.plugins)) {
        mergePlugins(res.plugins.map(p => ({ ...p, enabled: p.status !== undefined ? p.status === 'enabled' : Boolean(p.enabled) })), startGen)
      }
      setPluginNotice(describeCheckUpdates(res))
    } catch (err) {
      const code = (err as { code?: number })?.code
      if (code === 4017 || code === -32601) {
        setPluginNotice({ text: 'This Hermes version does not support read-only plugin update checks. Use Update all instead.', bad: true })
      } else {
        setPluginNotice({ text: `Update check failed: ${ipcMessage(err)}`, bad: true })
      }
    } finally { setBusy('plugin-check', false); setPluginOp(null) }
  }

  const updateAllPlugins = async () => {
    setBusy('plugin-up-all', true); setPluginReview(null); setPluginNotice(null)
    const startedAt = Date.now()
    setPluginOp({ label: 'Checking installed plugins for updates', metric: 'Checking plugins', startedAt })
    setUpdateRun({ running: true, phase: 'checking', rows: [], manualSkipped: [], otherSkipped: [] })
    const startGen = ++opGenRef.current
    try {
      let checkRes: { check_results?: unknown[]; plugins?: AgentPlugin[] } | null = null
      try {
        checkRes = await window.gw.request<{ check_results?: unknown[]; plugins?: AgentPlugin[] }>('plugins.manage', { action: 'check' })
          .catch(err => { throw parseGatewayError(err) })
      } catch (err) {
        const code = (err as { code?: number })?.code
        if (code !== 4017 && code !== -32601) throw err
      }
      if (!checkRes) {
        // Older gateway without read-only check: fall back to the monolithic update-all route while keeping TerminalLoader visible.
        if (aliveRef.current) {
          setUpdateRun(null)
          setPluginOp({ label: 'Updating plugins', metric: 'Updating all plugins', startedAt })
        }
        const out = await window.capabilities.pluginsUpdateAll()
        if (aliveRef.current) setPluginNotice(describeUpdateAll(out))
        pluginsChanged()
        await loadAll()
        return
      }
      if (Array.isArray(checkRes.plugins) && aliveRef.current) {
        mergePlugins(checkRes.plugins.map(p => ({ ...p, enabled: p.status !== undefined ? p.status === 'enabled' : Boolean(p.enabled) })), startGen)
      }
      const plan = planBatchUpdate(checkRes)
      if (!plan.movable.length) {
        if (aliveRef.current) {
          setUpdateRun({ running: false, phase: 'done', rows: [], manualSkipped: plan.manualSkipped, otherSkipped: plan.otherSkipped })
        }
        return
      }
      const initialRows: UpdateRunRow[] = plan.movable.map(name => ({ name, status: 'pending' }))
      if (aliveRef.current) {
        setUpdateRun({ running: true, phase: 'updating', rows: initialRows, manualSkipped: plan.manualSkipped, otherSkipped: plan.otherSkipped })
      }
      let anyMoved = false
      // shortcut: `/update` does not expose `unattended: true`, so git-install capability widening and `--ref` holds
      // are only gated by stock monolithic `update-all`; upgrade when Hermes's `/update` accepts `unattended` or streams progress.
      // Cards are keyed by pluginKey(row); check_results name a plugin by its display name, so the chip must use the row's key.
      const batchRow = (n: string) => (checkRes?.plugins ?? []).find(p => p.name === n || pluginKey(p) === n) ?? agentPlugins.find(p => p.name === n || pluginKey(p) === n)
      for (let i = 0; i < plan.movable.length; i += 1) {
        const name = plan.movable[i]
        if (aliveRef.current) {
          setPluginOp({ label: `Updating ${name}`, metric: `${i + 1} of ${plan.movable.length} · ${name}`, startedAt })
          syncUpdateRunRow(name, { status: 'running', detail: 'Downloading, scanning & applying...' })
        }
        try {
          const res = await window.capabilities.pluginsUpdate(name)
          const review = reviewOf(res)
          if (review) {
            if (aliveRef.current) syncUpdateRunRow(name, { status: 'needs_review', detail: review.reason, review })
          } else if (res?.ok === false || res?.error) {
            if (aliveRef.current) syncUpdateRunRow(name, { status: 'failed', detail: String(res.error || 'Update refused') })
          } else {
            const moved = !res?.unchanged
            if (moved) anyMoved = true
            const restart = needsPluginRestart(res)
            if (restart && aliveRef.current) {
              const row = batchRow(name)
              markPendingRestart(row ? pluginKey(row) : name, true)
            }
            if (aliveRef.current) {
              syncUpdateRunRow(name, {
                status: moved ? 'updated' : 'current',
                sha: typeof res?.sha === 'string' ? res.sha.slice(0, 8) : undefined,
                detail: moved ? undefined : 'Already up to date',
                restart
              })
            }
          }
        } catch (err) {
          if (aliveRef.current) syncUpdateRunRow(name, { status: 'failed', detail: ipcMessage(err) })
        }
      }
      if (aliveRef.current) {
        setPluginOp({ label: 'Refreshing plugin list', metric: 'Refreshing plugins', startedAt })
        setUpdateRun(prev => (prev ? { ...prev, phase: 'refreshing' } : prev))
      }
      if (anyMoved) pluginsChanged()
      await loadAll()
      if (aliveRef.current) setUpdateRun(prev => (prev ? { ...prev, running: false, phase: 'done' } : prev))
    } catch (err) {
      if (aliveRef.current) {
        setUpdateRun(null)
        setPluginNotice({ text: `Update all failed: ${ipcMessage(err)}`, bad: true })
      }
    } finally {
      if (aliveRef.current) { setBusy('plugin-up-all', false); setPluginOp(null) }
    }
  }

  const removePlugin = async (id: string, name: string) => {
    // Two clicks with dwell guard: the bin sits beside the on/off switch.
    if (!twoClick.confirm(`plugin:${id}`)) return
    const k = `plugin-rm:${id}`
    setBusy(k, true); setPluginNotice(null); setPluginReview(null)
    try {
      const res = await window.capabilities.pluginsRemove(id)
      if (res?.ok === false || res?.error) throw new Error(String(res.error || res.message || 'Remove failed'))
      markPendingRestart(id, false)
      setPluginNotice(describeRemove(name, res))
      // The catalog names a plugin differently from its folder (hermes-memory-wiki installs as memory-wiki): read it again.
      void loadPluginCatalog(true)
      pluginsChanged()
      await loadAll()
    } catch (err) { setPluginNotice({ text: `Remove ${name} failed: ${ipcMessage(err)}`, bad: true }) } finally { setBusy(k, false) }
  }

  const togglePluginAutoUpdate = async (next: boolean) => {
    setBusy('plugin-autoup', true); setPluginNotice(null); setPluginReview(null)
    try {
      // B4: `_PluginAutoUpdateBody` expects `{ enabled: bool }`, not `auto_apply`.
      await window.capabilities.pluginsAutoUpdateSet({ enabled: next })
      setPluginAutoUpdate(next)
      setPluginNotice({ text: `Plugin auto-update ${next ? 'enabled' : 'disabled'}.` })
    } catch (err) { setPluginNotice({ text: ipcMessage(err), bad: true }) } finally { setBusy('plugin-autoup', false) }
  }

  const rescanPlugins = async () => {
    setBusy('plugin-rescan', true); setPluginNotice(null); setPluginReview(null)
    setPluginOp({ label: 'Rescanning plugin directories', metric: 'Rescanning plugins', startedAt: Date.now() })
    try {
      await window.capabilities.pluginsRescan()
      setPluginNotice({ text: 'Rescanned plugin directories.' })
      await loadAll()
    } catch (err) { setPluginNotice({ text: ipcMessage(err), bad: true }) } finally { setBusy('plugin-rescan', false); setPluginOp(null) }
  }

  const togglePlugin = async (p: AgentPlugin, next: boolean) => {
    const key = pluginKey(p)
    if (!key) return
    const busyId = `plugin:${key}`
    const prevEnabled = Boolean(p.enabled)
    const prevStatus = p.status
    const myGen = ++opGenRef.current
    pluginGenRef.current.set(key, myGen)
    setBusy(busyId, true)
    setPluginNotice(null); setPluginReview(null)
    setPluginErrors(prev => {
      if (!(key in prev)) return prev
      const copy = { ...prev }
      delete copy[key]
      return copy
    })
    // Flip optimistically so rapid clicks across rows register immediately; roll back on failure.
    setAgentPlugins(list => list.map(x => (pluginKey(x) === key ? { ...x, enabled: next, status: next ? 'enabled' : 'disabled' } : x)))
    try {
      const res = await window.capabilities.pluginToggle(key, next)
      if (res?.error || res?.ok === false) throw new Error(String(res.error || 'Plugin toggle refused'))
      // Hermes says what the change did: an enable names what is live now and what waits for the next session; a disable
      // stays loaded in the running gateway until it restarts.
      if (pluginGenRef.current.get(key) === myGen) {
        setPluginNotice(describeToggle(p.name || key, next, res))
        markPendingRestart(key, next && needsPluginRestart(res))
      }
      useSlashCatalog.getState().invalidate()
      if (PLUGIN_TABS.some(t => t.backendId === p.name)) {
        void window.plugins.status().then(v => { if (v) setPluginStatus(v) }).catch(() => {})
        pluginsChanged()
      }
    } catch (err) {
      const msg = ipcMessage(err)
      if (pluginGenRef.current.get(key) === myGen) {
        setAgentPlugins(list => list.map(x => (pluginKey(x) === key ? { ...x, enabled: prevEnabled, status: prevStatus } : x)))
      }
      setPluginErrors(prev => ({ ...prev, [key]: msg }))
      setPluginNotice({ text: `${p.name || key}: ${msg}`, bad: true })
    } finally {
      setBusy(busyId, false)
    }
  }

  const toggleMcp = async (s: McpServer, next: boolean) => {
    const k = `mcp:${s.name}`
    setBusy(k, true)
    try {
      await window.capabilities.mcpToggle(s.name, next)
      setServers(list => list.map(x => (x.name === s.name ? { ...x, enabled: next } : x)))
      setMcpConfigChanged(true)
    } catch (err) { setError(ipcMessage(err)) } finally { setBusy(k, false) }
  }

  const reloadMcp = async () => {
    if (!openSessionId || isBusy('mcp-reload')) return
    setBusy('mcp-reload', true); setMcpNotice(null)
    try {
      const res = await window.gw.request<{ status?: string; message?: string; session?: string; unavailable?: string[] }>('reload.mcp', { session_id: openSessionId, confirm: true })
      if (res?.status === 'confirm_required' || res?.status === 'cancelled') {
        setMcpNotice({ text: res.message || 'Hermes did not apply the MCP reload.', bad: true })
        return
      }
      if (res?.session === 'busy') {
        setMcpNotice({ text: 'A turn is running in this conversation, so it keeps its old MCP servers. Try again when the turn ends.', bad: true })
        return
      }
      const unavailable = Array.isArray(res?.unavailable) ? res.unavailable : []
      if (unavailable.length) {
        setMcpNotice({ text: `This conversation now uses the new MCP servers, but these did not connect: ${unavailable.join(', ')}.`, bad: true })
        setMcpConfigChanged(false)
        return
      }
      setMcpNotice({ text: 'This conversation now uses the new MCP servers.' })
      setMcpConfigChanged(false)
    } catch (err) { setMcpNotice({ text: `Could not reload MCP servers: ${ipcMessage(err)}`, bad: true }) } finally { setBusy('mcp-reload', false) }
  }

  const toggleMcpTool = async (s: McpServer, toolName: string) => {
    const k = `mcp-tool:${s.name}:${toolName}`
    setBusy(k, true); setMcpNotice(null)
    try {
      const next = toggleToolInServer(s, toolName)
      const res = await window.capabilities.mcpTools(s.name, next) as { ok?: boolean; error?: string; tools?: { include?: string[]; exclude?: string[] } | null } | undefined
      if (res?.ok === false || res?.error) throw new Error(String(res.error || 'Hermes refused the change'))
      const tools = res && 'tools' in res ? (res.tools ?? undefined) : next
      setServers(list => list.map(x => (x.name === s.name ? { ...x, tools } : x)))
      setMcpConfigChanged(true)
    } catch (err) { setMcpNotice({ text: `Could not change tools for ${s.name}: ${ipcMessage(err)}`, bad: true }) } finally { setBusy(k, false) }
  }

  const testMcp = async (name: string, refresh = false) => {
    setMcpTest(m => ({ ...m, [name]: { ...m[name], loading: true } }))
    try {
      const res = await window.capabilities.mcpTest(name, refresh)
      const extras = [
        typeof res.prompts === 'number' && res.prompts > 0 ? `${res.prompts} ${res.prompts === 1 ? 'prompt' : 'prompts'}` : '',
        typeof res.resources === 'number' && res.resources > 0 ? `${res.resources} ${res.resources === 1 ? 'resource' : 'resources'}` : ''
      ].filter(Boolean)
      setMcpTest(m => ({
        ...m,
        [name]: {
          ok: res.ok,
          text: res.ok
            ? `Connected · ${res.tools?.length ?? 0} tools${extras.length ? ` · ${extras.join(' · ')}` : ''}`
            : (res.error || 'Connection failed'),
          tools: (res.tools ?? []).map(t => ({
            name: t.name,
            ...(t.description ? { description: t.description } : {}),
            ...(typeof t.schema_chars === 'number' ? { schema_chars: t.schema_chars } : {}),
            ...(t.annotations ? { annotations: t.annotations } : {})
          }))
        }
      }))
    } catch (err) {
      setMcpTest(m => ({ ...m, [name]: { ok: false, text: ipcMessage(err) } }))
    }
  }

  const toggleToolset = async (t: ToolsetItem, next: boolean) => {
    const k = `toolset:${t.name}`
    setBusy(k, true)
    try {
      await window.capabilities.toolsetToggle(t.name, next)
      setToolsets(list => list.map(x => (x.name === t.name ? { ...x, enabled: next } : x)))
    } catch (err) { setError(ipcMessage(err)) } finally { setBusy(k, false) }
  }

  const tabs: Array<{ id: CapSection; label: string; count?: number }> = [
    { id: 'skills', label: 'Skills', count: skills.length },
    { id: 'plugins', label: 'Plugins', count: agentPlugins.length },
    { id: 'connectors', label: 'Connectors', count: servers.length },
    { id: 'toolsets', label: 'Toolsets', count: toolsets.length }
  ]

  // One card per plugin, whether it is installed, in the catalog, or both.
  const pluginItems = useMemo<PluginItem[]>(() => {
    const byName = new Map(pluginCatalog.map(e => [e.name, e]))
    const matched = new Set<string>()
    const items = agentPlugins.map((row): PluginItem => {
      const key = pluginKey(row) || row.name
      const source = row.source || (pluginHubMeta[key] ?? pluginHubMeta[row.name])?.source || ''
      const bundled = source === 'bundled'
      // Art, stars and tier belong to a catalog entry only when Hermes itself says that entry is installed: a local
      // plugin that merely shares a community entry's name must not wear its picture.
      const found = bundled ? undefined : byName.get(row.catalog_name || row.name)
      const entry = found?.installed ? found : undefined
      if (entry) matched.add(entry.name)
      return {
        id: `i:${key}`, name: row.name || key, title: entry?.title || (bundled ? row.name || key : capLabel(row.name || key)),
        by: entry?.maintainer || (bundled ? `Bundled with Hermes · ${key}` : source === 'git' ? 'Git checkout' : 'Local plugin'),
        description: row.description || entry?.description || '', tier: entry?.tier || (bundled ? 'bundled' : 'local'),
        category: entry ? pluginCategory(entry.category) : key.includes('/') ? key.split('/')[0] : 'general',
        version: row.version || entry?.version || '', stars: entry?.stars ?? null, art: entry?.image ? pluginArt(entry.name) : null,
        featured: entry?.featured ?? 0, entry, row, bundled
      }
    })
    // Plugins someone installed come before the ones Hermes ships with.
    items.sort((a, b) => Number(a.bundled) - Number(b.bundled))
    for (const e of pluginCatalog) {
      if (matched.has(e.name)) continue
      items.push({
        id: `c:${e.name}`, name: e.name, title: e.title || capLabel(e.name), by: e.maintainer, description: e.description, tier: e.tier,
        category: pluginCategory(e.category), version: e.version, stars: e.stars, art: e.image ? pluginArt(e.name) : null,
        featured: e.featured, entry: e, bundled: false
      })
    }
    return items
  }, [agentPlugins, pluginCatalog, pluginHubMeta])

  const featuredPlugins = useMemo(() => weekly(pluginItems.filter(i => i.featured > 0).sort((a, b) => a.featured - b.featured)), [pluginItems])
  const pluginMatches = useMemo(() => pluginItems.filter(i => {
    if (tier === 'installed' ? !i.row : tier === 'updates' ? i.row?.update_available !== true : tier !== 'all' && i.tier !== tier) return false
    if (pcat !== 'all' && i.category !== pcat) return false
    return hasWords(`${i.name} ${i.title} ${i.by} ${i.description} ${i.category} ${i.tier}`, query)
  }), [pluginItems, tier, pcat, query])
  const updateCount = useMemo(() => agentPlugins.filter(p => p.update_available === true).length, [agentPlugins])
  const browsingPlugins = !q && tier === 'all' && pcat === 'all'

  const featuredSkills = useMemo(() => weekly((curation.featured.skills as string[])
    .map(key => skills.find(s => `${s.category}/${s.name}` === key)).filter((s): s is SkillItem => !!s)), [skills])
  const skillShelves = useMemo(() => {
    const groups = new Map<string, SkillItem[]>()
    for (const s of filteredSkills) {
      const cat = s.category || 'general'
      const list = groups.get(cat)
      if (list) list.push(s); else groups.set(cat, [s])
    }
    const used = (list: SkillItem[]) => list.reduce((n, s) => n + (s.usage ?? 0), 0)
    // The categories Hermes actually uses lead; a large one that is never loaded sinks.
    return [...groups.entries()].sort((a, b) => used(b[1]) - used(a[1]) || a[0].localeCompare(b[0]))
  }, [filteredSkills])
  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const s of skills) counts.set(s.category || 'general', (counts.get(s.category || 'general') ?? 0) + 1)
    return counts
  }, [skills])
  const browsingSkills = !q && category === 'all'

  const tierChip = (t: string) => (
    t === 'official' ? <span className="set-chip bg-ac/15 text-ac" title="Built and maintained by Nous Research">Official</span>
      : t === 'verified' ? <span className="set-chip bg-nu/10 text-nu" title="From the company behind the integration, verified by Nous">Verified</span>
        : t === 'community' ? <span className="set-chip bg-sf3 text-tx3" title="Community plugin: listed, not reviewed by Nous">Community</span>
          : <span className="set-chip bg-sf3 text-tx3">{t === 'bundled' ? 'Bundled' : 'Local'}</span>
  )

  /** The one control a plugin card carries: its switch when installed (plus a 1-click Update when one is waiting), Install when not. */
  const pluginAction = (i: PluginItem, primary = false, withCardUpdate = false) => {
    if (i.row) {
      const row = i.row
      const key = pluginKey(row) || row.name
      const busy = isBusy(`plugin:${key}`)
      const updating = isBusy(`plugin-up:${key}`)
      const isDup = duplicatePluginNames.has(row.name) && key !== row.name
      const hub = pluginHubMeta[key] ?? pluginHubMeta[row.name]
      const showUpdate = withCardUpdate && row.update_available === true && !i.bundled && (hub ? Boolean(hub.can_remove) : true)
      return (
        <>
          {showUpdate ? (
            <button type="button" className="btn btn-quiet !h-7 px-2 text-xs text-ac" disabled={updating || isBusy('plugin-up-all')}
              title={updating ? `Updating ${row.name}` : `Update ${row.name} to its latest version`}
              onClick={() => void updatePlugin(key, row.name)}>
              <RefreshCw size={11} className={updating ? 'animate-spin' : ''} />{updating ? 'Updating...' : 'Update'}
            </button>
          ) : null}
          <Switch checked={Boolean(row.enabled)} disabled={busy || updating || isBusy('plugin-up-all')} busy={busy} label={`Toggle ${isDup ? key : row.name}`}
            tip={row.enabled ? 'Turn off this plugin. New sessions stop loading it, but the running gateway keeps what it loaded until it restarts.' : 'Turn on this plugin. Hermes loads it now where it can; tools and prompt sections arrive with the next session.'}
            onChange={next => void togglePlugin(row, next)} />
        </>
      )
    }
    const e = i.entry
    if (!e) return null
    if (e.installed) return <span className="set-chip gap-1 bg-ps/15 text-ps"><Check size={11} />Installed</span>
    const installing = isBusy(`plugin-install:${e.name}`)
    const confirmKey = `cat:${e.name}`
    const confirming = twoClick.armed === confirmKey
    return (
      <button type="button" className={`btn !h-7 text-xs ${primary && !confirming ? 'btn-primary' : ''}`} disabled={installing}
        title={installing ? 'Hermes is installing this plugin' : e.tier !== 'community' ? `Install ${i.title} and turn it on. Hermes downloads it first, which can take a while.`
          : confirming ? 'Click again to install it. Its code runs inside Hermes and Nous has not reviewed it.'
            : 'Install this community plugin. Its code runs inside Hermes and Nous has not reviewed it. Takes a second click.'}
        onClick={() => {
          // A community entry is unreviewed code that runs inside Hermes: two clicks with dwell guard, like an outside address.
          if (e.tier === 'community' && !twoClick.confirm(confirmKey)) return
          void installPlugin({ catalog_name: e.name })
        }}>
        {installing ? 'Installing...' : confirming ? <span className="text-rk">Install unreviewed code?</span> : <><Plus size={12} strokeWidth={1.6} />Install</>}
      </button>
    )
  }

  const commitChip = (p?: AgentPlugin) => p?.installed_sha
    ? <span className="set-chip num bg-sf3 text-tx3" title={`Installed at commit ${p.installed_sha}${p.installed_source ? ` from ${p.installed_source}` : ''}`}>@{p.installed_sha.slice(0, 7)}</span>
    : null

  const pluginChips = (i: PluginItem) => {
    const key = i.row ? pluginKey(i.row) || i.row.name : ''
    return (
      <>
        {tierChip(i.tier)}
        {key && pendingRestart.has(key) ? <span className="set-chip bg-ng/15 text-ng" title="Restart the Hermes gateway so this plugin finishes loading">Restart required</span> : null}
        {i.row?.update_available ? <span className="set-chip bg-ac/15 text-ac">Update</span> : null}
        {i.version ? <span className="set-chip num bg-sf3 text-tx3">v{i.version}</span> : null}
        {commitChip(i.row)}
        <Stars count={i.stars} />
      </>
    )
  }
  const openPluginDetail = (i: PluginItem) => setDetail({ kind: 'plugin', id: i.id, entry: i.entry?.name })

  const pluginCard = (i: PluginItem, pictured = true) => {
    const rowError = i.row ? pluginErrors[pluginKey(i.row)] || i.row.error : undefined
    return (
      <CapCard key={i.id} title={i.title} mono={i.bundled} by={i.by} description={i.description} icon={PLUGIN_ICONS[i.category] ?? Puzzle} tintKey={i.category}
        art={pictured ? i.art : undefined} off={i.row ? !i.row.enabled : false} onOpen={() => openPluginDetail(i)}
        chips={pluginChips(i)} action={pluginAction(i, false, true)}
        note={rowError ? <p className="line-clamp-2 text-xs text-rk" role="alert">{rowError}</p> : undefined} />
    )
  }

  const openRowReview = (row: UpdateRunRow) => {
    if (!row.review) return
    const review = row.review
    setPluginReview({
      label: `Update ${row.name}`,
      review,
      retry: () => void updatePlugin(row.name, row.name, review.retry === 'force' ? { force: true } : { accept_capabilities: true })
    })
    setPluginNotice({ text: `Update ${row.name} needs your review: ${review.reason}`, bad: true })
  }

  const pluginProgressBar = (inGlass: boolean) => {
    const elapsed = pluginOp ? formatElapsed(Math.max(0, (opNow || Date.now()) - pluginOp.startedAt)) : ''
    const opMetric = pluginOp ? `${pluginOp.metric ?? pluginOp.label} · ${elapsed}` : ''
    const showBatch = !inGlass && updateRun !== null
    if (!pluginOp && !showBatch) return null
    const rows = updateRun?.rows ?? []
    const updatedN = rows.filter(r => r.status === 'updated').length
    const reviewN = rows.filter(r => r.status === 'needs_review').length
    const failedN = rows.filter(r => r.status === 'failed').length
    const doneN = rows.filter(r => r.status !== 'pending' && r.status !== 'running').length
    const activeN = Math.min(rows.length, doneN + (rows.some(r => r.status === 'running') ? 1 : 0))
    const anyOpBusy = isBusy('plugin-up-all') || isBusyPrefix('plugin-up:')
    return (
      <div className="space-y-2.5" data-plugin-progress>
        {pluginOp ? <TerminalLoader label={pluginOp.label} metric={opMetric} /> : null}
        {showBatch && updateRun ? (
          <div className="set-card space-y-2.5 px-4 py-3 text-xs" data-plugin-update-run role="status" aria-live="polite">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-tx">
                  {updateRun.running
                    ? updateRun.phase === 'checking'
                      ? 'Checking installed plugins for updates...'
                      : updateRun.phase === 'refreshing'
                        ? 'Refreshing plugin list...'
                        : `Updating ${activeN} of ${rows.length} plugins`
                    : rows.length === 0
                      ? 'All updatable plugins are already up to date.'
                      : 'Plugin update run finished'}
                </span>
                {updatedN > 0 ? <span className="set-chip bg-ps/15 text-ps">{updatedN} updated</span> : null}
                {reviewN > 0 ? <span className="set-chip bg-ng/15 text-ng">{reviewN} {reviewN === 1 ? 'needs' : 'need'} review</span> : null}
                {failedN > 0 ? <span className="set-chip bg-rk/15 text-rk">{failedN} failed</span> : null}
              </div>
              {!updateRun.running ? (
                <button type="button" className="shrink-0 text-tx3 hover:text-tx" onClick={() => setUpdateRun(null)}>Dismiss</button>
              ) : null}
            </div>
            {rows.length > 0 ? (
              <ul className="space-y-1.5" data-plugin-update-rows>
                {rows.map(r => (
                  <li key={r.name} data-update-row={r.name} data-update-status={r.status}
                    className="flex flex-wrap items-center justify-between gap-2 rounded bg-bg2/60 px-2.5 py-1.5">
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                        {r.status === 'running' ? <TerminalSpinner size={14} />
                          : r.status === 'updated' || r.status === 'current' ? <Check size={13} strokeWidth={1.8} className="text-ps" />
                            : r.status === 'needs_review' ? <Shield size={13} strokeWidth={1.6} className="text-ng" />
                              : r.status === 'failed' ? <AlertCircle size={13} strokeWidth={1.6} className="text-rk" />
                                : <span className="inline-block h-1.5 w-1.5 rounded-full bg-tx3/60" aria-hidden="true" />}
                      </span>
                      <span className="num shrink-0 font-medium text-tx">{r.name}</span>
                      <span className={`min-w-0 flex-1 truncate ${r.status === 'failed' ? 'text-rk' : r.status === 'updated' ? 'text-ps' : r.status === 'needs_review' ? 'text-tx2' : 'text-tx3'}`} title={r.detail}>
                        {r.status === 'pending' ? 'Waiting'
                          : r.status === 'running' ? (r.detail || 'Updating...')
                            : r.status === 'updated' ? `Updated${r.sha ? ` to @${r.sha}` : ''}`
                              : r.status === 'current' ? 'Already up to date'
                                : r.detail || (r.status === 'needs_review' ? 'Needs your review' : 'Update failed')}
                      </span>
                      {r.restart ? <span className="set-chip bg-ng/15 text-ng">Restart required</span> : null}
                    </div>
                    {r.status === 'needs_review' && r.review ? (
                      <button type="button" className="btn btn-quiet !h-6 shrink-0 px-2 text-xs text-ng" disabled={anyOpBusy}
                        onClick={() => openRowReview(r)}>Review &amp; update</button>
                    ) : r.status === 'failed' ? (
                      <button type="button" className="btn btn-quiet !h-6 shrink-0 px-2 text-xs text-rk" disabled={anyOpBusy}
                        onClick={() => void updatePlugin(r.name, r.name)}>Retry</button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
            {updateRun.otherSkipped.length > 0 ? (
              <p className="text-ng">
                Needs attention: {updateRun.otherSkipped.map(s => `${s.name} (${s.reason})`).join('; ')}.
              </p>
            ) : null}
            {updateRun.manualSkipped.length > 0 ? (
              <p className="text-tx3" data-manual-skipped>
                Skipped {updateRun.manualSkipped.length} local {updateRun.manualSkipped.length === 1 ? 'plugin' : 'plugins'} (not auto-updatable): {updateRun.manualSkipped.join(', ')}.
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    )
  }

  const pluginNoticeBar = (inGlass: boolean) => pluginNotice ? (
    <div className={`${inGlass ? 'plate rounded-md' : 'set-card'} px-4 py-2.5 text-xs ${pluginNotice.bad ? 'text-rk' : 'text-ps'}`} role="status">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <span className="min-w-0 flex-1 leading-5">{pluginNotice.text}</span>
        <button type="button" className="shrink-0 text-tx3 hover:text-tx" onClick={() => { setPluginNotice(null); setPluginReview(null) }}>Dismiss</button>
      </div>
      {pluginReview ? (
        <div className="mt-2 space-y-2 text-tx2">
          {pluginReview.review.lines.length ? (
            <ul className="plate num max-h-40 space-y-0.5 overflow-y-auto rounded-md px-3 py-2 leading-5">
              {pluginReview.review.lines.map((line, i) => <li key={i}>{line}</li>)}
            </ul>
          ) : null}
          {pluginReview.review.retry ? (
            <button type="button" className="btn !h-7 text-xs text-rk" onClick={pluginReview.retry}>
              {pluginReview.review.retry === 'accept_capabilities' ? `Accept these and ${pluginReview.label.toLowerCase()}` : `${pluginReview.label} anyway`}
            </button>
          ) : <p>Hermes does not apply a plugin its security scan calls dangerous.</p>}
        </div>
      ) : null}
    </div>
  ) : null

  const skillSwitch = (s: SkillItem) => (
    <Switch checked={s.enabled !== false} disabled={isBusy(`skill:${s.name}`)} busy={isBusy(`skill:${s.name}`)} label={`Toggle ${s.name}`}
      tip={`${s.enabled !== false ? 'Turn off' : 'Turn on'} this skill for new sessions`} onChange={next => void toggleSkill(s, next)} />
  )
  const updateForSkill = (s: SkillItem) => {
    const names = [s.hub_name, s.name].filter((n): n is string => Boolean(n))
    return skillUpdates.find(u => {
      const ident = u.identifier ?? ''
      return names.some(n => u.name === n || ident === n) || names.includes(ident.split(/[/:]/).filter(Boolean).pop() ?? '')
    })
  }
  const skillCard = (s: SkillItem, withCategory = false) => {
    const cat = s.category || 'general'
    const upd = updateForSkill(s)
    return (
      <CapCard key={s.name} mono title={s.name} description={s.description} icon={SKILL_ICONS[cat] ?? BookOpen} tintKey={cat}
        off={s.enabled === false} onOpen={() => void inspectSkill(s.name)}
        items={[{ icon: Power, label: s.enabled === false ? 'Turn on' : 'Turn off', off: isBusy(`skill:${s.name}`), on: () => toggleSkill(s, s.enabled === false) }, { icon: s.locked ? Unlock : Lock, label: s.locked ? 'Unlock' : 'Lock', off: isBusy(`lock:${s.name}`), on: () => toggleSkillLock(s) }, { icon: TextCursor, label: 'Use in chat', on: () => window.dispatchEvent(new CustomEvent('hw:compose', { detail: `/${s.name} ` })) }]}
        chips={<>
          {upd ? <span className="set-chip bg-ac/15 text-ac">Update available</span> : null}
          {typeof s.usage === 'number' && s.usage > 0 ? <span className="set-chip num bg-sf3 text-tx2">{compact(s.usage)} uses</span> : null}
          {withCategory ? <span className="set-chip bg-sf2 text-tx3">{capLabel(cat)}</span> : null}
        </>}
        action={<>
          {upd && canUpdateOne ? (
            <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={isBusy(`hub-up:${s.name}`)}
              title={`Update ${s.name} from the Skills Hub to the newer version`} onClick={() => void updateHubSkill(s, upd.name || upd.identifier || s.hub_name || s.name)}>
              {isBusy(`hub-up:${s.name}`) ? 'Updating...' : 'Update'}
            </button>
          ) : null}
          <button type="button" className="icon-btn !h-7 !w-7" disabled={isBusy(`lock:${s.name}`)}
            aria-label={s.locked ? `Unlock skill ${s.name}` : `Lock skill ${s.name}`}
            title={s.locked ? 'Unlock this skill so the agent may edit it again' : 'Lock this skill so the agent cannot edit it'} onClick={() => void toggleSkillLock(s)}>
            {s.locked ? <Lock size={14} strokeWidth={1.5} className="text-ng" /> : <Unlock size={14} strokeWidth={1.5} />}
          </button>
          {skillSwitch(s)}
        </>} />
    )
  }

  const detailPlugin = detail?.kind === 'plugin'
    ? pluginItems.find(i => i.id === detail.id) ?? pluginItems.find(i => !!detail.entry && i.entry?.name === detail.entry)
    : undefined
  const detailSkill = detail?.kind === 'skill' ? skills.find(s => s.name === detail.name) : undefined
  const detailToolset = detail?.kind === 'toolset' ? toolsets.find(t => t.name === detail.name) : undefined
  const closeDetail = () => setDetail(null)

  const pluginModal = (i: PluginItem) => {
    const p = i.row
    const e = i.entry
    const key = p ? pluginKey(p) || p.name : ''
    const name = p?.name || i.name
    const hub = p ? pluginHubMeta[key] ?? pluginHubMeta[name] : undefined
    // Hermes can update a catalog install (a re-pin, no .git folder) as well as a git checkout.
    const canUpdate = !!p && Boolean(hub?.can_remove) && (p.update_available === true || Boolean(hub?.can_update_git))
    const removing = twoClick.armed === `plugin:${key}`
    const canvasDef = pluginTabById(name)
    const fields = p?.settings_schema ?? []
    const rowError = p ? pluginErrors[key] || p.error : undefined
    const toolCount = p?.tools?.length || e?.tools || 0
    const repo = httpsOnly(e?.repo)
    const docs = httpsOnly(e?.docs)
    return (
      <CapModal title={i.title} by={i.by} icon={PLUGIN_ICONS[i.category] ?? Puzzle} tintKey={i.category} art={i.art} onClose={closeDetail}>
        <div className="flex flex-wrap items-center gap-1.5">
          {tierChip(i.tier)}
          <span className="set-chip bg-sf2 text-tx3">{PLUGIN_CATEGORIES[i.category]?.label ?? BUNDLED_GROUPS[i.category] ?? capLabel(i.category)}</span>
          {p && key !== name ? <span className="set-chip num bg-sf3 text-tx2">{key}</span> : null}
          {i.version ? <span className="set-chip num bg-sf3 text-tx3">v{i.version}</span> : null}
          {commitChip(p)}
          {toolCount ? <span className="set-chip num bg-sf3 text-tx2">{toolCount} {toolCount === 1 ? 'tool' : 'tools'}</span> : null}
          {e?.hooks ? <span className="set-chip num bg-sf3 text-tx2">{e.hooks} {e.hooks === 1 ? 'hook' : 'hooks'}</span> : null}
          {e?.env.length ? <span className="set-chip num bg-sf3 text-tx2" title="Keys this plugin needs in Settings, Tools & Keys">needs {e.env.join(', ')}</span> : null}
          {key && pendingRestart.has(key) ? <span className="set-chip bg-ng/15 text-ng" title="Restart the Hermes gateway so this plugin finishes loading">Restart required</span> : null}
          {p?.update_available ? <span className="set-chip bg-ac/15 text-ac">Update available</span> : null}
          <Stars count={i.stars} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {pluginAction(i, true)}
          {canUpdate ? (
            <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={isBusy(`plugin-up:${key}`) || isBusy('plugin-up-all')}
              title={isBusy(`plugin-up:${key}`) || isBusy('plugin-up-all') ? 'Hermes is already updating plugins' : `Update ${name} to its latest version. Hermes may ask you to review what the update adds first.`} onClick={() => void updatePlugin(key, name)}>
              <RefreshCw size={11} className={isBusy(`plugin-up:${key}`) ? 'animate-spin' : ''} />Update
            </button>
          ) : null}
          {canvasDef && p ? (
            <button type="button" className="btn btn-quiet !h-7 text-xs" title={`Close this detail and open the ${canvasDef.title} tab in the canvas`} onClick={() => { closeDetail(); openPlugin(canvasDef.id) }}><Puzzle size={12} strokeWidth={1.5} />Open tab</button>
          ) : null}
          {repo ? <button type="button" className="btn btn-quiet !h-7 text-xs" title="Open this plugin's repository in a canvas tab" onClick={() => { closeDetail(); openWeb(repo) }}><ExternalLink size={12} strokeWidth={1.5} />Repository</button> : null}
          {docs && docs !== repo ? <button type="button" className="btn btn-quiet !h-7 text-xs" title="Open this plugin's documentation in a canvas tab" onClick={() => { closeDetail(); openWeb(docs) }}><BookOpen size={12} strokeWidth={1.5} />Documentation</button> : null}
          {p && hub?.can_remove ? (
            <button type="button" className={`btn btn-quiet ml-auto !h-7 text-xs ${removing ? 'text-rk' : ''}`}
              aria-label={removing ? `Confirm remove plugin ${name}` : `Remove plugin ${name}`}
              title={removing ? 'Click again to delete this plugin from this machine. What it loaded stays in the running gateway until the gateway restarts.' : 'Remove this plugin from Hermes. Takes a second click, and what it loaded stays in the running gateway until the gateway restarts.'}
              disabled={isBusy(`plugin-rm:${key}`)} onClick={() => void removePlugin(key, name)}>
              <Trash2 size={12} />{removing ? `Delete ${name}?` : 'Remove'}
            </button>
          ) : null}
        </div>
        {pluginProgressBar(true)}
        {pluginNoticeBar(true)}
        {i.description ? <p className="whitespace-pre-line text-sm leading-[21px] text-tx2">{i.description}</p> : null}
        {/* Hermes's own sentence for a plugin server that is not connected (its app is closed, a key is missing). */}
        {p?.enabled ? (p.servers ?? []).filter(s => s.state !== 'connected' && s.sentence).map(s => (
          <p key={s.name} className="text-xs text-tx3">{s.name}: {s.sentence}</p>
        )) : null}
        {rowError ? <p className="text-xs text-rk" role="alert">{rowError}</p> : null}
        {p && fields.length ? (
          <div>
            <h4 className="mb-1.5 text-xs font-medium text-tx3">Settings</h4>
            <PluginSettings pluginId={key} fields={fields}
              onSaved={row => setAgentPlugins(list => list.map(x => (pluginKey(x) === key && row?.settings_schema ? { ...x, settings_schema: row.settings_schema } : x)))} />
          </div>
        ) : null}
        {p?.tools?.length ? (
          <div>
            <h4 className="mb-1.5 text-xs font-medium text-tx3">Tools it adds</h4>
            <div className="flex flex-wrap gap-1.5">{p.tools.map(t => <span key={t} className="set-chip num bg-sf2 text-tx2">{t}</span>)}</div>
          </div>
        ) : null}
      </CapModal>
    )
  }

  const skillModal = (s: SkillItem) => {
    const cat = s.category || 'general'
    const doc = skillDoc?.name === s.name ? skillDoc : null
    const armed = twoClick.armed === `skill:${s.name}`
    return (
      <CapModal title={s.name} by={`${capLabel(cat)} · ${s.provenance === 'hub' ? 'from the Skills Hub' : s.provenance === 'bundled' ? 'bundled with Hermes' : 'written on this machine'}`}
        icon={SKILL_ICONS[cat] ?? BookOpen} tintKey={cat} onClose={closeDetail}>
        <div className="flex flex-wrap items-center gap-2">
          {skillSwitch(s)}
          {typeof s.usage === 'number' && s.usage > 0 ? <span className="set-chip num bg-sf3 text-tx2">{s.usage} uses</span> : null}
          <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={isBusy(`lock:${s.name}`)} onClick={() => void toggleSkillLock(s)}>
            {s.locked ? <><Lock size={12} strokeWidth={1.5} className="text-ng" />Locked: unlock</> : <><Unlock size={12} strokeWidth={1.5} />Lock against agent edits</>}
          </button>
          {doc?.path ? (
            <button type="button" className="btn btn-quiet !h-7 text-xs" onClick={() => { closeDetail(); openFile(doc.path) }}><ExternalLink size={12} strokeWidth={1.5} />Open in Canvas</button>
          ) : null}
          {(s.provenance === 'hub' || s.source === 'hub') ? (
            <button type="button" className={`btn btn-quiet ml-auto !h-7 text-xs ${armed ? 'text-rk' : ''}`} disabled={isBusy(`uninstall:${s.name}`)}
              title={armed ? 'Click again to uninstall this skill. There is no undo, but you can install it again from the Skills Hub.' : 'Uninstall this skill from Hermes. Takes a second click.'} onClick={() => void uninstallSkill(s.name)}>
              <Trash2 size={12} />{armed ? `Uninstall ${s.name}?` : 'Uninstall'}
            </button>
          ) : null}
        </div>
        {hubNotice ? <p className={`text-xs ${hubNotice.bad ? 'text-rk' : 'text-tx2'}`} role="status">{hubNotice.text}</p> : null}
        {error ? <p className="text-xs text-rk" role="alert">{error}</p> : null}
        {s.description ? <p className="text-sm leading-[21px] text-tx2">{s.description}</p> : null}
        <p className="text-xs text-tx3">A change applies to new sessions.</p>
        {doc ? (
          <div>
            {doc.path ? <p className="num mb-1.5 truncate text-xs text-tx3" title={doc.path}>{doc.path}</p> : null}
            <pre className="plate num max-h-[46vh] overflow-auto whitespace-pre-wrap rounded-md p-4 text-xs leading-5 text-tx2">{doc.content}</pre>
          </div>
        ) : <p className="text-xs text-tx3">Reading SKILL.md...</p>}
      </CapModal>
    )
  }

  const toolsetModal = (t: ToolsetItem) => {
    const tools = Array.isArray(t.tools) ? t.tools : []
    return (
      <CapModal title={t.label || t.name} by={t.name} icon={Wrench} tintKey="toolsets" onClose={closeDetail}>
        <div className="flex flex-wrap items-center gap-2">
          <Switch checked={t.enabled !== false} disabled={isBusy(`toolset:${t.name}`)} busy={isBusy(`toolset:${t.name}`)} label={`Toggle ${t.name}`}
            tip={`${t.enabled !== false ? 'Turn off' : 'Turn on'} this toolset for new sessions`} onChange={next => void toggleToolset(t, next)} />
          <span className="set-chip num bg-sf3 text-tx2">{(() => { const n = tools.length || t.tool_count || 0; return `${n} ${n === 1 ? 'tool' : 'tools'}` })()}</span>
        </div>
        {error ? <p className="text-xs text-rk" role="alert">{error}</p> : null}
        {t.description ? <p className="text-sm leading-[21px] text-tx2">{t.description}</p> : null}
        {tools.length ? <div className="flex flex-wrap gap-1.5">{tools.map(name => <span key={name} className="set-chip num bg-sf2 text-tx2">{name}</span>)}</div> : null}
      </CapModal>
    )
  }

  const moreButton = (total: number) => total > shown ? (
    <div className="flex items-center justify-center gap-3 pt-4">
      <button type="button" className="btn !h-7 text-xs" onClick={() => setShown(n => n + PAGE)}>Show {Math.min(PAGE, total - shown)} more</button>
      <span className="num text-xs text-tx3">{shown} of {total}</span>
    </div>
  ) : null
  const seeAll = (count: number, onClick: () => void, what = '') => (
    <button type="button" className="btn btn-quiet !h-7 shrink-0 text-xs" onClick={onClick}>See all {count}{what}<ArrowRight size={12} strokeWidth={1.5} /></button>
  )

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg" data-capabilities-tab>
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-2 bg-sb pr-3 shadow-[inset_0_-1px_0_var(--ln-soft)]">
        <div className="flex h-9 items-center" role="tablist" aria-label="Capabilities sections">
          {tabs.map(t => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className="tab gap-1.5" onClick={() => setTab(t.id)}>
              <span>{t.label}</span>
              {typeof t.count === 'number' && t.count > 0 ? <span className="num text-xs text-tx3">{t.count}</span> : null}
            </button>
          ))}
        </div>
        <div className="ml-auto flex h-9 min-w-[190px] flex-1 basis-0 items-center justify-end gap-2">
          <label className="input flex !h-7 w-[250px] min-w-0 shrink items-center gap-1.5 !px-2 !py-0">
            <Search size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
            <input className="w-full bg-transparent text-xs text-tx outline-none placeholder:text-tx3"
              placeholder={tab === 'plugins' ? 'Search installed and catalog plugins...' : `Search ${tab}...`} value={query} onChange={e => setQuery(e.target.value)} aria-label="Search capabilities" />
          </label>
          <button type="button" className="btn btn-quiet !h-7" disabled={loading} title={loading ? 'Hermes is still answering' : 'Read these lists from Hermes again'} onClick={() => { void loadAll(); if (tab === 'plugins') void loadPluginCatalog(true) }}>
            <RotateCw size={13} strokeWidth={1.5} className={loading ? 'animate-spin' : ''} />
            <span>{loading ? 'Loading' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="cap-page mx-auto max-w-[1320px] space-y-6">
          {error ? <div className="set-card p-3 text-xs text-rk" role="alert">{error}</div> : null}
          {gateway !== 'ready' ? <p className="py-10 text-center text-sm text-tx3">Waiting for the Hermes gateway...</p> : null}

          {tab === 'skills' ? (
            <>
              <div className="flex flex-wrap items-start gap-2">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1" role="group" aria-label="Skill categories">
                  <Chip on={category === 'all'} count={skills.length} onClick={() => setCategory('all')}>All</Chip>
                  {categories.slice(1).map(cat => (
                    <Chip key={cat} on={category === cat} count={categoryCounts.get(cat)} onClick={() => setCategory(cat)}>{capLabel(cat)}</Chip>
                  ))}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button type="button" className="btn btn-quiet !h-7 text-xs" aria-expanded={hubOpen} onClick={() => { setHubOpen(v => !v); if (!hubOpen && hubResults.length === 0) void searchHub() }}>
                    <Download size={13} strokeWidth={1.5} />{hubOpen ? 'Hide Skills Hub' : 'Browse Skills Hub'}
                  </button>
                  <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={isBusy('hub:update')} title="Ask Hermes to update the skills it installed from the Skills Hub. It runs in the background." onClick={async () => {
                    if (isBusy('hub:update')) return
                    setBusy('hub:update', true)
                    try {
                      await pollAction(await window.capabilities.skillsUpdate(), 'Skills Hub update')
                      void loadSkillUpdates(true)
                    }
                    catch (e) { setHubNotice({ text: ipcMessage(e), bad: true }) }
                    finally { setBusy('hub:update', false) }
                  }}>
                    <RefreshCw size={13} strokeWidth={1.5} className={isBusy('hub:update') ? 'animate-spin' : ''} />Update Hub
                  </button>
                </div>
              </div>

              {skillProviderErrors.length > 0 ? (
                <div className="set-card px-3.5 py-2 text-xs text-ng" role="status">
                  Some skill sources could not be checked: {skillProviderErrors.map(e => `${e.source || 'a source'}: ${e.message || e.code || 'no answer'}`).join(' · ')}
                </div>
              ) : null}

              {hubNotice ? (
                <div className={`set-card flex items-center justify-between gap-2 px-3.5 py-2 text-xs ${hubNotice.bad ? 'text-rk' : 'text-tx2'}`} role="status">
                  <span>{hubNotice.text}</span>
                  <button type="button" className="text-tx3 hover:text-tx" onClick={() => setHubNotice(null)}>Dismiss</button>
                </div>
              ) : null}

              {hubOpen ? (
                <Shelf title="Skills Hub" count={hubResults.length || undefined} blurb="Search every skill source Hermes knows, or leave the field empty for the official catalog.">
                  <div className="mb-3 flex items-center gap-2">
                    <input className="input !h-8 flex-1 text-sm" aria-label="Search the Skills Hub" placeholder="Search the Skills Hub..."
                      value={hubQuery} onChange={e => setHubQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void searchHub() }} />
                    <button type="button" className="btn btn-primary !h-8" disabled={hubLoading} title={hubLoading ? 'Hermes is still searching' : hubQuery.trim() ? 'Search every skill source Hermes knows (Enter)' : 'List the official skills (Enter)'} onClick={() => void searchHub()}>
                      {hubLoading ? 'Searching...' : 'Search'}
                    </button>
                  </div>
                  {hubResults.length > 0 ? (
                    <div className="cap-grid">
                      {hubResults.map(item => {
                        const id = item.identifier || item.name
                        const alreadyInstalled = Boolean(item.installed) || skills.some(s => s.name === item.name)
                        const reviewed = item.trust_level === 'builtin' || item.trust_level === 'trusted'
                        return (
                          <CapCard key={id} mono title={item.name} by={item.source} description={item.description} icon={Download} tintKey="hub"
                            chips={alreadyInstalled ? <span className="set-chip gap-1 bg-ps/15 text-ps"><Check size={11} />Installed</span>
                              : reviewed ? <span className="set-chip bg-ac/15 text-ac">Official</span> : <span className="set-chip bg-sf3 text-tx3" title="Not reviewed by Nous">Community</span>}
                            action={alreadyInstalled ? undefined : (
                              <button type="button" className="btn !h-7 text-xs" disabled={isBusy(`install:${id}`)}
                                title={isBusy(`install:${id}`) ? 'Hermes is installing this skill' : reviewed ? `Install ${item.name} from the Skills Hub` : twoClick.armed === `hub:${id}`
                                  ? 'Click again to install it. Its text becomes instructions Hermes follows and Nous has not reviewed it.'
                                  : 'Install this community skill. Its text becomes instructions Hermes follows and Nous has not reviewed it. Takes a second click.'}
                                onClick={() => { if (reviewed || twoClick.confirm(`hub:${id}`)) void installHubSkill(id) }}>
                                {isBusy(`install:${id}`) ? 'Installing...' : twoClick.armed === `hub:${id}` ? <span className="text-rk">Install unreviewed skill?</span> : <><Plus size={12} strokeWidth={1.6} />Install</>}
                              </button>
                            )} />
                        )
                      })}
                    </div>
                  ) : hubLoading || hubNotice?.bad ? null : <p className="py-4 text-center text-sm text-tx3">No hub skill matches.</p>}
                </Shelf>
              ) : null}

              {filteredSkills.length === 0 ? (
                <p className="py-10 text-center text-sm text-tx3">{loading ? 'Loading skills...' : 'No skills match your filter.'}</p>
              ) : browsingSkills ? (
                <>
                  {featuredSkills.length ? (
                    <Shelf title="Discover Skills">
                      <Slider label="Featured skills" slides={featuredSkills.map(s => {
                        const art = (curation.artwork.skills as Record<string, string>)[`${s.category}/${s.name}`]
                        return (
                          <HeroCard key={s.name} title={capLabel(s.name)} by={`Hermes Agent · ${capLabel(s.category || 'general')}`} description={s.description}
                            art={art ? officialArt(art) : null} onOpen={() => void inspectSkill(s.name)} action={skillSwitch(s)}
                            chips={<>
                              <span className="set-chip bg-sunk/60 text-tx2">Official</span>
                              {typeof s.usage === 'number' && s.usage > 0 ? <span className="set-chip num bg-sf3 text-tx2">{compact(s.usage)} uses</span> : null}
                            </>} />
                        )
                      })} />
                    </Shelf>
                  ) : null}
                  {filteredSkills.some(s => (s.usage ?? 0) > 0) ? (
                    <Shelf title="Most used" blurb="The skills Hermes loaded most often on this machine.">
                      <div className="cap-grid">{filteredSkills.filter(s => (s.usage ?? 0) > 0).slice(0, SHELF).map(s => skillCard(s, true))}</div>
                    </Shelf>
                  ) : null}
                  {skillShelves.filter(([, list]) => list.length >= 3).map(([cat, list]) => (
                    <Shelf key={cat} title={capLabel(cat)} count={list.length} more={list.length > SHELF ? seeAll(list.length, () => setCategory(cat)) : undefined}>
                      <div className="cap-grid">{list.slice(0, SHELF).map(s => skillCard(s))}</div>
                    </Shelf>
                  ))}
                  {/* A category of one or two skills would be a stray strip of its own: those share one shelf. */}
                  {skillShelves.some(([, list]) => list.length < 3) ? (
                    <Shelf title="More to explore" count={skillShelves.filter(([, list]) => list.length < 3).reduce((n, [, list]) => n + list.length, 0)} blurb="Categories that hold only a skill or two, in one place.">
                      <div className="cap-grid">{skillShelves.filter(([, list]) => list.length < 3).flatMap(([, list]) => list).map(s => skillCard(s, true))}</div>
                    </Shelf>
                  ) : null}
                </>
              ) : (
                <Shelf title={category === 'all' ? 'Matching skills' : capLabel(category)} count={filteredSkills.length}>
                  <div className="cap-grid">{filteredSkills.slice(0, shown).map(s => skillCard(s, category === 'all'))}</div>
                  {moreButton(filteredSkills.length)}
                </Shelf>
              )}
            </>
          ) : null}

          {tab === 'plugins' ? (
            <>
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-1">
                  <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Plugin tiers">
                    <Chip on={tier === 'all'} onClick={() => setTier('all')}>All</Chip>
                    <Chip on={tier === 'installed'} count={agentPlugins.length} onClick={() => setTier('installed')}>Installed</Chip>
                    {updateCount > 0 ? <Chip on={tier === 'updates'} count={updateCount} onClick={() => setTier('updates')}>Updates</Chip> : null}
                    <Chip on={tier === 'official'} onClick={() => setTier('official')}>Official</Chip>
                    <Chip on={tier === 'verified'} onClick={() => setTier('verified')}>Verified</Chip>
                    <Chip on={tier === 'community'} onClick={() => setTier('community')}>Community</Chip>
                  </div>
                  <div className="ml-auto flex flex-wrap items-center gap-2">
                    <label className="flex items-center gap-1.5 text-xs text-tx2" title={pluginAutoUpdate ? 'Stop applying updates to installed git plugins automatically' : 'Apply updates to installed git plugins automatically'}>
                      <span>Auto-update</span>
                      <Switch checked={pluginAutoUpdate} disabled={isBusy('plugin-autoup')} busy={isBusy('plugin-autoup')} label="Auto-update plugins"
                        tip={pluginAutoUpdate ? 'Stop applying updates to installed git plugins automatically' : 'Apply updates to installed git plugins automatically'} onChange={next => void togglePluginAutoUpdate(next)} />
                    </label>
                    <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={isBusy('plugin-rescan')} title={isBusy('plugin-rescan') ? 'Hermes is scanning now' : "Look for new or changed plugins in Hermes's plugin folders"} onClick={() => void rescanPlugins()}>
                      <RotateCw size={12} strokeWidth={1.5} className={isBusy('plugin-rescan') ? 'animate-spin' : ''} />Rescan
                    </button>
                    <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={isBusy('plugin-check') || isBusy('plugin-up-all')} title={isBusy('plugin-check') ? 'Checking installed plugins for updates' : 'Check installed plugins for updates without installing anything'} onClick={() => void checkPluginUpdates()}>
                      <RefreshCw size={12} strokeWidth={1.5} className={isBusy('plugin-check') ? 'animate-spin' : ''} />{isBusy('plugin-check') ? 'Checking...' : 'Check updates'}
                    </button>
                    <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={isBusy('plugin-up-all') || isBusy('plugin-check')} title={isBusy('plugin-up-all') ? 'Hermes is still updating plugins. Live progress appears above the shelves.' : 'Check every installed plugin and update those that have an update. This can take several minutes.'} onClick={() => void updateAllPlugins()}>
                      <RefreshCw size={12} strokeWidth={1.5} className={isBusy('plugin-up-all') ? 'animate-spin' : ''} />{isBusy('plugin-up-all') ? 'Updating...' : 'Update all'}
                    </button>
                    <button type="button" className="btn btn-primary !h-7 text-xs" aria-expanded={pluginInstallOpen} title={pluginInstallOpen ? 'Close the install form without installing' : 'Show a field to install a plugin from a Git address'} onClick={() => setPluginInstallOpen(v => !v)}>
                      <Plus size={12} strokeWidth={1.6} />{pluginInstallOpen ? 'Cancel' : 'Install from Git'}
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Plugin categories">
                  <Chip on={pcat === 'all'} onClick={() => setPcat('all')}>All categories</Chip>
                  {Object.entries(PLUGIN_CATEGORIES).map(([key, c]) => (
                    <Chip key={key} on={pcat === key} onClick={() => setPcat(key)}>{c.label}</Chip>
                  ))}
                </div>
              </div>

              {pluginInstallOpen ? (() => {
                const extArmed = twoClick.armed === `ext:${pluginInstallRef.trim()}`
                return (
                <div className="set-card space-y-2 p-3.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <input className="input !h-8 min-w-[260px] flex-1 text-xs" aria-label="Plugin Git URL or owner/repo" placeholder="Git URL (https://...) or owner/repo, with /subfolder if the plugin sits in one"
                      value={pluginInstallRef} onChange={e => setPluginInstallRef(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') void installPlugin({ identifier: pluginInstallRef.trim() }) }} />
                    <button type="button" className={`btn !h-8 text-xs ${extArmed ? 'text-rk' : 'btn-primary'}`} disabled={!pluginInstallRef.trim() || isBusyPrefix('plugin-install:')}
                      title={isBusyPrefix('plugin-install:') ? 'Hermes is installing a plugin' : !pluginInstallRef.trim() ? 'Type a Git address or owner/repo first'
                        : extArmed ? 'Click again to install it. Its code runs inside Hermes. (Enter)' : 'Install the plugin at this address. Takes a second click, because its code runs inside Hermes. (Enter)'}
                      onClick={() => void installPlugin({ identifier: pluginInstallRef.trim() })}>
                      {isBusyPrefix('plugin-install:') ? 'Installing...' : extArmed ? 'Confirm external install' : 'Install plugin'}
                    </button>
                  </div>
                  {extArmed ? (
                    <p className="text-xs text-rk">Installing an external plugin runs code from <span className="num">{pluginInstallRef.trim()}</span> inside Hermes. Click again to confirm.</p>
                  ) : null}
                </div>
                )
              })() : null}

              {detailPlugin ? null : pluginProgressBar(false)}
              {detailPlugin ? null : pluginNoticeBar(false)}

              {browsingPlugins ? (
                <>
                  {featuredPlugins.length ? (
                    <Shelf title="Discover Plugins">
                      <Slider label="Featured plugins" slides={featuredPlugins.map(i => (
                        <HeroCard key={i.id} title={i.title} by={i.by} description={i.description} art={i.art} chips={pluginChips(i)}
                          action={pluginAction(i, true)} onOpen={() => openPluginDetail(i)} />
                      ))} />
                    </Shelf>
                  ) : null}

                  {pluginItems.some(i => i.row && !i.bundled) ? (
                    <Shelf title="Your plugins" count={pluginItems.filter(i => i.row && !i.bundled).length} blurb="Installed on this machine. A switch turns one off without removing it."
                      more={seeAll(agentPlugins.length, () => setTier('installed'), ' installed')}>
                      <div className="cap-grid">{pluginItems.filter(i => i.row && !i.bundled).map(i => pluginCard(i))}</div>
                    </Shelf>
                  ) : pluginsLoading ? <p className="py-6 text-center text-sm text-tx3">Loading installed plugins...</p> : null}

                  <Shelf title="Canvas tabs" count={PLUGIN_TABS.length} blurb="Plugin views that open as tabs in the Workstation canvas, filled by the live Hermes backend.">
                    <div className="cap-grid">
                      {PLUGIN_TABS.map(p => {
                        const live = pluginStatus[p.backendId]
                        // The tab is drawn by the Workstation, its data by a Hermes plugin: say which of the two is missing.
                        const row = agentPlugins.find(x => x.name === p.backendId || pluginKey(x) === p.backendId)
                        const missing = live !== true && !row && !pluginsLoading && agentPlugins.length > 0
                        const off = live !== true && !!row && !row.enabled
                        const installing = isBusy(`plugin-install:${p.catalogName}`)
                        return (
                          <CapCard key={p.id} title={p.title} by={p.backendId} icon={p.icon} tintKey="canvas" off={missing || off}
                            onOpen={missing || off ? undefined : () => openPlugin(p.id)}
                            description={missing ? `This tab reads from the Hermes plugin ${p.backendId}, which is not installed.`
                              : off ? `This tab reads from the Hermes plugin ${p.backendId}, which is switched off.`
                                : live === false ? `${p.backendId} is enabled but did not answer. Press Refresh; if it stays, the plugin failed to load and the gateway needs a restart.`
                                  : p.description}
                            chips={live === true ? <span className="set-chip bg-ps/15 text-ps">Backend live</span>
                              : missing ? <span className="set-chip bg-sunk/60 text-rk">Not installed</span>
                                : off ? <span className="set-chip bg-sf3 text-tx2">Disabled</span>
                                  : live === false ? <span className="set-chip bg-sf3 text-tx2">Not answering</span> : undefined}
                            action={missing ? (
                              <button type="button" className={`btn !h-7 text-xs ${twoClick.armed === `canvas:${p.catalogName}` ? '' : 'btn-primary'}`} disabled={installing}
                                title={installing ? 'Hermes is installing this plugin' : twoClick.armed === `canvas:${p.catalogName}` ? 'Click again to install it. Its code runs inside Hermes and Nous has not reviewed it.'
                                  : `Install the Hermes plugin this tab reads from. Hermes downloads it and turns it on.${['official', 'verified'].includes(pluginCatalog.find(e => e.name === p.catalogName)?.tier ?? '') ? '' : ' It is not reviewed by Nous, so this takes a second click.'}`}
                                onClick={() => {
                                  // Until the catalog says Nous reviewed it, the entry counts as community code.
                                  const tier = pluginCatalog.find(e => e.name === p.catalogName)?.tier
                                  if (tier === 'official' || tier === 'verified' || twoClick.confirm(`canvas:${p.catalogName}`)) void installPlugin({ catalog_name: p.catalogName })
                                }}>
                                {installing ? 'Installing...' : twoClick.armed === `canvas:${p.catalogName}` ? <span className="text-rk">Install unreviewed code?</span> : <><Download size={12} strokeWidth={1.5} />Install</>}
                              </button>
                            ) : off && row ? (
                              <button type="button" className="btn btn-primary !h-7 text-xs" disabled={isBusy(`plugin:${pluginKey(row)}`)} title={`Turn on the plugin ${p.backendId} so this tab can read from it`} onClick={() => void togglePlugin(row, true)}>
                                <Zap size={12} strokeWidth={1.5} />Enable
                              </button>
                            ) : (
                              <button type="button" className="btn !h-7 text-xs" title={`Open the ${p.title} tab in the canvas`} onClick={() => openPlugin(p.id)}>Open</button>
                            )} />
                        )
                      })}
                    </div>
                  </Shelf>

                  {pluginCatalogLoading ? (
                    <div className="mx-auto max-w-md py-4"><TerminalLoader label="Loading the Hermes plugin catalog" /></div>
                  ) : null}

                  {(['official', 'verified'] as const).map(t => {
                    const all = pluginItems.filter(i => i.tier === t)
                    const list = all.filter(i => !i.row && !featuredPlugins.includes(i))
                    return list.length ? (
                      <Shelf key={t} title={t === 'official' ? 'Official Plugins' : 'Verified Plugins'} count={all.length}
                        blurb={t === 'official' ? 'Built and maintained by Nous Research.' : 'From the company behind the integration, verified by Nous.'}
                        more={all.length > SHELF * 2 ? seeAll(all.length, () => setTier(t)) : undefined}>
                        <div className="cap-grid">{list.slice(0, SHELF * 2).map(i => pluginCard(i))}</div>
                      </Shelf>
                    ) : null
                  })}

                  {Object.entries(PLUGIN_CATEGORIES).map(([key, c]) => {
                    const all = pluginItems.filter(i => i.tier === 'community' && i.category === key)
                    const list = all.filter(i => !i.row && !featuredPlugins.includes(i))
                    return list.length ? (
                      <Shelf key={key} title={c.label} count={all.length} blurb={`${c.blurb}. Community plugins, most starred first.`}
                        more={seeAll(all.length, () => { setTier('community'); setPcat(key) })}>
                        <div className="cap-grid">{list.slice(0, SHELF).map(i => pluginCard(i))}</div>
                      </Shelf>
                    ) : null
                  })}

                  {pluginItems.some(i => i.bundled) ? (
                    <Shelf title="Bundled with Hermes" count={pluginItems.filter(i => i.bundled).length} blurb="Providers and backends that ship with Hermes. Most stay off until you use one.">
                      <div className="set-card overflow-hidden">
                        {Object.keys(BUNDLED_GROUPS).map(group => {
                          const list = pluginItems.filter(i => i.bundled && (Object.hasOwn(BUNDLED_GROUPS, i.category) ? i.category : 'general') === group)
                          return list.length ? (
                            <details key={group} className="set-fold" data-bundled-group={group}>
                              <summary className="flex cursor-default select-none items-center gap-2 px-4 py-2.5 text-sm font-medium text-tx shadow-[inset_0_1px_0_var(--ln-soft)] hover:bg-sf2">
                                <ChevronRight size={13} className="set-caret shrink-0 text-tx3" />
                                <span>{BUNDLED_GROUPS[group]}</span>
                                <span className="num ml-auto text-xs font-normal text-tx3">{list.filter(i => i.row?.enabled).length} of {list.length} on</span>
                              </summary>
                              <div className="cap-grid bg-bg2/30 p-4">{list.map(i => pluginCard(i, false))}</div>
                            </details>
                          ) : null
                        })}
                      </div>
                    </Shelf>
                  ) : null}
                </>
              ) : pluginMatches.length === 0 ? (
                <div className="py-10 text-center text-sm text-tx3">
                  <p>{pluginsLoading || pluginCatalogLoading ? 'Loading plugins...' : 'No plugin matches.'}</p>
                  <button type="button" className="btn btn-quiet mx-auto mt-3 !h-7 text-xs" onClick={() => { setTier('all'); setPcat('all'); setQuery('') }}>Reset filters</button>
                </div>
              ) : (
                <Shelf title={q ? `Matching "${query.trim()}"` : [tier === 'all' ? 'Plugins' : capLabel(tier), pcat === 'all' ? '' : PLUGIN_CATEGORIES[pcat]?.label].filter(Boolean).join(' · ')} count={pluginMatches.length}>
                  <div className="cap-grid">{pluginMatches.slice(0, shown).map(i => pluginCard(i))}</div>
                  {moreButton(pluginMatches.length)}
                </Shelf>
              )}
            </>
          ) : null}

          {tab === 'connectors' ? (
            <Shelf title="MCP servers" count={filteredServers.length} blurb="Add, authenticate, test, switch or remove the MCP servers Hermes connects to."
              more={<div className="flex shrink-0 items-center gap-2">
                <button type="button" className="btn btn-primary !h-7 text-xs" aria-expanded={mcpAddOpen} title={mcpAddOpen ? 'Close the form without adding a server' : 'Show a form to add an MCP server to Hermes'} onClick={() => setMcpAddOpen(v => !v)}>
                  <Plus size={12} strokeWidth={1.6} />{mcpAddOpen ? 'Cancel' : 'Add server'}
                </button>
              </div>}>
              {mcpNotice ? (
                <div className={`set-card mb-3 flex items-center justify-between gap-2 px-4 py-2 text-xs ${mcpNotice.bad ? 'text-rk' : 'text-ps'}`} role="status">
                  <span>{mcpNotice.text}</span>
                  <button type="button" className="text-tx3 hover:text-tx" onClick={() => setMcpNotice(null)}>Dismiss</button>
                </div>
              ) : null}
              {mcpConfigChanged ? (
                <div className="set-card mb-3 flex flex-wrap items-center gap-2 px-4 py-2 text-xs text-ng" role="status" data-mcp-changed>
                  <span className="min-w-0 flex-1">New conversations use the new MCP setup. Applying it now restarts the MCP servers of every open conversation and clears their prompt cache, so their next reply is slower.</span>
                  {openSessionId ? (
                    <button type="button" className="btn btn-quiet !h-7 shrink-0 text-xs" disabled={isBusy('mcp-reload')}
                      title="Apply the new MCP setup to the conversation open now" onClick={() => void reloadMcp()}>
                      {isBusy('mcp-reload') ? 'Applying...' : 'Apply to the open conversation'}
                    </button>
                  ) : null}
                </div>
              ) : null}
              {mcpAddOpen ? (
                <div className="set-card mb-3 space-y-2.5 p-3.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <input className="input num !h-8 w-[180px] text-xs" aria-label="MCP server name" placeholder="Server name (e.g. linear)" value={mcpName} onChange={e => setMcpName(e.target.value)} />
                    <div className="segmented">
                      <button type="button" aria-pressed={mcpKind === 'http'} onClick={() => setMcpKind('http')}>Remote HTTP/SSE</button>
                      <button type="button" aria-pressed={mcpKind === 'stdio'} onClick={() => setMcpKind('stdio')}>Local stdio</button>
                    </div>
                  </div>
                  {mcpKind === 'http' ? (
                    <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                      <input className="input num !h-8 text-xs md:col-span-2" aria-label="MCP server URL" placeholder="Server URL (https://...)" value={mcpUrl} onChange={e => setMcpUrl(e.target.value)} />
                      <select className="input !h-8 !py-1 text-xs" value={mcpAuthMode} onChange={e => setMcpAuthMode(e.target.value as 'none' | 'oauth' | 'header')} aria-label="MCP auth mode">
                        <option value="none">No auth</option>
                        <option value="oauth">OAuth (browser login)</option>
                        <option value="header">Bearer token</option>
                      </select>
                      {mcpAuthMode === 'header' ? (
                        <input className="input num !h-8 text-xs md:col-span-3" type="password" aria-label="MCP bearer token" placeholder="Bearer token (stored in Hermes .env)" value={mcpToken} onChange={e => setMcpToken(e.target.value)} />
                      ) : null}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                        <input className="input num !h-8 text-xs" aria-label="MCP stdio command" placeholder="Command (e.g. npx, node, uvx)" value={mcpCmd} onChange={e => { setMcpCmd(e.target.value) }} />
                        <input className="input num !h-8 text-xs" aria-label="MCP stdio arguments" placeholder="Arguments (space-separated)" value={mcpArgs} onChange={e => { setMcpArgs(e.target.value) }} />
                      </div>
                      <p className="text-xs text-tx3">A local server is a command Hermes runs under your account. Hermes Workstation shows it once more and asks before it is added.</p>
                    </div>
                  )}
                  <div className="flex justify-end gap-2">
                    <button type="button" className="btn btn-quiet !h-7 text-xs" onClick={() => { setMcpAddOpen(false) }}>Cancel</button>
                    <button type="button" className="btn btn-primary !h-7 text-xs" disabled={isBusy('mcp:add') || !mcpName.trim()}
                      title={isBusy('mcp:add') ? 'Hermes is adding this server' : !mcpName.trim() ? 'Type a server name first'
                        : mcpKind === 'stdio' ? 'Add this command as an MCP server. A dialog shows the command and asks before Hermes gets it.' : 'Add this address as an MCP server in Hermes'}
                      onClick={() => void addMcpServer()}>
                      {isBusy('mcp:add') ? 'Adding...' : 'Save MCP server'}
                    </button>
                  </div>
                </div>
              ) : null}
              {filteredServers.length === 0 ? (
                <p className="py-10 text-center text-sm text-tx3">{loading ? 'Loading MCP servers...' : 'No MCP servers configured.'}</p>
              ) : (
                <div className="cap-grid-wide">
                  {filteredServers.map(s => {
                    const tested = mcpTest[s.name]
                    const enabled = s.enabled !== false
                    const removing = twoClick.armed === `mcp:${s.name}`
                    const endpoint = s.url || [s.command, ...(s.args ?? [])].filter(Boolean).join(' ') || 'stdio'
                    const canAuth = s.auth === 'oauth' || (s.auth === undefined && Boolean(s.url))
                    return (
                      <CapCard key={s.name} mono title={s.name} by={s.plugin ? `Plugin · ${s.plugin}` : s.url ? 'Remote server' : 'Local command'} icon={s.url ? Globe : Plug} tintKey={s.url ? 'http' : 'stdio'} off={!enabled}
                        description={s.description || endpoint}
                        items={[{ icon: Power, label: enabled ? 'Turn off' : 'Turn on', off: isBusy(`mcp:${s.name}`), on: () => toggleMcp(s, !enabled) }, { icon: Zap, label: 'Test', off: tested?.loading, on: () => testMcp(s.name, true) }, { icon: Copy, label: s.url ? 'Copy address' : 'Copy command', on: () => copyText(endpoint) }]}
                        chips={<>
                          {s.transport ? <span className="set-chip num bg-sf3 text-tx3">{s.transport}</span> : null}
                          {s.plugin ? <span className="set-chip bg-sf2 text-tx3" title="Provided by this plugin. You can switch or authenticate it here; remove it from Plugins.">Plugin {s.plugin}</span> : null}
                        </>}
                        action={<>
                          {canAuth ? (
                            <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={isBusy(`mcp-auth:${s.name}`)} title={`Ask Hermes for the sign-in page of ${s.name} and open it in a canvas tab`} onClick={() => void authMcpServer(s.name)}>
                              <KeyRound size={12} strokeWidth={1.5} />Auth
                            </button>
                          ) : null}
                          {s.signed_in === true ? (
                            <button type="button" className={`btn btn-quiet !h-7 text-xs ${twoClick.armed === `mcp-out:${s.name}` ? 'text-rk' : ''}`} disabled={isBusy(`mcp-auth:${s.name}`)}
                              title={twoClick.armed === `mcp-out:${s.name}` ? `Click again: Hermes forgets its sign-in to ${s.name}` : `Sign Hermes out of ${s.name}, for example to use another account. Takes a second click.`} onClick={() => void signOutMcpServer(s.name)}>
                              {twoClick.armed === `mcp-out:${s.name}` ? 'Sign out?' : 'Sign out'}
                            </button>
                          ) : null}
                          <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={tested?.loading} title={tested?.loading ? 'Hermes is checking this server' : `Show live tools for ${s.name} (or connect and probe when idle)`} onClick={() => void testMcp(s.name, false)}>
                            <Zap size={12} strokeWidth={1.5} />{tested?.loading ? 'Testing...' : 'Test'}
                          </button>
                          {s.plugin ? null : (
                            <button type="button" className={`btn btn-quiet !h-7 text-xs ${removing ? 'text-rk' : '!w-7 p-0'}`}
                              aria-label={removing ? `Confirm remove MCP server ${s.name}` : `Remove MCP server ${s.name}`}
                              title={removing ? 'Click again to remove this MCP server from Hermes. It cannot be brought back.' : `Remove ${s.name} from Hermes. Takes a second click.`}
                              disabled={isBusy(`mcp-rm:${s.name}`)} onClick={() => void removeMcpServer(s.name)}>
                              {removing ? 'Remove?' : <Trash2 size={12} />}
                            </button>
                          )}
                          <Switch checked={enabled} disabled={isBusy(`mcp:${s.name}`)} busy={isBusy(`mcp:${s.name}`)} label={`Toggle ${s.name}`}
                            tip={`${enabled ? 'Turn off' : 'Turn on'} this MCP server without removing it`} onChange={next => void toggleMcp(s, next)} />
                        </>}
                        note={tested?.text ? (
                          <div className={`rounded-md bg-bg3 px-3 py-2 text-xs ${tested.ok ? 'text-ps' : 'text-rk'}`}>
                            <div className="flex items-center justify-between gap-2">
                              <span>{tested.text}</span>
                              {tested.ok && !tested.loading ? (
                                <button type="button" className="text-tx3 hover:text-tx" title={`Force a fresh live probe of ${s.name}`} onClick={() => void testMcp(s.name, true)}>Re-probe</button>
                              ) : null}
                            </div>
                            {tested.tools?.length ? (
                              <div className="mt-1.5 grid gap-1 sm:grid-cols-2">
                                {tested.tools.slice(0, 24).map(t => {
                                  const hints = [
                                    t.annotations?.readOnlyHint ? 'read-only' : '',
                                    t.annotations?.destructiveHint ? 'destructive' : '',
                                    t.annotations?.idempotentHint ? 'idempotent' : '',
                                    typeof t.schema_chars === 'number' ? `${t.schema_chars} schema chars` : ''
                                  ].filter(Boolean)
                                  const tip = [t.description, hints.join(' · ')].filter(Boolean).join('\n')
                                  const on = isToolEnabled(s, t.name)
                                  const busyKey = `mcp-tool:${s.name}:${t.name}`
                                  return (
                                    <div key={t.name} className="flex items-center justify-between gap-2 rounded bg-sf2 px-2 py-1" title={tip || undefined}>
                                      <span className={`num min-w-0 truncate text-xs ${on ? 'text-tx2' : 'text-tx3'}`} title={tip || undefined}>{t.name}</span>
                                      <Switch checked={on} disabled={isBusy(busyKey)} busy={isBusy(busyKey)} label={`Tool ${t.name} on ${s.name}`}
                                        tip={`${on ? 'Turn off' : 'Turn on'} ${t.name} for the agent on ${s.name}`} onChange={() => void toggleMcpTool(s, t.name)} />
                                    </div>
                                  )
                                })}
                                {tested.tools.length > 24 ? <span className="text-tx3">+{tested.tools.length - 24} more</span> : null}
                              </div>
                            ) : null}
                          </div>
                        ) : undefined} />
                    )
                  })}
                </div>
              )}
            </Shelf>
          ) : null}

          {tab === 'toolsets' ? (
            <Shelf title="Toolsets" count={filteredToolsets.length} blurb="Built-in Hermes tool groups. A change applies to new sessions."
              more={<span className="num shrink-0 text-xs text-tx3">{filteredToolsets.filter(t => t.enabled !== false).length} of {filteredToolsets.length} on</span>}>
              {filteredToolsets.length === 0 ? (
                <p className="py-10 text-center text-sm text-tx3">{loading ? 'Loading toolsets...' : 'No toolsets match your filter.'}</p>
              ) : (
                <div className="cap-grid">
                  {filteredToolsets.map(t => {
                    const enabled = t.enabled !== false
                    const tools = Array.isArray(t.tools) ? t.tools : []
                    return (
                      <CapCard key={t.name} title={t.label || t.name} by={t.name} description={t.description} icon={Wrench} tintKey="toolsets" off={!enabled}
                        onOpen={() => setDetail({ kind: 'toolset', name: t.name })}
                        items={[{ icon: Power, label: enabled ? 'Turn off' : 'Turn on', off: isBusy(`toolset:${t.name}`), on: () => toggleToolset(t, !enabled) }, tools.length > 0 && { icon: Copy, label: 'Copy its tools', on: () => copyText(tools.join('\n')) }]}
                        chips={<span className="set-chip num bg-sf3 text-tx2">{(() => { const n = tools.length || t.tool_count || 0; return `${n} ${n === 1 ? 'tool' : 'tools'}` })()}</span>}
                        action={<Switch checked={enabled} disabled={isBusy(`toolset:${t.name}`)} busy={isBusy(`toolset:${t.name}`)} label={`Toggle ${t.name}`}
                          tip={`${enabled ? 'Turn off' : 'Turn on'} this toolset for new sessions`} onChange={next => void toggleToolset(t, next)} />} />
                    )
                  })}
                </div>
              )}
            </Shelf>
          ) : null}
        </div>
      </div>

      {detailPlugin ? pluginModal(detailPlugin) : detailSkill ? skillModal(detailSkill) : detailToolset ? toolsetModal(detailToolset) : null}
    </div>
  )
}
