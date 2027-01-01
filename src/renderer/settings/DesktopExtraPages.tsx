import {
  Archive, ArchiveRestore, Check, ChevronLeft, ChevronRight, Database, ExternalLink, FileText, Globe,
  KeyRound, Lock, Moon, Play, Plus, Power, Puzzle, RefreshCw, Search, Shield, Star, Sun, Trash2, Unlock, Wrench, X, Zap
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useModelCatalog } from '../chat/ModelMenus'
import { parseGatewayError } from '../chat/useChat'
import { PLUGIN_TABS } from '../plugins/registry'
import { useMaintenance } from '../backend/Maintenance'
import { runWorkstationDoctor, updateTrackLabel, useOps, useRestartWatch } from '../backend/ops'
import { launchWorkstationUpdate, useWorkstationUpdate } from '../backend/workstationUpdate'
import { useConnection, useGatewayEpoch } from '../shell/ConnectionBanner'
import { applyToSession } from '../sessions/rowActions'
import { useSessions } from '../sessions/useSessions'
import { setAppearance, setComposerAutopredict, useAppearance, useComposerAutopredict } from '../ui/appearance'
import { ipcMessage } from '../ui/ipcMessage'
import { useTwoClick } from '../ui/twoClick'
import { openCapabilities, openFile, openPlugin, openWeb } from '../viewport/useTabs'
import type { AboutInfo, BackendStatus } from '../../shared/types'
import { isEnvName, keyValueProblem, type SettingField } from '../../shared/settings'
import logo from '../assets/hermes-workstation-icon.svg'
import { AutoArchiveCard } from './AutoArchiveCard'
import { CliLoginAccountsBlock } from './CliLoginAccountsBlock'
import { EmptySessionsCard } from './EmptySessionsCard'
import { MemoryPendingCard } from './MemoryPendingCard'
import { NOTIFICATION_KINDS, readNotificationPrefs, writeNotificationPrefs, type NotificationPrefs } from '../shell/notifications'
import { SettingRow } from './SettingRow'
import { useSettings } from './useSettings'
import { FILE_KINDS, type FileTypesState } from '../../shared/fileTypes'

export interface EnvVarMeta {
  is_set?: boolean; redacted_value?: string | null; description?: string; url?: string | null
  category?: string; provider?: string; provider_label?: string; is_password?: boolean; advanced?: boolean; channel_managed?: boolean
  provider_primary?: boolean
}

const OPENROUTER_ACCOUNT_URL = 'https://openrouter.ai/keys'
const NOUS_ACCOUNT_URL = 'https://portal.nousresearch.com'
const STARRED_KEY_RANK: Record<string, number> = { OpenRouter: 0, 'Nous Portal': 1, Nous: 1 }
const normalizeProviderGroup = (raw: string) => (raw === 'NOUS' || raw === 'Nous' ? 'Nous Portal' : raw)

function EnvRow({ name, info, providerSetup, onSaved }: {
  name: string; info: EnvVarMeta; providerSetup?: boolean; onSaved(next: Record<string, EnvVarMeta>): void
}) {
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const twoClick = useTwoClick()
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  const save = async () => {
    if (!draft.trim() || busy) return
    setBusy(true); setNotice(null)
    try {
      const next = await window.settings.envSet(name, draft.trim(), providerSetup)
      setDraft(''); onSaved(next); useModelCatalog.getState().refresh(); setNotice({ ok: true, text: 'Saved' })
    } catch (err) { setNotice({ ok: false, text: ipcMessage(err) }) } finally { setBusy(false) }
  }

  const remove = async () => {
    setBusy(true); setNotice(null)
    try {
      const next = await window.settings.envDelete(name)
      onSaved(next); useModelCatalog.getState().refresh(); setNotice({ ok: true, text: 'Removed' })
    } catch (err) { setNotice({ ok: false, text: ipcMessage(err) }) } finally { setBusy(false) }
  }

  const validate = async () => {
    if (!draft.trim() || busy) return
    setBusy(true); setNotice(null)
    try {
      const res = await window.settings.providerValidate(name, draft.trim())
      // B15: do not print "Valid key" when Hermes reports no live verifier or unreachable probe.
      const unverified = res.reachable === false || /not supported|no validator|cannot verify|skip/i.test(String(res.message ?? ''))
      setNotice({ ok: Boolean(res.ok) && !unverified, text: res.message || (res.ok ? 'Valid key' : 'Validation failed') })
    } catch (err) { setNotice({ ok: false, text: ipcMessage(err) }) } finally { setBusy(false) }
  }

  const secret = info.is_password !== false
  return (
    <div className="set-row flex flex-wrap items-start gap-x-8 gap-y-2" data-env={name}>
      <div className="min-w-[230px] flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`h-2 w-2 shrink-0 rounded-full ${info.is_set ? 'bg-ps' : 'bg-sf4'}`} />
          <span className="num text-sm font-medium text-tx">{name}</span>
          {info.is_set ? <span className="set-chip bg-ps/15 text-ps">Saved</span> : null}
        </div>
        {info.description ? <p className="mt-1 text-xs leading-5 text-tx2">{info.description}</p> : null}
      </div>
      <div className="flex w-[340px] max-w-full flex-col gap-1.5">
        <input className="input num !py-1.5 text-sm" type={secret ? 'password' : 'text'} value={draft} disabled={busy}
          autoComplete="off" spellCheck={false} aria-label={name}
          placeholder={info.is_set ? `${info.redacted_value || '••••'} · paste to replace` : secret ? 'Paste API key' : 'Enter value'}
          onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void save(); if (e.key === 'Escape') setDraft('') }} />
        <div className="flex min-h-[20px] flex-wrap items-center gap-2">
          {draft.trim() ? (
            <>
              <button type="button" className="btn btn-primary !h-6 text-xs" disabled={busy} title="Save this key in Hermes (Enter)" onClick={() => void save()}>Save</button>
              {providerSetup ? <button type="button" className="btn btn-quiet !h-6 text-xs" disabled={busy} title="Ask the provider whether this key works. It is not saved." onClick={() => void validate()}>Test</button> : null}
              <button type="button" className="btn btn-quiet !h-6 text-xs" disabled={busy} title="Clear the field without saving (Esc)" onClick={() => setDraft('')}>Cancel</button>
            </>
          ) : info.url ? (
            <button type="button" className="btn btn-quiet !h-6 !px-1.5 text-xs" title="Open the page where this key is created in a canvas tab" onClick={() => openWeb(info.url!)}>
              <ExternalLink size={12} strokeWidth={1.5} />Get key
            </button>
          ) : null}
          {notice ? <span className={`text-xs ${notice.ok ? 'text-ps' : 'text-rk'}`}>{notice.text}</span> : null}
          {info.is_set && !draft && !busy ? (
            <button type="button" className={`btn btn-quiet ml-auto !h-6 text-xs ${twoClick.armed === name ? '!text-rk' : ''}`}
              title={twoClick.armed === name ? 'Click again to remove the key. It cannot be brought back.' : 'Remove the saved key from Hermes. Takes a second click.'}
              onClick={() => { if (twoClick.confirm(name)) void remove() }}>
              {twoClick.armed === name ? 'Confirm remove' : 'Remove'}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

export function ProvidersSubpage({ subpage }: { subpage: string }) {
  const [oauth, setOauth] = useState<Array<{ id: string; name: string; connected?: boolean; status?: { logged_in?: boolean; check_failed?: boolean; error?: string; source_label?: string; token_preview?: string }; account?: string; docs_url?: string; cli_command?: string; flow?: string; cli_login?: { accounts?: boolean }; cli_missing?: string }>>([])
  const [oauthLoaded, setOauthLoaded] = useState(false)
  const [envVars, setEnvVars] = useState<Record<string, EnvVarMeta> | null>(null)
  const [endpoints, setEndpoints] = useState<Array<{ id?: string; name?: string; base_url?: string; model?: string; is_current?: boolean }>>([])
  const [savedOnly, setSavedOnly] = useState(false)
  const [keyQuery, setKeyQuery] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [epNotice, setEpNotice] = useState<{ ok: boolean; note?: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [epEditId, setEpEditId] = useState<string | null>(null)
  const [epName, setEpName] = useState('')
  const [epUrl, setEpUrl] = useState('')
  const [epModel, setEpModel] = useState('')
  const [epKey, setEpKey] = useState('')
  const twoClick = useTwoClick()
  const [oauthFlow, setOauthFlow] = useState<{ providerId: string; sessionId: string; flow?: string; userCode?: string; url?: string; status?: string } | null>(null)
  const [pkceCode, setPkceCode] = useState('')
  const [pkceSubmitting, setPkceSubmitting] = useState(false)
  const [openRouterEditor, setOpenRouterEditor] = useState(false)

  const gatewayEpoch = useGatewayEpoch()
  const load = useCallback(async () => {
    setError(null)
    try {
      const [oa, ev, ce] = await Promise.allSettled([
        window.settings.oauthList(),
        window.settings.envList(),
        window.settings.customEndpointsList()
      ])
      if (oa.status === 'fulfilled') setOauth(Array.isArray(oa.value?.providers) ? oa.value.providers : [])
      else setError(ipcMessage(oa.reason))
      setOauthLoaded(true)
      if (ev.status === 'fulfilled') setEnvVars(ev.value ?? {})
      else { setEnvVars({}); setError(prev => prev ?? ipcMessage(ev.reason)) }
      if (ce.status === 'fulfilled') {
        setEndpoints(Array.isArray(ce.value?.endpoints) ? ce.value.endpoints : [])
      }
    } catch (err) { setOauthLoaded(true); setEnvVars({}); setError(ipcMessage(err)) }
  }, [])
  useEffect(() => { void load() }, [load, gatewayEpoch])

  const providerGroups = useMemo(() => {
    const map = new Map<string, Array<[string, EnvVarMeta]>>()
    for (const [k, info] of Object.entries(envVars ?? {})) {
      if (info.category !== 'provider') continue
      const group = normalizeProviderGroup(info.provider_label?.trim() || info.provider?.trim() || k.split('_')[0])
      map.set(group, [...(map.get(group) ?? []), [k, info]])
    }
    return [...map.entries()].sort((a, b) => {
      const aStar = STARRED_KEY_RANK[a[0]] ?? 99
      const bStar = STARRED_KEY_RANK[b[0]] ?? 99
      if (aStar !== bStar) return aStar - bStar
      const aSet = a[1].some(([, i]) => i.is_set) ? 0 : 1
      const bSet = b[1].some(([, i]) => i.is_set) ? 0 : 1
      return aSet - bSet || a[0].localeCompare(b[0])
    })
  }, [envVars])

  useEffect(() => {
    if (!oauthFlow) return
    let alive = true
    const poll = async () => {
      while (alive) {
        await new Promise(r => setTimeout(r, 2500))
        if (!alive) break
        try {
          const res = await window.settings.oauthPoll(oauthFlow.providerId, oauthFlow.sessionId)
          const st = String(res?.status ?? '').toLowerCase()
          // B2: Hermes OAuth poll returns `status: "approved"` on completion.
          if (st === 'approved' || st === 'complete' || st === 'completed' || st === 'connected' || res?.connected) {
            if (alive) { setOauthFlow(null); setPkceCode(''); await load(); useModelCatalog.getState().refresh() }
            return
          }
          if (st === 'error' || st === 'failed' || st === 'expired' || st === 'denied' || st === 'cancelled') {
            if (alive) { setError(res?.error_message || res?.error || res?.message || `OAuth ${st}`); setOauthFlow(null); setPkceCode('') }
            return
          }
        } catch (err) {
          if (alive) { setError(ipcMessage(err)); setOauthFlow(null); setPkceCode('') }
          return
        }
      }
    }
    void poll()
    return () => { alive = false }
  }, [oauthFlow, load])

  if (subpage === 'accounts') {
    const connectOAuth = async (p: { id: string; name: string; flow?: string }, account?: string) => {
      setBusy(true); setError(null); setPkceCode('')
      try {
        const res = await window.settings.oauthStart(p.id, account)
        // B2: Hermes returns `verification_url` (device code) or `auth_url` (PKCE).
        const url = res?.verification_url || res?.verification_uri_complete || res?.verification_uri || res?.auth_url || res?.url
        if (url) openWeb(url)
        if (res?.session_id) {
          setOauthFlow({ providerId: p.id, sessionId: res.session_id, flow: res.flow || p.flow, userCode: res.user_code, url, status: 'pending' })
        }
      } catch (err) {
        setError(ipcMessage(err))
      } finally { setBusy(false) }
    }
    const submitPkce = async () => {
      if (!oauthFlow || !pkceCode.trim() || pkceSubmitting) return
      const activeFlow = oauthFlow
      const code = pkceCode.trim()
      setPkceSubmitting(true); setError(null)
      try {
        const res = await window.settings.oauthSubmit(activeFlow.providerId, activeFlow.sessionId, code)
        const st = String(res?.status ?? '').toLowerCase()
        if (res?.ok || st === 'approved' || st === 'complete' || st === 'completed' || st === 'connected') {
          setOauthFlow(f => (f?.sessionId === activeFlow.sessionId ? null : f))
          setPkceCode('')
          await load()
          useModelCatalog.getState().refresh()
          return
        }
        setError(res?.message || res?.error || `Sign-in failed (${st || 'rejected'})`)
      } catch (err) {
        setError(ipcMessage(err))
      } finally { setPkceSubmitting(false) }
    }
    const cancelOAuth = () => {
      if (!oauthFlow) return
      void window.settings.oauthCancel(oauthFlow.providerId, oauthFlow.sessionId).catch(() => {}) // the sign-in is abandoned either way; Hermes expires it
      setOauthFlow(null); setPkceCode('')
    }
    const orderedOauth = [...oauth].sort((a, b) => (a.id === 'nous' ? 0 : 1) - (b.id === 'nous' ? 0 : 1))
    const openRouterMeta: EnvVarMeta = envVars?.OPENROUTER_API_KEY ?? {
      is_set: false,
      description: 'OpenRouter API key (primary model gateway for Hermes Workstation)',
      url: OPENROUTER_ACCOUNT_URL,
      category: 'provider',
      provider: 'openrouter',
      provider_label: 'OpenRouter',
      is_password: true,
      provider_primary: true
    }
    const openRouterSet = Boolean(openRouterMeta.is_set)
    return (
      <section className="set-card" aria-label="Provider OAuth accounts">
        <div className="set-card-head">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-medium text-tx">Connected Provider Accounts</h3>
            <p className="mt-0.5 text-xs text-tx2">Recommended gateways and OAuth-authenticated model providers stored in Hermes.</p>
          </div>
        </div>
        {error ? <p className="px-4 py-2 text-xs text-rk" role="alert">{error}</p> : null}
        {oauthFlow ? (
          <div className="set-row space-y-2 bg-bg3 text-xs" role="status">
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="font-medium text-tx">Waiting for OAuth approval ({oauthFlow.providerId})...</div>
                {oauthFlow.userCode ? (
                  <div className="flex items-center gap-2">
                    <span className="text-tx2">Device code:</span>
                    <code className="num rounded bg-sf3 px-2 py-0.5 text-sm font-medium text-ac">{oauthFlow.userCode}</code>
                    <button type="button" className="btn btn-quiet !h-6 text-xs" title="Copy the device code to the clipboard" onClick={() => void window.shell.copy(oauthFlow.userCode!)}>Copy code</button>
                  </div>
                ) : null}
              </div>
              {oauthFlow.url ? <button type="button" className="btn btn-quiet !h-7 text-xs" title="Open the provider's sign-in page in a canvas tab" onClick={() => openWeb(oauthFlow.url!)}><ExternalLink size={12} />Open sign-in</button> : null}
              <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={pkceSubmitting} title="Stop waiting for this sign-in. Nothing is connected." onClick={cancelOAuth}>Cancel</button>
            </div>
            {oauthFlow.flow === 'pkce' ? (
              <form className="flex flex-wrap items-center gap-2" onSubmit={e => { e.preventDefault(); void submitPkce() }}>
                <input className="input num !h-7 min-w-[240px] flex-1 text-xs" aria-label="Callback URL or authorization code"
                  placeholder="If the browser redirect did not finish automatically, paste the callback URL or code here"
                  value={pkceCode} disabled={pkceSubmitting} onChange={e => setPkceCode(e.target.value)} />
                <button type="submit" className="btn btn-primary !h-7 text-xs" disabled={pkceSubmitting || !pkceCode.trim()}>
                  {pkceSubmitting ? 'Submitting...' : 'Submit code'}
                </button>
              </form>
            ) : null}
          </div>
        ) : null}
        <div data-provider-row="openrouter" data-provider-starred="true">
          <div className="set-row flex flex-wrap items-center gap-4">
            <span className={`h-2 w-2 shrink-0 rounded-full ${openRouterSet ? 'bg-ps' : 'bg-sf4'}`} />
            <div className="min-w-[200px] flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <Star size={14} strokeWidth={1.6} className="shrink-0 fill-current text-ac" aria-hidden="true" />
                <span className="text-sm font-medium text-tx">OpenRouter</span>
                <span className="set-chip bg-ac/15 text-ac">Primary</span>
                <span className={`set-chip ${openRouterSet ? 'bg-ps/15 text-ps' : 'bg-sf3 text-tx3'}`}>{openRouterSet ? 'Connected' : 'Not configured'}</span>
              </div>
              <p className="mt-0.5 text-xs text-tx2">
                Primary model gateway for Hermes Workstation{openRouterSet && openRouterMeta.redacted_value ? <> · <span className="num">{openRouterMeta.redacted_value}</span></> : ' · Access 400+ models with one API key.'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" className="btn btn-quiet !h-7 text-xs" data-provider-signup="openrouter"
                title="Create an OpenRouter account or generate an API key in a canvas tab"
                onClick={() => openWeb(openRouterMeta.url || OPENROUTER_ACCOUNT_URL)}>
                <ExternalLink size={12} />{openRouterSet ? 'OpenRouter account' : 'Create account'}
              </button>
              <button type="button" className={`btn !h-7 text-xs ${openRouterSet ? 'btn-quiet' : 'btn-primary'}`} data-openrouter-key-toggle
                title={openRouterEditor ? 'Hide the OpenRouter API key editor' : 'Set, test, or remove your OpenRouter API key right here'}
                onClick={() => setOpenRouterEditor(v => !v)}>
                <KeyRound size={12} />{openRouterEditor ? 'Hide key' : openRouterSet ? 'Manage key' : 'Set API key'}
              </button>
            </div>
          </div>
          {openRouterEditor ? (
            <div className="bg-bg3 pl-6">
              <EnvRow name="OPENROUTER_API_KEY" info={openRouterMeta} providerSetup onSaved={setEnvVars} />
            </div>
          ) : null}
        </div>
        {!oauthLoaded ? <p className="px-4 py-6 text-sm text-tx3">Loading accounts...</p>
          : orderedOauth.length === 0 ? <p className="px-4 py-6 text-sm text-tx3">{error ? 'Could not reach Hermes OAuth providers.' : 'No OAuth providers available.'}</p>
            : orderedOauth.map(p => {
              // B2: Hermes OAuth catalog sets `status.logged_in`.
              const isConnected = Boolean(p.status?.logged_in ?? p.connected)
              // Hermes could not read the login: it may be good, so a fresh sign-in is not offered over it.
              // Hermes 1.1.2 reports a failed read as `error` without `check_failed`.
              const unchecked = !isConnected && Boolean(p.status?.check_failed || p.status?.error)
              const isNous = p.id === 'nous'
              const detail = p.account || p.status?.source_label || p.status?.token_preview
              const accountUrl = p.docs_url || (isNous ? NOUS_ACCOUNT_URL : undefined)
              return (
                <div key={p.id} data-provider-row={p.id} data-provider-starred={isNous ? 'true' : undefined}>
                  <div className="set-row flex flex-wrap items-center gap-4">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${isConnected ? 'bg-ps' : unchecked ? 'bg-ng' : 'bg-sf4'}`} />
                    <div className="min-w-[200px] flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        {isNous ? <Star size={14} strokeWidth={1.6} className="shrink-0 fill-current text-ac" aria-hidden="true" /> : null}
                        <span className="text-sm font-medium text-tx">{p.name}</span>
                        {isNous ? <span className="set-chip bg-ac/15 text-ac">Featured</span> : null}
                        <span className={`set-chip ${isConnected ? 'bg-ps/15 text-ps' : unchecked ? 'bg-ng/15 text-ng' : 'bg-sf3 text-tx3'}`}>{isConnected ? 'Connected' : unchecked ? 'Not checked' : 'Not connected'}</span>
                      </div>
                      {unchecked ? <p className="mt-0.5 break-words text-xs text-ng">Hermes could not check this sign-in{p.status?.error ? `: ${p.status.error}` : '.'}</p> : null}
                      {p.cli_missing ? <p className="mt-0.5 break-words text-xs text-ng">{p.cli_missing}</p> : null}
                      {detail ? <p className="num mt-0.5 text-xs text-tx2">{detail}</p> : null}
                      {!isConnected && !unchecked && p.cli_command ? <p className="num mt-0.5 text-xs text-tx3">External CLI: {p.cli_command}</p> : null}
                    </div>
                    <div className="flex items-center gap-2">
                      {accountUrl ? (
                        <button type="button" className="btn btn-quiet !h-7 text-xs" data-provider-signup={isNous ? 'nous' : undefined}
                          title={isNous ? 'Create a Nous Portal account or open your console in a canvas tab' : `Open the ${p.name} console in a canvas tab`}
                          onClick={() => openWeb(accountUrl)}>
                          <ExternalLink size={12} />{isNous ? (isConnected ? 'Nous account' : 'Create account') : 'Console'}
                        </button>
                      ) : null}
                      {isConnected ? (
                        <button type="button" className="btn btn-quiet !h-7 text-xs text-rk" disabled={busy}
                          title={twoClick.armed === `oauth:${p.id}` ? `Click again to sign out of ${p.name}. You would have to connect again to use it.` : `Sign out of ${p.name}. Takes a second click.`}
                          onClick={async () => {
                            if (!twoClick.confirm(`oauth:${p.id}`)) return
                            setBusy(true)
                            try {
                              const res = await window.settings.oauthDisconnect(p.id)
                              await load()
                              useModelCatalog.getState().refresh()
                              if (res?.revoke_error) setError(`Signed out locally, but remote revocation failed: ${res.revoke_error}`)
                            } catch (e) { setError(ipcMessage(e)) } finally { setBusy(false) }
                          }}>
                          {twoClick.armed === `oauth:${p.id}` ? 'Confirm sign-out' : 'Disconnect'}
                        </button>
                      ) : unchecked ? (
                        <button type="button" className="btn !h-7 text-xs" disabled={busy} title={`Ask Hermes to check the ${p.name} sign-in again`}
                          onClick={async () => { setBusy(true); await load(); setBusy(false) }}>
                          Retry
                        </button>
                      ) : p.flow === 'device_code' || p.flow === 'pkce' ? (
                        <button type="button" className="btn btn-primary !h-7 text-xs" disabled={busy || Boolean(oauthFlow)} title={oauthFlow ? 'Finish or cancel the sign-in that is waiting first' : p.flow === 'pkce' ? `Sign in to ${p.name} in a browser tab` : `Start the sign-in for ${p.name}. Hermes gives you a code to enter on its page.`} onClick={() => void connectOAuth(p)}>
                          Connect
                        </button>
                      ) : null}
                    </div>
                  </div>
                  {p.cli_login?.accounts ? (
                    <CliLoginAccountsBlock providerId={p.id} providerName={p.name} onAddAccount={() => void connectOAuth(p, 'new')} />
                  ) : null}
                </div>
              )
            })}
      </section>
    )
  }

  if (subpage === 'custom-endpoints') {
    const validateEp = async () => {
      if (!epUrl.trim()) return
      setBusy(true); setError(null); setEpNotice(null)
      try {
        // The id lets Hermes test a saved endpoint with its stored key when the key field is blank.
        const res = await window.settings.customEndpointsValidate({ ...(epEditId ? { id: epEditId } : {}), name: epName.trim() || 'test', base_url: epUrl.trim(), model: epModel.trim(), ...(epKey.trim() ? { api_key: epKey.trim() } : {}) })
        // Hermes 1.1.2 ignores `id` and sends no key: its plain rejection sentence is not a real answer about the stored key.
        const legacyRejection = !res?.ok && Boolean(epEditId) && !epKey.trim() && /^the endpoint rejected the api key\.?$/i.test(String(res?.message ?? '').trim())
        if (legacyRejection) setEpNotice({ ok: false, note: true, text: 'Hermes 1.1.2 cannot test with the saved key; type the key to test, or save and rely on a chat.' })
        else setEpNotice({ ok: Boolean(res?.ok), text: res?.message || (res?.ok ? `Reachable${res.models?.length ? ` · ${res.models.length} models` : ''}` : 'Validation failed') })
      } catch (err) { setEpNotice({ ok: false, text: ipcMessage(err) }) } finally { setBusy(false) }
    }
    const saveEp = async () => {
      if (!epName.trim() || !epUrl.trim()) return
      setBusy(true); setError(null); setEpNotice(null)
      try {
        // A16: omit `api_key` when blank so editing an existing endpoint never wipes its stored credential.
        const body: Record<string, unknown> = {
          ...(epEditId ? { id: epEditId } : {}),
          name: epName.trim(),
          base_url: epUrl.trim(),
          model: epModel.trim()
        }
        if (epKey.trim()) body.api_key = epKey.trim()
        await window.settings.customEndpointsSave(body)
        setEpEditId(null); setEpName(''); setEpUrl(''); setEpModel(''); setEpKey('')
        setEpNotice({ ok: true, text: 'Endpoint saved.' })
        await load()
        useModelCatalog.getState().refresh()
      } catch (err) { setError(ipcMessage(err)) } finally { setBusy(false) }
    }
    return (
      <div className="space-y-5">
        <section className="set-card p-4 space-y-3" aria-label="Add custom endpoint">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium text-tx">{epEditId ? `Edit endpoint: ${epEditId}` : 'Add OpenAI / Anthropic-Compatible Endpoint'}</h3>
            {epEditId ? <button type="button" className="btn btn-quiet !h-6 text-xs" title="Stop editing this endpoint and empty the form" onClick={() => { setEpEditId(null); setEpName(''); setEpUrl(''); setEpModel(''); setEpKey('') }}>Cancel edit</button> : null}
          </div>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            <input className="input !h-8 text-sm" aria-label="Endpoint display name" placeholder="Display name (e.g. Local vLLM)" value={epName} onChange={e => setEpName(e.target.value)} />
            <input className="input num !h-8 text-sm" aria-label="Endpoint base URL" placeholder="Base URL (https://.../v1)" value={epUrl} onChange={e => setEpUrl(e.target.value)} />
            <input className="input num !h-8 text-sm" aria-label="Endpoint default model ID" placeholder="Default model ID" value={epModel} onChange={e => setEpModel(e.target.value)} />
            <input className="input num !h-8 text-sm" aria-label="Endpoint API key" type="password" placeholder={epEditId ? 'Leave blank to keep stored key' : 'API key (optional)'} value={epKey} onChange={e => setEpKey(e.target.value)} />
          </div>
          {error ? <p className="text-xs text-rk">{error}</p> : null}
          {epNotice ? <p className={`text-xs ${epNotice.ok ? 'text-ps' : epNotice.note ? 'text-tx2' : 'text-rk'}`} role="status">{epNotice.text}</p> : null}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn btn-quiet !h-8 text-xs" disabled={busy || !epUrl.trim()} title={!epUrl.trim() ? 'Type a base URL first' : 'Ask Hermes to reach this address with the details above. Nothing is saved.'} onClick={() => void validateEp()}>
              <Zap size={12} strokeWidth={1.6} />Validate
            </button>
            <button type="button" className="btn btn-primary !h-8" disabled={busy || !epName.trim() || !epUrl.trim()} title={!epName.trim() || !epUrl.trim() ? 'Type a display name and a base URL first' : epEditId ? 'Store the changes to this endpoint in Hermes' : 'Store this endpoint in Hermes'} onClick={() => void saveEp()}>
              <Plus size={13} strokeWidth={1.6} />{epEditId ? 'Update endpoint' : 'Save endpoint'}
            </button>
          </div>
        </section>
        <section className="set-card" aria-label="Saved custom endpoints">
          <div className="set-card-head"><h3 className="text-base font-medium text-tx">Saved Custom Endpoints</h3><span className="num ml-auto text-xs text-tx3">{endpoints.length}</span></div>
          {endpoints.length === 0 ? <p className="px-4 py-6 text-sm text-tx3">No custom endpoints saved.</p> : endpoints.map((ep, i) => {
            const id = ep.id || ep.name || String(i)
            const isActive = Boolean(ep.is_current)
            return (
              <div key={id} className="set-row flex flex-wrap items-center gap-3">
                <div className="min-w-[200px] flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-tx">{ep.name || id}</span>
                    {isActive ? <span className="set-chip bg-ps/15 text-ps">Active</span> : null}
                  </div>
                  <p className="num mt-0.5 text-xs text-tx3">{ep.base_url}{ep.model ? ` · ${ep.model}` : ''}</p>
                  {twoClick.armed === `ep:${id}` && isActive ? <p className="mt-0.5 text-xs text-rk" role="alert">In use: deleting it also clears the main model's provider and address.</p> : null}
                </div>
                <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={busy} title="Fill the form above with this endpoint to change it"
                  onClick={() => { setEpEditId(id); setEpName(ep.name || id); setEpUrl(ep.base_url || ''); setEpModel(ep.model || ''); setEpKey('') }}>
                  Edit
                </button>
                <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={busy || isActive} title={isActive ? 'This endpoint is already the active one' : `Use ${ep.name || id} as the endpoint of the main model`}
                  onClick={async () => { setBusy(true); setEpNotice(null); try { await window.settings.customEndpointsActivate(id); await load(); void useSettings.getState().load(true); useModelCatalog.getState().refresh() } catch (e) { setEpNotice({ ok: false, text: ipcMessage(e) }) } finally { setBusy(false) } }}>
                  {isActive ? 'Active' : 'Activate'}
                </button>
                <button type="button" className={`btn btn-quiet !h-7 text-xs ${twoClick.armed === `ep:${id}` ? 'text-rk' : '!w-7 p-0'}`} disabled={busy}
                  aria-label={twoClick.armed === `ep:${id}` ? `Confirm delete endpoint ${ep.name || id}` : `Delete endpoint ${ep.name || id}`}
                  title={twoClick.armed === `ep:${id}` ? (isActive ? 'Click again to delete this endpoint. It is in use, so the main model\'s provider and address are cleared too. It cannot be brought back.' : 'Click again to delete this endpoint. It cannot be brought back.') : 'Delete this saved endpoint. Takes a second click.'}
                  onClick={async () => {
                    if (!twoClick.confirm(`ep:${id}`)) return
                    setBusy(true); setEpNotice(null)
                    try {
                      await window.settings.customEndpointsDelete(id)
                      if (epEditId === id) { setEpEditId(null); setEpName(''); setEpUrl(''); setEpModel(''); setEpKey('') }
                      await load()
                      void useSettings.getState().load(true)
                      useModelCatalog.getState().refresh()
                    } catch (e) { setEpNotice({ ok: false, text: ipcMessage(e) }) } finally { setBusy(false) }
                  }}>
                  {twoClick.armed === `ep:${id}` ? 'Delete?' : <Trash2 size={13} />}
                </button>
              </div>
            )
          })}
        </section>
      </div>
    )
  }

  // Provider API Keys: search + keep configured/top platforms expanded and fold unconfigured secondary platforms.
  const q = keyQuery.trim().toLowerCase()
  const filteredGroups = providerGroups
    .map(([group, rows]): [string, Array<[string, EnvVarMeta]>] => [
      group,
      rows.filter(([k, i]) => (!savedOnly || i.is_set) && (!q || `${group} ${k} ${i.description ?? ''}`.toLowerCase().includes(q)))
    ])
    .filter(([, rows]) => rows.length > 0)
  const TOP_PLATFORMS = new Set(['OpenRouter', 'Anthropic', 'OpenAI', 'Gemini', 'Google', 'DeepSeek', 'xAI', 'Nous Portal', 'Nous'])
  const featured = q || savedOnly ? filteredGroups : filteredGroups.filter(([group, rows]) => rows.some(([, i]) => i.is_set) || TOP_PLATFORMS.has(group))
  const secondary = q || savedOnly ? [] : filteredGroups.filter(([group, rows]) => !rows.some(([, i]) => i.is_set) && !TOP_PLATFORMS.has(group))

  const renderGroupCard = ([group, rows]: [string, Array<[string, EnvVarMeta]>]) => {
    const primary = rows.filter(([, i]) => i.provider_primary || !i.advanced)
    const more = rows.filter(([, i]) => !i.provider_primary && i.advanced)
    const setCount = rows.filter(([, i]) => i.is_set).length
    const isStarred = group in STARRED_KEY_RANK
    const signupUrl = group === 'OpenRouter' ? OPENROUTER_ACCOUNT_URL : group === 'Nous Portal' || group === 'Nous' ? NOUS_ACCOUNT_URL : null
    return (
      <section key={group} className="set-card" data-provider-key-group={group} data-provider-starred={isStarred ? 'true' : undefined}>
        <div className="set-card-head items-center">
          {isStarred ? <Star size={14} strokeWidth={1.6} className="shrink-0 fill-current text-ac" aria-hidden="true" /> : null}
          <h4 className="text-sm font-medium text-tx">{group}</h4>
          {group === 'OpenRouter' ? <span className="set-chip bg-ac/15 text-ac">Primary</span> : isStarred ? <span className="set-chip bg-ac/15 text-ac">Featured</span> : null}
          <span className={`set-chip ${setCount ? 'bg-ps/15 text-ps' : 'bg-sf3 text-tx3'}`}>{setCount ? `${setCount} saved` : 'Not set'}</span>
          {signupUrl ? (
            <button type="button" className="btn btn-quiet ml-auto !h-6 text-xs"
              title={`Create a ${group} account or manage credentials in a canvas tab`}
              onClick={() => openWeb(signupUrl)}>
              <ExternalLink size={11} />{setCount ? 'Account' : 'Create account'}
            </button>
          ) : null}
        </div>
        {(primary.length ? primary : more).map(([k, i]) => <EnvRow key={k} name={k} info={i} providerSetup onSaved={setEnvVars} />)}
        {primary.length > 0 && more.length > 0 ? (
          <details className="set-fold">
            <summary className="flex cursor-default select-none items-center gap-2 px-4 py-2 text-xs text-tx2 shadow-[inset_0_1px_0_var(--ln-soft)] hover:text-tx">
              <ChevronRight size={13} className="set-caret" />Advanced options ({more.length})
            </summary>
            {more.map(([k, i]) => <EnvRow key={k} name={k} info={i} providerSetup onSaved={setEnvVars} />)}
          </details>
        ) : null}
      </section>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 text-xs text-tx2">
        <label className="input flex !h-8 min-w-[220px] flex-1 items-center gap-1.5 !px-2.5 !py-0">
          <Search size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
          <input className="w-full bg-transparent text-xs text-tx outline-none placeholder:text-tx3"
            placeholder="Filter providers or key names..." value={keyQuery} onChange={e => setKeyQuery(e.target.value)} aria-label="Filter provider keys" />
          {keyQuery ? <button type="button" className="icon-btn !h-5 !w-5" aria-label="Clear filter" title="Clear the provider key filter" onClick={() => setKeyQuery('')}><X size={11} /></button> : null}
        </label>
        <label className="flex items-center gap-2"><input type="checkbox" title="Show only the providers that have a saved key" checked={savedOnly} onChange={e => setSavedOnly(e.target.checked)} />Saved only</label>
      </div>
      {!envVars ? <p className="text-sm text-tx3">Loading provider keys...</p> : (
        <>
          {featured.length === 0 && secondary.length === 0 ? <p className="text-sm text-tx3">No provider keys match.</p> : null}
          {featured.map(renderGroupCard)}
          {secondary.length > 0 ? (
            <section className="set-card" aria-label="More platforms">
              <details className="set-fold">
                <summary className="flex cursor-default select-none items-center gap-2 px-4 py-3 hover:bg-sf2">
                  <ChevronRight size={14} className="set-caret shrink-0" />
                  <span className="text-sm font-medium text-tx">More platforms</span>
                  <span className="num ml-auto text-xs text-tx3">{secondary.length} providers</span>
                </summary>
                <div className="space-y-3 bg-bg p-3">
                  {secondary.map(renderGroupCard)}
                </div>
              </details>
            </section>
          ) : null}
        </>
      )}
    </div>
  )
}

export function ToolsKeysSubpage({ subpage }: { subpage: string }) {
  const [envVars, setEnvVars] = useState<Record<string, EnvVarMeta> | null>(null)
  const [savedOnly, setSavedOnly] = useState(false)
  const [query, setQuery] = useState('')
  const [newName, setNewName] = useState('')
  const [newValue, setNewValue] = useState('')
  const [addBusy, setAddBusy] = useState(false)
  const [addNotice, setAddNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const gatewayEpoch = useGatewayEpoch()
  useEffect(() => { void window.settings.envList().then(setEnvVars).catch(() => setEnvVars({})) }, [gatewayEpoch])
  const q = query.trim().toLowerCase()
  const isCustom = subpage === 'custom'
  const rows = useMemo(() => {
    const cats = isCustom ? ['custom'] : subpage === 'settings' ? ['setting', 'messaging'] : ['tool']
    return Object.entries(envVars ?? {})
      .filter(([k, info]) => !info.channel_managed && cats.includes(String(info.category ?? '')) && (!savedOnly || info.is_set) && (!q || `${k} ${info.description ?? ''}`.toLowerCase().includes(q)))
      .sort(([a, ai], [b, bi]) => (ai.is_set ? 0 : 1) - (bi.is_set ? 0 : 1) || a.localeCompare(b))
  }, [envVars, subpage, isCustom, savedOnly, q])

  const savedRows = rows.filter(([, info]) => info.is_set)
  const unsetRows = rows.filter(([, info]) => !info.is_set)
  const shouldFoldUnset = !q && !savedOnly && unsetRows.length > 20
  const visibleUnset = shouldFoldUnset ? unsetRows.slice(0, savedRows.length > 0 ? 0 : 12) : unsetRows
  const foldedUnset = shouldFoldUnset ? unsetRows.slice(savedRows.length > 0 ? 0 : 12) : []

  const trimmedName = newName.trim()
  const nameConflict = Boolean(trimmedName && Object.keys(envVars ?? {}).some(k => k.toUpperCase() === trimmedName.toUpperCase()))
  const addProblem = !trimmedName ? null
    : !isEnvName(trimmedName) ? 'Use capital letters, numbers and underscores, starting with a letter (for example MY_KEY).'
      : nameConflict ? 'That key is already saved.'
        : keyValueProblem(newValue)
  const addCustomKey = async () => {
    if (addProblem || !trimmedName || addBusy) return
    setAddBusy(true); setAddNotice(null)
    try {
      const next = await window.settings.envSet(trimmedName, newValue)
      setEnvVars(next); setNewName(''); setNewValue(''); setAddNotice({ ok: true, text: 'Saved' })
    } catch (err) { setAddNotice({ ok: false, text: ipcMessage(err) }) } finally { setAddBusy(false) }
  }

  return (
    <section className="set-card" aria-label="Tools and environment keys">
      <div className="set-card-head flex-wrap items-center gap-3">
        <div className="min-w-[200px] flex-1">
          <h3 className="text-base font-medium text-tx">{isCustom ? 'Custom Environment Variables' : subpage === 'settings' ? 'Server & Gateway Environment Variables' : 'Tool API Keys'}</h3>
          <p className="mt-0.5 text-xs text-tx2">Stored in Hermes's .env file; values remain masked. {savedRows.length} saved · {rows.length} total.</p>
        </div>
        <label className="input flex !h-7 w-[220px] items-center gap-1.5 !px-2 !py-0">
          <Search size={12} strokeWidth={1.5} className="shrink-0 text-tx3" />
          <input className="w-full bg-transparent text-xs text-tx outline-none placeholder:text-tx3"
            placeholder="Filter keys..." value={query} onChange={e => setQuery(e.target.value)} aria-label="Filter tool keys" />
          {query ? <button type="button" className="icon-btn !h-4 !w-4" aria-label="Clear filter" title="Clear the tool key filter" onClick={() => setQuery('')}><X size={10} /></button> : null}
        </label>
        <label className="flex items-center gap-2 text-xs text-tx2"><input type="checkbox" title="Show only the tool keys that are saved" checked={savedOnly} onChange={e => setSavedOnly(e.target.checked)} />Saved only</label>
      </div>
      {isCustom ? (
        <div className="set-row space-y-2 bg-bg3" data-custom-key-form>
          <div className="text-xs font-medium text-tx">Add custom key</div>
          <div className="flex flex-wrap items-center gap-2">
            <input className="input num !h-7 w-[220px] !py-1 text-xs" aria-label="Custom key name" placeholder="NAME_OF_KEY" spellCheck={false} autoComplete="off"
              value={newName} onChange={e => { setNewName(e.target.value); setAddNotice(null) }} onKeyDown={e => { if (e.key === 'Enter') void addCustomKey() }} />
            <input className="input num !h-7 min-w-[200px] flex-1 !py-1 text-xs" aria-label="Custom key value" type="password" placeholder="Value" spellCheck={false} autoComplete="off"
              value={newValue} onChange={e => { setNewValue(e.target.value); setAddNotice(null) }} onKeyDown={e => { if (e.key === 'Enter') void addCustomKey() }} />
            <button type="button" className="btn btn-primary !h-7 text-xs" disabled={addBusy || Boolean(addProblem) || !trimmedName}
              title={addProblem || (trimmedName ? 'Save this key in Hermes' : 'Type a key name first')} onClick={() => void addCustomKey()}>
              {addBusy ? 'Saving...' : 'Add key'}
            </button>
          </div>
          {trimmedName && addProblem ? <p className="text-xs text-rk" role="alert">{addProblem}</p> : null}
          {addNotice ? <p className={`text-xs ${addNotice.ok ? 'text-ps' : 'text-rk'}`} role="status">{addNotice.text}</p> : null}
        </div>
      ) : null}
      {!envVars ? <p className="px-4 py-6 text-sm text-tx3">Loading keys...</p>
        : rows.length === 0 ? <p className="px-4 py-6 text-sm text-tx3">{isCustom && !q ? 'No custom keys saved yet. Add one above.' : 'No entries match.'}</p>
          : foldedUnset.length > 0 ? (
            <>
              {savedRows.map(([k, info]) => <EnvRow key={k} name={k} info={info} onSaved={setEnvVars} />)}
              {visibleUnset.map(([k, info]) => <EnvRow key={k} name={k} info={info} onSaved={setEnvVars} />)}
              <details className="set-fold">
                <summary className="flex cursor-default select-none items-center gap-2 px-4 py-2.5 text-xs text-tx2 shadow-[inset_0_1px_0_var(--ln-soft)] hover:bg-sf2 hover:text-tx">
                  <ChevronRight size={13} className="set-caret" />More unconfigured keys ({foldedUnset.length})
                </summary>
                {foldedUnset.map(([k, info]) => <EnvRow key={k} name={k} info={info} onSaved={setEnvVars} />)}
              </details>
            </>
          ) : rows.map(([k, info]) => <EnvRow key={k} name={k} info={info} onSaved={setEnvVars} />)}
    </section>
  )
}

export function VaultSubpage({ subpage }: { subpage: string }) {
  const [items, setItems] = useState<Array<{ id: string; kind: string; label: string; origin?: string | null; identifier?: string | null; backend?: string }>>([])
  const [sources, setSources] = useState<Array<{ name: string; display_name: string; enabled: boolean; unlocked: boolean; needs_unlock: boolean; installed: boolean }>>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [label, setLabel] = useState('')
  const [origin, setOrigin] = useState('')
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [query, setQuery] = useState('')
  const [kindFilter, setKindFilter] = useState<string>('all')
  const [page, setPage] = useState(1)
  const [busySource, setBusySource] = useState<string | null>(null)
  const [unlocking, setUnlocking] = useState<string | null>(null)
  const [unlockPass, setUnlockPass] = useState('')
  const twoClick = useTwoClick()
  const PAGE_SIZE = 50

  const gatewayEpoch = useGatewayEpoch()
  const load = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const [l, s] = await Promise.all([
        window.gw.request<{ items?: any[] }>('vault.list', {}),
        window.gw.request<{ sources?: any[] }>('vault.sources', {})
      ])
      setItems(Array.isArray(l?.items) ? l.items : [])
      setSources(Array.isArray(s?.sources) ? s.sources : [])
    } catch (err) { setError(ipcMessage(err)) } finally { setLoading(false) }
  }, [])
  useEffect(() => { void load() }, [load, gatewayEpoch])
  useEffect(() => { setPage(1) }, [query, kindFilter])

  // A1: ALL hooks MUST execute before any early return so switching to Vault -> Sources never triggers React error 300.
  const q = query.trim().toLowerCase()
  const filtered = useMemo(() => items.filter(it => {
    if (kindFilter !== 'all' && it.kind !== kindFilter) return false
    if (!q) return true
    return `${it.label} ${it.origin ?? ''} ${it.identifier ?? ''} ${it.backend ?? ''}`.toLowerCase().includes(q)
  }), [items, kindFilter, q])
  const kinds = useMemo(() => ['all', ...[...new Set(items.map(i => i.kind))].sort()], [items])
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const shown = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)

  const addLogin = async () => {
    if (!label.trim() || !password) return
    setError(null)
    try {
      await window.gw.request('vault.add', {
        kind: 'login', label: label.trim(), ...(origin.trim() ? { origin: origin.trim() } : {}),
        secret: { identifier_type: 'email', identifier: identifier.trim(), password }
      })
      setLabel(''); setOrigin(''); setIdentifier(''); setPassword(''); setAdding(false)
      await load()
    } catch (err) { setError(ipcMessage(err)) }
  }

  // B1: Hermes vault.lock / vault.unlock / vault.source.set take `name` (not `source`), and unlock takes `password`.
  const lockSource = async (name: string) => {
    setBusySource(name); setError(null); setNotice(null)
    try {
      await window.gw.request('vault.lock', { name })
      setNotice(`${name} locked.`)
      await load()
    } catch (err) { setError(ipcMessage(err)) } finally { setBusySource(null) }
  }

  const unlockSource = async (name: string) => {
    if (!unlockPass) return
    setBusySource(name); setError(null); setNotice(null)
    try {
      await window.gw.request('vault.unlock', { name, password: unlockPass })
      setUnlocking(null); setUnlockPass('')
      setNotice(`${name} unlocked.`)
      await load()
    } catch (err) { setError(ipcMessage(err)) } finally { setBusySource(null); setUnlockPass('') }
  }

  if (subpage === 'sources') {
    return (
      <section className="set-card" aria-label="Vault sources">
        <div className="set-card-head">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-medium text-tx">Credential Vault Sources</h3>
            <p className="mt-0.5 text-xs text-tx2">Backends feeding Hermes's model-blind browser vault fill.</p>
          </div>
        </div>
        {error ? <p className="px-4 py-2 text-xs text-rk" role="alert">{error}</p> : null}
        {notice ? <p className="px-4 py-2 text-xs text-ps" role="status">{notice}</p> : null}
        {loading && sources.length === 0 ? <p className="px-4 py-6 text-sm text-tx3">Loading vault sources...</p>
          : sources.length === 0 ? <p className="px-4 py-6 text-sm text-tx3">No vault sources reported.</p>
            : sources.map(s => (
              <div key={s.name} className="set-row space-y-2">
                <div className="flex flex-wrap items-center gap-4">
                  <Shield size={15} strokeWidth={1.5} className="shrink-0 text-tx3" />
                  <div className="min-w-[200px] flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-tx">{s.display_name || s.name}</span>
                      <span className={`set-chip ${s.unlocked ? 'bg-ps/15 text-ps' : 'bg-sf3 text-tx3'}`}>{s.unlocked ? 'Unlocked' : s.installed ? 'Locked' : 'Not installed'}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {s.needs_unlock && s.installed ? (
                      s.unlocked ? (
                        <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={busySource === s.name} title="Lock this vault source. Hermes cannot fill logins from it until you unlock it." onClick={() => void lockSource(s.name)}>
                          <Lock size={12} />Lock
                        </button>
                      ) : (
                        <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={busySource === s.name} title="Show a field for the master password of this vault source" onClick={() => { setUnlocking(cur => (cur === s.name ? null : s.name)); setUnlockPass('') }}>
                          <Unlock size={12} />Unlock
                        </button>
                      )
                    ) : null}
                    <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={busySource === s.name}
                      title={s.enabled ? 'Stop Hermes using this vault source. Its credentials stay where they are.' : 'Let Hermes use this vault source'}
                      onClick={async () => {
                        setBusySource(s.name); setError(null)
                        try { await window.gw.request('vault.source.set', { name: s.name, enabled: !s.enabled }); await load() }
                        catch (err) { setError(ipcMessage(err)) }
                        finally { setBusySource(null) }
                      }}>
                      {s.enabled ? 'Disable' : 'Enable'}
                    </button>
                  </div>
                </div>
                {unlocking === s.name ? (
                  <form className="flex flex-wrap items-center gap-2 pl-7" onSubmit={e => { e.preventDefault(); void unlockSource(s.name) }}>
                    <input className="input !h-7 flex-1 text-xs" type="password" aria-label={`Master password for ${s.display_name || s.name}`}
                      placeholder="Master password (sent to manager CLI, never stored)" value={unlockPass} onChange={e => setUnlockPass(e.target.value)} />
                    <button type="submit" className="btn btn-primary !h-7 text-xs" disabled={busySource === s.name || !unlockPass} title={!unlockPass ? 'Type the master password first' : 'Unlock this source. The password goes to the manager CLI and is never stored. (Enter)'}>Unlock</button>
                    <button type="button" className="btn btn-quiet !h-7 text-xs" onClick={() => { setUnlocking(null); setUnlockPass('') }}>Cancel</button>
                  </form>
                ) : null}
              </div>
            ))}
      </section>
    )
  }

  return (
    <div className="space-y-4">
      <section className="set-card" aria-label="Vault credentials">
        <div className="set-card-head flex-wrap items-center gap-3">
          <div className="min-w-[200px] flex-1">
            <h3 className="text-base font-medium text-tx">Hermes Credential Vault</h3>
            <p className="mt-0.5 text-xs text-tx2">Stored logins and credentials Hermes can fill without ever reading the secret ({filtered.length} of {items.length}).</p>
          </div>
          <button type="button" className="btn btn-primary !h-7 text-xs" title={adding ? 'Close the form without saving' : "Show a form to add a login to Hermes's vault"} onClick={() => setAdding(v => !v)}>
            <Plus size={12} strokeWidth={1.6} />{adding ? 'Cancel' : 'Add login'}
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2 px-4 py-2.5 shadow-[inset_0_-1px_0_var(--ln-soft)]">
          <label className="input flex !h-7 min-w-[200px] flex-1 items-center gap-1.5 !px-2 !py-0">
            <Search size={12} strokeWidth={1.5} className="shrink-0 text-tx3" />
            <input className="w-full bg-transparent text-xs text-tx outline-none placeholder:text-tx3"
              placeholder="Search site, label or username..." value={query} onChange={e => setQuery(e.target.value)} aria-label="Search vault credentials" />
            {query ? <button type="button" className="icon-btn !h-4 !w-4" aria-label="Clear search" title="Clear the credential search" onClick={() => setQuery('')}><X size={10} /></button> : null}
          </label>
          {kinds.length > 2 ? (
            <div className="segmented">
              {kinds.map(k => <button key={k} type="button" aria-pressed={kindFilter === k} title={k === 'all' ? 'Show every credential' : `Show only the ${k} credentials`} onClick={() => setKindFilter(k)}>{k === 'all' ? 'All' : k}</button>)}
            </div>
          ) : null}
        </div>
        {error ? <p className="px-4 py-2 text-xs text-rk">{error}</p> : null}
        {adding ? (
          <div className="set-row space-y-2.5 bg-bg3">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input className="input !h-8 text-xs" placeholder="Label (e.g. GitHub)" value={label} onChange={e => setLabel(e.target.value)} />
              <input className="input num !h-8 text-xs" placeholder="Origin (https://github.com)" value={origin} onChange={e => setOrigin(e.target.value)} />
              <input className="input !h-8 text-xs" placeholder="Email / username" value={identifier} onChange={e => setIdentifier(e.target.value)} />
              <input className="input !h-8 text-xs" type="password" placeholder="Password" value={password} onChange={e => setPassword(e.target.value)} />
            </div>
            <div className="flex justify-end">
              <button type="button" className="btn btn-primary !h-7 text-xs" disabled={!label.trim() || !password} title={!label.trim() || !password ? 'Type a label and a password first' : "Store this login in Hermes's vault. Hermes can fill it without reading the password."} onClick={() => void addLogin()}>Save to vault</button>
            </div>
          </div>
        ) : null}
        {loading ? <p className="px-4 py-6 text-sm text-tx3">Loading vault...</p>
          : shown.length === 0 ? <p className="px-4 py-6 text-sm text-tx3">{items.length === 0 ? 'No credentials in Hermes\'s vault.' : 'No credentials match your filter.'}</p>
            : shown.map(it => {
              const readOnly = it.backend === 'browser'
              return (
                <div key={it.id} className="set-row flex items-center gap-3">
                  <KeyRound size={14} strokeWidth={1.5} className="shrink-0 text-tx3" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-tx">{it.label}</span>
                      <span className="set-chip bg-sf3 text-tx3">{it.kind}</span>
                      {it.backend ? <span className="set-chip bg-sf2 text-tx3">{it.backend}</span> : null}
                    </div>
                    <p className="num mt-0.5 truncate text-xs text-tx3">{[it.origin, it.identifier].filter(Boolean).join(' · ') || it.id}</p>
                  </div>
                  {readOnly ? (
                    <span className="text-xs text-tx3" title="Synced from the browser profile, so it cannot be removed here">Read-only</span>
                  ) : (
                    <button type="button" className={`btn btn-quiet !h-7 text-xs ${twoClick.armed === it.id ? 'text-rk' : '!w-7 p-0'}`}
                      aria-label={twoClick.armed === it.id ? `Confirm remove ${it.label}` : `Remove ${it.label}`}
                      title={twoClick.armed === it.id ? "Click again to remove this credential from Hermes's vault. It cannot be brought back." : "Remove this credential from Hermes's vault. Takes a second click."}
                      onClick={async () => {
                        if (!twoClick.confirm(it.id)) return
                        try { await window.gw.request('vault.remove', { id: it.id }); await load() } catch (e) { setError(ipcMessage(e)) }
                      }}>
                      {twoClick.armed === it.id ? 'Remove?' : <Trash2 size={13} />}
                    </button>
                  )}
                </div>
              )
            })}
        {pages > 1 ? (
          <div className="flex items-center justify-between px-4 py-2.5 text-xs text-tx3 shadow-[inset_0_1px_0_var(--ln-soft)]">
            <span className="num">{(page - 1) * PAGE_SIZE + 1}–{Math.min(filtered.length, page * PAGE_SIZE)} of {filtered.length}</span>
            <div className="flex items-center gap-1">
              <button type="button" className="icon-btn !h-6 !w-6" disabled={page <= 1} aria-label="Previous page" title="Show the previous page of credentials" onClick={() => setPage(p => p - 1)}><ChevronLeft size={14} /></button>
              <span className="num px-1.5 text-tx2">{page} / {pages}</span>
              <button type="button" className="icon-btn !h-6 !w-6" disabled={page >= pages} aria-label="Next page" title="Show the next page of credentials" onClick={() => setPage(p => p + 1)}><ChevronRight size={14} /></button>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  )
}

interface ProviderField {
  key: string; label: string; kind: string; description?: string; placeholder?: string; group?: string
  options?: Array<{ value: string; label: string }>; value?: unknown; is_set?: boolean
}

export function MemoryProviderConfigCard({ provider }: { provider: string }) {
  const [schema, setSchema] = useState<{ label?: string; docs_url?: string; fields?: ProviderField[] } | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  const gatewayEpoch = useGatewayEpoch()
  const load = useCallback(async () => {
    if (!provider || provider === 'none') { setSchema(null); return }
    try {
      const res = await window.settings.memoryProviderGet(provider)
      setSchema(res ?? null)
      const init: Record<string, string> = {}
      for (const f of res?.fields ?? []) {
        init[f.key] = f.kind === 'secret' ? '' : String(f.value ?? '')
      }
      setDrafts(init)
    } catch { setSchema(null) }
  }, [provider])
  useEffect(() => { void load() }, [load, gatewayEpoch])

  if (!provider || provider === 'none' || !schema?.fields?.length) return null

  const dirtyKeys = schema.fields.filter(f => {
    const cur = drafts[f.key] ?? ''
    if (f.kind === 'secret') return cur.trim() !== ''
    return cur !== String(f.value ?? '')
  })

  const save = async () => {
    if (!dirtyKeys.length || saving) return
    setSaving(true); setNotice(null)
    try {
      const values: Record<string, string> = {}
      for (const f of dirtyKeys) values[f.key] = drafts[f.key] ?? ''
      await window.settings.memoryProviderSave(provider, values)
      setNotice({ ok: true, text: `Saved ${schema.label || provider} configuration.` })
      await load()
    } catch (err) { setNotice({ ok: false, text: ipcMessage(err) }) } finally { setSaving(false) }
  }

  return (
    <section className="set-card" aria-label={`${schema.label || provider} provider settings`}>
      <div className="set-card-head items-center">
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-medium text-tx">{schema.label || provider} Configuration</h3>
          <p className="mt-0.5 text-xs text-tx2">External memory provider settings managed by Hermes (`/api/memory/providers/{provider}/config`).</p>
        </div>
        {schema.docs_url ? (
          <button type="button" className="btn btn-quiet !h-7 text-xs" title="Open this provider's documentation in a canvas tab" onClick={() => openWeb(schema.docs_url!)}><ExternalLink size={12} />Docs</button>
        ) : null}
        {dirtyKeys.length > 0 ? (
          <button type="button" className="btn btn-primary !h-7 text-xs" disabled={saving} title={saving ? 'Hermes is saving the settings' : `Save the ${dirtyKeys.length} changed ${dirtyKeys.length === 1 ? 'setting' : 'settings'} of this provider in Hermes`} onClick={() => void save()}>
            {saving ? 'Saving...' : `Save (${dirtyKeys.length})`}
          </button>
        ) : null}
      </div>
      {notice ? <div className={`px-4 py-2 text-xs ${notice.ok ? 'text-ps' : 'text-rk'}`} role="status">{notice.text}</div> : null}
      {schema.fields.map(f => (
        <div key={f.key} className="set-row flex flex-wrap items-start gap-x-8 gap-y-2">
          <div className="min-w-[230px] flex-1">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium text-tx">{f.label}</span>
              {f.kind === 'secret' && f.is_set ? <span className="set-chip bg-ps/15 text-ps">Saved</span> : null}
              {f.group ? <span className="set-chip bg-sf3 text-tx3">{f.group}</span> : null}
            </div>
            {f.description ? <p className="mt-1 text-xs leading-5 text-tx2">{f.description}</p> : null}
          </div>
          <div className="w-[320px] max-w-full">
            {f.kind === 'select' && f.options?.length ? (
              <select className="input !h-8 !py-1 text-xs" value={drafts[f.key] ?? ''} onChange={e => setDrafts(d => ({ ...d, [f.key]: e.target.value }))} aria-label={f.label}>
                {f.options.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
              </select>
            ) : f.kind === 'boolean' ? (
              <button type="button" role="switch" aria-checked={drafts[f.key] === 'true'} title={`${drafts[f.key] === 'true' ? 'Turn off' : 'Turn on'} ${f.label}. It is stored when you press Save.`} className="flex h-7 items-center gap-2 text-xs text-tx2"
                onClick={() => setDrafts(d => ({ ...d, [f.key]: d[f.key] === 'true' ? 'false' : 'true' }))}>
                <span className={`relative inline-flex h-[18px] w-8 rounded-full transition-colors ${drafts[f.key] === 'true' ? 'bg-ac' : 'bg-sf4 shadow-[inset_0_0_0_1px_var(--ln2)]'}`}>
                  <span className={`absolute top-[3px] h-3 w-3 rounded-full transition-[left] ${drafts[f.key] === 'true' ? 'left-[17px] bg-aci' : 'left-[3px] bg-tx3'}`} />
                </span>
                {drafts[f.key] === 'true' ? 'On' : 'Off'}
              </button>
            ) : (
              <input className="input num !h-8 text-xs" type={f.kind === 'secret' ? 'password' : 'text'} value={drafts[f.key] ?? ''}
                placeholder={f.kind === 'secret' && f.is_set ? 'Saved · paste to replace' : (f.placeholder || '')}
                onChange={e => setDrafts(d => ({ ...d, [f.key]: e.target.value }))} aria-label={f.label} />
            )}
          </div>
        </div>
      ))}
    </section>
  )
}

export function MemoryCuratorCard() {
  const [mem, setMem] = useState<{ active?: string; providers?: Array<{ name: string; description?: string }> } | null>(null)
  const [curator, setCurator] = useState<{ enabled?: boolean; paused?: boolean; interval_hours?: number; last_run_at?: string } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const act = async (run: () => Promise<unknown>, done?: string) => {
    setProblem(null); setNotice(null)
    try { await run(); if (done) setNotice(done) } catch (err) { setProblem(ipcMessage(err)) }
  }

  const gatewayEpoch = useGatewayEpoch()
  const load = useCallback(async () => {
    const [m, c] = await Promise.allSettled([window.settings.memoryStatus(), window.settings.curatorGet()])
    if (m.status === 'fulfilled') setMem(m.value)
    if (c.status === 'fulfilled') setCurator(c.value)
  }, [])
  useEffect(() => { void load() }, [load, gatewayEpoch])

  return (
    <section className="set-card" aria-label="Memory status and skill curator">
      <div className="set-card-head items-center">
        <Database size={15} strokeWidth={1.5} className="shrink-0 text-ac" />
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-medium text-tx">Active Memory & Skill Curator</h3>
          <p className="mt-0.5 text-xs text-tx2">Live state from Hermes's memory and skill curator services.</p>
        </div>
        <button type="button" className="btn btn-quiet !h-7 text-xs" title="Open the Memory tab in the canvas" onClick={() => openPlugin('memory')}>Open Memory Inspector</button>
      </div>
      <div className="set-row flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-sm font-medium text-tx">Active memory provider</div>
          <div className="num mt-0.5 text-xs text-tx3">{mem?.active || 'Built-in only (MEMORY.md / USER.md)'}</div>
        </div>
        <span className="set-chip bg-ps/15 text-ps">{mem?.active || 'built-in'}</span>
      </div>
      {curator ? (
        <div className="set-row flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium text-tx">Skill Curator</span>
              <span className={`set-chip ${curator.paused ? 'bg-ng/15 text-ng' : 'bg-ps/15 text-ps'}`}>{curator.paused ? 'Paused' : 'Active'}</span>
            </div>
            <div className="num mt-0.5 text-xs text-tx3">
              Every {curator.interval_hours ?? 168}h{curator.last_run_at ? ` · Last run ${new Date(curator.last_run_at).toLocaleString()}` : ''}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" className="btn btn-quiet !h-7 text-xs"
              title={curator.paused ? 'Let the skill curator run on its schedule again' : 'Pause the skill curator. It does not run on its schedule until you resume it.'}
              onClick={() => void act(async () => { await window.settings.curatorPause(!curator.paused); await load() })}>
              {curator.paused ? <Unlock size={12} /> : <Lock size={12} />}{curator.paused ? 'Resume' : 'Pause'}
            </button>
            <button type="button" className="btn !h-7 text-xs"
              title="Start a skill curator run now, outside its schedule"
              onClick={() => void act(() => window.settings.curatorRun(), 'Skill curator run started.')}>
              <Play size={12} />Run now
            </button>
          </div>
        </div>
      ) : null}
      {notice ? <div className="px-[18px] pb-3 text-xs text-ps">{notice}</div> : null}
      {problem ? <div className="px-[18px] pb-3 text-xs text-rk" role="alert">{problem}</div> : null}
    </section>
  )
}

/** Settings, Workspace, Files: the Workstation among the programs Windows can open a kind of file with. */
export function FileTypesCard() {
  const [state, setState] = useState<FileTypesState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const load = useCallback(() => { void window.files.types?.().then(setState).catch(e => setError(ipcMessage(e))) }, [])
  // The user chooses in Windows' Settings: what the user chose is read when the user comes back.
  useEffect(() => { load(); window.addEventListener('focus', load); return () => window.removeEventListener('focus', load) }, [load])
  const set = (on: boolean) => { setBusy(true); setError(''); void window.files.setTypes?.(on).then(setState).catch(e => setError(ipcMessage(e))).finally(() => setBusy(false)) }
  if (!window.files.types) return null
  return (
    <section className="set-card" aria-label="Opening files from Windows" data-file-types>
      <div className="set-card-head"><div className="min-w-0 flex-1">
        <h3 className="text-base font-medium text-tx">Opening files from Windows</h3>
        <p className="mt-0.5 text-xs text-tx2">Files you double-click in Windows can open in the canvas. Windows lets only you choose the default for each kind.</p>
      </div></div>
      <div className="set-row flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1"><div className="text-sm font-medium text-tx">Offer Hermes Workstation</div><p className="mt-0.5 text-xs text-tx2">{state && !state.can ? 'Only the installed app can be offered, not a development copy.' : 'It is in the "Open with" list and in Default apps. Your defaults stay as they are.'}</p></div>
        <div className="segmented">
          <button type="button" aria-pressed={state?.on === true} disabled={busy || !state?.can} title="Show the Workstation among the programs that open these files" onClick={() => set(true)}>On</button>
          <button type="button" aria-pressed={state?.on === false} disabled={busy || !state?.can} title="Take the Workstation out of Windows' lists" onClick={() => set(false)}>Off</button>
        </div>
      </div>
      <div className="set-row flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1"><div className="text-sm font-medium text-tx">Make it the default</div><p className="mt-0.5 text-xs text-tx2">{state?.mine.length ? `Windows opens these here now: ${state.mine.map(x => `.${x}`).join(', ')}` : 'Windows opens none of these here yet.'}</p></div>
        <button type="button" className="btn" disabled={!state?.on} title="Open Windows' Settings on the page of the Workstation, where each kind of file has its own choice" onClick={() => void window.files.chooseTypes?.().catch(e => setError(ipcMessage(e)))}><ExternalLink size={13} strokeWidth={1.5} />Choose in Windows</button>
      </div>
      {FILE_KINDS.map(k => <div key={k.id} className="set-row flex items-baseline gap-4 !py-2 text-xs"><span className="w-32 shrink-0 text-tx2">{k.name}</span><span className="num min-w-0 text-tx3">{k.exts.map(x => `.${x}`).join('  ')}</span></div>)}
      {error ? <p role="alert" className="px-4 py-2 text-xs text-rk">{error}</p> : null}
    </section>
  )
}

export function AppearanceSettingsSubpage() {
  const appearance = useAppearance()
  const autopredict = useComposerAutopredict()
  return (
    <section className="set-card" aria-label="Appearance">
      <div className="set-card-head">
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-medium text-tx">Workstation Appearance</h3>
          <p className="mt-0.5 text-xs text-tx2">Graphite + brass and cool slate design tokens for this Workstation window (synced with the quick toggles in the bottom status bar).</p>
        </div>
      </div>
      <div className="set-row flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-sm font-medium text-tx">Color mode</div>
          <p className="mt-0.5 text-xs text-tx2">Dark mode reduces eye glare; light mode follows the daytime palette.</p>
        </div>
        <div className="segmented">
          <button type="button" aria-pressed={appearance.mode === 'dark'} title="Switch this window to the dark color mode" onClick={() => setAppearance({ mode: 'dark' })}><Moon size={12} className="mr-1 inline" />Dark</button>
          <button type="button" aria-pressed={appearance.mode === 'light'} title="Switch this window to the light color mode" onClick={() => setAppearance({ mode: 'light' })}><Sun size={12} className="mr-1 inline" />Light</button>
        </div>
      </div>
      <div className="set-row flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-sm font-medium text-tx">Surface tone</div>
          <p className="mt-0.5 text-xs text-tx2">Warm graphite with brass accent, or cool slate with cobalt accent.</p>
        </div>
        <div className="segmented">
          <button type="button" aria-pressed={appearance.tone === 'warm'} title="Use warm graphite surfaces with the brass accent" onClick={() => setAppearance({ tone: 'warm' })}>Warm</button>
          <button type="button" aria-pressed={appearance.tone === 'cool'} title="Use cool slate surfaces with the cobalt accent" onClick={() => setAppearance({ tone: 'cool' })}>Cool</button>
        </div>
      </div>
      <div className="set-row flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-sm font-medium text-tx">Composer next-prompt suggestions</div>
          <p className="mt-0.5 text-xs text-tx2">Shows inline ghost suggestions after a reply completes. Press Tab or Right arrow to fill the draft; nothing sends automatically.</p>
        </div>
        <div className="segmented">
          <button type="button" aria-pressed={autopredict} title="Show inline next-prompt suggestions when the message field is empty" onClick={() => setComposerAutopredict(true)}>On</button>
          <button type="button" aria-pressed={!autopredict} title="Hide inline next-prompt suggestions and leave Tab and Right arrow to the editor" onClick={() => setComposerAutopredict(false)}>Off</button>
        </div>
      </div>
    </section>
  )
}

export function GatewaySettingsSubpage() {
  const [status, setStatus] = useState<BackendStatus | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const twoClick = useTwoClick()
  const confirmRestart = twoClick.armed === 'gw-restart'
  const confirmStop = twoClick.armed === 'gw-stop'
  const startOp = useOps(s => s.start)
  const run = useOps(s => s.run)
  const conn = useConnection()
  const [restartingGw, setRestartingGw] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const restarting = restartingGw || (run?.id === 'restart' && run.running)
  const sessionRows = useSessions(s => s.rows)
  const workingSessions = useMemo(() => sessionRows.filter(r => r.running), [sessionRows])
  const load = useCallback(() => {
    setError(null)
    void window.ops.status().then(s => { setStatus(s); setLoaded(true) }).catch(err => { setLoaded(true); setError(ipcMessage(err)) })
  }, [])
  // Read again whenever the connection moves: Start, Stop and Restart answer before the gateway has changed.
  useEffect(() => { load() }, [load, conn.state])
  useRestartWatch(restartingGw, conn.state, () => { setRestartingGw(false); setNote('Gateway restarted.') },
    () => { setRestartingGw(false); setNote('The connection never dropped, so the restart may not have happened. Open the gateway log to see.') })
  const stop = () => { if (twoClick.confirm('gw-stop')) void window.ops.gatewayStop().then(() => load()).catch(e => setError(ipcMessage(e))) }
  const restart = () => {
    setRestartingGw(true); setNote('Restarting Hermes gateway...')
    void window.ops.gatewayRestart().catch(err => {
      if (/fetch failed|abort|reset|socket|ECONN/i.test(ipcMessage(err))) return // the gateway went down under the request: it is restarting
      setRestartingGw(false); setNote(null)
      void startOp('restart').then(() => { const e = useOps.getState().error; if (e) setError(e) })
    })
  }

  return (
    <div className="space-y-5">
      <section className="set-card" aria-label="Gateway status">
        <div className="set-card-head items-center">
          <Globe size={15} strokeWidth={1.5} className="shrink-0 text-ac" />
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-medium text-tx">Local Hermes Gateway</h3>
            <p className="num mt-0.5 text-xs text-tx3">
              {status ? `Hermes ${status.version ?? ''} · ${status.sha?.slice(0, 8) ?? ''} · ${status.state ?? 'unknown'}` : loaded ? 'Gateway unreachable' : 'Reading gateway status...'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn btn-quiet !h-7 text-xs" title="Connect this window to the running gateway again. It does not restart the gateway." onClick={() => void window.ops.reconnect().then(() => load())}>
              <RefreshCw size={12} />Reconnect
            </button>
            <button type="button" className="btn btn-quiet !h-7 text-xs" title="Ask Hermes to start the gateway. Use it when the gateway is stopped." onClick={() => void window.ops.gatewayStart().then(() => load()).catch(e => setError(ipcMessage(e)))}>
              <Play size={12} />Start
            </button>
            {confirmStop ? (
              <button type="button" className="btn !h-7 text-xs text-rk" title={`Click again to stop the gateway now.${workingSessions.length ? ` ${workingSessions.length} working ${workingSessions.length === 1 ? 'conversation is' : 'conversations are'} interrupted.` : ''} Nothing can be sent until you start it again.`} onClick={stop}>
                Confirm stop{workingSessions.length ? ` (${workingSessions.length} running)` : ''}
              </button>
            ) : (
              <button type="button" className="btn btn-quiet !h-7 text-xs" title="Stop the Hermes gateway. A conversation that is working is interrupted, and nothing can be sent until you start it again. Takes a second click." onClick={stop}>
                Stop
              </button>
            )}
            {confirmRestart ? (
              <button type="button" className="btn !h-7 text-xs text-rk" title={`Click again to restart the gateway now.${workingSessions.length ? ` ${workingSessions.length} working ${workingSessions.length === 1 ? 'conversation is' : 'conversations are'} interrupted.` : ''} The window reconnects by itself.`} onClick={() => { if (twoClick.confirm('gw-restart')) restart() }}>
                Confirm restart
              </button>
            ) : (
              <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={restarting} title={restarting ? 'The gateway is restarting now' : 'Restart the Hermes gateway. A conversation that is working and any running scheduled job are interrupted. Takes a second click.'} onClick={() => { if (twoClick.confirm('gw-restart')) restart() }}>
                <Power size={12} />Restart gateway
              </button>
            )}
          </div>
        </div>
        {confirmRestart ? (
          <div className="bg-bg3 px-4 py-2 text-xs text-tx2" role="alert">
            Restart the Hermes gateway?{' '}
            {workingSessions.length > 0
              ? <span className="text-rk">{workingSessions.length} {workingSessions.length === 1 ? 'session is' : 'sessions are'} working and will be interrupted, in this window and in any other.</span>
              : 'Nothing is working right now.'}
            {' '}Scheduled jobs that are running stop too. The window reconnects by itself.
          </div>
        ) : null}
        {restarting ? <p className="px-4 py-2 text-xs text-tx2" role="status">Restarting the gateway. {run?.lines.at(-1) ?? ''}</p> : null}
        {run?.id === 'restart' && !run.running && run.code !== 0 ? <p className="px-4 py-2 text-xs text-rk" role="alert">The restart ended with exit code {run.code}: {run.lines.at(-1)}</p> : null}
        {note && !restarting ? <p className="px-4 py-2 text-xs text-tx2" role="status">{note}</p> : null}
        {confirmStop && workingSessions.length > 0 ? (
          <div className="bg-bg3 px-4 py-2 text-xs text-rk" role="alert">
            Stopping the gateway will interrupt {workingSessions.length} active {workingSessions.length === 1 ? 'session' : 'sessions'}: {workingSessions.slice(0, 3).map(s => s.title || s.session_id).join(', ')}.
          </div>
        ) : null}
        {error ? <p className="px-4 py-2 text-xs text-rk" role="alert">{error}</p> : null}
        {status ? (
          <div className="set-row space-y-2">
            <div className="flex flex-wrap gap-3 text-xs text-tx2">
              {Object.entries(status.components).map(([k, v]) => (
                <span key={k} className="set-chip bg-sf3">{k}: {v}</span>
              ))}
            </div>
            <div className="flex flex-wrap gap-2 pt-2">
              <button type="button" className="btn !h-7 text-xs" onClick={() => useMaintenance.getState().setOpen(true)}>
                <Wrench size={12} />Open Maintenance (doctor, audit, backup, update)
              </button>
              <button type="button" className="btn btn-quiet !h-7 text-xs" onClick={() => openFile(status.logPath)}>
                <FileText size={12} />Open gateway log
              </button>
            </div>
          </div>
        ) : (
          <div className="set-row flex items-center justify-between text-xs text-tx3">
            <span>{loaded ? 'Could not read gateway status.' : 'Connecting to gateway status endpoint...'}</span>
            {loaded ? <button type="button" className="btn btn-quiet !h-6 text-xs" onClick={load}>Retry</button> : null}
          </div>
        )}
      </section>
    </div>
  )
}

export function SessionsSettingsSubpage({ subpage, fields }: { subpage: string; fields: SettingField[] }) {
  const [archived, setArchived] = useState<Array<{ id: string; title?: string; display_name?: string; last_active?: number; message_count?: number }>>([])
  const [archivedTotal, setArchivedTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const twoClick = useTwoClick()
  const [error, setError] = useState<string | null>(null)
  const gatewayEpoch = useGatewayEpoch()
  const load = useCallback(async () => {
    setLoading(true); setError(null)
    try { const res = await window.settings.archivedSessions(); setArchived(Array.isArray(res?.sessions) ? res.sessions : []); setArchivedTotal(Number(res?.total) || 0) }
    catch (err) { setError(ipcMessage(err)) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { if (subpage === 'archived') void load() }, [subpage, load, gatewayEpoch])

  if (subpage === 'usage') return <UsageAnalyticsCard />
  if (subpage === 'default-directory') {
    const cwd = fields.find(f => f.key === 'terminal.cwd')
    return (
      <section className="set-card">
        <div className="set-card-head"><h3 className="text-base font-medium text-tx">Default Working Directory</h3></div>
        {cwd ? <SettingRow field={cwd} /> : <p className="px-4 py-4 text-sm text-tx3">terminal.cwd not available in schema.</p>}
      </section>
    )
  }

  const runSessionAction = async (id: string, action: 'unarchive' | 'delete') => {
    setBusyId(id); setError(null)
    try {
      const request = async <T,>(method: string, params: Record<string, unknown>): Promise<T> => {
        try { return await window.gw.request<T>(method, params) } catch (err) { throw parseGatewayError(err) }
      }
      await applyToSession(request, id, action)
      await useSessions.getState().load()
      await load()
    } catch (err) {
      setError(ipcMessage(err))
    } finally { setBusyId(null) }
  }

  return (
    <div className="space-y-5">
      <AutoArchiveCard fields={fields} />
      <EmptySessionsCard />
      <section className="set-card" aria-label="Archived sessions">
      <div className="set-card-head items-center">
        <Archive size={15} strokeWidth={1.5} className="shrink-0 text-tx3" />
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-medium text-tx">Archived Sessions</h3>
          <p className="mt-0.5 text-xs text-tx2">Restore archived conversations back to your main sidebar or delete them permanently.</p>
        </div>
        <span className="num text-xs text-tx3">{archivedTotal > archived.length ? `showing ${archived.length} of ${archivedTotal}` : archived.length}</span>
      </div>
      {error ? <p className="px-4 py-2 text-xs text-rk" role="alert">{error}</p> : null}
      {loading ? <p className="px-4 py-6 text-sm text-tx3">Loading archived sessions...</p>
        : archived.length === 0 ? <p className="px-4 py-6 text-sm text-tx3">No archived sessions.</p>
          : archived.map(s => (
            <div key={s.id} className="set-row flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-tx">{s.display_name || s.title || s.id}</div>
                <div className="num text-xs text-tx3">{s.message_count ?? 0} messages</div>
              </div>
              <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={busyId === s.id} title="Move this conversation back to the sessions column" onClick={() => void runSessionAction(s.id, 'unarchive')}>
                <ArchiveRestore size={13} />Restore
              </button>
              <button type="button" className={`btn btn-quiet !h-7 text-xs ${twoClick.armed === s.id ? 'text-rk' : '!w-7 p-0'}`} disabled={busyId === s.id}
                aria-label={twoClick.armed === s.id ? `Confirm permanently delete ${s.display_name || s.title || s.id}` : `Delete ${s.display_name || s.title || s.id}`}
                title={twoClick.armed === s.id ? 'Click again to delete this conversation for good. It cannot be brought back.' : 'Delete this archived conversation for good. Takes a second click.'}
                onClick={() => {
                  if (twoClick.confirm(s.id)) void runSessionAction(s.id, 'delete')
                }}>
                {twoClick.armed === s.id ? 'Delete?' : <Trash2 size={13} />}
              </button>
            </div>
          ))}
      </section>
    </div>
  )
}

export function UsageAnalyticsCard() {
  const [days, setDays] = useState(30)
  const [daily, setDaily] = useState<Array<{ day: string; input_tokens?: number; output_tokens?: number; cache_read_tokens?: number; estimated_cost?: number; actual_cost?: number; sessions?: number; api_calls?: number }>>([])
  const [models, setModels] = useState<Array<{ model: string; calls?: number; api_calls?: number; sessions?: number; input_tokens?: number; output_tokens?: number; estimated_cost?: number; actual_cost?: number }>>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const gatewayEpoch = useGatewayEpoch()
  const load = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const [u, m] = await Promise.all([window.ops.analyticsUsage(days), window.ops.analyticsModels(days)])
      setDaily(Array.isArray(u?.daily) ? u.daily : [])
      setModels(Array.isArray(m?.models) ? m.models : [])
    } catch (err) { setError(ipcMessage(err)) } finally { setLoading(false) }
  }, [days])
  useEffect(() => { void load() }, [load, gatewayEpoch])

  const totals = useMemo(() => daily.reduce((acc, d) => ({
    sessions: acc.sessions + (d.sessions ?? 0),
    calls: acc.calls + (d.api_calls ?? 0),
    input: acc.input + (d.input_tokens ?? 0),
    output: acc.output + (d.output_tokens ?? 0),
    cached: acc.cached + (d.cache_read_tokens ?? 0),
    cost: acc.cost + ((d.actual_cost && d.actual_cost > 0 ? d.actual_cost : d.estimated_cost) ?? 0)
  }), { sessions: 0, calls: 0, input: 0, output: 0, cached: 0, cost: 0 }), [daily])

  const fmtTok = (n: number) => (n >= 999_500 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n))

  return (
    <div className="space-y-4">
      <section className="set-card" aria-label="Usage and cost summary">
        <div className="set-card-head items-center">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-medium text-tx">Usage & Cost Analytics</h3>
            <p className="mt-0.5 text-xs text-tx2">Aggregated from Hermes's session ledger (`/api/analytics/usage` & `/api/analytics/models`).</p>
          </div>
          <div className="segmented">
            {[7, 30, 90].map(d => <button key={d} type="button" aria-pressed={days === d} title={`Show the usage of the last ${d} days`} onClick={() => setDays(d)}>{d}d</button>)}
          </div>
        </div>
        {error ? <p className="px-4 py-2 text-xs text-rk">{error}</p> : null}
        <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-4">
          <div className="rounded-md bg-bg3 p-3"><div className="label">Est. Cost</div><div className="num mt-1 text-lg font-medium text-tx">${totals.cost.toFixed(2)}</div></div>
          <div className="rounded-md bg-bg3 p-3"><div className="label">Sessions</div><div className="num mt-1 text-lg font-medium text-tx">{totals.sessions}</div></div>
          <div className="rounded-md bg-bg3 p-3"><div className="label">API Calls</div><div className="num mt-1 text-lg font-medium text-tx">{totals.calls.toLocaleString()}</div></div>
          <div className="rounded-md bg-bg3 p-3"><div className="label">Tokens (In / Out / Cache)</div><div className="num mt-1 text-xs font-medium text-tx">{fmtTok(totals.input)} / {fmtTok(totals.output)} / {fmtTok(totals.cached)}</div></div>
        </div>
      </section>

      {models.length > 0 ? (
        <section className="set-card" aria-label="Usage by model">
          <div className="set-card-head"><h3 className="text-sm font-medium text-tx">By Model ({days} days)</h3></div>
          {models.slice(0, 20).map(m => {
            const cost = (m.actual_cost && m.actual_cost > 0 ? m.actual_cost : m.estimated_cost) ?? 0
            return (
              <div key={m.model} className="set-row flex flex-wrap items-center gap-3 text-xs">
                <span className="num min-w-[200px] flex-1 truncate font-medium text-tx">{m.model}</span>
                <span className="num text-tx3">{(m.api_calls ?? m.calls ?? 0).toLocaleString()} calls</span>
                <span className="num text-tx3">{fmtTok(m.input_tokens ?? 0)} in · {fmtTok(m.output_tokens ?? 0)} out</span>
                <span className="num w-20 text-right font-medium text-tx2">${cost.toFixed(2)}</span>
              </div>
            )
          })}
        </section>
      ) : null}

      <section className="set-card" aria-label="Daily usage">
        <div className="set-card-head items-center">
          <h3 className="text-sm font-medium text-tx">Daily Breakdown</h3>
          {daily.length > 0 ? <span className="num ml-auto text-xs text-tx3">{daily.length} {daily.length === 1 ? 'day' : 'days'}</span> : null}
        </div>
        {loading ? <p className="px-4 py-5 text-xs text-tx3">Loading usage...</p>
          : daily.length === 0 ? <p className="px-4 py-5 text-xs text-tx3">No usage recorded in this window.</p>
            : [...daily].reverse().map(d => {
              const cost = (d.actual_cost && d.actual_cost > 0 ? d.actual_cost : d.estimated_cost) ?? 0
              return (
                <div key={d.day} className="set-row flex flex-wrap items-center gap-3 text-xs">
                  <span className="num w-24 font-medium text-tx">{d.day}</span>
                  <span className="num text-tx3">{d.sessions ?? 0} sessions · {d.api_calls ?? 0} calls</span>
                  <span className="num ml-auto text-tx3">{fmtTok(d.input_tokens ?? 0)} in · {fmtTok(d.cache_read_tokens ?? 0)} cached</span>
                  <span className="num w-16 text-right font-medium text-tx2">${cost.toFixed(2)}</span>
                </div>
              )
            })}
      </section>
    </div>
  )
}

/** Asks a background action's status once a second until it stops. 'left': the page went away. 'dead': the status call failed five times in a
 *  row. 'timeout': still running after `max` polls. */
async function pollAction(name: string, max: number, live: () => boolean) {
  for (let i = 0, fails = 0; i < max; i += 1) {
    await new Promise(r => setTimeout(r, 1000))
    if (!live()) return 'left'
    const st = await window.capabilities.actionStatus(name).catch(() => null)
    if (!live()) return 'left'
    if (!st) { if (++fails >= 5) return 'dead'; continue }
    fails = 0
    if (!st.running) return st as { exit_code?: number | null }
  }
  return 'timeout'
}

export function CheckpointsCard() {
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  const [data, setData] = useState<{ sessions?: any[]; total_bytes?: number } | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const twoClick = useTwoClick()
  const [notice, setNotice] = useState<string | null>(null)
  const gatewayEpoch = useGatewayEpoch()
  const load = useCallback(() => {
    setLoadError(null)
    void window.ops.checkpointsList()
      .then(res => { if (live.current) setData(res) })
      .catch(err => { if (live.current) { setData(null); setLoadError(ipcMessage(err)) } })
  }, [])
  useEffect(() => { load() }, [load, gatewayEpoch])
  const mb = ((data?.total_bytes ?? 0) / (1024 * 1024)).toFixed(1)
  const prune = async () => {
    if (!twoClick.confirm('prune')) return
    setBusy(true); setNotice('Starting checkpoint prune...')
    try {
      await window.ops.checkpointsPrune()
      // B15: /api/ops/checkpoints/prune runs asynchronously via named action `checkpoints-prune`.
      const st = await pollAction('checkpoints-prune', 40, () => live.current)
      if (st === 'left') return
      setNotice(st === 'dead' ? 'Could not read the prune status from Hermes. It may still be running; open this page again to check.'
        : st === 'timeout' ? 'Checkpoint prune is running in the background.'
        : st.exit_code === 0 ? 'Checkpoints pruned.' : `Prune ended with status ${st.exit_code ?? 'unknown'}.`)
      load()
    } catch (e) { setNotice(ipcMessage(e)) } finally { setBusy(false) }
  }
  return (
    <section className="set-card" aria-label="Stored checkpoints">
      <div className="set-card-head items-center">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium text-tx">Stored File Checkpoints</h3>
          <p className="mt-0.5 text-xs text-tx2">{loadError ? <span className="text-rk">{loadError}</span> : data ? `${data.sessions?.length ?? 0} sessions · ${mb} MB on disk` : 'Checking...'}</p>
        </div>
        <button type="button" className={`btn btn-quiet !h-7 text-xs ${twoClick.armed === 'prune' ? 'text-rk' : ''}`} disabled={busy} title={busy ? 'Hermes is pruning now' : twoClick.armed === 'prune' ? 'Click again to prune the stored file checkpoints now. Pruned checkpoints cannot be brought back.' : 'Ask Hermes to prune the stored file checkpoints. Takes a second click.'} onClick={() => void prune()}>
          {busy ? 'Pruning...' : twoClick.armed === 'prune' ? 'Confirm prune' : 'Prune checkpoints'}
        </button>
      </div>
      {notice ? <p className="px-4 py-2 text-xs text-tx2" role="status">{notice}</p> : null}
    </section>
  )
}

export function BackupSubpage({ onExport, onImport }: { onExport(): void; onImport(): void }) {
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  const startOp = useOps(s => s.start)
  const [snapBusy, setSnapBusy] = useState(false)
  const [snapArchive, setSnapArchive] = useState<string | null>(null)
  const [copyBusy, setCopyBusy] = useState(false)
  const [snapNotice, setSnapNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const quickSnapshot = async () => {
    setSnapBusy(true); setSnapArchive(null); setSnapNotice({ ok: true, text: 'Starting snapshot backup...' })
    try {
      const res = await window.ops.snapshotBackup()
      const archive = res?.archive || res?.path
      // B15: /api/ops/backup spawns background action `backup`; poll before reporting done.
      const st = await pollAction('backup', 90, () => live.current)
      if (st === 'left') return
      if (st === 'dead') { setSnapNotice({ ok: false, text: 'Could not read the snapshot status from Hermes. It may still be running; check again later.' }); return }
      if (st === 'timeout') { setSnapNotice({ ok: true, text: archive ? `Snapshot backup running in background (${archive}).` : 'Snapshot backup running in background.' }); return }
      const ok = st.exit_code === 0
      if (ok && typeof archive === 'string' && archive) setSnapArchive(archive)
      setSnapNotice({ ok, text: ok ? (archive ? `Snapshot written to ${archive}` : 'Snapshot backup completed.') : `Snapshot backup failed (exit ${st.exit_code ?? '?'}).` })
    } catch (err) { setSnapNotice({ ok: false, text: ipcMessage(err) }) } finally { setSnapBusy(false) }
  }
  const saveCopy = async () => {
    if (!snapArchive || copyBusy) return
    setCopyBusy(true)
    try {
      const saved = await window.ops.backupDownload(snapArchive)
      if (saved) setSnapNotice({ ok: true, text: `Copy saved to ${saved}` })
    } catch (err) { setSnapNotice({ ok: false, text: `Could not save a copy: ${ipcMessage(err)}` }) } finally { setCopyBusy(false) }
  }
  return (
    <section className="set-card" aria-label="Backup and configuration export">
      <div className="set-card-head">
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-medium text-tx">Backup & Config Transfer</h3>
          <p className="mt-0.5 text-xs text-tx2">Create Hermes state snapshots, run full maintenance backup, or export/import configuration JSON.</p>
        </div>
      </div>
      {snapNotice ? <div className={`px-4 py-2 text-xs ${snapNotice.ok ? 'text-ps' : 'text-rk'}`} role="status">{snapNotice.text}</div> : null}
      <div className="set-row flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-sm font-medium text-tx">Quick State Snapshot</div>
          <p className="mt-0.5 text-xs text-tx2">Calls Hermes's built-in snapshot backup endpoint (`/api/ops/backup`).</p>
        </div>
        <div className="flex items-center gap-2">
          {snapArchive ? (
            <button type="button" className="btn btn-quiet" disabled={copyBusy} title="Choose a folder and copy this snapshot there. It can hold your keys and conversations, so keep the copy private."
              onClick={() => void saveCopy()}>
              {copyBusy ? 'Saving...' : 'Save a copy'}
            </button>
          ) : null}
          <button type="button" className="btn btn-primary" disabled={snapBusy} title={snapBusy ? 'Hermes is writing a snapshot now' : 'Ask Hermes to write a snapshot of its state now. It runs in the background.'} onClick={() => void quickSnapshot()}>
            {snapBusy ? 'Creating...' : 'Create snapshot'}
          </button>
        </div>
      </div>
      <div className="set-row flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-sm font-medium text-tx">Full Maintenance Backup</div>
          <p className="mt-0.5 text-xs text-tx2">Creates a full restorable archive via Hermes's maintenance runner.</p>
        </div>
        <button type="button" className="btn" title="Open Maintenance and run the full backup, which makes a restorable archive" onClick={() => { useMaintenance.getState().setOpen(true); void startOp('backup') }}>Run full backup</button>
      </div>
      <div className="set-row flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-sm font-medium text-tx">Configuration JSON</div>
          <p className="mt-0.5 text-xs text-tx2">Export current settings to JSON or merge a saved JSON file into Hermes.</p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className="btn btn-quiet" title="Save the Hermes settings as a JSON file. You choose where." onClick={onExport}>Export JSON</button>
          <button type="button" className="btn btn-quiet" title="Pick a JSON file of settings and merge it into Hermes" onClick={onImport}>Import JSON</button>
        </div>
      </div>
    </section>
  )
}

export function PluginsSettingsSubpage() {
  return (
    <section className="set-card" aria-label="Plugins">
      <div className="set-card-head items-center">
        <Puzzle size={15} strokeWidth={1.5} className="shrink-0 text-ac" />
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-medium text-tx">Canvas & Agent Plugins</h3>
          <p className="mt-0.5 text-xs text-tx2">Open installed plugin views in the Canvas or manage all agent plugins in Capabilities.</p>
        </div>
        <button type="button" className="btn !h-7 text-xs" onClick={() => openCapabilities('plugins')}>Manage all in Capabilities</button>
      </div>
      {PLUGIN_TABS.map(p => {
        const Icon = p.icon
        return (
          <div key={p.id} className="set-row flex flex-wrap items-center gap-4">
            <Icon size={15} strokeWidth={1.5} className="shrink-0 text-ac" />
            <div className="min-w-[200px] flex-1">
              <div className="text-sm font-medium text-tx">{p.title}</div>
              <p className="mt-0.5 text-xs text-tx2">{p.description}</p>
            </div>
            <button type="button" className="btn btn-quiet !h-7 text-xs" title={`Open the ${p.title} tab in the canvas`} onClick={() => openPlugin(p.id)}>Open in Canvas</button>
          </div>
        )
      })}
    </section>
  )
}

export function NotificationsSubpage() {
  const [prefs, setPrefs] = useState<NotificationPrefs>(() => readNotificationPrefs())
  const [testNote, setTestNote] = useState<string | null>(null)
  const save = (next: NotificationPrefs) => {
    setPrefs(next)
    writeNotificationPrefs(next)
  }
  const test = async () => {
    setTestNote(null)
    try {
      const shown = await window.shell.notify({ title: 'Hermes Workstation', body: 'This is a test notification. Desktop alerts reach you like this.' })
      setTestNote(shown ? 'Test notification sent.' : 'Windows did not show the notification.')
    } catch (err) { setTestNote(ipcMessage(err)) }
  }
  return (
    <section className="set-card" aria-label="Notifications">
      <div className="set-card-head flex-wrap items-center gap-3">
        <div className="min-w-[200px] flex-1">
          <h3 className="text-base font-medium text-tx">Desktop Notifications</h3>
          <p className="mt-0.5 text-xs text-tx2">Show a Windows toast when Hermes needs you or a turn or scheduled job finishes while Workstation is out of sight. The taskbar button flashes until you come back.</p>
        </div>
        <button type="button" className="btn btn-quiet !h-7 text-xs" title="Show a test notification now" onClick={() => void test()}>Send test notification</button>
      </div>
      {testNote ? <p className="px-4 py-2 text-xs text-tx2" role="status">{testNote}</p> : null}
      <div className="set-row flex items-center justify-between gap-4">
        <div>
          <div className="text-sm font-medium text-tx">Desktop notifications</div>
          <p className="mt-0.5 text-xs text-tx2">Master switch. Off silences every notification below.</p>
        </div>
        <button type="button" role="switch" aria-checked={!prefs.off} aria-label="Desktop notifications" title={prefs.off ? 'Turn desktop notifications on' : 'Turn desktop notifications off'}
          className="flex h-7 items-center gap-2 text-xs text-tx2" onClick={() => save({ ...prefs, off: !prefs.off })}>
          <span className={`relative inline-flex h-[18px] w-8 rounded-full transition-colors ${!prefs.off ? 'bg-ac' : 'bg-sf4 shadow-[inset_0_0_0_1px_var(--ln2)]'}`}>
            <span className={`absolute top-[3px] h-3 w-3 rounded-full transition-[left] ${!prefs.off ? 'left-[17px] bg-aci' : 'left-[3px] bg-tx3'}`} />
          </span>
          {!prefs.off ? 'On' : 'Off'}
        </button>
      </div>
      {NOTIFICATION_KINDS.map(kind => {
        const on = prefs.kinds[kind.id]
        return (
          <div key={kind.id} className="set-row flex items-center justify-between gap-4" data-notify-kind={kind.id}>
            <div>
              <div className="text-sm font-medium text-tx">{kind.label}</div>
              <p className="mt-0.5 text-xs text-tx2">{kind.description}</p>
            </div>
            <button type="button" role="switch" aria-checked={on} aria-label={kind.label} title={on ? `Stop showing the ${kind.label.toLowerCase()} notification` : `Show the ${kind.label.toLowerCase()} notification`}
              className={`flex h-7 items-center gap-2 text-xs text-tx2 ${prefs.off ? 'opacity-60' : ''}`}
              onClick={() => save({ ...prefs, kinds: { ...prefs.kinds, [kind.id]: !on } })}>
              <span className={`relative inline-flex h-[18px] w-8 rounded-full transition-colors ${on ? 'bg-ac' : 'bg-sf4 shadow-[inset_0_0_0_1px_var(--ln2)]'}`}>
                <span className={`absolute top-[3px] h-3 w-3 rounded-full transition-[left] ${on ? 'left-[17px] bg-aci' : 'left-[3px] bg-tx3'}`} />
              </span>
              {on ? 'On' : 'Off'}
            </button>
          </div>
        )
      })}
    </section>
  )
}

const SHORTCUTS: Array<[string, string]> = [
  ['Ctrl N', 'New session'], ['Ctrl K', 'Command palette (sessions, notes, skills, plugins, actions)'], ['Ctrl ,', 'Settings'],
  ['Alt Shift V', 'Start or end hands-free voice chat'], ['Ctrl Shift S', 'Show or hide the bottom status bar'],
  ['Ctrl T', 'New Canvas tab'], ['Ctrl W', 'Close active Canvas tab'], ['Ctrl S', 'Save open text file tab'],
  ['Ctrl C', 'In terminal: copy selection, or interrupt when nothing is selected'], ['Ctrl V', 'In terminal: paste'],
  ['Ctrl B', 'Toggle left sessions column'], ['Ctrl Alt B', 'Toggle right conversation & metrics column'],
  ['Enter', 'Send message'], ['Shift Enter', 'Insert newline'], ['Esc', 'Silence speech, or end active voice chat']
]

export function KeybindsSubpage() {
  return (
    <section className="set-card" aria-label="Keyboard shortcuts">
      <div className="set-card-head"><h3 className="text-base font-medium text-tx">Keyboard Shortcuts</h3></div>
      <div className="set-row">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2">
          {SHORTCUTS.map(([keys, does]) => (
            <div key={keys} className="contents">
              <dt><kbd className="kbd">{keys}</kbd></dt>
              <dd className="text-sm text-tx2">{does}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  )
}

const LINKS = [
  { name: 'hermes-workstation.app', url: 'https://hermes-workstation.app/', icon: <Globe size={14} strokeWidth={1.5} /> },
  { name: 'GitHub', url: 'https://github.com/CoeusInstitute/hermes-workstation-os', icon: <svg width={14} height={14} viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" /></svg> },
]

export function AboutSubpage() {
  const [info, setInfo] = useState<AboutInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [confirmWsDraft, setConfirmWsDraft] = useState(false)
  const updateInfo = useOps(s => s.updateInfo)
  const updateCheckFailed = useOps(s => s.updateCheckFailed)
  const checkingUpdate = useOps(s => s.checkingUpdate)
  const updateMessage = useOps(s => s.updateMessage)
  const checkUpdates = useOps(s => s.checkUpdates)
  const wsUpdate = useWorkstationUpdate(s => s.info)
  const wsChecking = useWorkstationUpdate(s => s.checking)
  const wsError = useWorkstationUpdate(s => s.error)
  const checkWs = useWorkstationUpdate(s => s.check)
  const triggerWsUpdate = (force = false) => {
    const out = launchWorkstationUpdate({ force })
    if (out === 'confirm-draft') { setConfirmWsDraft(true); return }
    setConfirmWsDraft(false)
  }

  const gatewayEpoch = useGatewayEpoch()
  const loadAbout = useCallback(() => {
    setError(null)
    void window.settings.about().then(setInfo).catch(e => setError(ipcMessage(e)))
  }, [])
  useEffect(() => {
    loadAbout()
    void checkUpdates(false)
  }, [gatewayEpoch, loadAbout, checkUpdates])
  if (error) {
    return (
      <div role="alert" className="flex items-center gap-3 text-sm text-rk">
        <span>{error}</span>
        <button type="button" className="btn btn-quiet !h-7 text-xs" onClick={loadAbout}>Retry</button>
      </div>
    )
  }
  if (!info) return <p className="text-sm text-tx3">Reading diagnostics...</p>
  const short = (sha: string | null) => (sha ? sha.slice(0, 10) : 'unknown')
  const drift = Boolean(info.gatewaySha && info.gatewaySha !== info.clientSha)
  const rows: Array<[string, string]> = [
    ['Hermes Workstation', `${info.version}${info.packaged ? '' : ' (development copy)'}`], ['Electron', info.electron], ['Chromium', info.chrome],
    ['Hermes gateway', short(info.gatewaySha)], ['Gateway client in this build', `${short(info.clientSha)}, synced ${info.clientSyncedAt.slice(0, 10)}`],
    ['Hermes home', info.home], ['Workstation profile', info.profile]
  ]
  return (
    <div className="space-y-4">
      <section className="set-card" aria-label="Hermes updates">
        <div className="set-card-head flex-wrap items-center gap-2">
          <div className="min-w-[240px] flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="whitespace-nowrap text-base font-medium text-tx">Hermes Updates</h3>
              {updateCheckFailed
                ? <span className="set-chip whitespace-nowrap bg-rk/15 text-rk">Check failed</span>
                : updateInfo?.can_apply === false ? <span className="set-chip whitespace-nowrap text-ng">Externally managed</span>
                : updateInfo?.rollback_to ? <span className="set-chip whitespace-nowrap text-ng">Older release</span>
                : updateInfo?.held ? <span className="set-chip whitespace-nowrap text-ng">Holding current build</span>
                : updateInfo?.update_available
                  ? <span className="set-chip whitespace-nowrap bg-ac/15 text-act">Update available</span>
                  : updateInfo ? <span className="set-chip whitespace-nowrap bg-ps/15 text-ps">Up to date</span> : null}
            </div>
            <div className="num mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-tx3">
              <span>{updateInfo?.current_version || 'Checking...'}</span>
              {updateTrackLabel(updateInfo) ? <span>{updateTrackLabel(updateInfo)}</span> : null}
              {updateInfo?.install_method ? <span>{updateInfo.install_method}</span> : null}
              {typeof updateInfo?.behind === 'number' && updateInfo.behind > 0 ? <span>{updateInfo.behind} {updateInfo.behind === 1 ? 'commit' : 'commits'} behind</span> : null}
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button type="button" className="btn btn-quiet !h-7 whitespace-nowrap text-xs" disabled={checkingUpdate} title={checkingUpdate ? 'Hermes is checking now' : 'Ask Hermes whether a newer version of itself exists. Nothing is installed.'} onClick={() => void checkUpdates(true)}>
              <RefreshCw size={12} className={checkingUpdate ? 'animate-spin' : ''} />{checkingUpdate ? 'Checking...' : 'Check for updates'}
            </button>
            {updateInfo?.update_available && updateInfo?.can_apply && !updateCheckFailed ? (
              <button type="button" className="btn btn-primary !h-7 whitespace-nowrap text-xs" title="Open Maintenance, where the update is run. Nothing starts until you start it there." onClick={() => useMaintenance.getState().setOpen(true)}>
                Update in Maintenance
              </button>
            ) : <button type="button" className="btn btn-secondary !h-7 whitespace-nowrap text-xs" onClick={() => useMaintenance.getState().setOpen(true)}>Update options</button>}
          </div>
        </div>
        <div className="set-row text-xs text-tx2">
          {updateInfo?.can_apply === false || updateInfo?.rollback_to || updateInfo?.held || updateCheckFailed ? updateInfo?.message : 'Choose Main for every merged commit, Canary for preview builds, or Stable for published releases in Maintenance.'}
        </div>
        {updateMessage ? <p className={`px-4 py-2 text-xs ${updateMessage.ok ? 'text-ps' : 'text-rk'}`} role="status">{updateMessage.text}</p> : null}
        {updateInfo?.commits?.length ? (
          <div className="set-row space-y-1 text-xs">
            <div className="label">{updateInfo.commits.length === 1 ? 'Incoming commit' : 'Incoming commits'}</div>
            {updateInfo.commits.map((c, i) => (
              <div key={c.sha || i} className="flex items-center gap-2">
                <span className="num text-tx3">{(c.sha || '').slice(0, 8)}</span>
                <span className="min-w-0 flex-1 truncate text-tx2">{c.summary}</span>
              </div>
            ))}
          </div>
        ) : null}
      </section>

      <section className="set-card" aria-label="Hermes-Workstation UI updates">
        <div className="set-card-head flex-wrap items-center gap-2">
          <div className="min-w-[240px] flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="whitespace-nowrap text-base font-medium text-tx">Hermes-Workstation UI Updates</h3>
              {wsError
                ? <span className="set-chip whitespace-nowrap bg-rk/15 text-rk">Check failed</span>
                : wsUpdate?.updateAvailable
                  ? <span className="set-chip whitespace-nowrap bg-ac/15 text-act">Update available</span>
                  : wsUpdate
                    ? <span className="set-chip whitespace-nowrap bg-ps/15 text-ps">Up to date</span>
                    : null}
            </div>
            <div className="num mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-tx3">
              <span>v{info.version}</span>
              {wsUpdate?.latestVersion ? <span>latest v{wsUpdate.latestVersion}</span> : null}
              {wsUpdate?.latestCommitSha ? <span>{wsUpdate.latestCommitSha.slice(0, 7)}</span> : null}
              {wsUpdate?.rateLimited ? <span>version-only check (GitHub rate limit)</span> : null}
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button type="button" className="btn btn-quiet !h-7 whitespace-nowrap text-xs" disabled={wsChecking} title={wsChecking ? 'Checking GitHub now' : 'Check GitHub for a newer Hermes-Workstation UI version. Nothing is installed.'} onClick={() => void checkWs()}>
              <RefreshCw size={12} className={wsChecking ? 'animate-spin' : ''} />{wsChecking ? 'Checking...' : 'Check for updates'}
            </button>
            <button type="button" className={`btn !h-7 whitespace-nowrap text-xs ${wsUpdate?.updateAvailable ? 'btn-primary' : 'btn-secondary'}`} title="Open a new session tab prefilled with Hermes-Workstation update instructions so you can review or change the model before sending" onClick={() => triggerWsUpdate(false)}>
              Update Hermes-Workstation
            </button>
          </div>
        </div>
        <div className="set-row text-xs text-tx2">
          Opens a fresh New Session in the right panel prefilled with safe update instructions targeting the official Hermes-Workstation repository. Nothing is sent automatically so you can choose a model or customize the prompt first.
        </div>
        {wsError ? <p className="px-4 py-2 text-xs text-rk" role="status">{wsError}</p> : null}
        {wsUpdate?.latestCommitMessage ? (
          <div className="set-row flex items-center gap-2 text-xs">
            <span className="num text-tx3">{(wsUpdate.latestCommitSha || '').slice(0, 7) || 'main'}</span>
            <span className="min-w-0 flex-1 truncate text-tx2">{wsUpdate.latestCommitMessage}</span>
          </div>
        ) : null}
        {confirmWsDraft ? (
          <div className="set-row flex flex-wrap items-center justify-between gap-2 text-xs text-tx2" role="alertdialog" aria-label="Replace new session draft">
            <span>Your New Session tab already has an unsent draft. Replace it with the Hermes-Workstation update prompt?</span>
            <div className="flex shrink-0 items-center gap-2">
              <button type="button" className="btn btn-quiet !h-6 text-xs" onClick={() => setConfirmWsDraft(false)}>Keep draft</button>
              <button type="button" className="btn btn-primary !h-6 text-xs" onClick={() => triggerWsUpdate(true)}>Replace draft</button>
            </div>
          </div>
        ) : null}
      </section>

      <section className="set-card" aria-label="About Hermes Workstation">
        <div className="set-card-head flex-wrap items-center gap-4">
          <img src={logo} alt="" width={56} height={56} className="shrink-0" />
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-medium text-tx">About Hermes Workstation</h3>
            <div className="-ml-2 mt-1 flex flex-wrap gap-1">
              {LINKS.map(l => <button key={l.url} type="button" className="btn btn-quiet !h-7 !px-2 text-xs" title={`Open ${l.url} in a canvas tab`} onClick={() => openWeb(l.url)}>{l.icon}{l.name}</button>)}
            </div>
          </div>
        </div>
        <div className="set-row space-y-4">
          <dl className="grid grid-cols-[minmax(120px,auto)_minmax(0,1fr)] gap-x-6 gap-y-2">
            {rows.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-sm text-tx2">{k}</dt>
                <dd className="num break-words [overflow-wrap:anywhere] text-sm text-tx">{v}</dd>
              </div>
            ))}
          </dl>
          {drift ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-bg3/70 px-3 py-2 text-xs leading-5 text-tx2" data-about-drift>
              <span>Your Hermes and the client in this build come from different versions. That is normal with an official release. If something does not work, run Workstation Doctor.</span>
              <button type="button" className="btn btn-primary !h-7 whitespace-nowrap text-xs" onClick={() => void runWorkstationDoctor({ kind: 'drift', fromSha: info.clientSha, toSha: info.gatewaySha })}>
                Run Workstation Doctor
              </button>
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn" onClick={() => openFile(`${info.home}\\config.yaml`)}><FileText size={13} />Open config.yaml</button>
            <button type="button" className="btn btn-quiet" title="Copy this list of versions and paths to the clipboard" onClick={() => void window.shell.copy(rows.map(r => `${r[0]}: ${r[1]}`).join('\n')).then(ok => { if (ok) { setCopied(true); setTimeout(() => setCopied(false), 1500) } })}>
              {copied ? <Check size={13} className="text-ps" /> : <Zap size={13} />}{copied ? 'Copied' : 'Copy diagnostics'}
            </button>
          </div>
        </div>
      </section>
    </div>
  )
}