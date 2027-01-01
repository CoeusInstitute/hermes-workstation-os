import { Plus } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useGatewayEpoch } from '../shell/ConnectionBanner'
import { ipcMessage } from '../ui/ipcMessage'
import { Modal } from '../ui/Modal'
import { copyText } from '../ui/rowMenu'
import { useTwoClick } from '../ui/twoClick'
import { SettingsSwitch } from './SettingsSwitch'

interface WebhookRoute {
  name: string; description?: string; events?: string[]; deliver?: string; deliver_only?: boolean
  prompt?: string; skills?: string[]; url?: string; signature?: string; secret_set?: boolean; enabled?: boolean
}
interface WebhooksData { enabled?: boolean; base_url?: string; subscriptions?: WebhookRoute[] }

const DELIVER_OPTIONS = ['log', 'telegram', 'discord', 'slack', 'email', 'github_comment']
const SIGNATURE_OPTIONS = ['generic', 'github', 'gitlab', 'linear']
const splitList = (raw: string) => raw.split(',').map(s => s.trim()).filter(Boolean)

export function WebhooksSubpage() {
  const [data, setData] = useState<WebhooksData | null>(null)
  const [unavailable, setUnavailable] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [events, setEvents] = useState('')
  const [skills, setSkills] = useState('')
  const [deliver, setDeliver] = useState('log')
  const [deliverOnly, setDeliverOnly] = useState(false)
  const [signature, setSignature] = useState('generic')
  const [prompt, setPrompt] = useState('')
  // The one-time address and secret of the route just created; dropped when its card is closed.
  const [created, setCreated] = useState<{ name: string; url: string; secret: string } | null>(null)
  const twoClick = useTwoClick()
  const gatewayEpoch = useGatewayEpoch()

  const load = useCallback(async (quiet = false) => {
    try {
      const res = await window.ops.webhooksList()
      setUnavailable(null)
      setData(res ?? {})
    } catch (err) {
      const msg = ipcMessage(err)
      if (/^404\b/.test(msg)) setUnavailable('This gateway has no webhooks API.')
      else if (!quiet) { setNotice({ ok: false, text: `Could not read webhooks: ${msg}` }); setData({}) }
    }
  }, [])
  useEffect(() => { void load() }, [load, gatewayEpoch])

  const resetForm = () => {
    setName(''); setDescription(''); setEvents(''); setSkills(''); setDeliver('log')
    setDeliverOnly(false); setSignature('generic'); setPrompt(''); setFormError(null)
  }
  const closeCreate = () => { if (busy === 'create') return; setCreateOpen(false); resetForm() }

  const enable = async () => {
    setBusy('enable'); setNotice(null)
    try {
      const res = await window.ops.webhooksEnable()
      const tail = res?.restart_started
        ? ' Hermes is restarting the gateway to apply it.'
        : ` Restart the gateway from the Gateway page to apply it.${res?.restart_error ? ` Hermes said: ${res.restart_error}` : ''}`
      setNotice({ ok: true, text: `Webhooks are on.${tail}` })
      await load(true)
    } catch (err) { setNotice({ ok: false, text: `Could not enable webhooks: ${ipcMessage(err)}` }) } finally { setBusy(null) }
  }

  const create = async () => {
    const trimmed = name.trim()
    if (!trimmed || busy === 'create') return
    setBusy('create'); setFormError(null)
    try {
      const res = await window.ops.webhooksCreate({
        name: trimmed, description, prompt, events: splitList(events), skills: splitList(skills),
        deliver, deliver_only: deliverOnly, signature
      })
      if (res?.ok === false || res?.error) throw new Error(String(res.error || res.message || 'Hermes refused the webhook'))
      setCreateOpen(false)
      resetForm()
      setCreated({ name: typeof res?.name === 'string' ? res.name : trimmed, url: typeof res?.url === 'string' ? res.url : '', secret: typeof res?.secret === 'string' ? res.secret : '' })
      setNotice({ ok: true, text: `Created webhook ${typeof res?.name === 'string' ? res.name : trimmed}.` })
      await load()
    } catch (err) { setFormError(ipcMessage(err)) } finally { setBusy(null) }
  }

  const toggle = async (sub: WebhookRoute, next: boolean) => {
    setBusy(`toggle:${sub.name}`); setNotice(null)
    try {
      const res = await window.ops.webhooksToggle(sub.name, next)
      setData(d => d ? { ...d, subscriptions: (d.subscriptions ?? []).map(s => s.name === sub.name ? { ...s, enabled: res?.enabled !== undefined ? res.enabled !== false : next } : s) } : d)
    } catch (err) { setNotice({ ok: false, text: `Could not change ${sub.name}: ${ipcMessage(err)}` }) } finally { setBusy(null) }
  }

  const remove = async (sub: WebhookRoute) => {
    if (!twoClick.confirm(`webhook:${sub.name}`)) return
    setBusy(`delete:${sub.name}`); setNotice(null)
    try {
      await window.ops.webhooksDelete(sub.name)
      setNotice({ ok: true, text: `Deleted webhook ${sub.name}. Its address no longer works.` })
      await load()
    } catch (err) { setNotice({ ok: false, text: `Could not delete ${sub.name}: ${ipcMessage(err)}` }) } finally { setBusy(null) }
  }

  if (unavailable) {
    return (
      <section className="set-card" aria-label="Webhooks">
        <p className="px-4 py-5 text-sm text-tx3">{unavailable}</p>
      </section>
    )
  }

  const subscriptions = data?.subscriptions ?? []
  const enabled = data?.enabled !== false

  return (
    <div className="space-y-5">
      {notice ? <div className={`set-card px-4 py-2.5 text-xs ${notice.ok ? 'text-ps' : 'text-rk'}`} role="status">{notice.text}</div> : null}

      {data && !enabled ? (
        <section className="set-card" aria-label="Webhook platform">
          <div className="set-card-head flex-wrap items-center gap-3">
            <div className="min-w-[240px] flex-1">
              <h3 className="text-base font-medium text-tx">Webhooks Are Off</h3>
              <p className="mt-0.5 text-xs text-tx2">Hermes rejects every webhook event until the webhook platform is on. Turning it on may restart the gateway, which Hermes refuses while conversations are working.</p>
            </div>
            <button type="button" className="btn btn-primary !h-7 text-xs" disabled={busy === 'enable'} title="Turn on the webhook platform in Hermes" onClick={() => void enable()}>
              {busy === 'enable' ? 'Enabling...' : 'Enable webhooks'}
            </button>
          </div>
        </section>
      ) : null}

      <section className="set-card" aria-label="Webhooks">
        <div className="set-card-head">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-medium text-tx">Webhooks</h3>
            <p className="mt-0.5 text-xs text-tx2">Routes Hermes accepts events on. A switch turns one route off without deleting it. Deleting a route stops its address for good.</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="num text-xs text-tx3">{subscriptions.length} {subscriptions.length === 1 ? 'route' : 'routes'}</span>
            <button type="button" className="btn btn-primary !h-7 text-xs" title="Create a webhook route in Hermes" onClick={() => { setFormError(null); setCreateOpen(true) }}>
              <Plus size={12} strokeWidth={1.6} />New webhook
            </button>
          </div>
        </div>
        {data === null ? <p className="px-4 py-5 text-sm text-tx3">Loading webhooks...</p>
          : subscriptions.length === 0 ? <p className="px-4 py-5 text-sm text-tx3">{enabled ? 'No webhook routes yet.' : 'No webhook routes yet. Enable webhooks first, then create one.'}</p>
            : subscriptions.map(sub => {
              const armed = twoClick.armed === `webhook:${sub.name}`
              return (
                <div key={sub.name} className="set-row space-y-1.5" data-webhook={sub.name}>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${sub.enabled === false ? 'bg-sf4' : 'bg-ps'}`} />
                    <span className="num text-sm font-medium text-tx">{sub.name}</span>
                    <span className="set-chip num bg-sf2 text-tx2">{sub.deliver || 'log'}</span>
                    {sub.deliver_only ? <span className="set-chip bg-sf3 text-tx3">Direct delivery</span> : null}
                    {sub.signature ? <span className="set-chip num bg-sf3 text-tx3">{sub.signature}</span> : null}
                    {sub.secret_set ? <span className="set-chip bg-ps/15 text-ps">Secret set</span> : null}
                    <SettingsSwitch checked={sub.enabled !== false} busy={busy === `toggle:${sub.name}`} label={`Enable webhook ${sub.name}`}
                      tip={sub.enabled === false ? `Turn ${sub.name} back on` : `Turn ${sub.name} off without deleting it`} onChange={next => void toggle(sub, next)} />
                  </div>
                  {sub.description ? <p className="text-xs text-tx2">{sub.description}</p> : null}
                  <p className="num break-all text-xs text-tx3">{sub.events?.length ? `Events: ${sub.events.join(', ')}` : 'Events: all'}{sub.url ? ` · ${sub.url}` : ''}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    {sub.url ? <button type="button" className="btn btn-quiet !h-6 !px-1.5 text-xs" title="Copy this webhook's address" onClick={() => copyText(sub.url!, 'Address copied')}>Copy address</button> : null}
                    <button type="button" className={`btn btn-quiet !h-6 text-xs ${armed ? 'text-rk' : ''}`} disabled={busy === `delete:${sub.name}`}
                      title={armed ? `Click again to delete ${sub.name}. Its address stops working.` : `Delete ${sub.name} from Hermes. Takes a second click.`} onClick={() => void remove(sub)}>
                      {busy === `delete:${sub.name}` ? 'Deleting...' : armed ? 'Confirm delete' : 'Delete'}
                    </button>
                  </div>
                </div>
              )
            })}
      </section>

      {createOpen ? (
        <Modal title="New webhook" subtitle="Hermes gives the route an address and a signing secret when you create it. The secret is shown once." onClose={closeCreate}
          closeDisabled={busy === 'create'} widthClass="w-[min(600px,92vw)]"
          footer={<>
            <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={busy === 'create'} onClick={closeCreate}>Cancel</button>
            <button type="button" className="btn btn-primary !h-7 text-xs" disabled={busy === 'create' || !name.trim()}
              title={!name.trim() ? 'Type a name first' : 'Create this webhook route in Hermes'} onClick={() => void create()}>
              {busy === 'create' ? 'Creating...' : 'Create webhook'}
            </button>
          </>}>
          <div className="space-y-3 text-xs">
            <label className="block space-y-1">
              <span className="text-tx2">Name</span>
              <input className="input num !h-8 w-full text-xs" aria-label="Webhook name" placeholder="github-push" value={name} autoFocus
                onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void create() }} />
              <span className="block text-tx3">Lowercase letters, digits, hyphens and underscores. It becomes part of the address.</span>
            </label>
            <label className="block space-y-1">
              <span className="text-tx2">Description</span>
              <input className="input !h-8 w-full text-xs" aria-label="Webhook description" placeholder="What this route is for" value={description} onChange={e => setDescription(e.target.value)} />
            </label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block space-y-1">
                <span className="text-tx2">Deliver to</span>
                <select className="input !h-8 !py-1 text-xs" aria-label="Webhook delivery target" value={deliver} onChange={e => setDeliver(e.target.value)}>
                  {DELIVER_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-tx2">Signature check</span>
                <select className="input !h-8 !py-1 text-xs" aria-label="Webhook signature check" value={signature} onChange={e => setSignature(e.target.value)}>
                  {SIGNATURE_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                </select>
              </label>
            </div>
            <label className="block space-y-1">
              <span className="text-tx2">Events</span>
              <input className="input num !h-8 w-full text-xs" aria-label="Webhook events" placeholder="push, pull_request (empty for all)" value={events} onChange={e => setEvents(e.target.value)} />
            </label>
            <label className="block space-y-1">
              <span className="text-tx2">Prompt</span>
              <textarea className="input min-h-[64px] w-full py-1.5 text-xs" aria-label="Webhook prompt" placeholder="What the agent should do with each event" value={prompt} onChange={e => setPrompt(e.target.value)} />
            </label>
            <label className="block space-y-1">
              <span className="text-tx2">Skills</span>
              <input className="input num !h-8 w-full text-xs" aria-label="Webhook skills" placeholder="skill-a, skill-b" value={skills} onChange={e => setSkills(e.target.value)} />
            </label>
            <label className="flex items-center gap-2 text-tx2">
              <input type="checkbox" checked={deliverOnly} onChange={e => setDeliverOnly(e.target.checked)} />
              <span>Deliver the event text directly, without asking the agent to answer</span>
            </label>
            {formError ? <p className="text-rk" role="alert">{formError}</p> : null}
          </div>
        </Modal>
      ) : null}

      {created ? (
        <Modal title="Webhook created" subtitle={created.name} onClose={() => setCreated(null)} widthClass="w-[min(600px,92vw)]"
          footer={<button type="button" className="btn btn-primary !h-7 text-xs" onClick={() => setCreated(null)}>Done</button>}>
          <div className="space-y-3 text-xs text-tx2">
            <p>Copy the address and the secret now. Hermes shows the secret only this once and never sends it back.</p>
            {created.url ? (
              <div className="flex items-center gap-2">
                <span className="label shrink-0">Address</span>
                <code className="plate num min-w-0 flex-1 break-all rounded px-2 py-1 text-tx">{created.url}</code>
                <button type="button" className="btn btn-quiet !h-7 shrink-0 text-xs" title="Copy the webhook address" onClick={() => copyText(created.url, 'Address copied')}>Copy</button>
              </div>
            ) : null}
            {created.secret ? (
              <div className="flex items-center gap-2">
                <span className="label shrink-0">Secret</span>
                <code className="plate num min-w-0 flex-1 break-all rounded px-2 py-1 text-tx">{created.secret}</code>
                <button type="button" className="btn btn-quiet !h-7 shrink-0 text-xs" title="Copy the webhook secret" onClick={() => copyText(created.secret, 'Secret copied')}>Copy</button>
              </div>
            ) : null}
          </div>
        </Modal>
      ) : null}
    </div>
  )
}
