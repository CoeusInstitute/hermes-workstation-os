import {
  Archive, Bell, Box, Brain, ChevronRight, CloudUpload, Download, Globe, Info, Keyboard, KeyRound,
  Lock, MessageSquare, Mic, Monitor, Palette, Puzzle, RefreshCw, RotateCw, Search, Shield, Upload, Webhook, Wrench, X, Zap,
  type LucideIcon
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { envPage, labelOf, searchFields, type SettingField, shouldLoadSettings } from '../../shared/settings'
import { useConnection, useGatewayEpoch } from '../shell/ConnectionBanner'
import { ipcMessage } from '../ui/ipcMessage'
import {
  AboutSubpage, AppearanceSettingsSubpage, FileTypesCard, BackupSubpage, CheckpointsCard, type EnvVarMeta, GatewaySettingsSubpage, KeybindsSubpage,
  MemoryCuratorCard, MemoryProviderConfigCard, NotificationsSubpage, PluginsSettingsSubpage, ProvidersSubpage,
  SessionsSettingsSubpage, ToolsKeysSubpage, VaultSubpage
} from './DesktopExtraPages'
import {
  ModelAuxiliarySubpage, ModelDelegationSubpage, ModelFallbacksSubpage, ModelMainSubpage, ModelMoaSubpage
} from './DesktopModelPages'
import { MessagingSubpage } from './MessagingSubpage'
import { ProfilesSubpage } from './ProfilesSubpage'
import { WebhooksSubpage } from './WebhooksSubpage'
import { useTwoClick } from '../ui/twoClick'
import { MemoryPendingCard } from './MemoryPendingCard'
import { SettingRow } from './SettingRow'
import { GatewayVoiceSection, SttSubpage, TtsSubpage, VoiceSetupCards } from './VoiceSettings'
import { VoiceVisualizerSettings } from './VoiceVisualizerSettings'
import { SessionImportSubpage } from './SessionImportSubpage'
import { useSettings } from './useSettings'

const ICON = { size: 14, strokeWidth: 1.5 }

interface SubpageSpec { id: string; label: string }
interface NavItem {
  id: string; label: string; icon: LucideIcon; blurb: string; gapBefore?: boolean; subpages?: SubpageSpec[]
}

/**
 * Navigation layout aligned directly with native Hermes Desktop's Settings modal (`apps/desktop/src/app/settings/index.tsx`),
 * presented with Workstation's graphite surface ladder and flat full-height subpage tabs. Every setting and key draws from
 * the exact same local Hermes backend.
 */
const NAV_ITEMS: NavItem[] = [
  {
    id: 'model', label: 'Model', icon: Box,
    blurb: 'Default chat model, automatic fallbacks, auxiliary task routing, sub-agent delegation and Mixture of Agents.',
    subpages: [
      { id: 'main', label: 'Main' }, { id: 'fallbacks', label: 'Fallbacks' },
      { id: 'auxiliary', label: 'Auxiliary' }, { id: 'delegation', label: 'Sub-agents' }, { id: 'moa', label: 'MoA' }
    ]
  },
  {
    id: 'chat', label: 'Chat', icon: MessageSquare,
    blurb: 'Personality, timezone, reasoning display, mid-turn input mode and image attachments.',
    subpages: [{ id: 'behavior', label: 'Behavior' }, { id: 'attachments', label: 'Attachments' }]
  },
  {
    id: 'appearance', label: 'Appearance', icon: Palette,
    blurb: 'Color mode and surface tone for the Hermes Workstation window.'
  },
  {
    id: 'workspace', label: 'Workspace', icon: Monitor,
    blurb: 'Working directory, repository discovery, shell behavior and file reading limits.',
    subpages: [{ id: 'projects', label: 'Projects' }, { id: 'shell', label: 'Shell' }, { id: 'files', label: 'Files' }]
  },
  {
    id: 'safety', label: 'Safety', icon: Lock,
    blurb: 'Command approvals, allowlists, secret redaction, private URL rules and file checkpoints.',
    subpages: [{ id: 'approvals', label: 'Approvals' }, { id: 'privacy', label: 'Privacy' }, { id: 'checkpoints', label: 'Checkpoints' }]
  },
  {
    id: 'browser', label: 'Browser', icon: Globe,
    blurb: 'Real browser profile snapshot and private-network URL access.',
    subpages: [{ id: 'profile', label: 'Profile' }, { id: 'network', label: 'Network' }]
  },
  {
    id: 'vault', label: 'Credential Vault', icon: Shield,
    blurb: 'Model-blind credential vault and password manager backends.',
    subpages: [{ id: 'credentials', label: 'Credentials' }, { id: 'sources', label: 'Sources' }]
  },
  {
    id: 'memory', label: 'Memory & Context', icon: Brain,
    blurb: 'Persistent memory files, external memory providers, Skill Curator and automatic context compression.',
    subpages: [{ id: 'persistent', label: 'Persistent Memory' }, { id: 'context', label: 'Context & Compression' }]
  },
  {
    id: 'voice', label: 'Voice', icon: Mic,
    blurb: 'All text-to-speech, speech-to-text, speech tags, wake word, audio device, visualizer, and voice chat settings in one place.',
    subpages: [{ id: 'tts', label: 'Text-to-Speech' }, { id: 'stt', label: 'Speech-to-Text' }, { id: 'conversation', label: 'Devices & Chat' }, { id: 'visualizer', label: 'Visualizer' }]
  },
  {
    id: 'advanced', label: 'Advanced', icon: Wrench,
    blurb: 'Agent runtime limits, toolsets, terminal backends, output caps, update behavior and full parameter search.',
    subpages: [
      { id: 'runtime', label: 'Runtime' }, { id: 'tools', label: 'Tools' }, { id: 'terminal', label: 'Terminal' },
      { id: 'output', label: 'Output' }, { id: 'updates', label: 'Updates' }, { id: 'profiles', label: 'Profiles' },
      { id: 'all', label: 'All Parameters' }
    ]
  },
  {
    id: 'notifications', label: 'Notifications', icon: Bell,
    blurb: 'Windows desktop alerts when background turns or scheduled jobs finish.'
  },
  {
    id: 'providers', label: 'Providers', icon: Zap, gapBefore: true,
    blurb: 'OAuth provider accounts, model provider API keys and custom OpenAI/Anthropic-compatible endpoints.',
    subpages: [{ id: 'accounts', label: 'Accounts' }, { id: 'keys', label: 'API Keys' }, { id: 'custom-endpoints', label: 'Custom Endpoints' }]
  },
  {
    id: 'gateway', label: 'Gateway', icon: Globe,
    blurb: 'Running Hermes gateway connection, health status, restart and maintenance operations.'
  },
  {
    id: 'messaging', label: 'Messaging', icon: MessageSquare,
    blurb: 'Messaging platforms, their credentials, pairing approvals and platforms available to install.'
  },
  {
    id: 'webhooks', label: 'Webhooks', icon: Webhook,
    blurb: 'Webhook routes Hermes accepts, their delivery targets and signing secrets.'
  },
  {
    id: 'keybinds', label: 'Keybinds', icon: Keyboard,
    blurb: 'Keyboard shortcuts across the Workstation shell, canvas tabs and terminal.'
  },
  {
    id: 'keys', label: 'Tools & Keys', icon: KeyRound,
    blurb: 'API keys for Hermes tools, web search, voice services and server/gateway environment settings.',
    subpages: [{ id: 'tools', label: 'Tool Keys' }, { id: 'settings', label: 'Server & Gateway' }, { id: 'custom', label: 'Custom' }]
  },
  {
    id: 'sessions', label: 'Sessions', icon: Archive,
    blurb: 'Usage & cost analytics, archived sessions recovery, import from Claude Code or Codex and default project directory.',
    subpages: [{ id: 'usage', label: 'Usage & Cost' }, { id: 'archived', label: 'Archived' }, { id: 'import', label: 'Import' }, { id: 'default-directory', label: 'Default Directory' }]
  },
  {
    id: 'backup', label: 'Backup', icon: CloudUpload,
    blurb: 'Hermes state backups and JSON configuration export or import.'
  },
  {
    id: 'plugins', label: 'Plugins', icon: Puzzle, gapBefore: true,
    blurb: 'Installed Canvas plugins and link to the full Capabilities plugin manager.'
  },
  {
    id: 'about', label: 'About', icon: Info, gapBefore: true,
    blurb: 'Build versions, gateway compatibility SHA and local paths.'
  }
]

// Curated field lists matching native Hermes Desktop's `SECTIONS` (`apps/desktop/src/app/settings/constants.ts`).
// Native-only call controls have their own labeled card; Workstation conversations use the chained route.
const CURATED_FIELDS: Record<string, { keys: string[]; extraPrefixes?: string[] }> = {
  'chat:behavior': { keys: ['display.personality', 'timezone', 'display.show_reasoning', 'display.busy_input_mode'], extraPrefixes: ['streaming.'] },
  'chat:attachments': { keys: ['agent.image_input_mode'], extraPrefixes: ['attachments.'] },
  'workspace:projects': { keys: ['terminal.cwd'] },
  'workspace:shell': { keys: ['terminal.persistent_shell', 'terminal.env_passthrough'] },
  'workspace:files': { keys: ['code_execution.mode', 'file_read_max_chars'], extraPrefixes: ['worktrees.', 'lsp.'] },
  'safety:approvals': { keys: ['approvals.mode', 'approvals.timeout', 'approvals.mcp_reload_confirm', 'command_allowlist'], extraPrefixes: ['approvals.'] },
  'safety:privacy': { keys: ['security.redact_secrets', 'security.allow_private_urls'], extraPrefixes: ['security.', 'secrets.', 'proxy.'] },
  'safety:checkpoints': { keys: ['checkpoints.enabled', 'checkpoints.max_snapshots'], extraPrefixes: ['checkpoints.'] },
  'browser:profile': { keys: ['browser.use_real_profile'], extraPrefixes: ['browser.'] },
  'browser:network': { keys: ['browser.allow_private_urls', 'browser.auto_local_for_private_urls', 'security.allow_private_urls'] },
  'memory:persistent': { keys: ['memory.memory_enabled', 'memory.user_profile_enabled', 'memory.memory_char_limit', 'memory.user_char_limit', 'memory.provider'], extraPrefixes: ['memory.'] },
  'memory:context': { keys: ['context.engine', 'compression.enabled', 'compression.threshold', 'compression.codex_gpt55_autoraise', 'compression.target_ratio', 'compression.protect_last_n', 'auxiliary.compression.timeout'], extraPrefixes: ['context.', 'compression.'] },
  'advanced:runtime': { keys: ['agent.max_turns', 'agent.api_max_retries', 'agent.service_tier'], extraPrefixes: ['agent.', 'loops.'] },
  'advanced:tools': { keys: ['toolsets', 'agent.tool_use_enforcement'], extraPrefixes: ['tool_loop_guardrails.', 'tools.', 'web.', 'vision.'] },
  'advanced:terminal': { keys: ['terminal.backend', 'terminal.timeout', 'terminal.docker_image', 'terminal.singularity_image', 'terminal.modal_image', 'terminal.daytona_image'], extraPrefixes: ['terminal.'] },
  'advanced:output': { keys: ['tool_output.max_bytes', 'tool_output.max_lines', 'tool_output.max_line_length'], extraPrefixes: ['tool_output.'] },
  'advanced:updates': { keys: ['updates.non_interactive_local_changes'], extraPrefixes: ['updates.', 'update.'] }
}

function selectCurated(fields: SettingField[], specKey: string, changedOnly: boolean): { primary: SettingField[]; extra: SettingField[] } {
  const spec = CURATED_FIELDS[specKey]
  if (!spec) return { primary: [], extra: [] }
  const seen = new Set<string>()
  const primary: SettingField[] = []
  for (const k of spec.keys) {
    const f = fields.find(x => x.key === k)
    if (f && f.known && !seen.has(f.key)) { seen.add(f.key); primary.push(f) }
  }
  const extra: SettingField[] = []
  for (const f of fields) {
    if (!f.known || seen.has(f.key)) continue
    if (spec.extraPrefixes?.some(p => f.key.startsWith(p))) { seen.add(f.key); extra.push(f) }
  }
  return changedOnly
    ? { primary: primary.filter(f => f.changed), extra: extra.filter(f => f.changed) }
    : { primary, extra }
}

function AllParametersSubpage({ fields, changedOnly }: { fields: SettingField[]; changedOnly: boolean }) {
  const categories = useMemo(() => {
    const out = new Map<string, SettingField[]>()
    for (const f of fields) if (f.known && (!changedOnly || f.changed)) out.set(f.category, [...(out.get(f.category) ?? []), f])
    return [...out.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [fields, changedOnly])
  const undescribed = useMemo(() => fields.filter(f => !f.known), [fields])
  return (
    <div className="space-y-5">
      <section className="set-card" aria-label="All schema parameters">
        <div className="set-card-head">
          <div>
            <h3 className="text-base font-medium text-tx">All Hermes Schema Parameters</h3>
            <p className="mt-0.5 text-xs text-tx2">Every field published by Hermes's `/api/config/schema`, grouped by category.</p>
          </div>
        </div>
        {categories.length === 0 ? <p className="px-4 py-4 text-sm text-tx3">Nothing is changed from Hermes's defaults.</p> : categories.map(([cat, list]) => {
          const ch = list.filter(f => f.changed && !f.secret).length
          return (
            <details key={cat} className="set-fold" open={changedOnly || undefined}>
              <summary className="flex cursor-default select-none items-center gap-2 px-4 py-2.5 shadow-[inset_0_1px_0_var(--ln-soft)] hover:bg-sf2">
                <ChevronRight size={14} className="set-caret shrink-0" />
                <span className="text-sm font-medium text-tx">{labelOf(cat)}</span>
                <span className="num ml-auto text-xs text-tx3">{list.length} settings{ch ? <span className="text-ac"> · {ch} changed</span> : null}</span>
              </summary>
              <div className="bg-bg3">{list.map(f => <SettingRow key={f.key} field={f} />)}</div>
            </details>
          )
        })}
      </section>
      {undescribed.length > 0 && !changedOnly ? (
        <section className="set-card" aria-label="Read-only stored values">
          <details className="set-fold">
            <summary className="flex cursor-default select-none items-center gap-2 px-4 py-3 hover:bg-sf2">
              <ChevronRight size={14} className="set-caret shrink-0" />
              <span className="text-sm font-medium text-tx">Stored values without a schema row</span>
              <span className="num ml-auto text-xs text-tx3">{undescribed.length} · Read only</span>
            </summary>
            <div className="bg-bg3">{undescribed.map(f => <SettingRow key={f.key} field={f} />)}</div>
          </details>
        </section>
      ) : null}
    </div>
  )
}

function CuratedCard({ title, selection }: { title: string; selection: { primary: SettingField[]; extra: SettingField[] } }) {
  const { primary, extra } = selection
  const extraChanged = extra.filter(f => f.changed && !f.secret).length
  return (
    <section className="set-card" aria-label={title}>
      <div className="set-card-head">
        <h3 className="text-base font-medium text-tx">{title}</h3>
        <span className="num ml-auto text-xs text-tx3">{primary.length} settings{extra.length ? ` · +${extra.length} advanced` : ''}</span>
      </div>
      {primary.length === 0 && extra.length === 0 ? <p className="px-4 py-5 text-sm text-tx3">No settings changed here.</p> : primary.map(f => <SettingRow key={f.key} field={f} />)}
      {extra.length > 0 ? (
        <details className="set-fold">
          <summary className="flex cursor-default select-none items-center gap-2 px-4 py-2.5 text-xs text-tx2 shadow-[inset_0_1px_0_var(--ln-soft)] hover:bg-sf2 hover:text-tx">
            <ChevronRight size={13} className="set-caret shrink-0" />
            <span>More {title.toLowerCase()} settings ({extra.length})</span>
            {extraChanged ? <span className="num ml-auto text-ac">{extraChanged} changed</span> : null}
          </summary>
          <div className="bg-bg3">{extra.map(f => <SettingRow key={f.key} field={f} />)}</div>
        </details>
      ) : null}
    </section>
  )
}

const RESET_ALL_ASK = 'Click Confirm to reset the settings Hermes describes to their defaults. Kept as they are: models and routing, providers, MCP servers, approvals and the command allowlist, toolsets and skills.'

export function SettingsTab() {
  const { fields, loaded, loading, error, note, page, subpage } = useSettings()
  const load = useSettings(s => s.load)
  const setPage = useSettings(s => s.setPage)
  const setSubpage = useSettings(s => s.setSubpage)
  const [query, setQuery] = useState('')
  const [changedOnly, setChangedOnly] = useState(false)
  const gateway = useConnection().state
  const gatewayEpoch = useGatewayEpoch()
  const twoClick = useTwoClick()
  const confirmResetAll = twoClick.armed === 'reset-all'
  const [banner, setBanner] = useState<{ ok: boolean; text: string } | null>(null)
  const [envCatalog, setEnvCatalog] = useState<Record<string, EnvVarMeta>>({})

  useEffect(() => { if (!confirmResetAll) setBanner(b => b?.text === RESET_ALL_ASK ? null : b) }, [confirmResetAll])

  useEffect(() => {
    const s = useSettings.getState()
    if (shouldLoadSettings({ gateway, loaded: s.loaded, loading: s.loading, partial: Boolean(s.note) })) void s.load()
  }, [gateway])

  // Refresh settings cleanly when the gateway restarts while Settings is open (so schema/config changes land immediately).
  const prevEpochRef = useRef(gatewayEpoch)
  useEffect(() => {
    if (gatewayEpoch === prevEpochRef.current) return
    prevEpochRef.current = gatewayEpoch
    if (gateway === 'ready' && useSettings.getState().loaded) void useSettings.getState().load(true)
  }, [gateway, gatewayEpoch])

  // The key catalog is read again whenever a search starts or the gateway restarts, so changes are never missing.
  const searching = query.trim() !== ''
  useEffect(() => {
    if (gateway === 'ready') void window.settings.envList().then(setEnvCatalog).catch(() => {})
  }, [gateway, gatewayEpoch, searching])

  // Resolve legacy page & subpage names cleanly (e.g. 'models' -> 'model', 'transcription' -> 'stt').
  const activeNav = useMemo(() => NAV_ITEMS.find(n => n.id === page) ?? NAV_ITEMS[0], [page])
  const activeSubpage = useMemo(() => {
    const subs = activeNav.subpages
    if (!subs?.length) return ''
    const normalized = activeNav.id === 'voice' && subpage === 'transcription' ? 'stt' : subpage
    return subs.some(s => s.id === normalized) ? normalized : subs[0].id
  }, [activeNav, subpage])

  const selectNav = (item: NavItem) => {
    setQuery('')
    setPage(item.id, item.subpages?.[0]?.id ?? '')
  }

  const foundFields = useMemo(() => (searching ? searchFields(fields, query) : []), [fields, query, searching])
  const allFoundEnv = useMemo(() => {
    if (!searching) return []
    const q = query.trim().toLowerCase()
    return Object.entries(envCatalog).filter(([name, info]) =>
      envPage(info) && `${name} ${info.description ?? ''} ${info.provider_label ?? ''}`.toLowerCase().includes(q)
    )
  }, [envCatalog, query, searching])
  const foundEnv = useMemo(() => allFoundEnv.slice(0, 20), [allFoundEnv])

  const exportConfig = async () => {
    try {
      const cfg = await window.settings.exportConfig()
      const saved = await window.files.saveText('hermes-config.json', { json: JSON.stringify(cfg, null, 2) })
      if (saved) setBanner({ ok: true, text: `Exported config to ${saved}` })
    } catch (err) { setBanner({ ok: false, text: `Export failed: ${ipcMessage(err)}` }) }
  }

  const importConfig = async () => {
    try {
      const [path] = await window.files.pick(['json'])
      if (!path) return
      const parsed = JSON.parse((await window.files.read(path)).text)
      const done = await window.settings.importConfig(parsed)
      await load(true)
      setBanner({ ok: true, text: `Configuration imported and merged into Hermes.${done.note ? ` ${done.note}` : ''}` })
    } catch (err) { setBanner({ ok: false, text: `Import failed: ${ipcMessage(err)}` }) }
  }

  const resetAll = async () => {
    if (!twoClick.confirm('reset-all')) {
      if (!confirmResetAll) setBanner({ ok: false, text: RESET_ALL_ASK })
      return
    }
    try {
      await window.settings.resetAll()
      await load(true)
      setBanner({ ok: true, text: 'Hermes settings reset to defaults.' })
    } catch (err) { setBanner({ ok: false, text: `Reset failed: ${ipcMessage(err)}` }) }
  }

  const needsConfig = ['model', 'chat', 'workspace', 'safety', 'browser', 'memory', 'advanced'].includes(activeNav.id)
    || (activeNav.id === 'voice' && activeSubpage !== 'visualizer')
    || (activeNav.id === 'sessions' && activeSubpage === 'default-directory')
  const PageIcon = searching ? Search : activeNav.icon

  const renderContent = () => {
    if (searching) {
      return (
        <div className="space-y-5">
          {foundEnv.length > 0 ? (
            <section className="set-card" aria-label="Matching keys">
              <div className="set-card-head">
                <h3 className="text-base font-medium text-tx">Matching API Keys & Env Vars</h3>
                <span className="num ml-auto text-xs text-tx3">{allFoundEnv.length} matches{allFoundEnv.length > 20 ? ' (showing first 20)' : ''}</span>
              </div>
              {foundEnv.map(([name, info]) => (
                <div key={name} className="set-row flex items-center gap-3">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${info.is_set ? 'bg-ps' : 'bg-sf4'}`} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="num text-sm font-medium text-tx">{name}</span>
                      {info.is_set ? <span className="set-chip num bg-ps/15 text-ps">{info.redacted_value || 'Saved'}</span> : <span className="set-chip bg-sf3 text-tx3">Not set</span>}
                    </div>
                    {info.description ? <p className="mt-0.5 text-xs text-tx2">{info.description}</p> : null}
                  </div>
                  <button type="button" className="btn btn-quiet !h-7 text-xs" title={`Go to the page where ${name} is set`}
                    onClick={() => { const to = envPage(info)!; setQuery(''); setPage(to.page, to.subpage) }}>
                    Edit
                  </button>
                </div>
              ))}
            </section>
          ) : null}
          <section className="set-card" aria-label="Search results">
            <div className="set-card-head">
              <h3 className="text-base font-medium text-tx">Matching Settings</h3>
              <span className="num ml-auto text-xs text-tx3">{foundFields.length} matches{foundFields.length > 80 ? ' (showing first 80)' : ''}</span>
            </div>
            {foundFields.length === 0 ? <p className="px-4 py-6 text-sm text-tx3">No setting matches "{query}".</p>
              : foundFields.slice(0, 80).map(f => <SettingRow key={f.key} field={f} path={labelOf(f.category)} />)}
          </section>
        </div>
      )
    }
    if (needsConfig && !loaded) {
      if (activeNav.id === 'voice' && activeSubpage === 'conversation') {
        return (
          <div className="space-y-5">
            {changedOnly ? null : <VoiceSetupCards fields={fields} />}
            <p className="text-xs text-tx3">Loading Hermes gateway voice settings…</p>
          </div>
        )
      }
      return null
    }

    switch (activeNav.id) {
      case 'model':
        if (activeSubpage === 'fallbacks') return <ModelFallbacksSubpage fields={fields} />
        if (activeSubpage === 'auxiliary') return <ModelAuxiliarySubpage fields={fields} />
        if (activeSubpage === 'delegation') return <ModelDelegationSubpage fields={fields} />
        if (activeSubpage === 'moa') return <ModelMoaSubpage fields={fields} />
        return <ModelMainSubpage fields={fields} />
      case 'appearance': return <AppearanceSettingsSubpage />
      case 'vault': return <VaultSubpage subpage={activeSubpage} />
      case 'notifications': return <NotificationsSubpage />
      case 'providers': return <ProvidersSubpage subpage={activeSubpage} />
      case 'gateway': return <GatewaySettingsSubpage />
      case 'messaging': return <MessagingSubpage />
      case 'webhooks': return <WebhooksSubpage />
      case 'keybinds': return <KeybindsSubpage />
      case 'keys': return <ToolsKeysSubpage subpage={activeSubpage} />
      case 'sessions': return activeSubpage === 'import' ? <SessionImportSubpage /> : <SessionsSettingsSubpage subpage={activeSubpage} fields={fields} />
      case 'backup': return <BackupSubpage onExport={() => void exportConfig()} onImport={() => void importConfig()} />
      case 'plugins': return <PluginsSettingsSubpage />
      case 'about': return <AboutSubpage />
      case 'memory': {
        if (activeSubpage === 'context') return <CuratedCard title="Context & Compression" selection={selectCurated(fields, 'memory:context', changedOnly)} />
        const activeMemProvider = String(fields.find(f => f.key === 'memory.provider')?.value ?? '')
        return (
          <div className="space-y-5">
            <MemoryPendingCard />
            <MemoryCuratorCard />
            <CuratedCard title="Persistent Memory" selection={selectCurated(fields, 'memory:persistent', changedOnly)} />
            {activeMemProvider ? <MemoryProviderConfigCard provider={activeMemProvider} /> : null}
          </div>
        )
      }
      case 'voice':
        if (activeSubpage === 'visualizer') return <VoiceVisualizerSettings />
        if (activeSubpage === 'stt' || subpage === 'transcription') {
          return <SttSubpage fields={fields} changedOnly={changedOnly} env={envCatalog} onEnvUpdate={next => setEnvCatalog(next as Record<string, EnvVarMeta>)} />
        }
        if (activeSubpage === 'conversation') {
          return (
            <div className="space-y-5">
              {changedOnly ? null : <VoiceSetupCards fields={fields} />}
              <GatewayVoiceSection fields={fields} changedOnly={changedOnly} />
            </div>
          )
        }
        return <TtsSubpage fields={fields} changedOnly={changedOnly} env={envCatalog} onEnvUpdate={next => setEnvCatalog(next as Record<string, EnvVarMeta>)} />
      case 'safety':
        if (activeSubpage === 'checkpoints') {
          return (
            <div className="space-y-5">
              <CuratedCard title="Checkpoints" selection={selectCurated(fields, 'safety:checkpoints', changedOnly)} />
              <CheckpointsCard />
            </div>
          )
        }
        return <CuratedCard title={activeNav.subpages?.find(s => s.id === activeSubpage)?.label ?? 'Safety'} selection={selectCurated(fields, `safety:${activeSubpage}`, changedOnly)} />
      case 'advanced':
        if (activeSubpage === 'all') return <AllParametersSubpage fields={fields} changedOnly={changedOnly} />
        if (activeSubpage === 'profiles') return <ProfilesSubpage />
        return <CuratedCard title={activeNav.subpages?.find(s => s.id === activeSubpage)?.label ?? 'Advanced'} selection={selectCurated(fields, `advanced:${activeSubpage}`, changedOnly)} />
      default: {
        const key = `${activeNav.id}:${activeSubpage}`
        const subLabel = activeNav.subpages?.find(s => s.id === activeSubpage)?.label ?? activeNav.label
        if (key === 'workspace:files' && !changedOnly) return <div className="space-y-5"><FileTypesCard /><CuratedCard title={subLabel} selection={selectCurated(fields, key, changedOnly)} /></div>
        return <CuratedCard title={subLabel} selection={selectCurated(fields, key, changedOnly)} />
      }
    }
  }

  return (
    <div className="flex h-full min-h-0 bg-bg" data-settings-tab>
      <aside className="flex w-[224px] shrink-0 flex-col bg-sb shadow-[inset_-1px_0_0_var(--ln-soft)]">
        <div className="p-2 pb-1">
          <label className="row w-full cursor-text">
            <Search {...ICON} className="shrink-0" />
            <input className="w-full bg-transparent text-sm text-tx outline-none placeholder:text-tx3"
              placeholder="Search settings & keys..." value={query} onChange={e => setQuery(e.target.value)} aria-label="Search settings" />
            {query ? (
              <button type="button" className="icon-btn !h-5 !w-5 shrink-0" aria-label="Clear search" title="Clear the settings search" onClick={e => { e.preventDefault(); setQuery('') }}>
                <X size={12} strokeWidth={1.5} />
              </button>
            ) : null}
          </label>
        </div>
        <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-3" aria-label="Settings sections">
          {NAV_ITEMS.map(item => {
            const Icon = item.icon
            const current = !searching && activeNav.id === item.id
            return (
              <div key={item.id}>
                {item.gapBefore ? <div className="divider mx-1 my-2" /> : null}
                <button type="button" className="row w-full" data-settings-nav={item.id} aria-current={current} onClick={() => selectNav(item)}>
                  <Icon size={14} strokeWidth={1.6} className={current ? 'shrink-0 text-ac' : 'shrink-0 text-tx3'} />
                  <span className="min-w-0 flex-1 truncate text-left text-sm">{item.label}</span>
                </button>
              </div>
            )
          })}
        </nav>
        <div className="flex h-[32px] shrink-0 items-center gap-1 px-2 shadow-[inset_0_1px_0_var(--ln-soft)]">
          <button type="button" className="icon-btn !h-6 !w-6" title="Save the Hermes settings as a JSON file. You choose where." aria-label="Export config" onClick={() => void exportConfig()}>
            <Download size={13} strokeWidth={1.5} />
          </button>
          <button type="button" className="icon-btn !h-6 !w-6" title="Pick a JSON file of settings and merge it into Hermes" aria-label="Import config" onClick={() => void importConfig()}>
            <Upload size={13} strokeWidth={1.5} />
          </button>
          <button type="button" className={`icon-btn !h-6 !w-auto px-1.5 text-xs ${confirmResetAll ? '!text-rk' : 'icon-btn-close'}`}
            title={confirmResetAll ? 'Click again to reset the settings Hermes describes to their defaults. Kept: models and routing, providers, MCP servers, approvals and the command allowlist, toolsets, skills.' : 'Reset the settings Hermes describes to their defaults. Takes a second click. Kept: models and routing, providers, MCP servers, approvals, toolsets, skills.'}
            aria-label="Reset to defaults" onClick={() => void resetAll()}>
            <RefreshCw size={13} strokeWidth={1.5} />
            {confirmResetAll ? <span className="ml-1">Confirm</span> : null}
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {!searching && activeNav.subpages?.length ? (
          <div className="flex h-9 shrink-0 items-center bg-sb pr-3 shadow-[inset_0_-1px_0_var(--ln-soft)]" role="tablist" aria-label={`${activeNav.label} subpages`}>
            {activeNav.subpages.map(sp => (
              <button key={sp.id} type="button" role="tab" aria-selected={activeSubpage === sp.id} className="tab"
                data-settings-subpage={sp.id} onClick={() => setSubpage(sp.id)}>
                {sp.label}
              </button>
            ))}
            {needsConfig ? (
              <div className="ml-auto flex items-center gap-2">
                {activeNav.id !== 'model' && activeNav.id !== 'sessions' ? (
                  <label className="flex items-center gap-1.5 text-xs text-tx2">
                    <input type="checkbox" title="Show only the settings that differ from Hermes's defaults" checked={changedOnly} onChange={e => setChangedOnly(e.target.checked)} />Changed only
                  </label>
                ) : null}
                <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={loading} title={loading ? 'Hermes is still answering' : 'Read the settings from Hermes again'} onClick={() => void load(true)}>
                  <RotateCw size={12} strokeWidth={1.5} className={loading ? 'animate-spin' : ''} />Reload
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-[1060px] px-7 py-6">
            <header className="mb-5">
              <div className="flex flex-wrap items-center gap-2.5">
                <PageIcon size={18} strokeWidth={1.6} className="shrink-0 text-ac" />
                <h2 className="min-w-0 flex-1 text-[20px] font-medium leading-6 text-tx">
                  {searching ? `Search: "${query}"` : activeNav.label}
                </h2>
                {!activeNav.subpages?.length && needsConfig ? (
                  <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={loading} title={loading ? 'Hermes is still answering' : 'Read the settings from Hermes again'} onClick={() => void load(true)}>
                    <RotateCw size={12} strokeWidth={1.5} className={loading ? 'animate-spin' : ''} />Reload
                  </button>
                ) : null}
              </div>
              {!searching ? <p className="mt-1 pl-[28px] text-xs leading-5 text-tx2">{activeNav.blurb}</p> : null}
            </header>

            {banner ? (
              <div className={`set-card mb-4 px-4 py-2.5 text-xs ${banner.ok ? 'text-ps' : 'text-rk'}`} role="status">{banner.text}</div>
            ) : null}
            {needsConfig && error ? (
              <div className="set-card mb-4 p-4" role="alert">
                <p className="text-sm text-rk">Settings could not be read: {error}</p>
                <button type="button" className="btn mt-2" onClick={() => void load(true)}>Try again</button>
              </div>
            ) : null}
            {needsConfig && note ? <p className="mb-4 text-xs text-ng">{note}</p> : null}
            {needsConfig && !loaded && !error ? (
              <p className="py-8 text-sm text-tx3">{gateway === 'ready' ? 'Reading settings from Hermes...' : 'Waiting for the Hermes gateway...'}</p>
            ) : null}

            {renderContent()}
          </div>
        </div>
      </div>
    </div>
  )
}