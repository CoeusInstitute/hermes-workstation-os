import { Check, ChevronDown, ChevronRight, CircleDashed, FileText, Gavel, HeartPulse, History, Hourglass, Info, ListChecks, Pause, Pencil, Play, Plus, Repeat, ShieldCheck, Target, Trash2, X } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useTwoClick } from '../ui/twoClick'
import { type ControlAction, type GoalDetails, type RowControl, type StandingRow, criterionAdd, criterionClear, criterionRemove, goalEdit, standingRows } from './standing'
import { useChatStore } from './ChatContext'

const FOLD = 'hermes-workstation:v1:standing-folded'
const KIND_ICON = { goal: Target, loop: Repeat, heartbeat: HeartPulse }
const CONTROL_ICON = { pause: Pause, play: Play, clear: X }
const FACT_ICON = { why: Info, verdict: Gavel, wait: Hourglass, turns: History }
const DETAILS_ID = 'standing-goal-details'
type Act = (action: ControlAction, args?: { text?: string; index?: number; expected_title?: string }) => Promise<boolean>

const Heading = ({ icon: Icon, children, trailing }: { icon: typeof Info; children: ReactNode; trailing?: ReactNode }) => (
  <div className="flex min-h-6 items-center gap-2 px-2 pt-1.5">
    <Icon size={12} strokeWidth={1.5} className="shrink-0 text-tx3" aria-hidden />
    <span className="label min-w-0 flex-1 truncate">{children}</span>
    {trailing}
  </div>
)

/** A goal unfolded under its row: all its text, why it stands as it does, its criteria (added, removed and cleared here, as Desktop's goal card does)
 *  and, read-only, Hermes's contract and quality gates (`session.control` refuses to change those). At most about 12 rows high, then it scrolls. */
function GoalDetailsView({ details, busy, two, act, onRenamed }: { details: GoalDetails; busy: boolean; two: ReturnType<typeof useTwoClick>; act: Act; onRenamed?: (title: string) => void }) {
  const [draft, setDraft] = useState('')
  const [hint, setHint] = useState('')
  const [editing, setEditing] = useState(false)
  const [titleDraft, setTitleDraft] = useState(details.text)
  const [editHint, setEditHint] = useState('')
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => { setTitleDraft(details.text); setEditing(false); setEditHint('') }, [details.text])
  const saveTitle = async () => {
    if (busy) return
    const call = goalEdit(titleDraft, details.text)
    if ('refusal' in call) { setEditHint(call.refusal); return }
    setEditHint('')
    if (await act(call.action, call.args)) {
      setEditing(false)
      onRenamed?.(call.args.text)
    }
  }
  const add = async () => {
    if (busy) return
    const call = criterionAdd(draft, details.criteria)
    if ('refusal' in call) { setHint(call.refusal); return }
    setHint('')
    if (await act(call.action, call.args)) setDraft('')
    field.current?.focus() // several can be typed one after the other
  }
  const iconBtn = 'icon-btn !h-6 !w-6 shrink-0'
  const clearArmed = two.armed === 'criteria:clear'
  return (
    <div id={DETAILS_ID} className="max-h-80 overflow-y-auto pb-1">
      {editing ? (
        <>
          <div className="row">
            <input className="input min-w-0 flex-1 !py-1 text-xs" value={titleDraft} aria-label="Edit goal objective" placeholder="Goal objective" title="Edit this goal's objective in place without starting a new turn. Enter saves, Esc cancels."
              autoFocus
              onChange={e => { setTitleDraft(e.target.value); setEditHint('') }}
              onKeyDown={e => {
                if (e.key === 'Escape') { e.preventDefault(); setEditing(false); setTitleDraft(details.text); setEditHint('') }
                else if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void saveTitle() }
              }} />
            <button type="button" className={iconBtn} disabled={busy || !titleDraft.trim()} aria-label="Save goal objective" title="Save updated goal objective (Enter)" onClick={() => void saveTitle()}><Check size={13} strokeWidth={1.5} /></button>
            <button type="button" className={iconBtn} disabled={busy} aria-label="Cancel goal edit" title="Cancel editing (Esc)" onClick={() => { setEditing(false); setTitleDraft(details.text); setEditHint('') }}><X size={13} strokeWidth={1.5} /></button>
          </div>
          {editHint ? <p role="alert" className="px-2 pb-1 text-xs text-rk">{editHint}</p> : null}
        </>
      ) : (
        <div className="flex items-start gap-1 px-2 pt-1">
          <p className="min-w-0 flex-1 text-xs text-tx text-balance break-words">{details.text}</p>
          {details.canAdd ? (
            <button type="button" className={iconBtn} disabled={busy} aria-label="Edit goal objective" title="Edit this goal's objective in place without starting a new turn" onClick={() => { setTitleDraft(details.text); setEditHint(''); setEditing(true) }}>
              <Pencil size={12} strokeWidth={1.5} />
            </button>
          ) : null}
        </div>
      )}
      {details.facts.map(fact => {
        const Icon = FACT_ICON[fact.kind]
        return (
          <div key={fact.kind} className="flex items-start gap-2 px-2 py-0.5 text-xs">
            <Icon size={12} strokeWidth={1.5} className="mt-0.5 shrink-0 text-tx3" aria-hidden />
            <span className="w-24 shrink-0 text-tx3">{fact.label}</span>
            <span className="min-w-0 flex-1 text-tx2 text-balance break-words">{fact.text}</span>
          </div>
        )
      })}
      <Heading icon={ListChecks} trailing={details.criteria.length ? (
        <button type="button" className={`${iconBtn} ${clearArmed ? '!w-auto px-1.5 !text-rk' : ''}`} disabled={busy} aria-label={clearArmed ? 'Click again to clear all criteria' : 'Clear all criteria'}
          title={clearArmed ? 'Click again to remove every criterion from this goal' : 'Remove every criterion from this goal. Hermes then judges it by its own text alone. Takes a second click.'}
          onClick={() => { if (two.confirm('criteria:clear')) { const call = criterionClear(); void act(call.action, call.args) } }}>
          {clearArmed ? <span className="text-xs">Clear all?</span> : <Trash2 size={13} strokeWidth={1.5} />}
        </button>
      ) : null}>{details.criteria.length ? `Criteria · ${details.criteria.length}` : 'No criteria'}</Heading>
      {details.criteria.map((text, i) => {
        const id = `remove:${i}:${text}` // the text is in the id, so a list that changed meanwhile never fires on a criterion that was not the one armed
        const armed = two.armed === id
        return (
          <div key={`${i}:${text}`} className="row text-xs" data-criterion={i + 1}>
            <CircleDashed size={12} strokeWidth={1.5} className="shrink-0 text-tx3" aria-hidden />
            <span className="min-w-0 flex-1 text-tx text-balance break-words">{text}</span>
            <button type="button" className={`${iconBtn} ${armed ? '!w-auto px-1.5 !text-rk' : ''}`} disabled={busy} aria-label={armed ? `Click again to remove criterion ${i + 1}` : `Remove criterion ${i + 1}`}
              title={armed ? 'Click again to remove this criterion' : `Remove criterion ${i + 1} from this goal. Hermes stops judging the goal by it. Takes a second click.`}
              onClick={() => { if (two.confirm(id)) { const call = criterionRemove(i); void act(call.action, call.args) } }}>
              {armed ? <span className="text-xs">Remove?</span> : <X size={13} strokeWidth={1.5} />}
            </button>
          </div>
        )
      })}
      {details.canAdd ? (
        <>
          <div className="row">
            <input ref={field} className="input min-w-0 flex-1 !py-1 text-xs" value={draft} aria-label="New criterion" placeholder="Add a criterion Hermes must see met" title="Type what must be true for the goal to count as done. Enter adds it and Esc clears the field."
              onChange={e => { setDraft(e.target.value); setHint('') }}
              onKeyDown={e => {
                if (e.key === 'Escape') { e.preventDefault(); setDraft(''); setHint('') }
                else if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void add() }
              }} />
            <button type="button" className={iconBtn} disabled={busy || !draft.trim()} aria-label="Add criterion" title={draft.trim() ? 'Add this criterion to the goal (Enter)' : 'Type a criterion first'} onClick={() => void add()}><Plus size={13} strokeWidth={1.5} /></button>
          </div>
          {hint ? <p role="alert" className="px-2 pb-1 text-xs text-rk">{hint}</p> : null}
        </>
      ) : null}
      {details.contract.length ? (
        <>
          <Heading icon={FileText}>Contract</Heading>
          {details.contract.map(c => (
            <div key={c.label} className="flex items-start gap-2 py-0.5 pl-7 pr-2 text-xs">
              <span className="w-24 shrink-0 text-tx3">{c.label}</span>
              <span className="min-w-0 flex-1 text-tx2 text-balance break-words">{c.text}</span>
            </div>
          ))}
        </>
      ) : null}
      {details.gates.length ? (
        <>
          <Heading icon={ShieldCheck}>Quality gates</Heading>
          {details.gates.map((g, i) => (
            <div key={`${i}:${g.command}`} className="py-0.5 pl-7 pr-2 text-xs" title={`${g.command}\n${g.meta}`}>
              <div className="num truncate text-tx2">{g.command}</div>
              <div className="truncate text-tx3">{g.meta}</div>
            </div>
          ))}
        </>
      ) : null}
    </div>
  )
}

/** The conversation's goal, loop and heartbeat above the message field, in the look of the queue strip (`QueueStrip` in Composer.tsx): one
 *  dense row each with what it is, its state in words and the controls Desktop has. Nothing is drawn when there is none. It folds to its
 *  heading; a row that needs the user (a goal that failed or ran out of turns) or has just answered a control stays in view. */
export function StandingWork() {
  const useChat = useChatStore()
  const standing = useChat(s => s.standing)
  const busy = useChat(s => s.standingBusy)
  const [folded, setFolded] = useState(() => { try { return localStorage.getItem(FOLD) === '1' } catch { return false } })
  const [notes, setNotes] = useState<Record<string, { text: string; error: boolean }>>({})
  const [now, setNow] = useState(() => Date.now())
  const [open, setOpen] = useState('') // the goal whose details are unfolded, by its text
  const two = useTwoClick()
  const rows = standingRows(standing, now)
  const ticking = rows.some(row => row.ticking)
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [ticking])
  if (!rows.length) return null

  const fold = () => { const next = !folded; setFolded(next); try { localStorage.setItem(FOLD, next ? '1' : '0') } catch { /* a blocked store only loses the preference */ } }
  // A note belongs to the row's text as well, so it never stays under a later goal.
  const noteKey = (row: StandingRow) => `${row.kind}:${row.text}`
  const act = (row: StandingRow, action: ControlAction, args?: { text?: string; index?: number; expected_title?: string }): Promise<boolean> => {
    setNotes(n => ({ ...n, [noteKey(row)]: { text: '', error: false } }))
    return useChat.getState().control(action, args).then(
      said => { if (said) setNotes(n => ({ ...n, [noteKey(row)]: { text: said, error: false } })); return true },
      error => { setNotes(n => ({ ...n, [noteKey(row)]: { text: String((error as Error).message), error: true } })); return false }
    )
  }
  const run = (row: StandingRow, control: RowControl) => { void act(row, control.action) }
  const shown = folded ? rows.filter(row => row.alert || notes[noteKey(row)]?.text) : rows

  return (
    <div className="shrink-0 px-4 pt-2.5">
      <div className="rounded-md bg-sf2 p-1" role="region" aria-label="Standing work">
        <button type="button" className="row w-full cursor-pointer text-xs" aria-expanded={!folded} title={folded ? 'Show the goal, loop and heartbeat of this conversation' : 'Fold the standing work to one line'} onClick={fold}>
          {folded ? <ChevronRight size={12} strokeWidth={1.5} className="shrink-0 text-tx3" /> : <ChevronDown size={12} strokeWidth={1.5} className="shrink-0 text-tx3" />}
          <ListChecks size={12} strokeWidth={1.5} className="shrink-0 text-tx3" />
          <span className="min-w-0 flex-1 truncate text-left">Standing work · {rows.length}</span>
        </button>
        {shown.map(row => {
          const Kind = KIND_ICON[row.kind]
          const note = notes[noteKey(row)]
          const unfolded = Boolean(row.details) && open === row.text
          const Chevron = unfolded ? ChevronDown : ChevronRight
          return (
            <div key={row.kind} data-standing={row.kind}>
              <div className="row">
                <Kind size={12} strokeWidth={1.5} className={`shrink-0 ${row.alert ? 'text-rk' : 'text-tx3'}`} aria-hidden />
                {row.details ? (
                  <button type="button" className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 text-left text-xs text-tx" aria-expanded={unfolded} aria-controls={DETAILS_ID}
                    title={unfolded ? "Hide this goal's details" : "Show this goal in full: its whole text, why it stands as it does and its criteria"} onClick={() => setOpen(unfolded ? '' : row.text)}>
                    <Chevron size={12} strokeWidth={1.5} className="shrink-0 text-tx3" aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{row.text}</span>
                  </button>
                ) : <span className="min-w-0 flex-1 truncate text-xs text-tx" title={row.detail}>{row.text}</span>}
                <span className={`num min-w-0 max-w-[60%] shrink truncate text-xs ${row.alert ? 'text-rk' : 'text-tx3'}`} title={row.meta}>{row.meta}</span>
                {row.controls.map(control => {
                  const armed = control.confirm && two.armed === control.action
                  const Icon = CONTROL_ICON[control.icon]
                  return (
                    <button key={control.action} type="button" className={`icon-btn !h-6 !w-6 shrink-0 ${armed ? '!w-auto px-1.5 !text-rk' : ''}`} disabled={Boolean(busy)}
                      aria-label={armed ? `Click again to ${control.label.toLowerCase()}` : control.label} title={armed ? `Click again to ${control.label.toLowerCase()}` : control.tip}
                      onClick={() => { if (!control.confirm || two.confirm(control.action)) run(row, control) }}>
                      {armed ? <span className="text-xs">{control.label.split(' ')[0]}?</span> : <Icon size={13} strokeWidth={1.5} />}
                    </button>
                  )
                })}
              </div>
              {note?.text ? <p role={note.error ? 'alert' : 'status'} className={`px-2 pb-1 text-xs ${note.error ? 'text-rk' : 'text-tx3'}`}>{note.text}</p> : null}
              {unfolded && row.details ? <GoalDetailsView details={row.details} busy={Boolean(busy)} two={two} act={(action, args) => act(row, action, args)} onRenamed={next => setOpen(next)} /> : null}
            </div>
          )
        })}
      </div>
    </div>
  )
}
