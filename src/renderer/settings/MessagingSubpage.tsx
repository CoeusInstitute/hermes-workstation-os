import { useCallback, useEffect, useState } from 'react'
import { useGatewayEpoch } from '../shell/ConnectionBanner'
import { ipcMessage } from '../ui/ipcMessage'
import { useTwoClick } from '../ui/twoClick'
import { SettingsSwitch } from './SettingsSwitch'

interface MsgEnvVar {
  key: string; prompt?: string; description?: string; help?: string; is_password?: boolean; is_list?: boolean
  is_set?: boolean; required?: boolean; advanced?: boolean
}
interface MsgPlatform {
  id: string; name: string; description?: string; enabled: boolean; configured?: boolean; state?: string
  error_message?: string | null; env_vars?: MsgEnvVar[]
}
interface MsgCatalog {
  name: string; title: string; summary?: string; disclosure?: string; badge?: string
  blocked?: string; blocked_reason?: string; install_command?: string
}
interface PairingUser { platform: string; user_id: string; user_name?: string; request_id?: string; age_minutes?: number }

const STATE_LABEL: Record<string, string> = {
  connected: 'Connected', disabled: 'Off', not_configured: 'Needs setup', pending_restart: 'Waiting for gateway restart',
  gateway_stopped: 'Gateway stopped', startup_failed: 'Start failed', retrying: 'Reconnecting', unavailable: 'Unavailable',
  shared: 'Served by the default profile'
}
const stateLabel = (p: MsgPlatform) => STATE_LABEL[p.state ?? ''] ?? (p.state ? p.state.replace(/_/g, ' ') : 'Unknown state')
const stateDot = (p: MsgPlatform) => (!p.enabled ? 'bg-sf4' : p.state === 'connected' ? 'bg-ps' : p.state === 'startup_failed' || p.state === 'unavailable' ? 'bg-rk' : 'bg-ng')
const whoOf = (row: PairingUser) => row.user_name?.trim() || row.user_id || 'Unknown user'
/** What Hermes said about applying a save to the running gateway; empty when it applied. */
const liveNote = (res: any): string => {
  const live = res?.live
  if (res?.hot_served === false || (live && live.applied === false)) {
    const detail = live?.detail || live?.state
    return ` Hermes could not apply it to the running gateway${detail ? `: ${detail}` : ''}. Restart the gateway from the Gateway page.`
  }
  return ''
}

export function MessagingSubpage() {
  const [platforms, setPlatforms] = useState<MsgPlatform[] | null>(null)
  const [available, setAvailable] = useState<MsgCatalog[]>([])
  const [pairing, setPairing] = useState<{ pending: PairingUser[]; approved: PairingUser[] }>({ pending: [], approved: [] })
  const [pairingError, setPairingError] = useState<string | null>(null)
  const [unavailable, setUnavailable] = useState<string | null>(null)
  // Typed values live here only while being typed; saving clears them and Hermes never sends a saved secret back.
  const [drafts, setDrafts] = useState<Record<string, Record<string, string>>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const [tested, setTested] = useState<Record<string, { ok: boolean; text: string; warn?: boolean }>>({})
  const twoClick = useTwoClick()
  const gatewayEpoch = useGatewayEpoch()

  const load = useCallback(async () => {
    try {
      const mp = await window.ops.messagingPlatforms()
      setUnavailable(null)
      setPlatforms(Array.isArray(mp?.platforms) ? mp.platforms : [])
      setAvailable(Array.isArray(mp?.available) ? mp.available : [])
      const pr = await window.ops.pairingList().then(p => { setPairingError(null); return p }).catch(err => { setPairingError(ipcMessage(err)); return null })
      if (pr) setPairing({ pending: Array.isArray(pr.pending) ? pr.pending : [], approved: Array.isArray(pr.approved) ? pr.approved : [] })
    } catch (err) {
      const msg = ipcMessage(err)
      if (/^404\b/.test(msg)) setUnavailable('This gateway does not list messaging platforms.')
      else setNotice({ ok: false, text: `Could not read messaging platforms: ${msg}` })
      setPlatforms([])
    }
  }, [])
  useEffect(() => { void load() }, [load, gatewayEpoch])

  const setDraft = (platformId: string, key: string, value: string) => setDrafts(d => {
    const next = { ...(d[platformId] ?? {}) }
    if (value) next[key] = value; else delete next[key]
    return { ...d, [platformId]: next }
  })

  const toggle = async (p: MsgPlatform, next: boolean) => {
    setBusy(`toggle:${p.id}`); setNotice(null)
    try {
      const res = await window.ops.messagingPlatformSave(p.id, { enabled: next })
      await load()
      setNotice({ ok: true, text: `${p.name} is now ${next ? 'on' : 'off'}.${liveNote(res)}` })
    } catch (err) { setNotice({ ok: false, text: ipcMessage(err) }) } finally { setBusy(null) }
  }

  const saveFields = async (p: MsgPlatform) => {
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(drafts[p.id] ?? {})) if (value.trim()) env[key] = value.trim()
    if (!Object.keys(env).length) return
    setBusy(`save:${p.id}`); setNotice(null)
    try {
      const res = await window.ops.messagingPlatformSave(p.id, { env })
      setDrafts(d => { const next = { ...d }; delete next[p.id]; return next })
      await load()
      setNotice({ ok: true, text: `Saved ${p.name}.${liveNote(res)}` })
    } catch (err) { setNotice({ ok: false, text: ipcMessage(err) }) } finally { setBusy(null) }
  }

  const test = async (p: MsgPlatform) => {
    setBusy(`test:${p.id}`)
    try {
      const res = await window.ops.messagingPlatformTest(p.id)
      setTested(t => ({ ...t, [p.id]: { ok: Boolean(res?.ok), text: res?.message || (res?.ok ? 'Connected.' : 'The test failed.'), warn: res?.ok === true && res?.auth_posture === 'deny_all' } }))
    } catch (err) { setTested(t => ({ ...t, [p.id]: { ok: false, text: ipcMessage(err) } })) } finally { setBusy(null) }
  }

  const approve = async (row: PairingUser) => {
    if (!row.request_id) return
    const k = `approve:${row.platform}:${row.user_id}`
    setBusy(k); setNotice(null)
    try {
      await window.ops.pairingApprove(row.platform, row.request_id)
      setNotice({ ok: true, text: `Approved ${whoOf(row)} on ${row.platform}.` })
      await load()
    } catch (err) { setNotice({ ok: false, text: ipcMessage(err) }) } finally { setBusy(null) }
  }

  const revoke = async (row: PairingUser) => {
    const armId = `pairing:revoke:${row.platform}:${row.user_id}`
    if (!twoClick.confirm(armId)) return
    const k = `revoke:${row.platform}:${row.user_id}`
    setBusy(k); setNotice(null)
    try {
      await window.ops.pairingRevoke(row.platform, row.user_id)
      setNotice({ ok: true, text: `Revoked ${whoOf(row)} on ${row.platform}.` })
      await load()
    } catch (err) { setNotice({ ok: false, text: ipcMessage(err) }) } finally { setBusy(null) }
  }

  const install = async (c: MsgCatalog) => {
    setBusy(`install:${c.name}`); setNotice(null)
    try {
      const res = await window.ops.messagingInstall(c.name)
      if (res?.ok === false || res?.error) throw new Error(`${res?.error || 'The install was refused.'}${res?.install_command ? ` Run in a terminal: ${res.install_command}` : ''}`)
      const warnings = Array.isArray(res?.warnings) && res.warnings.length ? ` ${res.warnings.join(' ')}` : ''
      setNotice({ ok: true, text: `Installed ${c.title}.${warnings}` })
      await load()
    } catch (err) { setNotice({ ok: false, text: ipcMessage(err) }) } finally { setBusy(null) }
  }

  const field = (p: MsgPlatform, f: MsgEnvVar) => {
    const draft = drafts[p.id]?.[f.key] ?? ''
    const label = f.prompt || f.key
    const secret = f.is_password !== false && !f.is_list
    return (
      <div key={f.key} className="flex flex-wrap items-start gap-x-4 gap-y-1.5" data-env={f.key}>
        <div className="min-w-[200px] flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`h-2 w-2 shrink-0 rounded-full ${f.is_set ? 'bg-ps' : 'bg-sf4'}`} />
            <span className="text-xs font-medium text-tx">{label}</span>
            {f.required ? <span className="set-chip bg-sf3 text-tx3">Required</span> : null}
            {f.is_set ? <span className="set-chip bg-ps/15 text-ps">Saved</span> : null}
          </div>
          {f.description ? <p className="mt-0.5 text-xs text-tx2">{f.description}</p> : null}
          {f.help ? <p className="mt-0.5 text-xs text-tx3">{f.help}</p> : null}
        </div>
        <input className="input num !h-8 w-[280px] max-w-full text-xs" type={secret ? 'password' : 'text'} aria-label={label}
          autoComplete="off" spellCheck={false} disabled={busy === `save:${p.id}`} value={draft}
          placeholder={f.is_set ? 'Saved. Type a new value to replace it.' : secret ? 'Paste the value' : f.is_list ? 'Comma-separated user IDs' : 'Enter the value'}
          onChange={e => setDraft(p.id, f.key, e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') void saveFields(p); if (e.key === 'Escape') setDraft(p.id, f.key, '') }} />
      </div>
    )
  }

  if (unavailable) {
    return (
      <section className="set-card" aria-label="Messaging">
        <p className="px-4 py-5 text-sm text-tx3">{unavailable}</p>
      </section>
    )
  }

  return (
    <div className="space-y-5">
      {notice ? <div className={`set-card px-4 py-2.5 text-xs ${notice.ok ? 'text-ps' : 'text-rk'}`} role="status">{notice.text}</div> : null}

      <section className="set-card" aria-label="Messaging platforms">
        <div className="set-card-head">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-medium text-tx">Messaging Platforms</h3>
            <p className="mt-0.5 text-xs text-tx2">Bots and channels Hermes can answer on. A switch enables a platform, its fields go to Hermes's .env, and Test asks Hermes whether it is set up and connected.</p>
          </div>
          <span className="num text-xs text-tx3">{platforms?.length ?? 0} platforms</span>
        </div>
        {platforms === null ? <p className="px-4 py-5 text-sm text-tx3">Loading messaging platforms...</p>
          : platforms.length === 0 ? <p className="px-4 py-5 text-sm text-tx3">No messaging platforms are listed.</p>
          : platforms.map(p => {
            const fields = p.env_vars ?? []
            const primary = fields.filter(f => !f.advanced)
            const advanced = fields.filter(f => f.advanced)
            const hasDraft = Object.values(drafts[p.id] ?? {}).some(v => v.trim() !== '')
            const result = tested[p.id]
            return (
              <div key={p.id} className="set-row space-y-2.5" data-platform={p.id}>
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${stateDot(p)}`} />
                  <span className="text-sm font-medium text-tx">{p.name}</span>
                  <span className="set-chip bg-sf2 text-tx2">{stateLabel(p)}</span>
                  <SettingsSwitch checked={p.enabled} busy={busy === `toggle:${p.id}`} label={`Enable ${p.name}`}
                    tip={p.enabled ? `Turn off ${p.name}` : `Turn on ${p.name}`} onChange={next => void toggle(p, next)} />
                </div>
                {p.description ? <p className="text-xs text-tx2">{p.description}</p> : null}
                {p.error_message ? <p className="text-xs text-rk" role="alert">{p.error_message}</p> : null}
                {p.id === 'telegram' ? <p className="text-xs text-tx3">QR sign-in for Telegram needs Hermes Desktop or the terminal setup command.</p> : null}
                {p.id === 'whatsapp' ? <p className="text-xs text-tx3">WhatsApp onboarding needs Hermes Desktop or the terminal setup command.</p> : null}
                {primary.map(f => field(p, f))}
                {advanced.length > 0 ? (
                  <details className="set-fold">
                    <summary className="flex cursor-default select-none items-center gap-1.5 text-xs text-tx2 hover:text-tx">
                      More {p.name} settings ({advanced.length})
                    </summary>
                    <div className="mt-2 space-y-2.5">{advanced.map(f => field(p, f))}</div>
                  </details>
                ) : null}
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className="btn btn-primary !h-7 text-xs" disabled={!hasDraft || busy === `save:${p.id}`}
                    title={hasDraft ? `Send these values for ${p.name} to Hermes` : 'Type a value first'} onClick={() => void saveFields(p)}>
                    {busy === `save:${p.id}` ? 'Saving...' : 'Save fields'}
                  </button>
                  <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={busy === `test:${p.id}`}
                    title={`Ask Hermes whether ${p.name} is set up and connected`} onClick={() => void test(p)}>
                    {busy === `test:${p.id}` ? 'Testing...' : 'Test'}
                  </button>
                  {result ? <span className={`text-xs ${result.warn ? 'text-ng' : result.ok ? 'text-ps' : 'text-rk'}`} role="status">{result.text}</span> : null}
                </div>
              </div>
            )
          })}
      </section>

      <section className="set-card" aria-label="Pairing requests">
        <div className="set-card-head">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-medium text-tx">Pairing</h3>
            <p className="mt-0.5 text-xs text-tx2">People who wrote to a bot from an unknown account wait here. Approving gives that account access to your agent on that platform. Revoking takes the access away.</p>
          </div>
          <span className="num text-xs text-tx3">{pairingError ? 'Not read' : `${pairing.pending.length} waiting`}</span>
        </div>
        {pairingError ? <div className="set-row text-sm text-rk" role="alert">Could not read pairing requests: {pairingError}</div> : (
          <>
            <div className="set-row !py-2 text-xs font-medium text-tx2">Waiting for approval ({pairing.pending.length})</div>
            {pairing.pending.length === 0 ? <div className="set-row text-sm text-tx3">No pairing requests are waiting.</div>
              : pairing.pending.map(row => {
                const who = whoOf(row)
                const k = `approve:${row.platform}:${row.user_id}`
                return (
                  <div key={`pending:${row.platform}:${row.user_id}`} className="set-row flex flex-wrap items-center gap-3">
                    <span className="h-2 w-2 shrink-0 rounded-full bg-ng" />
                    <div className="min-w-[200px] flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-tx">{who}</span>
                        <span className="set-chip num bg-sf3 text-tx2">{row.platform}</span>
                        {typeof row.age_minutes === 'number' ? <span className="num text-xs text-tx3">{row.age_minutes} min ago</span> : null}
                      </div>
                      {row.user_name ? <p className="num text-xs text-tx3">{row.user_id}</p> : null}
                    </div>
                    {row.request_id ? (
                      <button type="button" className="btn btn-primary !h-7 text-xs" disabled={busy === k}
                        title={`Allow ${who} on ${row.platform} to reach your agent. You can revoke it below.`} onClick={() => void approve(row)}>
                        {busy === k ? 'Approving...' : `Approve ${who} on ${row.platform}`}
                      </button>
                    ) : <span className="text-xs text-tx3">This older request has no request ID. Approve its code with the terminal command.</span>}
                  </div>
                )
              })}
            <div className="set-row !py-2 text-xs font-medium text-tx2">Approved ({pairing.approved.length})</div>
            {pairing.approved.length === 0 ? <div className="set-row text-sm text-tx3">No one is paired yet.</div>
              : pairing.approved.map(row => {
                const who = whoOf(row)
                const armId = `pairing:revoke:${row.platform}:${row.user_id}`
                const armed = twoClick.armed === armId
                const k = `revoke:${row.platform}:${row.user_id}`
                return (
                  <div key={`approved:${row.platform}:${row.user_id}`} className="set-row flex flex-wrap items-center gap-3">
                    <span className="h-2 w-2 shrink-0 rounded-full bg-ps" />
                    <div className="min-w-[200px] flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-tx">{who}</span>
                        <span className="set-chip num bg-sf3 text-tx2">{row.platform}</span>
                      </div>
                      {row.user_name ? <p className="num text-xs text-tx3">{row.user_id}</p> : null}
                    </div>
                    <button type="button" className={`btn btn-quiet !h-7 text-xs ${armed ? 'text-rk' : ''}`} disabled={busy === k}
                      title={armed ? `Click again to take away ${who}'s access on ${row.platform}` : `Take away ${who}'s access on ${row.platform}. Takes a second click.`}
                      onClick={() => void revoke(row)}>
                      {busy === k ? 'Revoking...' : armed ? `Confirm revoke ${who} on ${row.platform}` : `Revoke ${who} on ${row.platform}`}
                    </button>
                  </div>
                )
              })}
          </>
        )}
      </section>

      {available.length > 0 ? (
        <section className="set-card" aria-label="Platforms to install">
          <div className="set-card-head">
            <div className="min-w-0 flex-1">
              <h3 className="text-base font-medium text-tx">Platforms to Install</h3>
              <p className="mt-0.5 text-xs text-tx2">Each one installs and enables a platform plugin in Hermes. After it installs, its card appears above.</p>
            </div>
            <span className="num text-xs text-tx3">{available.length} available</span>
          </div>
          {available.map(c => {
            const k = `install:${c.name}`
            const blocked = Boolean(c.blocked)
            return (
              <div key={c.name} className="set-row flex flex-wrap items-center gap-3">
                <div className="min-w-[220px] flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-tx">{c.title || c.name}</span>
                    {c.badge ? <span className="set-chip bg-sf3 text-tx3">{c.badge === 'official' ? 'Official' : c.badge === 'verified' ? 'Verified' : c.badge}</span> : null}
                  </div>
                  {c.summary ? <p className="mt-0.5 text-xs text-tx2">{c.summary}</p> : null}
                  {c.disclosure ? <p className="mt-0.5 text-xs text-tx3">{c.disclosure}</p> : null}
                  {blocked ? <p className="mt-0.5 text-xs text-ng">{c.blocked_reason || 'This platform cannot be installed from here.'}{c.install_command ? ` Terminal command: ${c.install_command}` : ''}</p> : null}
                </div>
                {blocked ? null : (
                  <button type="button" className="btn !h-7 text-xs" disabled={busy === k}
                    title={`Install and enable ${c.title || c.name} in Hermes`} onClick={() => void install(c)}>
                    {busy === k ? 'Installing...' : 'Install'}
                  </button>
                )}
              </div>
            )
          })}
        </section>
      ) : null}
    </div>
  )
}
