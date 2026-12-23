import { type CSSProperties, memo, type RefObject, useEffect, useMemo, useRef, useState } from 'react'
import { type ImperativePanelHandle, Panel, PanelGroup } from 'react-resizable-panels'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { AlertTriangle, ArrowLeftRight, ChartScatter, ChartSpline, Code2, Copy, ExternalLink, FileText, FlaskConical, Maximize2, NotebookPen, PanelTop, Play, RotateCcw, Scale, Send, SlidersHorizontal, Square, Table2 } from 'lucide-react'
import { GENERAL_ROUTE, JUDGE_CRITERIA, routeLabel } from '../../shared/modelLabRecord'
import { buildComparisonReportMarkdown, diffWords, explainArenaError, takeaway } from '../../shared/modelLabUtils'
import { shortModel } from '../chat/ModelMenus'
import { type MenuAt, menuAt } from '../ui/ContextMenu'
import { DragBar } from '../ui/DragBar'
import { GlassSelect } from '../ui/GlassSelect'
import { safeMarkdownUrl } from '../ui/LinkContextMenu'
import { Modal } from '../ui/Modal'
import { TerminalLoader, TerminalSpinner } from '../ui/TerminalLoader'
import { criterionRows, DotRows, fmtInt, fmtMs, fmtUsd, Legend, OutputOverTime, Scorecard, Section, Segmented, seriesColor, Swatch, useSize, ValueMap } from './ModelLabCharts'
import { Published } from './ModelLabModels'
import { AddModel, copy, ModelMenu, onOpenRouter, RunButton, Setup, toChat, unsaved } from './ModelLabSetup'
import { ResultsView, UsageView } from './ModelLabViews'
import { answered, effortLabel, type Lane, type ModelLab, toast, useLabAsk, useModelLab } from './useModelLab'

const ICON = { size: 14, strokeWidth: 1.6 } as const
const MD_COMPONENTS = {
  a: ({ node: _n, ...props }: any) => <a {...props} target="_blank" rel="noreferrer" />,
  img: ({ src, alt }: any) => (src ? <a href={src} target="_blank" rel="noreferrer">{alt || src}</a> : <span>{alt || ''}</span>)
}
// Three answers stream side by side: only the one that grew is parsed again.
const AnswerText = memo(function AnswerText({ text, raw }: { text: string; raw: boolean }) {
  return raw
    ? <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-tx">{text}</pre>
    : <div className="prose-hw max-w-none"><Markdown remarkPlugins={[remarkGfm]} urlTransform={safeMarkdownUrl} components={MD_COMPONENTS}>{text}</Markdown></div>
})

// ---------------------------------------------------------------- Answers

function AnswerColumn({ lab, lane, index, onExpand }: { lab: ModelLab; lane: Lane; index: number; onExpand(): void }) {
  const [raw, setRaw] = useState(false)
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const name = lab.names[index]
  const running = lane.status === 'running'
  const ms = running && lane.startedAt ? Math.max(0, lab.now - lane.startedAt) : lane.elapsedMs
  const error = lane.error ? explainArenaError(lane.error) : null
  const facts = [ms !== undefined ? fmtMs(ms) : '', lane.costUsd !== undefined ? fmtUsd(lane.costUsd) : '', lane.completionTokens !== undefined ? `${fmtInt(lane.completionTokens)} tokens` : ''].filter(Boolean)
  const wait = unsaved(lab, lane)
  const again = <button type="button" className="btn btn-secondary self-start" disabled={!lab.prompt.trim() || wait} title={wait ? 'When the others have finished' : undefined} onClick={() => void lab.launch(lane.laneId)}><RotateCcw {...ICON} />Run it again</button>
  return (
    <article className="ml-answer" aria-label={`Answer of ${name}`} style={{ '--ml-series': seriesColor(index) } as CSSProperties}>
      <header onContextMenu={e => setMenu(menuAt(e))}>
        <div className="flex min-w-0 basis-full items-center gap-2"><Swatch color={seriesColor(index)} /><h3 className="min-w-0 flex-1 truncate" title={lane.model}>{name}</h3>
        {lane.score ? <span className="ml-score" title={`Judge's score: ${lane.score.overall.toFixed(1)} of 10`}>{lane.score.overall.toFixed(1)}</span> : null}</div>
        <p className="num truncate" title={[...facts, lane.provider, lane.policyPinned?.length ? `held to ${lane.policyPinned.join(', ')}` : 'any allowed provider'].filter(Boolean).join(' · ')}>{facts.join(' · ') || 'Not run yet'}{lane.provider ? <span className="font-sans"> · {lane.provider}</span> : null}</p>
        <div className="flex shrink-0 items-center">
          {running
            ? <button type="button" className="icon-btn hover:!text-rk" aria-label={`Stop ${name}`} title="Stop" onClick={() => lab.stop(lane.laneId)}><Square size={13} strokeWidth={1.8} /></button>
            : <button type="button" className="icon-btn" aria-label={`Run ${name} again`} title={wait ? 'Run it again when the others have finished' : lane.status === 'idle' ? 'Run only this model' : 'Run it again'} disabled={!lab.prompt.trim() || wait} onClick={() => void lab.launch(lane.laneId)}>{lane.status === 'idle' ? <Play {...ICON} /> : <RotateCcw {...ICON} />}</button>}
          {lane.text ? <>
            <button type="button" className="icon-btn" aria-pressed={raw} aria-label={raw ? 'Show formatted text' : 'Show source text'} title={raw ? 'Show formatted text' : 'Show source text'} onClick={() => setRaw(r => !r)}>{raw ? <FileText {...ICON} /> : <Code2 {...ICON} />}</button>
            <button type="button" className="icon-btn" aria-label={`Copy the answer of ${name}`} title="Copy" onClick={() => copy(lane.text, 'Copied the answer')}><Copy {...ICON} /></button>
            <button type="button" className="icon-btn" aria-label={`Add the answer of ${name} to the message`} title="Add to the message" onClick={() => toChat(lane.text)}><Send {...ICON} /></button>
            <button type="button" className="icon-btn" aria-label={`Open the answer of ${name} in a reader`} title="Open in a reader" onClick={onExpand}><Maximize2 {...ICON} /></button>
          </> : null}
        </div>
      </header>
      <div className="ml-answer-body">
        {running && !lane.text ? <TerminalLoader label={lane.reasoning ? `Thinking (${fmtInt(lane.reasoning.length)} characters)` : `Waiting for ${name}`} metric={fmtMs(ms)} /> : null}
        {running && !lane.text && lane.reasoning ? <p className="mt-3 whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-tx3">{lane.reasoning.slice(-600)}</p> : null}
        {error ? (
          <div role="alert" className="ml-note" data-tone="rk"><AlertTriangle {...ICON} className="mt-0.5 shrink-0 text-rk" />
            <div className="flex min-w-0 flex-col gap-1.5"><p className="font-semibold text-tx">{error.headline}</p><p className="break-words text-tx2">{error.detail}</p>{error.hint ? <p className="text-tx3">{error.hint}</p> : null}{again}</div>
          </div>
        ) : null}
        {lane.status === 'done' && !lane.text.trim() ? (
          <div role="status" className="ml-note" data-tone="ng"><AlertTriangle {...ICON} className="mt-0.5 shrink-0 text-ng" />
            <div className="flex min-w-0 flex-col gap-1.5"><p className="font-semibold text-tx">It finished without an answer</p>
              <p className="text-tx2">{lane.reasoningTokens || lane.reasoning ? `All ${fmtInt(lane.completionTokens ?? lane.reasoningTokens)} output tokens went into thinking. Lower its thinking level and run it again.` : 'The provider closed the stream with no text.'}</p>{again}</div>
          </div>
        ) : null}
        {lane.reasoning && !(running && !lane.text) ? (
          <details className="ml-thinking"><summary>Thinking, {lane.reasoningTokens ? `${fmtInt(lane.reasoningTokens)} tokens` : `${fmtInt(lane.reasoning.length)} characters`}</summary><pre>{lane.reasoning}</pre></details>
        ) : null}
        {lane.text ? <AnswerText text={lane.text} raw={raw} /> : lane.status === 'idle' ? <div className="ml-empty"><div className="flex flex-col items-center gap-3"><p>This model has not answered this prompt.</p><button type="button" className="btn btn-secondary" disabled={!lab.prompt.trim()} onClick={() => void lab.launch(lane.laneId)}><Play {...ICON} />Run only this model</button></div></div> : null}
      </div>
      {menu ? <ModelMenu lab={lab} laneId={lane.laneId} at={menu} onClose={() => setMenu(null)} onRead={onExpand} /> : null}
    </article>
  )
}

// ---------------------------------------------------------------- Analysis of the run

function JudgePanel({ lab }: { lab: ModelLab }) {
  const { judging, shown } = lab
  const scored = lab.lanes.map((l, i) => ({ l, i })).filter(x => x.l.score).sort((a, b) => b.l.score!.overall - a.l.score!.overall)
  if (judging.lane?.status === 'running') return <div className="p-4"><TerminalLoader label={`${shortModel(judging.lane.model)} is judging the answers`} metric={fmtMs(judging.lane.startedAt ? lab.now - judging.lane.startedAt : 0)} /></div>
  return (
    <div className="ml-judge">
      {judging.error ? <div role="alert" className="ml-note" data-tone="rk"><AlertTriangle {...ICON} className="mt-0.5 shrink-0 text-rk" /><div className="min-w-0"><p className="text-tx">{judging.error}</p>{judging.lane?.text ? <pre className="mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap break-words font-mono text-xs text-tx3">{judging.lane.text}</pre> : null}</div></div> : null}
      {scored.length ? <>
        <div className="ml-verdict">
          {shown?.judge?.verdict ? <p className="text-base text-tx">{shown.judge.verdict}</p> : null}
          {shown?.judge?.differences?.map(d => <p key={d}>{d}</p>)}
          {shown?.judge ? <p className="text-xs text-tx3">Scored by {shortModel(shown.judge.model)}{shown.judge.effort ? ` at ${effortLabel(shown.judge.effort).toLowerCase()} thinking` : ''}{shown.judge.costUsd !== undefined ? ` for ${fmtUsd(shown.judge.costUsd)}` : ''}. It saw the answers in random order, without model names.{shown.judge.contestant ? ' It also answered, so its score of itself is weak evidence.' : ''}</p> : null}
        </div>
        <ol className="ml-ranks">{scored.map(({ l, i }) => (
          <li key={l.laneId}>
            <span className="ml-score">{l.score!.overall.toFixed(1)}</span>
            <div className="min-w-0"><p className="flex items-center gap-2 font-semibold text-tx"><Swatch color={seriesColor(i)} /><span className="truncate">{lab.names[i]}</span></p>
              {l.score!.strength ? <p><span className="text-ps">Strong: </span>{l.score!.strength}</p> : null}
              {l.score!.weakness ? <p><span className="text-ng">Weak: </span>{l.score!.weakness}</p> : null}
            </div>
          </li>
        ))}</ol>
      </> : judging.error ? null : <p className="ml-empty">{lab.lanes.filter(answered).length < 2 ? 'The judge needs two finished answers.' : 'These answers have no scores yet.'}</p>}
    </div>
  )
}

function DiffPanel({ lab }: { lab: ModelLab }) {
  const [pair, setPair] = useState<[string, string] | null>(null)
  const [mode, setMode] = useState<'lines' | 'words'>('lines')
  const has = (id?: string) => lab.lanes.some(l => l.laneId === id)
  const a = has(pair?.[0]) ? pair![0] : lab.lanes[0].laneId
  const b = has(pair?.[1]) && pair![1] !== a ? pair![1] : lab.lanes.find(l => l.laneId !== a)!.laneId
  const [textA, textB] = [a, b].map(id => lab.lanes.find(l => l.laneId === id)!.text)
  const diff = useMemo(() => (textA && textB && !lab.running ? diffWords(textA, textB, mode) : null), [textA, textB, mode, lab.running])
  const options = lab.lanes.map((l, i) => ({ value: l.laneId, label: lab.names[i] }))
  const side = (skip: 'add' | 'del', tone: string) => <div className="ml-diff-side">{diff!.parts.filter(p => p.kind !== skip).map((p, i) => <span key={i} className={p.kind === 'same' ? '' : tone}>{p.value}</span>)}</div>
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-2 text-xs text-tx2">
        <GlassSelect label="First answer" value={a} options={options} onChange={v => setPair([v, v === b ? a : b])} className="w-56" />
        <button type="button" className="icon-btn" aria-label="Swap the two answers" title="Swap" onClick={() => setPair([b, a])}><ArrowLeftRight {...ICON} /></button>
        <GlassSelect label="Second answer" value={b} options={options} onChange={v => setPair([v === a ? b : a, v])} className="w-56" />
        <Segmented<'lines' | 'words'> label="Compare by" value={mode} options={[['lines', 'Lines'], ['words', 'Words']]} onChange={setMode} />
        {diff ? <span className="num">{diff.similarityPct}% the same, {fmtInt(diff.removedWords)} words only in the first, {fmtInt(diff.addedWords)} only in the second</span> : null}
      </div>
      {diff ? <div className="ml-diff">{side('add', 'ml-del')}{side('del', 'ml-add')}</div> : <p className="ml-empty">Both answers have to be finished.</p>}
    </div>
  )
}

function Charts({ lab }: { lab: ModelLab }) {
  const ran = lab.lanes.map((l, i) => ({ l, i })).filter(({ l }) => l.status !== 'idle')
  const names = ran.map(({ i }) => lab.names[i]), colors = ran.map(({ i }) => seriesColor(i))
  const judged = lab.lanes.some(l => l.score)
  const published = (l: Lane) => lab.catalog?.models.find(m => m.id === l.model)?.indexes?.intelligence
  const said = lab.running ? '' : takeaway(lab.lanes, l => lab.names[lab.lanes.findIndex(x => x.laneId === l.laneId)])
  return (
    <div className="ml-start">
      {said ? <p className="ml-takeaway">{said}</p> : null}
      <div className="ml-trio">
        <Section title="Output over time" icon={ChartSpline}>
          <OutputOverTime nowMs={Object.fromEntries(ran.filter(({ l }) => l.startedAt).map(({ l }) => [l.laneId, lab.now - l.startedAt!]))}
            lanes={ran.map(({ l }, k) => ({ key: l.laneId, name: names[k], color: colors[k], samples: l.samples ?? [], running: l.status === 'running', failed: l.status === 'error' }))} />
        </Section>
        <Section title="Quality against cost" icon={ChartScatter} note={judged ? undefined : 'published index until the answers are scored'}>
          <ValueMap yMax={judged ? 10 : 100} yLabel={judged ? "Judge's score" : 'Intelligence index'} xLabel="Cost of this answer" empty={lab.running ? 'Appears when the answers are finished.' : 'No score or no cost to place these answers by.'}
            points={ran.flatMap(({ l }, k) => { const q = judged ? l.score?.overall : published(l); return answered(l) && q !== undefined ? [{ key: l.laneId, name: names[k], color: colors[k], x: l.costUsd ?? 0, y: q }] : [] })} />
        </Section>
        <Section title="Judge's scores" icon={SlidersHorizontal} actions={judged ? <Legend names={names} colors={colors} /> : undefined}>
          <DotRows max={10} names={names} colors={colors} rows={criterionRows(ran.map(({ l }) => l))} empty={lab.judging.lane?.status === 'running' ? 'The judge is reading the answers.' : 'Appears when the answers are scored.'} />
        </Section>
      </div>
      <Section title="Figures" icon={Table2} note={ran.length > 1 ? 'the best of each column is marked, the others show by how much they trail' : undefined} className="ml-board-card">
        <Scorecard lanes={ran.map(({ l }, k) => ({ key: l.laneId, name: names[k], color: colors[k], score: l.score, totalMs: l.status === 'done' ? l.elapsedMs : undefined, firstWordMs: l.text ? l.ttftMs : undefined, tokensPerSec: l.tokensPerSec, costUsd: l.costUsd, tokensIn: l.promptTokens, tokensOut: l.completionTokens, tokensThinking: l.reasoningTokens, provider: l.provider }))} />
      </Section>
    </div>
  )
}

type Band = 'charts' | 'judge' | 'diff' | 'published'

/** Under this width the setup lies above the answers instead of beside them: the same panels, stacked by the stylesheet, so
 *  crossing it keeps the active text field, the scroll positions and the columns. */
const NARROW = 940
const SETUP_KEY = 'hermes-workstation:v1:model-lab-setup-px'
/** The setup's share of the tab for its width in pixels: a wider window gives its room to the answers, not to the form. */
const setupShare = (w: number): { min: number; now: number } => {
  const kept = Number(localStorage.getItem(SETUP_KEY)) || Math.min(440, Math.max(350, w * 0.23))
  const min = Math.min(45, (300 / w) * 100)
  return { min, now: Math.min(45, Math.max(min, (kept / w) * 100)) }
}
const toggle = (panel: ImperativePanelHandle | null) => (panel?.isCollapsed() ? panel.expand() : panel?.collapse())

function Compare({ lab, rail, setupHidden, onSetupHidden }: { lab: ModelLab; rail: RefObject<ImperativePanelHandle | null>; setupHidden: boolean; onSetupHidden(hidden: boolean): void }) {
  const [box, { w }] = useSize<HTMLDivElement>()
  const lower = useRef<ImperativePanelHandle>(null)
  const share = setupShare(w || 1)
  useEffect(() => { if (w >= NARROW && rail.current && !rail.current.isCollapsed()) rail.current.resize(setupShare(w).now) }, [w, rail])
  const keepWidth = (dragging: boolean) => {
    if (dragging || !rail.current || rail.current.isCollapsed()) return
    try { localStorage.setItem(SETUP_KEY, String(Math.round((rail.current.getSize() / 100) * w))) } catch { /* only a convenience */ }
  }
  const [lowerHidden, setLowerHidden] = useState(false)
  const [band, setBand] = useState<Band>('charts')
  const [reading, setReading] = useState<string | null>(null)
  const [noting, setNoting] = useState(false)
  const started = lab.lanes.some(l => l.status !== 'idle')
  const at = lab.lanes.findIndex(l => l.laneId === reading)
  const open = at >= 0 ? lab.lanes[at] : null
  const judgeBusy = lab.judging.lane?.status === 'running'

  const report = () => {
    const judge = lab.shown?.judge
    const savedAs = lab.saveState?.state === 'saved' && lab.library && lab.shown ? `${lab.library.dir}\\runs\\${lab.shown.id}.json` : undefined
    const lines = judge ? [judge.verdict ?? '', ...(judge.differences ?? []).map(d => `- ${d}`), ...lab.lanes.flatMap((l, i) => (l.score ? [`- ${lab.names[i]}: ${l.score.overall.toFixed(1)}/10 (${JUDGE_CRITERIA.filter(c => l.score![c] !== undefined).map(c => `${c} ${l.score![c]}`).join(', ')}). ${l.score.strength ?? ''} ${l.score.weakness ?? ''}`.trim()] : []))] : []
    return buildComparisonReportMarkdown({ prompt: lab.shown?.prompt ?? lab.prompt, system: lab.shown?.system, lanes: lab.lanes.filter(l => l.status !== 'idle'), judgeAnalysis: lines.filter(Boolean).join('\n'), judgeModel: judge && `${judge.model}${judge.effort ? `, ${judge.effort} thinking` : ''}`, savedAs })
  }
  const toNotes = async () => {
    setNoting(true)
    try {
      const saved = await window.vaultClip.save({ kind: 'chat', title: `Model Lab · ${lab.lanes.map(l => shortModel(l.model)).slice(0, 3).join(' vs ')}`, folder: 'AI & Models', text: report(), tags: ['model-lab', 'benchmark'] })
      toast(saved.ok ? 'Saved to Notes-Vault' : `It was not saved: ${saved.error || 'unknown error'}`)
    } catch (e) { toast(`It was not saved: ${String((e as Error)?.message ?? e)}`) } finally { setNoting(false) }
  }

  const setup = <Setup lab={lab} onOpen={id => void lab.openRun(id)} />
  const main = !started ? <div className="ml-main overflow-y-auto"><Published lab={lab} start /></div> : (
    <div className="ml-main">
      <PanelGroup direction="vertical" autoSaveId="model-lab-answers">
        <Panel id="answers" order={1} defaultSize={42} minSize={20}>
          <PanelGroup direction="horizontal">
            {lab.lanes.flatMap((l, i) => [
              ...(i ? [<DragBar key={`bar-${l.laneId}`} label={`Resize the answers of ${lab.names[i - 1]} and ${lab.names[i]}`} />] : []),
              <Panel key={l.laneId} id={l.laneId} order={i + 1} minSize={12}><AnswerColumn lab={lab} lane={l} index={i} onExpand={() => setReading(l.laneId)} /></Panel>
            ])}
          </PanelGroup>
        </Panel>
        <DragBar row label="Resize answers and analysis" grip={{ points: lowerHidden ? 'up' : 'down', hidden: lowerHidden, label: `${lowerHidden ? 'Show' : 'Hide'} the analysis`, title: `${lowerHidden ? 'Show' : 'Hide'} the analysis`, onToggle: () => toggle(lower.current) }} />
        <Panel ref={lower} id="analysis" order={2} defaultSize={58} minSize={16} collapsible collapsedSize={0} onCollapse={() => setLowerHidden(true)} onExpand={() => setLowerHidden(false)}>
          <div className="flex h-full min-h-0 flex-col" inert={lowerHidden}>
          <div className="ml-band">
            <Segmented<Band> label="Analysis" value={band} onChange={setBand} options={[['charts', 'Charts'], ['judge', 'Judge'], ['diff', 'Differences'], ['published', 'Published figures']]} />
            <span className="flex min-w-0 flex-1 items-center gap-2 truncate text-xs text-tx3" role="status">
              {judgeBusy ? <><TerminalSpinner size={14} loop="crystal" />{shortModel(lab.judging.lane!.model)} is scoring</> : lab.judging.error ? <button type="button" className="text-ng hover:underline" onClick={() => setBand('judge')}>Scoring did not work</button>
                : lab.saveState?.state === 'failed' ? <span className="text-rk">Not saved: {lab.saveState.note}</span> : lab.saveState?.state === 'saving' ? 'Saving' : lab.saveState?.state === 'saved' ? <span className="truncate" title="In Results, and in the Model-Lab folder">Saved under {routeLabel(lab.shown?.route ?? GENERAL_ROUTE)}</span> : null}
            </span>
            {judgeBusy ? <button type="button" className="btn btn-quiet" onClick={() => lab.stop()}><Square size={12} strokeWidth={2} />Stop scoring</button> : null}
            {!lab.busy && lab.lanes.filter(answered).length > 1 ? <button type="button" className="btn btn-quiet" onClick={() => void lab.score()}><Scale {...ICON} />{lab.lanes.some(l => l.score) ? 'Score again' : 'Score the answers'}</button> : null}
            {!lab.running ? <>
              <button type="button" className="btn btn-quiet" onClick={() => copy(report(), 'Copied the report')}><Copy {...ICON} />Copy report</button>
              <button type="button" className="btn btn-quiet" disabled={noting} onClick={() => void toNotes()}><NotebookPen {...ICON} />Save to Notes</button>
            </> : null}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {band === 'charts' ? <Charts lab={lab} /> : band === 'judge' ? <JudgePanel lab={lab} /> : band === 'diff' ? lab.lanes.length > 1 ? <DiffPanel lab={lab} /> : <p className="ml-empty">Two answers are needed.</p> : <Published lab={lab} />}
          </div>
          </div>
        </Panel>
      </PanelGroup>
    </div>
  )

  return (
    <div ref={box} className="ml-compare" data-narrow={w < NARROW || undefined}>
      {!w ? null : (
        <PanelGroup direction="horizontal">
          <Panel ref={rail} id="setup" order={1} defaultSize={share.now} minSize={share.min} maxSize={45} collapsible collapsedSize={0} onCollapse={() => onSetupHidden(true)} onExpand={() => onSetupHidden(false)}>
            <div className="h-full" inert={setupHidden}>{setup}</div>
          </Panel>
          <DragBar label="Resize the setup" onDragging={keepWidth} grip={{ points: setupHidden ? 'right' : 'left', hidden: setupHidden, label: `${setupHidden ? 'Show' : 'Hide'} the setup`, title: `${setupHidden ? 'Show' : 'Hide'} the setup`, onToggle: () => toggle(rail.current) }} />
          <Panel id="main" order={2} minSize={40}>{main}</Panel>
        </PanelGroup>
      )}
      {open ? (
        <Modal title={lab.names[at]} subtitle={[fmtMs(open.elapsedMs), fmtUsd(open.costUsd), `${fmtInt(open.completionTokens)} tokens`].filter(s => !s.startsWith('—')).join(' · ')} icon={<FlaskConical size={15} strokeWidth={1.6} />}
          widthClass="w-[min(900px,92vw)]" closeOnBackdrop onClose={() => setReading(null)}
          footer={<div className="flex w-full justify-end gap-2">
            <button type="button" className="btn btn-secondary" onClick={() => copy(open.text, 'Copied the answer')}><Copy {...ICON} />Copy</button>
            <button type="button" className="btn btn-primary" onClick={() => { toChat(open.text); setReading(null) }}><Send {...ICON} />Add to the message</button>
          </div>}>
          <div className="max-h-[70vh] overflow-y-auto pr-1 text-sm leading-relaxed"><AnswerText text={open.text} raw={false} /></div>
        </Modal>
      ) : null}
    </div>
  )
}

// ---------------------------------------------------------------- Tab

type View = 'compare' | 'results' | 'usage'

export function ModelLabTab() {
  const lab = useModelLab()
  const [view, setView] = useState<View>('compare')
  const [setupHidden, setSetupHidden] = useState(false)
  const rail = useRef<ImperativePanelHandle>(null)
  const count = lab.library?.runs.length
  const ask = useLabAsk(s => s.asks[0])
  useEffect(() => {
    if (!ask) return
    useLabAsk.setState(s => ({ asks: s.asks.slice(1) })) // one at a time: a run after a prompt has to see that prompt
    setView(ask.action === 'results' || ask.action === 'usage' ? ask.action : 'compare')
    if (ask.action === 'prompt') lab.setPrompt(ask.text ?? '')
    if (ask.action === 'stop') lab.stop()
    if (ask.action === 'run') { if (lab.running) toast('A comparison is running already'); else if (lab.prompt.trim()) void lab.launch(); else toast('Write a prompt or choose a test first') }
  }, [ask, lab])
  return (
    <div className="ml" data-model-lab>
      <div className="ml-bar">
        {view === 'compare' ? <button type="button" className="icon-btn ml-narrow" aria-pressed={!setupHidden} aria-label={setupHidden ? 'Show the setup' : 'Hide the setup'} title={setupHidden ? 'Show the setup' : 'Hide the setup'} onClick={() => toggle(rail.current)}><PanelTop {...ICON} /></button> : null}
        <Segmented<View> label="Model Lab view" value={view} onChange={setView} options={[['compare', 'Compare'], ['results', count ? `Results (${count})` : 'Results'], ['usage', 'Usage']]} />
        <span className="flex-1" />
        {view === 'compare' ? <>
          {setupHidden ? <><AddModel lab={lab} trigger="btn btn-secondary" className="inline-flex" /><RunButton lab={lab} /></> : null}
          <button type="button" className="btn btn-quiet" title="Open this comparison on openrouter.ai" onClick={() => onOpenRouter(lab.lanes.map(l => l.model))}><ExternalLink {...ICON} />OpenRouter</button>
        </> : null}
      </div>
      <div className={view === 'compare' ? 'contents' : 'hidden'}><Compare lab={lab} rail={rail} setupHidden={setupHidden} onSetupHidden={setSetupHidden} /></div>
      {view === 'results' ? <ResultsView lab={lab} onOpen={async id => { if (await lab.openRun(id)) setView('compare') }} onTest={route => { lab.setRoute(route); setView('compare') }} /> : null}
      {view === 'usage' ? <UsageView lab={lab} onTest={route => { lab.setRoute(route); setView('compare') }} onCompare={model => { if (!lab.lanes.some(l => l.model === model)) lab.addLane(model); setView('compare') }} /> : null}
    </div>
  )
}
