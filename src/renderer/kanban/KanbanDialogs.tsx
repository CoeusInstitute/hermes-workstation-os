import { ChevronRight, FolderOpen, X } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import {
  DEFAULT_BOARD, PRIORITIES, errorDetail, overrideCreateFields, slugifyBoardName,
  type BoardMeta, type KanbanTask, type StartLane, type TaskEstimate, type TaskModelOverride,
} from '../../shared/kanban'
import { ModelPicker, ThinkingPicker, shortModel, useModelCatalog } from '../chat/ModelMenus'
import { GlassSelect } from '../ui/GlassSelect'
import { Modal } from '../ui/Modal'
import { TerminalSpinner } from '../ui/TerminalLoader'
import { createCard } from './actions'
import { startTimes } from './KanbanMenus'
import { CardPicker, sizeText } from './TaskModal'
import { findTask, toast, useKanbanStore } from './useKanbanStore'

/** Text typed in a New card window that was closed without creating: it is there again the next time. */
let draft = { title: '', body: '' }

const WORKSPACES = [
  { value: '', label: 'What the board uses' },
  { value: 'scratch', label: 'An empty folder of its own' },
  { value: 'worktree', label: 'A git branch of its own' },
  { value: 'dir', label: 'Directly in a folder' },
]

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <div className="min-w-0"><p className="mb-1 text-xs text-tx2">{label}</p>{children}{hint ? <p className="mt-1 text-xs text-tx3">{hint}</p> : null}</div>
}

const Refused = ({ children }: { children: ReactNode }) => <p role="alert" className="float-card-rk rounded-md px-3 py-2 text-xs text-tx">{children}</p>

/** `initialLane` is any lane a "new card" can be asked for in. Todo is not a start of its own: a card is there because it
 *  waits on another, so that opens with "Waits on" in view. */
export function NewTaskModal({ initialLane, onClose }: { initialLane: string; onClose(): void }) {
  const boardName = useKanbanStore(s => s.boards.find(b => b.slug === s.boardSlug)?.name ?? s.boardSlug)
  const workdir = useKanbanStore(s => s.boards.find(b => b.slug === s.boardSlug)?.default_workdir)
  const labels = useKanbanStore(s => s.board?.tenants ?? [])
  const profiles = useKanbanStore(s => s.profiles)
  const settings = useKanbanStore(s => s.orchestration)
  const mainProvider = useModelCatalog(s => s.options?.provider)

  const [spoken] = useState(() => useKanbanStore.getState().newTaskTitle) // a card named by voice starts without the text kept from another
  const [title, setTitle] = useState(spoken || draft.title)
  const [body, setBody] = useState(spoken ? '' : draft.body)
  const [lane, setLane] = useState<StartLane>(initialLane === 'triage' || initialLane === 'scheduled' ? initialLane : 'ready')
  const [times] = useState(startTimes)
  /** '' = until user starts it, 'own' = the time in `wake`, else an index into `times`. */
  const [when, setWhen] = useState('')
  const [wake, setWake] = useState('')
  const [agent, setAgent] = useState<string | null>(null)
  const [priority, setPriority] = useState('0')
  const [more, setMore] = useState(initialLane === 'todo')
  const [parents, setParents] = useState<KanbanTask[]>([])
  const [label, setLabel] = useState('')
  const [workspace, setWorkspace] = useState('')
  const [folder, setFolder] = useState('')
  const [override, setOverride] = useState<TaskModelOverride>({ provider: null, model: null, effort: null })
  const [skills, setSkills] = useState('')
  const [minutes, setMinutes] = useState('')
  const [goal, setGoal] = useState(false)
  const [rounds, setRounds] = useState('')
  const [estimate, setEstimate] = useState<TaskEstimate | null>(null)
  const [busy, setBusy] = useState<'create' | 'estimate' | null>(null)
  const [error, setError] = useState<string | null>(null)

  const chosen = agent ?? settings?.resolved_default_assignee ?? ''
  const profile = profiles.find(p => p.name === chosen)
  const provider = override.provider ?? profile?.provider ?? mainProvider ?? 'openrouter'
  const type = (patch: Partial<typeof draft>) => { draft = { title, body, ...patch } }

  const submit = async () => {
    if (!title.trim() || busy) return
    if (lane === 'scheduled' && when === 'own' && !wake) { setError('Choose when it starts.'); return }
    const at = lane !== 'scheduled' || !when ? null : when === 'own' ? new Date(wake) : times[Number(when)].at
    if (at && at.getTime() <= Date.now()) { setError('That start time has passed.'); return }
    if (workspace === 'dir' && !folder.trim() && !workdir) { setError('Choose the folder the agent works in.'); return }
    setBusy('create')
    setError(null)
    try {
      await createCard({
        title: title.trim(), body: body.trim() || undefined, status: lane, wake_at: at?.toISOString(),
        // Hermes picks the agent when it plans, so an untouched choice is not sent for an idea.
        assignee: lane === 'triage' ? agent || undefined : chosen || undefined,
        priority: Number(priority), tenant: label.trim() || undefined, parents: parents.map(p => p.id),
        workspace_kind: workspace || undefined, workspace_path: folder.trim() || undefined,
        skills: skills.split(/[,\s]+/).filter(Boolean),
        max_runtime_seconds: Number(minutes) > 0 ? Math.round(Number(minutes) * 60) : undefined,
        goal_mode: goal, goal_max_turns: goal && Number(rounds) > 0 ? Math.round(Number(rounds)) : undefined,
        ...overrideCreateFields(override),
      })
      if (!spoken || draft.title === title) draft = { title: '', body: '' }
      onClose()
    } catch (err) {
      setError(errorDetail(err))
      // A card that exists but was not parked must be seen, not made a second time.
      void useKanbanStore.getState().refreshBoard(true)
    } finally {
      setBusy(null)
    }
  }
  const measure = async () => {
    setBusy('estimate')
    try { setEstimate(await window.kanban!.estimateNew({ title: title.trim(), body: body.trim() || undefined })) } catch (err) { setEstimate({ ok: false, reason: errorDetail(err) }) } finally { setBusy(null) }
  }

  const starts: [StartLane, string, string][] = [
    ['ready', 'Start now', parents.length ? 'As soon as the cards it waits on are done' : 'An agent takes it within a minute'],
    ['triage', 'Plan it first', settings?.auto_decompose === false ? 'Waits in Triage until you ask for a plan' : 'Hermes writes the plan, splits it if needed, then starts'],
    ['scheduled', 'Hold it', 'Until a time you set, or until you start it'],
  ]
  const keys = (e: React.KeyboardEvent) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void submit() } }

  return (
    <Modal title="New card" subtitle={boardName} onClose={onClose} widthClass="w-[min(680px,94vw)]" dataAttr={{ 'data-kanban-new': initialLane }}
      footer={
        <>
          <button type="button" className="btn btn-quiet mr-auto" disabled={!title.trim() || busy !== null} title="Hermes judges how big this is" onClick={() => void measure()}>{busy === 'estimate' ? <TerminalSpinner size={12} /> : null}Estimate size</button>
          <button type="button" className="btn btn-quiet" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={!title.trim() || busy !== null} title="Ctrl+Enter" onClick={() => void submit()}>{busy === 'create' ? <TerminalSpinner size={12} /> : null}{lane === 'ready' ? (parents.length ? 'Add card' : 'Start') : lane === 'triage' ? 'Send to planning' : 'Add on hold'}</button>
        </>
      }>
      <div className="-mr-2 max-h-[64vh] space-y-3.5 overflow-y-auto pr-2" onKeyDown={keys}>
        {error ? <Refused>{error}</Refused> : null}
        <Field label="What should get done?"><input autoFocus className="input !h-9 !py-0 text-sm" value={title} aria-label="What should get done?" onChange={e => { setTitle(e.target.value); type({ title: e.target.value }) }} /></Field>
        <Field label="Details"><textarea rows={5} className="input resize-y text-sm" value={body} aria-label="Details" placeholder="What the agent needs to know, and how to tell that it is done" onChange={e => { setBody(e.target.value); type({ body: e.target.value }) }} /></Field>
        {estimate ? <p className="float-card rounded-md px-3 py-2 text-xs text-tx2"><span className="font-medium text-tx">{sizeText(estimate)}</span>{estimate.ok && estimate.rationale ? `. ${estimate.rationale}` : null}</p> : null}

        <div role="radiogroup" aria-label="When does it start?" className="grid grid-cols-3 gap-2">
          {starts.map(([id, name, what]) => (
            <button key={id} type="button" role="radio" aria-checked={lane === id} className="kb-choice" onClick={() => setLane(id)}><span className="text-sm font-medium text-tx">{name}</span><span className="text-xs text-tx3">{what}</span></button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-3">
          {lane === 'scheduled' ? (
            <div className={`col-span-2 grid gap-3 ${when === 'own' ? 'grid-cols-2' : ''}`}>
              <Field label="Starts"><GlassSelect label="Starts" className="w-full" value={when} options={[{ value: '', label: 'When I start it' }, ...times.map((t, i) => ({ value: String(i), label: t.label })), { value: 'own', label: 'At a time I choose' }]} onChange={setWhen} /></Field>
              {when === 'own' ? <Field label="Date and time"><input type="datetime-local" className="input !h-[34px] !py-0 text-sm" value={wake} aria-label="Date and time" onChange={e => setWake(e.target.value)} /></Field> : null}
            </div>
          ) : null}
          <Field label="Agent">
            <GlassSelect label="Agent" className="w-full" value={lane === 'triage' && agent === null ? '' : chosen} options={[{ value: '', label: lane === 'triage' ? 'Hermes chooses' : 'None, it waits for one' }, ...profiles.map(p => ({ value: p.name, label: p.name }))]} onChange={setAgent} />
          </Field>
          <Field label="Priority"><GlassSelect label="Priority" className="w-full" value={priority} options={PRIORITIES.map(p => ({ value: String(p.value), label: p.label }))} onChange={setPriority} /></Field>
        </div>

        <button type="button" className="btn btn-quiet -ml-2" aria-expanded={more} onClick={() => setMore(!more)}><ChevronRight size={13} strokeWidth={1.7} className={`transition-transform ${more ? 'rotate-90' : ''}`} /> More options</button>
        {more ? (
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <div className="flex items-center justify-between"><p className="text-xs text-tx2">Waits on</p><CardPicker label="Add a card this one waits on" exclude={parents.map(p => p.id)} onPick={t => setParents([...parents, t])} /></div>
              {parents.length ? <div className="mt-1 flex flex-wrap gap-1.5">{parents.map(p => <button key={p.id} type="button" className="kb-chip max-w-full" title="Remove" onClick={() => setParents(parents.filter(x => x.id !== p.id))}><span className="truncate">{findTask(p.id)?.title ?? p.title}</span><X size={11} strokeWidth={1.8} className="shrink-0" /></button>)}</div>
                : <p className="text-xs text-tx3">Nothing. Add a card and this one starts when that one is done.</p>}
            </div>
            <Field label="Model"><ModelPicker value={override.model ?? ''} providerSlug={provider} title="Model for this card" placeholder={shortModel(profile?.model) || "The agent's own"} clearLabel="The agent's own model" allowCustom align="left" onError={toast} onSelect={id => setOverride({ ...override, provider: id ? provider : null, model: id || null })} /></Field>
            <Field label="Thinking"><ThinkingPicker model={override.model ?? profile?.model} providerSlug={provider} value={override.effort} title="Thinking level for this card" placeholder="The agent's own" trigger="input flex !h-8 w-full items-center !py-0 text-left text-sm hover:bg-sf3" onSelect={level => setOverride({ ...override, effort: level === override.effort ? null : level })} /></Field>
            <Field label="Works in"><GlassSelect label="Works in" className="w-full" value={workspace} options={WORKSPACES} onChange={setWorkspace} /></Field>
            <Field label="Folder">
              <div className="flex gap-1.5"><input className="input !h-[34px] !py-0 text-sm" value={folder} aria-label="Folder" placeholder={workdir ?? 'None'} onChange={e => setFolder(e.target.value)} />
                <button type="button" className="icon-btn !h-[34px] !w-[34px]" aria-label="Choose a folder" title="Choose a folder" onClick={() => void window.files.pickDirectory().then(p => { if (p) setFolder(p) })}><FolderOpen size={14} strokeWidth={1.6} /></button></div>
            </Field>
            <Field label="Label"><input className="input !h-[34px] !py-0 text-sm" list="kb-labels" value={label} aria-label="Label" placeholder="Such as infra" onChange={e => setLabel(e.target.value)} /><datalist id="kb-labels">{labels.map(l => <option key={l} value={l} />)}</datalist></Field>
            <Field label="Skills to load"><input className="input !h-[34px] !py-0 text-sm" value={skills} aria-label="Skills to load" placeholder="Names, separated by commas" onChange={e => setSkills(e.target.value)} /></Field>
            <Field label="Time limit in minutes"><input type="number" min={1} className="input !h-[34px] !py-0 text-sm" value={minutes} aria-label="Time limit in minutes" placeholder="None" onChange={e => setMinutes(e.target.value)} /></Field>
            <Field label="Most rounds"><input type="number" min={1} max={100} className="input !h-[34px] !py-0 text-sm disabled:opacity-60" value={rounds} disabled={!goal} aria-label="Most rounds" placeholder={goal ? 'The usual limit' : 'One'} onChange={e => setRounds(e.target.value)} /></Field>
            <label className="col-span-2 flex cursor-pointer items-center gap-2 text-sm text-tx"><input type="checkbox" className="h-4 w-4" checked={goal} onChange={e => setGoal(e.target.checked)} />Keep going, round after round, until the goal is met</label>
          </div>
        ) : null}
      </div>
    </Modal>
  )
}

export function BoardEditorModal({ mode, board, onClose }: { mode: 'create' | 'edit'; board?: BoardMeta | null; onClose(): void }) {
  const projects = useKanbanStore(s => s.projects)
  const { refreshMeta, setBoardSlug } = useKanbanStore.getState()
  const [name, setName] = useState(board?.name ?? '')
  const [slug, setSlug] = useState<string | null>(null)
  const [description, setDescription] = useState(board?.description ?? '')
  const [workdir, setWorkdir] = useState(board?.default_workdir ?? '')
  const [project, setProject] = useState(board?.project_id ? `${board.project_profile ?? ''}/${board.project_id}` : '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const finalSlug = board?.slug ?? slugifyBoardName(slug ?? name)

  const submit = async () => {
    if (!finalSlug) { setError('The name needs at least one letter or number.'); return }
    const [owner, id] = [project.slice(0, project.indexOf('/')), project.slice(project.indexOf('/') + 1)]
    const fields = { name: name.trim(), description: description.trim(), default_workdir: workdir.trim() }
    setSaving(true)
    setError(null)
    try {
      if (board) await window.kanban!.updateBoard(board.slug, { ...fields, project_id: project ? id : '', project_profile: project ? owner : '' })
      else await window.kanban!.createBoard({ ...fields, slug: finalSlug, default_workdir: fields.default_workdir || undefined, project_id: project ? id : undefined, project_profile: project ? owner || undefined : undefined })
      await refreshMeta()
      if (!board) setBoardSlug(finalSlug)
      toast(board ? 'Board saved' : `Created ${name.trim()}`)
      onClose()
    } catch (err) {
      setError(errorDetail(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal title={mode === 'create' ? 'New board' : 'Board settings'} subtitle={board?.name ?? 'A separate set of cards with its own folder and history'} onClose={onClose} widthClass="w-[min(520px,92vw)]" asForm onSubmit={() => { if (name.trim() && !saving) void submit() }}
      footer={<><button type="button" className="btn btn-quiet" onClick={onClose}>Cancel</button><button type="submit" className="btn btn-primary" disabled={saving || !name.trim()}>{saving ? <TerminalSpinner size={12} /> : null}{board ? 'Save' : 'Create board'}</button></>}>
      <div className="space-y-3.5">
        {error ? <Refused>{error}</Refused> : null}
        <Field label="Name"><input autoFocus className="input !h-9 !py-0 text-sm" value={name} aria-label="Name" onChange={e => setName(e.target.value)} /></Field>
        {board ? null : <Field label="Short name" hint="What agents and the command line call it. It cannot change later."><input className="input mono !h-[34px] !py-0 text-xs" value={slug ?? slugifyBoardName(name)} aria-label="Short name" onChange={e => setSlug(e.target.value)} /></Field>}
        <Field label="What it is for"><input className="input !h-[34px] !py-0 text-sm" value={description} aria-label="What it is for" onChange={e => setDescription(e.target.value)} /></Field>
        <Field label="Hermes project"><GlassSelect label="Hermes project" className="w-full" value={project} options={[{ value: '', label: 'None' }, ...projects.map(p => ({ value: `${p.profile}/${p.id}`, label: p.name, badge: p.profile }))]} onChange={setProject} /></Field>
        <Field label="Folder agents work in" hint="In a git repository each card gets a branch of its own.">
          <div className="flex gap-1.5"><input className="input !h-[34px] !py-0 text-sm" value={workdir} aria-label="Folder agents work in" placeholder="None: each card gets an empty folder" onChange={e => setWorkdir(e.target.value)} />
            <button type="button" className="icon-btn !h-[34px] !w-[34px]" aria-label="Choose a folder" title="Choose a folder" onClick={() => void window.files.pickDirectory().then(p => { if (p) setWorkdir(p) })}><FolderOpen size={14} strokeWidth={1.6} /></button></div>
        </Field>
      </div>
    </Modal>
  )
}

export function DeleteBoardModal({ board, onClose }: { board: BoardMeta; onClose(): void }) {
  const { refreshMeta, setBoardSlug } = useKanbanStore.getState()
  const [busy, setBusy] = useState(false)
  const archive = async () => {
    // Off this board first: its live updates hold the files that archiving has to move.
    const wasOpen = useKanbanStore.getState().boardSlug === board.slug
    setBusy(true)
    if (wasOpen) setBoardSlug(DEFAULT_BOARD)
    try {
      await window.kanban!.deleteBoard(board.slug)
      await refreshMeta()
      toast(`Archived ${board.name}`)
      onClose()
    } catch (err) {
      toast(`Not archived: ${errorDetail(err)}`)
      if (wasOpen) setBoardSlug(board.slug)
      setBusy(false)
    }
  }
  return (
    <Modal title={`Archive ${board.name}?`} subtitle={`${board.total} ${board.total === 1 ? 'card' : 'cards'}`} tone="danger" onClose={onClose} widthClass="w-[min(440px,92vw)]"
      footer={<><button type="button" className="btn btn-quiet" onClick={onClose}>Cancel</button><button type="button" className="btn btn-danger" disabled={busy} onClick={() => void archive()}>{busy ? <TerminalSpinner size={12} tone="danger" /> : null}Archive board</button></>}>
      <p className="text-sm text-tx2">The board leaves the list and its agents get no new work. Its cards and history stay on disk.</p>
    </Modal>
  )
}
