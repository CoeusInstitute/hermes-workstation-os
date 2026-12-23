import { type ComponentProps, useState } from 'react'
import { BookOpen, Brain, Check, ChevronDown, Copy, CopyPlus, ExternalLink, ListChecks, Maximize2, Play, Plus, RotateCcw, Scale, Send, Square, Trash2, X } from 'lucide-react'
import { GENERAL_ROUTE, ROUTE_CAPS, routeLabel, winnerOf } from '../../shared/modelLabRecord'
import { ARENA_PROMPT_FAMILIES } from '../../shared/modelLabUtils'
import { clampEffort } from '../chat/models'
import { ModelPicker, shortModel } from '../chat/ModelMenus'
import { usePromptLibrary } from '../chat/promptLibrary'
import { askAbout, askQuote } from '../../shared/askText'
import { AskRow, ContextMenu, type MenuAt, menuAt, MenuLine, MenuRow } from '../ui/ContextMenu'
import { GlassSelect } from '../ui/GlassSelect'
import { Menu } from '../ui/Menu'
import { fmtInt, seriesColor, Swatch } from './ModelLabCharts'
import { effortLabel, type Lane, MAX_LANES, type ModelLab, toast } from './useModelLab'
import { openWeb } from './useTabs'

const ICON = { size: 14, strokeWidth: 1.6 } as const
export const copy = (text: string, done: string) => void window.shell.copy(text).then(ok => toast(ok ? done : 'The clipboard did not accept it'), () => toast('The clipboard did not accept it'))
export const toChat = (text: string) => { window.dispatchEvent(new CustomEvent('hw:compose', { detail: { text, append: true } })); toast('Added to the message') }
export const onOpenRouter = (models: readonly string[]) => openWeb(`https://openrouter.ai/${models.length > 1 ? 'compare/' : ''}${models.map(m => m.split('/').map(encodeURIComponent).join('/')).join('/')}`)

export const when = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** Its answer is saved when the others end; run again before that and it would be lost. */
export const unsaved = (lab: ModelLab, lane: Lane) => lab.running && lane.status !== 'idle' && !/^stopped$/i.test(lane.error ?? '')

/** The thinking levels a model really offers. Nothing is shown for a model without any. */
export function EffortMenu({ lab, model, effort, onPick }: { lab: ModelLab; model: string; effort: string | null; onPick(effort: string | null): void }) {
  const efforts = lab.effortsOf(model)
  if (!efforts.length) return null
  const usual = lab.catalog?.models.find(m => m.id === model)?.defaultEffort
  const choices: Array<[string | null, string]> = [[null, `Default${usual ? ` (${effortLabel(usual)})` : ''}`], ...efforts.map((e): [string, string] => [e, effortLabel(e)])]
  return (
    <Menu align="right" width={200} title={`Thinking level for ${shortModel(model)}`} label={<span className="inline-flex items-center gap-1.5 text-xs"><Brain size={13} strokeWidth={1.6} />{effort ? effortLabel(effort) : 'Default'}</span>}>
      {close => <div className="py-1">{choices.map(([value, label]) => (
        <button key={label} type="button" role="menuitem" className="menu-item" aria-current={effort === value} onClick={() => { onPick(value); close() }}>
          <span className="flex-1">{label}</span>{effort === value ? <Check {...ICON} className="text-ac" /> : null}
        </button>
      ))}</div>}
    </Menu>
  )
}

const Picker = ({ value, className = '', ...rest }: { value: string } & Pick<ComponentProps<typeof ModelPicker>, 'title' | 'onSelect' | 'className'>) => (
  <ModelPicker {...rest} className={`block min-w-0 flex-1 ${className}`} align="left" value={value} providerSlug="openrouter" trigger="input flex h-8 w-full items-center gap-2 !py-1 text-left text-sm hover:bg-sf3"
    label={<><span className="num min-w-0 flex-1 truncate text-tx">{shortModel(value)}</span><ChevronDown {...ICON} className="shrink-0 text-tx3" /></>} />
)

/** Opens the model list at once; the model picked there joins the comparison. Gone when it is full. */
export function AddModel({ lab, trigger = 'ml-add-row', className = 'block' }: { lab: ModelLab; trigger?: string; className?: string }) {
  if (lab.lanes.length >= MAX_LANES) return null
  return <ModelPicker className={className} align="left" value={null} providerSlug="openrouter" title="Add a model to the comparison" onSelect={m => lab.addLane(m)} trigger={trigger} label={<><Plus {...ICON} />Add a model</>} />
}

/** Everything that can be done to one model of the comparison, at the pointer. */
export function ModelMenu({ lab, laneId, at, onClose, onRead }: { lab: ModelLab; laneId: string; at: MenuAt; onClose(): void; onRead?(): void }) {
  const lane = lab.lanes.find(l => l.laneId === laneId)
  if (!lane) return null
  const pick = (fn: () => void) => () => { onClose(); fn() }
  const { model, text } = lane
  return (
    <ContextMenu at={at} label={`Actions for ${shortModel(model)}`} onClose={onClose}>
      {lane.status === 'running' ? <MenuRow icon={Square} label="Stop" onPick={pick(() => lab.stop(laneId))} />
        : lab.prompt.trim() && !unsaved(lab, lane) ? <MenuRow icon={lane.status === 'idle' ? Play : RotateCcw} label={lane.status === 'idle' ? 'Run only this model' : 'Run it again'} onPick={pick(() => void lab.launch(laneId))} /> : null}
      {text ? <>
        <MenuRow icon={Copy} label="Copy the answer" onPick={pick(() => copy(text, 'Copied the answer'))} />
        <MenuRow icon={Send} label="Add the answer to the message" onPick={pick(() => toChat(text))} />
        {onRead ? <MenuRow icon={Maximize2} label="Open in a reader" onPick={pick(onRead)} /> : null}
      </> : null}
      <AskRow text={text ? askQuote(text, `${model} in Model Lab`) : askAbout(`the model ${model}`)} onClose={onClose} />
      <MenuLine />
      {lab.lanes.length < MAX_LANES ? <MenuRow icon={CopyPlus} label="Add it a second time" hint="to compare levels" onPick={pick(() => lab.addLane(model))} /> : null}
      <MenuRow icon={Scale} label="Use as the judge" current={lab.prefs.judge === model} onPick={pick(() => lab.setPref({ judge: model, judgeEffort: null }))} />
      <MenuRow icon={Copy} label="Copy the model's name" onPick={pick(() => copy(model, 'Copied the name'))} />
      <MenuRow icon={ExternalLink} label="Open on OpenRouter" onPick={pick(() => onOpenRouter([model]))} />
      {lab.lanes.length > 2 ? <><MenuLine /><MenuRow icon={Trash2} danger label="Remove" onPick={pick(() => lab.removeLane(laneId))} /></> : null}
    </ContextMenu>
  )
}

export const RunButton = ({ lab, className = '' }: { lab: ModelLab; className?: string }) => (lab.running
  ? <button type="button" className={`btn btn-danger ${className}`} onClick={() => lab.stop()}><Square size={12} strokeWidth={2} />Stop all</button>
  : <button type="button" className={`btn btn-primary ${className}`} disabled={!lab.prompt.trim()} title={lab.prompt.trim() ? 'Ctrl+Enter in the prompt' : 'Write a prompt or choose a test first'} onClick={() => void lab.launch()}><Play {...ICON} />Run {lab.lanes.length} models</button>)

export function Setup({ lab, onOpen }: { lab: ModelLab; onOpen(id: string): void }) {
  const [menu, setMenu] = useState<{ at: MenuAt; laneId: string } | null>(null)
  const saved = usePromptLibrary(s => s.prompts)
  const routes = lab.library?.routes ?? []
  const recent = lab.library?.runs.slice(0, 12) ?? []
  const current = routes.find(r => r.route === lab.route)
  const options = [{ value: GENERAL_ROUTE, label: 'No route, a general test' }, ...routes.map(r => ({ value: r.route, label: routeLabel(r.route), badge: shortModel(r.model) }))]
  if (!options.some(o => o.value === lab.route)) options.push({ value: lab.route, label: routeLabel(lab.route) })
  const offered = current && (!current.provider || current.provider === 'openrouter') && current.model.includes('/')
  // The baseline is what the route runs now, thinking level included, as far as the model offers that level.
  const efforts = offered ? lab.effortsOf(current.model) : []
  const level = current?.effort && efforts.length ? clampEffort(current.effort, efforts) : null
  const missing = offered && !lab.lanes.some(l => l.model === current.model && (l.effort ?? null) === level) ? current.model : null
  const tokens = Math.ceil((lab.prompt.trim().length + lab.system.trim().length) / 4)
  const test = ARENA_PROMPT_FAMILIES.flatMap(f => f.prompts).find(p => p.id === lab.testId)
  return (
    <aside className="ml-setup" aria-label="Set up the comparison">
      <div className="ml-setup-body">
        <div className="ml-field">
          <div className="flex items-center"><span className="label flex-1">Models</span><span className="num text-xs text-tx3">{lab.lanes.length} of {MAX_LANES}</span></div>
          {lab.lanes.map((l, i) => (
            <div key={l.laneId} className="flex items-center gap-1.5" onContextMenu={e => setMenu({ at: menuAt(e), laneId: l.laneId })}>
              <Swatch color={seriesColor(i)} />
              <Picker value={l.model} title={`Model ${i + 1}: ${l.model}`} onSelect={m => lab.setLane(l.laneId, { model: m })} />
              <EffortMenu lab={lab} model={l.model} effort={l.effort ?? null} onPick={effort => lab.setLane(l.laneId, { effort })} />
              {lab.lanes.length > 2 ? <button type="button" className="icon-btn !w-6" aria-label={`Remove ${shortModel(l.model)}`} title="Remove" onClick={() => lab.removeLane(l.laneId)}><X {...ICON} /></button> : null}
            </div>
          ))}
          {lab.lanes.filter(l => !lab.canUse(l.model)).map(l => <p key={l.laneId} role="status" className="text-xs text-ng">Your OpenRouter account allows no provider of {shortModel(l.model)}, so it cannot answer.</p>)}
          <AddModel lab={lab} />
          <label className="ml-check"><input type="checkbox" checked={lab.prefs.pinned} onChange={e => lab.setPref({ pinned: e.target.checked })} />Use the providers your routing policy names</label>
        </div>

        <div className="ml-field">
          <span className="label">Judge</span>
          <div className="flex items-center gap-1.5">
            <Picker value={lab.prefs.judge} title={`Model that scores the answers: ${lab.prefs.judge}`} onSelect={m => lab.setPref({ judge: m, judgeEffort: null })} />
            <EffortMenu lab={lab} model={lab.prefs.judge} effort={lab.prefs.judgeEffort} onPick={judgeEffort => lab.setPref({ judgeEffort })} />
          </div>
          <label className="ml-check"><input type="checkbox" checked={lab.prefs.autoJudge} onChange={e => lab.setPref({ autoJudge: e.target.checked })} />Score every comparison when it ends</label>
        </div>

        <div className="ml-field">
          <div className="flex items-center gap-1.5">
            <span className="label flex-1">Prompt</span>
            <Menu align="left" width={400} title="Choose a test" icon={<ListChecks {...ICON} />} label={<span className="text-xs">Tests</span>}>
              {close => <div className="pb-1">{ARENA_PROMPT_FAMILIES.map(f => (
                <div key={f.id}>
                  <div className="px-2.5 pb-1 pt-3"><div className="text-xs font-semibold text-tx">{f.label}</div><div className="text-xs text-tx3">{f.description}</div></div>
                  {f.prompts.map(p => (
                    <button key={p.id} type="button" role="menuitem" className="menu-item !py-1.5" aria-current={p.id === lab.testId} onClick={() => { lab.usePreset(p); close() }}>
                      <span className="min-w-0 flex-1 truncate">{p.title}</span><span className="shrink-0 text-xs text-tx3">{p.difficulty}</span>
                    </button>
                  ))}
                </div>
              ))}</div>}
            </Menu>
            <Menu align="left" width={340} title="Insert a saved prompt from your Prompt Library" icon={<BookOpen {...ICON} />} label={<span className="text-xs">Library</span>}>
              {close => <div className="py-1">{saved.length ? saved.map(p => (
                <button key={p.id} type="button" role="menuitem" className="menu-item !block" onClick={() => { lab.setPrompt(p.text); close() }}>
                  <span className="block truncate text-tx">{p.title}</span><span className="block truncate text-xs text-tx3">{p.text.replace(/\s+/g, ' ').slice(0, 95)}</span>
                </button>
              )) : <p className="px-2.5 py-2 text-xs text-tx2">No saved prompts yet. Save one from the message field's library.</p>}</div>}
            </Menu>
          </div>
          <textarea className="input ml-prompt" aria-label="Shared test prompt" placeholder="Ask every model the same thing, or choose a test." value={lab.prompt} spellCheck
            onChange={e => lab.setPrompt(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !lab.running) { e.preventDefault(); void lab.launch() } }} />
          <div className="flex items-center gap-2 text-xs text-tx3">
            <span className="min-w-0 flex-1 truncate" title={test?.title}>{test ? `${test.title}, ${test.difficulty.toLowerCase()}` : 'Your own prompt'}</span>
            <span className="num shrink-0">about {fmtInt(tokens)} tokens</span>
            {lab.prompt || lab.system ? <button type="button" className="icon-btn !h-5 !w-5" aria-label="Clear the prompt" title="Clear the prompt" onClick={() => { lab.setPrompt(''); lab.setSystem(''); lab.setRoute(GENERAL_ROUTE) }}><X size={13} strokeWidth={1.6} /></button> : null}
          </div>
          <label className="block"><span className="mb-1 block text-xs text-tx2">System instruction</span>
            <textarea className="input ml-system" aria-label="System instruction" placeholder="None" value={lab.system} onChange={e => lab.setSystem(e.target.value)} />
          </label>
          <span className="text-xs text-tx2">Counts toward</span>
          <GlassSelect label="Hermes route this test counts toward" value={lab.route} options={options} onChange={lab.setRoute} className="w-full" />
          {ROUTE_CAPS[lab.route] ? <p className="text-xs text-tx3">Hermes allows {ROUTE_CAPS[lab.route]} output tokens here, thinking included. The lab sets no limit.</p> : null}
          {missing ? <button type="button" className="btn btn-secondary min-w-0 max-w-full self-start" title={`Adds ${missing}, the model this route runs on`} onClick={() => lab.addLane(missing, level)}><Plus {...ICON} /><span className="truncate">Include what is set now: {shortModel(missing)}{level ? `, ${effortLabel(level).toLowerCase()}` : ''}</span></button> : null}
        </div>

        <div className="ml-setup-run"><RunButton lab={lab} className="w-full !h-9" /></div>

        {recent.length ? (
          <div className="ml-field !gap-1">
            <span className="label pb-1">Recent</span>
            {recent.map(r => {
              const won = winnerOf(r)
              return (
                <button key={r.id} type="button" className="row -mx-2 !h-auto !py-1.5 text-left" aria-current={r.id === lab.shown?.id} title={`Open this comparison of ${r.results.map(x => shortModel(x.model)).join(', ')}`} onClick={() => onOpen(r.id)}>
                  <span className="min-w-0 flex-1"><span className="block truncate text-tx">{r.title}</span>
                    <span className="block truncate text-xs text-tx3">{won ? `${shortModel(won.model)} won` : r.results.some(x => x.score) ? 'A tie' : 'Not scored'}, {when(r.at)}</span></span>
                  {won ? <span className="num shrink-0 text-sm font-semibold text-tx">{won.score!.overall.toFixed(1)}</span> : null}
                </button>
              )
            })}
          </div>
        ) : null}
      </div>
      {menu ? <ModelMenu lab={lab} {...menu} onClose={() => setMenu(null)} /> : null}
    </aside>
  )
}
