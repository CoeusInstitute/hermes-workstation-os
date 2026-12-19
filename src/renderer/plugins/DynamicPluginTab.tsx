import { AlertTriangle, Play, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { type DynamicPluginTabManifest, type PluginTabActionSpec, type PluginTabSectionSpec, resolveDataPath } from '../../shared/pluginManifest'
import { safeMarkdownUrl } from '../ui/LinkContextMenu'
import { useTwoClick } from '../ui/twoClick'

const MD_COMPONENTS = {
  a: ({ node: _n, ...props }: any) => <a {...props} target="_blank" rel="noreferrer" />,
  img: ({ src, alt }: any) => (src ? <a href={src} target="_blank" rel="noreferrer">{alt || src}</a> : <span>{alt || ''}</span>)
}

function fmtCell(v: unknown): string {
  if (v === null || v === undefined) return '—'
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  try { return JSON.stringify(v).slice(0, 140) } catch { return String(v) }
}

function SectionBody({ section, data }: { section: PluginTabSectionSpec; data: unknown }) {
  const value = resolveDataPath(data, section.dataPath)
  if (value === undefined || value === null) {
    return <p className="text-xs text-tx3">No data returned.</p>
  }

  if (section.kind === 'markdown') {
    const md = typeof value === 'string' ? value : fmtCell(value)
    return (
      <div className="prose-hw text-sm text-tx">
        <Markdown remarkPlugins={[remarkGfm]} urlTransform={safeMarkdownUrl} components={MD_COMPONENTS}>{md}</Markdown>
      </div>
    )
  }

  if (section.kind === 'metrics') {
    const entries: Array<{ label: string; value: string; hint?: string }> = Array.isArray(value)
      ? value
          .filter(x => x && typeof x === 'object')
          .slice(0, 16)
          .map((x: any) => ({ label: String(x.label ?? x.name ?? x.key ?? 'Metric'), value: fmtCell(x.value), ...(x.hint ? { hint: String(x.hint) } : {}) }))
      : typeof value === 'object'
        ? Object.entries(value as Record<string, unknown>).slice(0, 16).map(([label, v]) => ({ label, value: fmtCell(v) }))
        : [{ label: section.title, value: fmtCell(value) }]
    return (
      <div className="grid grid-cols-[repeat(auto-fit,minmax(145px,1fr))] gap-2.5">
        {entries.map((m, idx) => (
          <div key={`${m.label}:${idx}`} className="rounded-lg bg-sunk/70 px-3 py-2">
            <div className="text-xs text-tx3">{m.label}</div>
            <div className="num mt-0.5 truncate text-base font-medium text-tx" title={m.value}>{m.value}</div>
            {m.hint ? <div className="mt-0.5 truncate text-xs text-tx3">{m.hint}</div> : null}
          </div>
        ))}
      </div>
    )
  }

  if (section.kind === 'keyvalue') {
    const pairs: Array<[string, unknown]> = typeof value === 'object' && !Array.isArray(value)
      ? Object.entries(value as Record<string, unknown>).slice(0, 32)
      : [['Value', value]]
    return (
      <dl className="divide-y divide-ln/60 text-xs">
        {pairs.map(([k, v]) => (
          <div key={k} className="flex items-start justify-between gap-4 py-1.5">
            <dt className="shrink-0 text-tx3">{k}</dt>
            <dd className="num min-w-0 break-words text-right text-tx">{fmtCell(v)}</dd>
          </div>
        ))}
      </dl>
    )
  }

  if (section.kind === 'list') {
    const items = Array.isArray(value) ? value.slice(0, 50) : [value]
    if (!items.length) return <p className="text-xs text-tx3">Empty list.</p>
    return (
      <ul className="divide-y divide-ln/60 text-xs">
        {items.map((item, idx) => {
          if (item && typeof item === 'object' && !Array.isArray(item)) {
            const o = item as Record<string, unknown>
            const head = fmtCell(o.title ?? o.name ?? o.label ?? o.id ?? `Item ${idx + 1}`)
            const sub = o.detail ?? o.description ?? o.status ?? o.message
            return (
              <li key={idx} className="flex items-baseline justify-between gap-3 py-1.5">
                <span className="min-w-0 truncate font-medium text-tx">{head}</span>
                {sub !== undefined ? <span className="shrink-0 text-tx3">{fmtCell(sub)}</span> : null}
              </li>
            )
          }
          return <li key={idx} className="py-1.5 text-tx2">{fmtCell(item)}</li>
        })}
      </ul>
    )
  }

  if (section.kind === 'table') {
    const rows = Array.isArray(value) ? value.slice(0, 80) : []
    if (!rows.length) return <p className="text-xs text-tx3">No rows.</p>
    const cols = section.columns?.length
      ? section.columns
      : rows[0] && typeof rows[0] === 'object' && !Array.isArray(rows[0])
        ? Object.keys(rows[0] as Record<string, unknown>).slice(0, 10)
        : ['value']
    return (
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs" style={{ borderCollapse: 'collapse' }}>
          <thead>
            <tr className="border-b border-ln text-tx3">
              {cols.map(c => <th key={c} className="px-2 py-1.5 font-medium">{c}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-ln/60">
            {rows.map((r, i) => (
              <tr key={i} className="hover:bg-sf2/40">
                {cols.map(c => (
                  <td key={c} className="num max-w-[260px] truncate px-2 py-1.5 text-tx2">
                    {r && typeof r === 'object' && !Array.isArray(r) ? fmtCell((r as Record<string, unknown>)[c]) : fmtCell(r)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }

  return null
}

/** Declarative manifest-driven Canvas plugin tab renderer. Executes zero third-party JS/HTML; reads only allowlisted JSON routes. */
export function DynamicPluginTab({ manifest }: { manifest: DynamicPluginTabManifest }) {
  const [payloads, setPayloads] = useState<Record<string, unknown>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [actionMsg, setActionMsg] = useState<{ text: string; ok: boolean } | null>(null)
  const two = useTwoClick()
  const reqSeq = useRef(0)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const endpoints = useMemo(() => [...new Set(manifest.sections.map(s => s.endpoint))], [manifest.sections])

  const refresh = useCallback(async () => {
    const seq = ++reqSeq.current
    setLoading(true)
    const nextPayloads: Record<string, unknown> = {}
    const nextErrors: Record<string, string> = {}
    await Promise.all(endpoints.map(async ep => {
      try {
        nextPayloads[ep] = await window.plugins.rest(manifest.backendId, ep)
      } catch (err) {
        nextErrors[ep] = String((err as Error)?.message ?? err)
      }
    }))
    if (!alive.current || reqSeq.current !== seq) return
    setPayloads(nextPayloads)
    setErrors(nextErrors)
    setLoading(false)
  }, [endpoints, manifest.backendId])

  useEffect(() => { void refresh() }, [refresh])

  const runAction = async (act: PluginTabActionSpec) => {
    if (act.confirm && !two.confirm(`act:${act.id}`)) return
    setBusyAction(act.id)
    setActionMsg(null)
    try {
      await window.plugins.rest(manifest.backendId, act.endpoint, {
        method: act.method,
        ...(act.body !== undefined ? { body: act.body } : {})
      })
      if (!alive.current) return
      setActionMsg({ text: `${act.label} completed.`, ok: true })
      await refresh()
    } catch (err) {
      if (!alive.current) return
      setActionMsg({ text: `${act.label} failed: ${String((err as Error)?.message ?? err)}`, ok: false })
    } finally {
      if (alive.current) setBusyAction(null)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg" data-dynamic-plugin-tab={manifest.id}>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-ln bg-sb px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold text-tx">{manifest.title}</h2>
          {manifest.description ? <p className="truncate text-xs text-tx3">{manifest.description}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {manifest.actions?.map(act => {
            const armed = act.confirm && two.armed === `act:${act.id}`
            return (
              <button
                key={act.id}
                type="button"
                className={`btn !h-7 text-xs ${armed ? 'btn-danger' : 'btn-secondary'}`}
                disabled={busyAction !== null}
                onClick={() => void runAction(act)}
              >
                <Play size={12} strokeWidth={1.6} />
                <span>{armed ? `Confirm ${act.label}?` : busyAction === act.id ? 'Running…' : act.label}</span>
              </button>
            )
          })}
          <button type="button" className="btn btn-quiet !h-7 text-xs" disabled={loading} onClick={() => void refresh()}>
            <RefreshCw size={12} strokeWidth={1.6} className={loading ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="mx-auto max-w-[1040px] space-y-3">
          {actionMsg ? (
            <p role={actionMsg.ok ? 'status' : 'alert'} className={`rounded-lg px-3 py-2 text-xs ${actionMsg.ok ? 'bg-sf2 text-ps' : 'bg-rks text-rk'}`}>
              {actionMsg.text}
            </p>
          ) : null}
          {manifest.sections.map(sec => {
            const err = errors[sec.endpoint]
            return (
              <section key={sec.id} className="card p-3.5">
                <div className="mb-2 flex items-baseline justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-tx2">{sec.title}</h3>
                  {sec.description ? <span className="text-xs text-tx3">{sec.description}</span> : null}
                </div>
                {err ? (
                  <div className="flex items-start gap-2 rounded-md bg-rks px-2.5 py-2 text-xs text-rk" role="alert">
                    <AlertTriangle size={13} strokeWidth={1.6} className="mt-0.5 shrink-0" />
                    <span className="break-words">{err}</span>
                  </div>
                ) : loading && !(sec.endpoint in payloads) ? (
                  <p className="text-xs text-tx3">Loading…</p>
                ) : (
                  <SectionBody section={sec} data={payloads[sec.endpoint]} />
                )}
              </section>
            )
          })}
        </div>
      </div>
    </div>
  )
}
