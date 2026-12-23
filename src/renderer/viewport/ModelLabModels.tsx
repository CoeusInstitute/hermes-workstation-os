import { useMemo, useState } from 'react'
import { AudioLines, ChartScatter, Database, FileText, FoldVertical, Image, ListTodo, type LucideIcon, RotateCcw, ShieldCheck, SlidersHorizontal, Split, Table2, Tag, Target, Type, Video, Workflow, X } from 'lucide-react'
import type { CatalogModel, IndexKey } from '../../shared/types'
import { routeLabel, standings, type Standing } from '../../shared/modelLabRecord'
import { ARENA_PROMPT_FAMILIES } from '../../shared/modelLabUtils'
import { shortModel, useModelCatalog } from '../chat/ModelMenus'
import { type MenuAt, menuAt } from '../ui/ContextMenu'
import { TerminalSpinner } from '../ui/TerminalLoader'
import { DotRows, Figure, fmtInt, fmtMs, fmtUsd, Legend, type MarketPoint, type Measure, Section, seriesColor, Swatch, ValueMap } from './ModelLabCharts'
import { AddModel, ModelMenu } from './ModelLabSetup'
import { effortLabel, MAX_LANES, type ModelLab } from './useModelLab'

const FIELDS: ReadonlyArray<readonly [string, IndexKey]> = [
  ['Intelligence', 'intelligence'], ['Coding agent', 'codingAgent'], ['Engineering', 'engineering'], ['Strategy and ops', 'strategy'],
  ['Finance', 'finance'], ['Legal', 'legal'], ['Economics', 'economics'], ['Healthcare', 'healthcare']
]
const READS: Record<string, [LucideIcon, string]> = { text: [Type, 'text'], image: [Image, 'images'], file: [FileText, 'files'], audio: [AudioLines, 'audio'], video: [Video, 'video'] }
const fmtCtx = (n: number) => (n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(2)}M` : `${Math.round(n / 1000)}K`)
/** One price for a model: three tokens in to one out, the usual mix of agent work. */
const blended = (m: CatalogModel | undefined) => (m?.in !== undefined && m.out !== undefined ? (3 * m.in + m.out) / 4 : undefined)

/** What is published about the models being compared, one row each, with room to add the next. */
function ModelBoard({ lab }: { lab: ModelLab }) {
  const [menu, setMenu] = useState<{ at: MenuAt; laneId: string } | null>(null)
  const byId = useMemo(() => new Map((lab.catalog?.models ?? []).map(m => [m.id, m])), [lab.catalog])
  const policy = useMemo(() => new Set(lab.catalog?.policy ?? []), [lab.catalog])
  const rows = lab.lanes.map(l => ({ cat: byId.get(l.model), pub: lab.published[l.model] }))
  const dollars = (s: string | undefined) => { const n = parseFloat(s?.replace(/^\$/, '') ?? ''); return Number.isFinite(n) ? n : undefined }
  const measures: Measure[] = [
    { head: 'Intelligence', tip: 'Artificial Analysis Intelligence Index, 0 to 100', values: rows.map(r => r.cat?.indexes?.intelligence ?? r.pub?.intelligenceIndex), show: n => String(Math.round(n)), best: 'max', big: true },
    { head: 'In, per M', tip: 'Price of a million tokens in', values: rows.map(r => r.cat?.in ?? dollars(r.pub?.inputPrice)), show: fmtUsd, best: 'min' },
    { head: 'Out, per M', tip: 'Price of a million tokens out, thinking included', values: rows.map(r => r.cat?.out ?? dollars(r.pub?.outputPrice)), show: fmtUsd, best: 'min' },
    { head: 'Cached, per M', tip: 'Price of a million tokens in that the provider still had in its cache', values: rows.map(r => r.cat?.cacheRead ?? dollars(r.pub?.cachedInputPrice)), show: fmtUsd, best: 'min' },
    { head: 'First word', tip: 'Usual wait for the first token on OpenRouter', values: rows.map(r => (r.pub?.latencyP50Sec === undefined ? undefined : r.pub.latencyP50Sec * 1000)), show: fmtMs, best: 'min' },
    { head: 'Tokens per second', tip: 'Usual writing speed on OpenRouter', values: rows.map(r => r.pub?.throughputP50Tps), show: fmtInt, best: 'max' },
    { head: 'Context', tip: 'Longest conversation it can read', values: rows.map(r => r.cat?.context), show: fmtCtx }
  ]
  return (
    <Section title="The models" icon={Table2} note="published by OpenRouter and Artificial Analysis; 2× is half as good as the best of the column" className="ml-board-card"
      actions={<button type="button" className="icon-btn !h-6 !w-6" aria-label="Read the published figures again" title="Read the published figures again" disabled={lab.publishedBusy} onClick={() => { useModelCatalog.getState().refresh(); void lab.loadPublished(true) }}>{lab.publishedBusy ? <TerminalSpinner size={14} loop="tide" /> : <RotateCcw size={13} strokeWidth={1.6} />}</button>}>
      <table className="ml-board">
        <thead><tr><th scope="col">Model</th>{measures.map(m => <th key={m.head} scope="col" title={m.tip}>{m.head}</th>)}<th scope="col" title="Longest answer it can write, in tokens">Longest answer</th><th scope="col" title="Kinds of input it can read">Reads</th><th scope="col" className="ml-board-x"><span className="sr-only">Remove</span></th></tr></thead>
        <tbody>{lab.lanes.map((l, i) => {
          const { cat, pub } = rows[i]
          const about = [
            l.effort ? `thinking ${effortLabel(l.effort).toLowerCase()}` : '', lab.prefs.pinned && policy.has(l.model) ? `held to ${cat?.pinnedProvider ?? 'your policy'}` : 'any allowed provider',
            pub?.toolUse === 'Yes' ? 'tools' : '', pub?.caching === 'Yes' ? 'caching' : '', pub?.noPromptTraining === 'Yes' ? 'no training on prompts' : ''
          ].filter(Boolean).join(', ')
          return (
            <tr key={l.laneId} onContextMenu={e => setMenu({ at: menuAt(e), laneId: l.laneId })}>
              <th scope="row"><span className="flex min-w-0 items-center gap-2.5"><Swatch color={seriesColor(i)} /><span className="min-w-0"><span className="block truncate" title={l.model}>{shortModel(l.model)}</span><span className="ml-about" title={about}>{about}</span></span></span></th>
              {measures.map(m => <Figure key={m.head} m={m} i={i} color={seriesColor(i)} />)}
              <td>{pub?.maxOutputTokens?.replace(' tokens', '') ?? '—'}</td>
              <td><span className="flex justify-end gap-1.5 text-tx2">{pub?.inputModalities?.toLowerCase().split(/[,\s]+/).filter(k => READS[k]).map(k => { const [Icon, word] = READS[k]; return <span key={k} title={`Reads ${word}`}><Icon size={15} strokeWidth={1.6} aria-label={word} /></span> }) ?? '—'}</span></td>
              <td className="ml-board-x">{lab.lanes.length > 2 ? <button type="button" className="icon-btn !h-6 !w-6" aria-label={`Remove ${shortModel(l.model)} from the comparison`} title="Remove" onClick={() => lab.removeLane(l.laneId)}><X size={14} strokeWidth={1.6} /></button> : null}</td>
            </tr>
          )
        })}</tbody>
      </table>
      <AddModel lab={lab} className="mt-2 block" />
      {menu ? <ModelMenu lab={lab} {...menu} onClose={() => setMenu(null)} /> : null}
    </Section>
  )
}

/** The compared models among every model with a published index: price against intelligence, and each field on its own. */
export function Published({ lab, start = false }: { lab: ModelLab; /** Before the first run: with the jobs Hermes gives to a model. */ start?: boolean }) {
  const names = lab.lanes.map(l => shortModel(l.model))
  const colors = lab.lanes.map((_, i) => seriesColor(i))
  const mine = lab.lanes.map(l => lab.catalog?.models.find(m => m.id === l.model))
  // Variants such as `:batch` are the same model at another price.
  const others = useMemo(() => (lab.catalog?.models ?? []).filter(m => !m.id.includes(':') && m.indexes), [lab.catalog]).filter(m => lab.canUse(m.id) && !lab.lanes.some(l => l.model === m.id))
  const market = others.flatMap((m): MarketPoint[] => { const x = blended(m), y = m.indexes?.intelligence; return x && y !== undefined ? [{ id: m.id, name: shortModel(m.id), x, y }] : [] })
  const full = lab.lanes.length >= MAX_LANES
  return (
    <div className="ml-start">
      <ModelBoard lab={lab} />
      <div className="ml-duo">
        <Section title="Intelligence against price" icon={ChartScatter} note={market.length ? `among ${market.length} others${lab.knowsAccount ? ' you can use' : ''}, dashed line: the best at each price${full ? '' : '. Click one to add it'}` : undefined}>
          <ValueMap yMax={100} yLabel="Intelligence index" xLabel="Price per million tokens, three in to one out" empty="OpenRouter's list has no index for these models." market={market} onPick={full ? undefined : id => lab.addLane(id)}
            points={mine.flatMap((m, i) => { const x = blended(m), y = m?.indexes?.intelligence; return x !== undefined && y !== undefined ? [{ key: lab.lanes[i].laneId, name: names[i], color: colors[i], x, y }] : [] })} />
        </Section>
        <Section title="By field" icon={SlidersHorizontal} actions={<Legend names={names} colors={colors} />}>
          <DotRows names={names} colors={colors} rows={FIELDS.map(([label, key]) => ({ label, values: mine.map(m => m?.indexes?.[key]), market: others.flatMap(m => m.indexes?.[key] ?? []) }))} />
        </Section>
      </div>
      {start ? <Jobs lab={lab} /> : null}
    </div>
  )
}

const JOB_ICONS: Record<string, LucideIcon> = {
  'harness-title': Tag, 'harness-approval': ShieldCheck, 'harness-memory': Database, 'harness-goal': Target, 'harness-specify': ListTodo, 'harness-decompose': Split, 'harness-compress': FoldVertical
}

/** The jobs Hermes gives to a model: what does each now, how that tested, and the best that was tried. */
function Jobs({ lab }: { lab: ModelLab }) {
  const all = useMemo(() => standings(lab.library?.runs ?? []), [lab.library])
  const score = (s: Standing | undefined, name: string, none: string) => (
    <td>
      <span className="flex items-baseline justify-between gap-3"><span className="min-w-0 truncate font-sans" title={s?.model}>{name}</span><span className={s ? 'font-semibold' : 'font-sans text-tx3'}>{s?.score?.toFixed(1) ?? none}</span></span>
      <span className="ml-cellbar" aria-hidden>{s?.score === undefined ? null : <i style={{ width: `${s.score * 10}%`, background: 'var(--tx3)' }} />}</span>
    </td>
  )
  return (
    <Section title="Test a Hermes job" icon={Workflow} note="Hermes's own instructions, scored toward the job's route" className="ml-board-card">
      <table className="ml-board ml-board-jobs">
        <thead><tr><th scope="col">Job</th><th scope="col">Test</th><th scope="col">Set now</th><th scope="col" title="How the model that is set now scored, out of 10">Its score</th><th scope="col" title="Highest average score of any model tested, out of 10">Best tested</th><th scope="col"><span className="sr-only">Load</span></th></tr></thead>
        <tbody>{ARENA_PROMPT_FAMILIES.flatMap(f => f.prompts).filter(p => p.route).map(p => {
          const Icon = JOB_ICONS[p.id] ?? Workflow
          const set = lab.library?.routes.find(r => r.route === p.route)
          const here = all.filter(s => s.route === p.route && s.score !== undefined) // best first
          const own = here.find(s => s.model === set?.model && s.effort === (set?.effort ?? 'default')) ?? here.find(s => s.model === set?.model)
          return (
            <tr key={p.id} aria-selected={lab.testId === p.id}>
              <th scope="row"><span className="flex min-w-0 items-center gap-2.5"><Icon size={16} strokeWidth={1.6} aria-hidden className="shrink-0 text-tx3" /><span className="truncate">{routeLabel(p.route!)}</span></span></th>
              <td className="truncate !font-sans" title={`${p.title}, ${p.difficulty.toLowerCase()}`}>{p.title}</td>
              <td className="truncate !font-sans" title={set && `${set.model}${set.effort ? `, ${effortLabel(set.effort).toLowerCase()}` : ''}`}>{set ? `${shortModel(set.model)}${set.effort ? `, ${effortLabel(set.effort).toLowerCase()}` : ''}` : 'the main agent\'s model'}</td>
              {score(own, own && own.effort !== (set?.effort ?? 'default') ? `at ${effortLabel(own.effort).toLowerCase()}` : '', 'not tested')}
              {score(here[0], here[0] ? shortModel(here[0].model) : '', '—')}
              <td><button type="button" className="btn btn-secondary !h-7 text-xs" aria-label={`Load the test for ${routeLabel(p.route!)}`} aria-pressed={lab.testId === p.id} onClick={() => lab.usePreset(p)}>{lab.testId === p.id ? 'Loaded' : 'Load'}</button></td>
            </tr>
          )
        })}</tbody>
      </table>
    </Section>
  )
}
