import { useCallback, useEffect, useMemo, useState } from 'react'
import { FolderOpen, MessageSquare, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react'
import type { ModelLabTelemetry } from '../../main/modelLab'
import { GENERAL_ROUTE, jobLabel, routeLabel, routeOfJob, standings, winnerOf, type JobUsage } from '../../shared/modelLabRecord'
import { shortModel } from '../chat/ModelMenus'
import { ipcMessage } from '../ui/ipcMessage'
import { TerminalLoader } from '../ui/TerminalLoader'
import { useTwoClick } from '../ui/twoClick'
import { fmtInt, fmtMs, fmtUsd, Section, Segmented, seriesColor, SpendByDay, Swatch, ValueMap } from './ModelLabCharts'
import { when } from './ModelLabSetup'
import { effortLabel, type ModelLab } from './useModelLab'

const ICON = { size: 14, strokeWidth: 1.6 } as const

// ---------------------------------------------------------------- Results

export function ResultsView({ lab, onOpen, onTest }: { lab: ModelLab; onOpen(id: string): void; onTest(route: string): void }) {
  const [picked, setPicked] = useState<string | null>(null)
  const { armed, confirm } = useTwoClick()
  const library = lab.library
  const runs = library?.runs ?? []
  const tested = useMemo(() => {
    const n = new Map<string, number>()
    for (const r of runs) n.set(r.route, (n.get(r.route) ?? 0) + 1)
    return [...n].sort((a, b) => Number(a[0] === GENERAL_ROUTE) - Number(b[0] === GENERAL_ROUTE) || b[1] - a[1])
  }, [runs])
  const route = picked ?? tested[0]?.[0] ?? library?.routes[0]?.route ?? GENERAL_ROUTE
  const rows = useMemo(() => standings(runs, route), [runs, route])
  const here = runs.filter(r => r.route === route)
  const set = library?.routes.find(r => r.route === route)
  const untested = (library?.routes ?? []).filter(r => !tested.some(([t]) => t === r.route))
  const name = (s: { model: string; effort: string }) => `${shortModel(s.model)}${s.effort === 'default' ? '' : ` · ${effortLabel(s.effort)}`}`
  const ask = () => window.dispatchEvent(new CustomEvent('hw:compose', { detail: { text: `Review my Hermes model routes and auxiliary models using the Model Lab results. Start with ${library!.dir}\\SUMMARY.md, then use results.csv and the run files where you need detail. Propose changes with the evidence for each, and say which routes still need a test. Do not change any setting yet.`, append: true } }))

  if (!library) return <div className="p-6"><TerminalLoader label="Reading saved comparisons" /></div>
  const item = (r: string, note: string) => (
    <button key={r} type="button" className="row w-full text-left" aria-current={r === route} onClick={() => setPicked(r)}><span className="max-w-[75%] shrink-0 truncate" title={routeLabel(r)}>{routeLabel(r)}</span><span className="num min-w-0 flex-1 truncate text-right text-xs text-tx3" title={note}>{note}</span></button>
  )
  return (
    <div className="ml-results">
      <nav className="ml-routes" aria-label="Hermes routes">
        {tested.length ? <><span className="label px-2 pb-1">Tested</span>{tested.map(([r, n]) => item(r, `${n} ${n === 1 ? 'run' : 'runs'}`))}</> : null}
        {untested.length ? <><span className="label px-2 pb-1 pt-4">Not tested yet</span>{untested.map(r => item(r.route, shortModel(r.model)))}</> : null}
      </nav>
      <div className="ml-results-main">
        <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="min-w-0 flex-1">
            <h2 className="text-md font-semibold text-tx">{routeLabel(route)}</h2>
            <p className="text-xs text-tx3">{set ? <>Set now: <span className="num text-tx2">{set.model}</span>{set.effort ? `, thinking ${effortLabel(set.effort).toLowerCase()}` : ''}{set.pinned ? `, held to ${set.pinned.join(', ')}` : ''}</> : route === GENERAL_ROUTE ? 'Tests that stand for no single route' : 'No model of its own: it follows the main agent'}</p>
          </div>
          <button type="button" className="btn btn-secondary" onClick={() => onTest(route)}>Test this route</button>
          <button type="button" className="btn btn-secondary" title={library.dir} disabled={!runs.length} onClick={() => void window.files.reveal(`${library.dir}\\SUMMARY.md`).catch(e => window.dispatchEvent(new CustomEvent('hw:toast', { detail: ipcMessage(e) })))}><FolderOpen {...ICON} />Show files</button>
          <button type="button" className="btn btn-primary" disabled={!runs.length} onClick={ask}><MessageSquare {...ICON} />Ask Hermes to review routes</button>
        </header>
        {library.unreadable ? <p className="text-xs text-ng">{library.unreadable} saved {library.unreadable === 1 ? 'file' : 'files'} could not be read and {library.unreadable === 1 ? 'is' : 'are'} left out.</p> : null}
        {!here.length ? <p className="ml-empty">{runs.length ? 'No comparison counts toward this route yet.' : 'Every comparison you run is saved here by itself, sorted by the Hermes route it stands for.'}</p> : <>
          <div className="ml-results-top">
            <Section title="Score against cost" note="average score, middle cost">
              <ValueMap yMax={10} yLabel="Judge's score" xLabel="Cost of one answer" sizeLabel="larger has more answers" empty="No scored answers on this route yet."
                points={rows.flatMap((s, i) => (s.score !== undefined ? [{ key: `${s.model}|${s.effort}`, name: name(s), color: seriesColor(i), x: s.costUsd ?? 0, y: s.score, size: s.answers }] : []))} />
            </Section>
            <Section title="Models" note="time and cost are the middle value">
              <table className="ml-table">
                <thead><tr><th>Model</th><th>Score</th><th>Won</th><th>Answers</th><th>Failed</th><th>Time</th><th>First word</th><th>Cost</th></tr></thead>
                <tbody>{rows.map((s, i) => (
                  <tr key={`${s.model}|${s.effort}`}>
                    <th scope="row"><span className="flex min-w-0 items-center gap-2"><Swatch color={seriesColor(i)} /><span className="truncate" title={s.model}>{name(s)}</span>{set?.model === s.model && (set.effort ?? 'default') === s.effort ? <span className="ml-tag">set now</span> : null}</span></th>
                    <td className="font-semibold">{s.score?.toFixed(1) ?? '—'}</td><td>{s.wins}</td><td>{s.answers}</td><td className={s.failed ? '!text-rk' : ''}>{s.failed}</td><td>{fmtMs(s.totalMs)}</td><td>{fmtMs(s.firstWordMs)}</td><td>{fmtUsd(s.costUsd)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </Section>
          </div>
          <Section title="Comparisons" note={`${here.length} saved`}>
            <table className="ml-table ml-runs">
              <thead><tr><th>Test</th><th>When</th><th>Models</th><th>Best score</th><th>Cost</th><th><span className="sr-only">Remove</span></th></tr></thead>
              <tbody>{here.map(r => {
                const won = winnerOf(r)
                return (
                  <tr key={r.id}>
                    <th scope="row"><button type="button" className="block w-full truncate text-left text-tx hover:underline" title="Open this comparison" onClick={() => onOpen(r.id)}>{r.title}</button></th>
                    <td className="!font-sans">{when(r.at)}</td>
                    <td className="truncate !font-sans" title={r.results.map(x => x.model).join(', ')}>{r.results.map(x => shortModel(x.model)).join(', ')}</td>
                    <td className="truncate" title={won?.model}>{won ? `${shortModel(won.model)} ${won.score!.overall.toFixed(1)}` : r.results.some(x => x.score) ? 'tie' : 'not scored'}</td>
                    <td>{fmtUsd(r.results.reduce((s, x) => s + (x.costUsd ?? 0), 0))}</td>
                    <td><button type="button" className={armed === r.id ? 'btn btn-danger !h-6 !px-2 text-xs' : 'icon-btn !h-6 !w-6'} aria-label={`Move ${r.title} to the Recycle Bin`} title="Move to the Recycle Bin" onClick={() => { if (confirm(r.id)) void lab.trashRun(r.id) }}>{armed === r.id ? 'Remove?' : <Trash2 size={13} strokeWidth={1.6} />}</button></td>
                  </tr>
                )
              })}</tbody>
            </table>
          </Section>
        </>}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- Usage

/** The ledger's rows of one job together, dearest job first. */
export function byJob(jobs: readonly JobUsage[]): Array<{ job: string; calls: number; costUsd: number; models: JobUsage[] }> {
  const groups = new Map<string, JobUsage[]>()
  for (const j of jobs) groups.set(j.job, [...(groups.get(j.job) ?? []), j])
  return [...groups].map(([job, models]) => ({ job, models: [...models].sort((a, b) => b.costUsd - a.costUsd), calls: models.reduce((s, m) => s + m.calls, 0), costUsd: models.reduce((s, m) => s + m.costUsd, 0) })).sort((a, b) => b.costUsd - a.costUsd)
}

export function UsageView({ lab, onTest, onCompare }: { lab: ModelLab; onTest(route: string): void; onCompare(model: string): void }) {
  const [days, setDays] = useState('30')
  const [data, setData] = useState<ModelLabTelemetry | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const load = useCallback(async (force = false) => {
    setBusy(true); setError('')
    try { setData(await window.modelLab.telemetry(Number(days), force)) } catch (e) { setError(ipcMessage(e)) } finally { setBusy(false) }
  }, [days])
  useEffect(() => { void load() }, [load])

  // Four models carry a colour here, the ones that cost most; every other one is grey and named in its tooltip.
  const top = useMemo(() => [...new Set([...(data?.models ?? [])].sort((a, b) => b.costUsd - a.costUsd).map(m => m.model))].slice(0, 4), [data])
  const colorOf = (model: string) => seriesColor(top.indexOf(model))
  const jobs = useMemo(() => byJob(data?.jobs ?? []), [data])
  const routes = lab.library?.routes ?? []
  if (!data) return <div className="p-6">{error ? <p role="alert" className="text-sm text-rk">{error}</p> : <TerminalLoader label="Loading model telemetry" />}</div>
  return (
    <div className="ml-usage">
      <header className="flex flex-wrap items-center gap-x-8 gap-y-2">
        {([['Spent', fmtUsd(data.totalCostUsd)], ['Calls', fmtInt(data.totalCalls)], ['Sessions', fmtInt(data.totalSessions)], ['Models pinned by policy', fmtInt(data.policyCount)]] as const).map(([label, value]) => <div key={label}><p className="text-xs text-tx3">{label}</p><p className="num text-lg font-semibold text-tx">{value}</p></div>)}
        <span className="flex-1" />
        {error ? <span role="alert" className="text-xs text-rk">{error}</span> : null}
        <Segmented label="Time" value={days} onChange={setDays} options={[['7', '7 days'], ['30', '30 days'], ['90', '90 days'], ['0', 'All']]} />
        <button type="button" className="icon-btn" aria-label="Read the usage again" title="Read the usage again" disabled={busy} onClick={() => void load(true)}><RefreshCw {...ICON} /></button>
      </header>
      <div className="ml-usage-grid">
        <Section title="Spend by day" note="by the day a session began" className="ml-usage-days"
          actions={<span className="flex flex-wrap justify-end gap-x-3 text-xs text-tx2">{top.map(m => <span key={m} className="inline-flex items-center gap-1.5"><Swatch color={colorOf(m)} />{shortModel(m)}</span>)}{data.models.length > top.length ? <span className="inline-flex items-center gap-1.5"><Swatch color={seriesColor(-1)} />others</span> : null}</span>}>
          <SpendByDay daily={data.daily} colorOf={colorOf} nameOf={shortModel} />
        </Section>
        <Section title="What each job ran on" note="the bar splits its spend between models">
          {jobs.length ? (
            <table className="ml-table ml-jobs">
              <thead><tr><th>Job</th><th>Ran on</th><th>Calls</th><th>Spent</th><th><span className="sr-only">Test</span></th></tr></thead>
              <tbody>{jobs.map(j => {
                const route = routeOfJob(j.job)
                const set = routes.find(r => r.route === route)
                const other = route.startsWith('auxiliary.') && set && !j.models.some(m => shortModel(m.model) === shortModel(set.model)) ? set.model : null
                return (
                  <tr key={j.job}>
                    <th scope="row"><span className="block truncate">{jobLabel(j.job)}</span></th>
                    <td className="!text-left !font-sans">
                      <span className="ml-share" role="img" aria-label={j.models.map(m => `${shortModel(m.model)} ${fmtUsd(m.costUsd)}`).join(', ')}>{j.models.map(m => <i key={m.model} title={`${shortModel(m.model)}: ${fmtUsd(m.costUsd)}, ${fmtInt(m.calls)} calls`} style={{ width: `${(m.costUsd / (j.costUsd || 1)) * 100}%`, background: colorOf(m.model) }} />)}</span>
                      <span className="block truncate text-xs text-tx3" title={j.models.map(m => m.model).join(', ')}>{j.models.slice(0, 3).map(m => shortModel(m.model)).join(', ')}{j.models.length > 3 ? ` and ${j.models.length - 3} more` : ''}{other ? <span className="text-ng"> · set now: {shortModel(other)}</span> : null}</span>
                    </td>
                    <td>{fmtInt(j.calls)}</td><td className="font-semibold">{fmtUsd(j.costUsd)}</td>
                    <td><button type="button" className="btn btn-secondary !h-6 !px-2 text-xs" aria-label={`Test ${jobLabel(j.job)}`} onClick={() => onTest(route)}>Test</button></td>
                  </tr>
                )
              })}</tbody>
            </table>
          ) : <p className="ml-empty">This computer's ledger has no use by job in this time.</p>}
        </Section>
        <Section title="Models" note={`${data.models.length} used`}>
          <table className="ml-table ml-models">
            <thead><tr><th>Model</th><th>Pinned to</th><th>Calls</th><th>Cached</th><th>Per call</th><th>Share</th><th>Spent</th><th><span className="sr-only">Compare</span></th></tr></thead>
            <tbody>{data.models.map(m => (
              <tr key={`${m.model}:${m.provider}`}>
                <th scope="row"><span className="flex min-w-0 items-center gap-2"><Swatch color={colorOf(m.model)} /><span className="truncate" title={`${m.model}${m.provider ? ` (${m.provider})` : ''}`}>{shortModel(m.model)}{m.provider ? <span className="font-normal text-tx3"> · {m.provider}</span> : null}</span></span></th>
                <td className="!text-left !font-sans">{m.inPolicy ? <span className="flex min-w-0 items-center gap-1 text-ps"><ShieldCheck size={12} strokeWidth={1.6} className="shrink-0" /><span className="truncate">{m.pinnedProviders.join(', ') || 'policy'}</span></span> : '—'}</td>
                <td title={`${fmtInt(m.sessions)} sessions`}>{fmtInt(m.calls)}</td><td>{m.cacheHitPct === null ? '—' : `${m.cacheHitPct}%`}</td><td>{fmtUsd(m.avgCostPerCallUsd)}</td>
                <td>{data.totalCostUsd > 0 ? `${((m.costUsd / data.totalCostUsd) * 100).toFixed(m.costUsd / data.totalCostUsd < 0.1 ? 1 : 0)}%` : '—'}</td><td className="font-semibold">{fmtUsd(m.costUsd)}</td>
                <td><button type="button" className="btn btn-secondary !h-6 !px-2 text-xs" aria-label={`Compare ${shortModel(m.model)}`} onClick={() => onCompare(m.model)}>Compare</button></td>
              </tr>
            ))}</tbody>
          </table>
        </Section>
      </div>
    </div>
  )
}
