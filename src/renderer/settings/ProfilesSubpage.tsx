import { useCallback, useEffect, useState } from 'react'
import { useGatewayEpoch } from '../shell/ConnectionBanner'
import { ipcMessage } from '../ui/ipcMessage'
import { useTwoClick } from '../ui/twoClick'
import { PROFILE_NAME_RE } from '../../shared/settings'

const nameHint = 'Use lowercase letters, digits, hyphens and underscores, up to 64 characters.'

export function ProfilesSubpage() {
  const [profiles, setProfiles] = useState<Array<{ name: string; path?: string; is_default?: boolean; is_active?: boolean; model?: string; provider?: string; skill_count?: number; gateway_running?: boolean; description?: string }>>([])
  const [active, setActive] = useState<string>('')
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [cloneDefault, setCloneDefault] = useState(true)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const twoClick = useTwoClick()

  const gatewayEpoch = useGatewayEpoch()
  const load = useCallback(async () => {
    try {
      const res = await window.ops.profilesList()
      const list = Array.isArray(res?.profiles) ? res.profiles : []
      setProfiles(list)
      setActive(String(res?.active || list.find(p => p.is_active)?.name || list.find(p => p.is_default)?.name || 'default'))
    } catch (err) { setNotice({ ok: false, text: ipcMessage(err) }) } finally { setLoaded(true) }
  }, [])
  useEffect(() => { void load() }, [load, gatewayEpoch])

  const activate = async (name: string) => {
    setBusy(name); setNotice(null)
    try {
      await window.ops.profileActivate(name)
      setActive(name)
      setNotice({ ok: true, text: `${name} is now the default profile. Hermes commands and gateways started from now on use it; the running gateway and this window stay on the profile they run.` })
      await load()
    } catch (err) { setNotice({ ok: false, text: ipcMessage(err) }) } finally { setBusy(null) }
  }

  const create = async () => {
    const trimmed = newName.trim()
    if (!PROFILE_NAME_RE.test(trimmed) || busy === 'create') return
    setBusy('create'); setNotice(null)
    try {
      const res = await window.ops.profilesCreate(cloneDefault ? { name: trimmed, clone_from: 'default' } : { name: trimmed })
      const warnings = Array.isArray(res?.warnings) && res.warnings.length ? ` ${res.warnings.join(' ')}` : ''
      setNotice({ ok: true, text: `Created profile ${res?.name || trimmed}.${warnings}` })
      setNewName(''); setCreateOpen(false)
      await load()
    } catch (err) { setNotice({ ok: false, text: `Could not create ${trimmed}: ${ipcMessage(err)}` }) } finally { setBusy(null) }
  }

  const rename = async (from: string) => {
    const to = renameDraft.trim()
    if (!PROFILE_NAME_RE.test(to) || to === from || busy === `rename:${from}`) return
    setBusy(`rename:${from}`); setNotice(null)
    try {
      const res = await window.ops.profilesRename(from, to)
      setNotice({ ok: true, text: `Renamed ${from} to ${res?.name || to}.` })
      setRenaming(null); setRenameDraft('')
      await load()
    } catch (err) { setNotice({ ok: false, text: `Could not rename ${from}: ${ipcMessage(err)}` }) } finally { setBusy(null) }
  }

  const remove = async (name: string, path?: string) => {
    setBusy(`delete:${name}`); setNotice(null)
    try {
      const res = await window.ops.profilesDelete(name)
      if (res?.settlement_pending) {
        setNotice({ ok: false, text: `The folder for ${name} is gone, but Hermes could not finish clearing its records.${res.retry_command ? ` Run: ${res.retry_command}` : ''}` })
      } else {
        setNotice({ ok: true, text: `Deleted profile ${name}. Its folder${path ? ` (${path})` : ''} and its gateway are gone.` })
      }
      await load()
    } catch (err) { setNotice({ ok: false, text: ipcMessage(err) }) } finally { setBusy(null) }
  }

  const newNameValid = newName.trim() !== '' && PROFILE_NAME_RE.test(newName.trim())

  return (
    <section className="set-card" aria-label="Hermes profiles">
      <div className="set-card-head flex-wrap items-center gap-3">
        <div className="min-w-[240px] flex-1">
          <h3 className="text-base font-medium text-tx">Hermes Profiles</h3>
          <p className="mt-0.5 text-xs text-tx2">Isolated Hermes profiles configured on this workstation. Set active changes the default for the next start of Hermes; the running gateway and this window stay on the profile they run.</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="num text-xs text-tx3">{profiles.length} profiles</span>
          <button type="button" className="btn btn-primary !h-7 text-xs" aria-expanded={createOpen} title={createOpen ? 'Close the new profile form' : 'Create a new Hermes profile'}
            onClick={() => { setCreateOpen(v => !v); setNewName('') }}>
            {createOpen ? 'Cancel' : 'New profile'}
          </button>
        </div>
      </div>
      {createOpen ? (
        <div className="set-row space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <input className="input num !h-8 w-[240px] max-w-full text-xs" aria-label="New profile name" placeholder="work" autoFocus value={newName}
              onChange={e => setNewName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void create() }} />
            <label className="flex items-center gap-1.5 text-xs text-tx2">
              <input type="checkbox" checked={cloneDefault} onChange={e => setCloneDefault(e.target.checked)} />
              <span>Clone from default profile</span>
            </label>
            <button type="button" className="btn btn-primary !h-7 text-xs" disabled={!newNameValid || busy === 'create'}
              title={!newNameValid ? nameHint : cloneDefault ? 'Create this profile as a copy of the default profile' : 'Create this profile with no copied settings'} onClick={() => void create()}>
              {busy === 'create' ? 'Creating...' : 'Create'}
            </button>
          </div>
          <p className="text-xs text-tx3">{nameHint} A cloned profile gets the default profile's settings and skills. Without cloning it starts empty; keys it needs can be added afterwards.</p>
        </div>
      ) : null}
      {notice ? <div className={`px-4 py-2 text-xs ${notice.ok ? 'text-ps' : 'text-rk'}`} role="status">{notice.text}</div> : null}
      {!loaded ? <p className="px-4 py-5 text-sm text-tx3">Loading profiles...</p>
        : profiles.length === 0 ? <p className="px-4 py-5 text-sm text-tx3">No profiles returned by Hermes.</p>
          : profiles.map(p => {
            const isCurrent = p.name === active
            const isDefault = p.is_default === true || p.name === 'default'
            const armed = twoClick.armed === `profile:${p.name}`
            const isRenaming = renaming === p.name
            return (
              <div key={p.name} className="set-row space-y-2" data-profile={p.name}>
                <div className="flex flex-wrap items-center gap-4">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${isCurrent ? 'bg-ac' : p.gateway_running ? 'bg-ps' : 'bg-sf4'}`} />
                  <div className="min-w-[220px] flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="num text-sm font-medium text-tx">{p.name}</span>
                      {isCurrent ? <span className="set-chip bg-ac/15 text-ac">Active</span> : null}
                      {isDefault ? <span className="set-chip bg-sf2 text-tx3">Default</span> : null}
                      {p.model ? <span className="set-chip num bg-sf3 text-tx2">{p.model}</span> : null}
                      {typeof p.skill_count === 'number' ? <span className="set-chip num bg-sf2 text-tx3">{p.skill_count} skills</span> : null}
                    </div>
                    {p.path ? <p className="num mt-0.5 truncate text-xs text-tx3">{p.path}</p> : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {!isCurrent ? (
                      <button type="button" className={`btn btn-quiet !h-7 text-xs ${twoClick.armed === p.name ? 'text-rk' : ''}`} disabled={busy === p.name}
                        title={twoClick.armed === p.name ? 'Click again to make this the default profile. The running gateway and this window stay on their profile.' : 'Make this the default profile for the next start of Hermes. Takes a second click.'}
                        onClick={() => { if (twoClick.confirm(p.name)) void activate(p.name) }}>
                        {busy === p.name ? 'Switching...' : twoClick.armed === p.name ? 'Confirm' : 'Set active'}
                      </button>
                    ) : null}
                    {!isDefault ? (
                      <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={busy === `rename:${p.name}`}
                        title={`Rename the ${p.name} profile. Hermes stops its gateway first if it is running.`}
                        onClick={() => { setRenaming(isRenaming ? null : p.name); setRenameDraft(p.name) }}>
                        Rename
                      </button>
                    ) : null}
                    {!isDefault ? (
                      <button type="button" className={`btn btn-quiet !h-7 text-xs ${armed ? 'text-rk' : ''}`} disabled={busy === `delete:${p.name}`}
                        title={armed ? `Click again to delete ${p.name}. Its folder is removed.` : `Delete the ${p.name} profile. Takes a second click.`}
                        onClick={() => { if (twoClick.confirm(`profile:${p.name}`)) void remove(p.name, p.path) }}>
                        {busy === `delete:${p.name}` ? 'Deleting...' : armed ? 'Confirm delete' : 'Delete'}
                      </button>
                    ) : null}
                  </div>
                </div>
                {isRenaming && !isDefault ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <input className="input num !h-8 w-[240px] max-w-full text-xs" aria-label={`New name for ${p.name}`} value={renameDraft} autoFocus
                      onChange={e => setRenameDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void rename(p.name); if (e.key === 'Escape') setRenaming(null) }} />
                    <button type="button" className="btn btn-primary !h-7 text-xs" disabled={busy === `rename:${p.name}` || !PROFILE_NAME_RE.test(renameDraft.trim()) || renameDraft.trim() === p.name}
                      title={renameDraft.trim() === p.name ? 'Type a different name' : nameHint} onClick={() => void rename(p.name)}>
                      {busy === `rename:${p.name}` ? 'Renaming...' : 'Save name'}
                    </button>
                    <button type="button" className="btn btn-quiet !h-7 text-xs" onClick={() => setRenaming(null)}>Cancel</button>
                  </div>
                ) : null}
                {armed ? (
                  <p className="text-xs text-rk">Deleting {p.name} removes its folder{p.path ? ` at ${p.path}` : ''}, including its sessions and settings, and stops its gateway. This cannot be undone. Click Confirm delete to do it.</p>
                ) : null}
              </div>
            )
          })}
    </section>
  )
}
