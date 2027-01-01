import { ArrowUp, AtSign, AudioLines, AudioWaveform, Check, ChevronDown, ChevronRight, Circle, CircleDot, File, Folder, FolderOpen, Layers, ListStart, Mic, MicVocal, MicOff, Navigation, Paperclip, Pencil, Play, Plus, SlidersHorizontal, Sparkles, SpellCheck, Square, Terminal, Volume2, VolumeX, X, Zap } from 'lucide-react'
import { acceptsPromptSuggestion, offeredPromptSuggestion } from '@hermes/shared/prompt-suggestion'
import { type ClipboardEvent, type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { mediaUrl } from '../../shared/canvasFiles'
import { pickRecordableTab } from '../../shared/workflowRecord'
import { useComposerAutopredict } from '../ui/appearance'
import { HoverPreview } from '../ui/HoverPreview'
import { Menu } from '../ui/Menu'
import { explorerLine } from '../explorer/explorerBridge'
import { openExplorer } from '../explorer/useExplorer'
import { TerminalSpinner } from '../ui/TerminalLoader'
import { useTwoClick } from '../ui/twoClick'
import { ConnectionCard } from './ConnectionCard'
import { ModelControls } from './ModelMenus'
import { PromptLibraryButton } from './PromptLibraryButton'
import { useRapidAsk } from './useRapidAsk'
import { composeInto, DEFAULT_SLASH_META, isRunnableSlash } from '../palette/paletteLogic'
import { pilotTabs } from '../viewport/bridgeHost'
import { knownSites } from '../viewport/sites'
import { openSettings, useTabs } from '../viewport/useTabs'
import { openChatFile, useElsewhere } from './remoteFile'
import { useWorkflowRecord } from '../viewport/useWorkflowRecord'
import { queueHeading, steerBlock, steerNotice, busyAction } from './busySend'
import { atToken, insertReference, atWhere } from './mentions'
import type { Prompt } from './reduceTurn'
import { cleanUserPrompt, workstationTag } from './transcriptLogic'
import { composesInto, focusCompose, useChatStore } from './ChatContext'
import { isSpeaking, type Speech, stop as stopSpeech, useSpeech, useSpeechError } from './speech'
import { buildSlashItems, detectLoadedSlashes, insertSlash, removeLoadedSlash, type SlashItem, slashToken, useSlashCatalog } from './slashCatalog'
import { type DraftEditOptions, draftKeyFor, useDrafts } from './drafts'
import { useInstances } from '../sessions/useInstances'
import { notifyStreamDeck, registerComposer } from './streamdeck'
import { OWN_SLASH_NAMES } from './useChat'
import { LIVE_FINAL_MS, listenTo } from './liveWords'
import { meter, useVoice, voiceButtonState } from './useVoice'
import { useWakeWord } from './useWakeWord'
import { IDLE, parsePrefs, wordsOf } from './voiceLoop'
import { audioConstraints, useVoicePrefs } from './voicePrefs'
import { useVoiceControl } from './voiceControlEngine'
import { dialogOpen } from '../ui/host'
import { fileItems, useRowMenu } from '../ui/rowMenu'
import { diffLines, referenceFor } from '../viewport/projectLogic'
import { ToolLine } from './Transcript'

const RECOMMENDED_SUFFIX_RE = /\s*\(recommended\)\s*$/i

/** Parses a clarify choice for Desktop-parity `(Recommended)` badge display and clean value submission.
 *  Per the clarify tool contract, single-select questions place the recommended option first; if an explicit
 *  `(Recommended)` suffix is present it is badged and stripped on submit (matching native Desktop), and when
 *  no option carries an explicit suffix the first option in a multi-option single-select is marked Recommended. */
export function parseClarifyChoice(
  raw: string,
  index: number,
  isSingleSelect: boolean,
  totalChoices: number,
  hasExplicitRecommended: boolean
): { label: string; value: string; recommended: boolean } {
  const explicit = RECOMMENDED_SUFFIX_RE.test(raw)
  if (explicit) {
    const bare = raw.replace(RECOMMENDED_SUFFIX_RE, '').trim()
    return { label: bare || raw, value: bare || raw, recommended: true }
  }
  const implicit = isSingleSelect && totalChoices >= 2 && index === 0 && !hasExplicitRecommended
  return { label: raw, value: raw, recommended: implicit }
}

function ClarifyBatchCard({ prompt }: { prompt: Prompt }) {
  const useChat = useChatStore()
  const answerBatch = useChat(s => s.answerBatch)
  const questions = useMemo(() => prompt.questions ?? [], [prompt.questions])
  const [answers, setAnswers] = useState<Record<string, string | null>>(() => ({ ...(prompt.answers ?? {}) }))
  const [multi, setMulti] = useState<Record<string, string[]>>({})
  const [free, setFree] = useState<Record<string, string>>({})
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)

  const submit = async (cancelled = false) => {
    setSending(true); setFailed(null)
    try {
      if (cancelled) {
        await answerBatch(prompt.promptId, { answers: null, outcome: 'cancelled' })
        return
      }
      const out: Record<string, string | null> = {}
      for (const q of questions) {
        if (q.multiSelect && (multi[q.qid]?.length ?? 0) > 0) {
          out[q.qid] = JSON.stringify(multi[q.qid])
        } else if (free[q.qid]?.trim()) {
          out[q.qid] = free[q.qid].trim()
        } else if (q.qid in answers) {
          out[q.qid] = answers[q.qid]
        } else {
          out[q.qid] = null
        }
      }
      await answerBatch(prompt.promptId, { answers: out, outcome: 'submitted' })
    } catch (error) {
      setFailed(String((error as Error).message))
      setSending(false)
    }
  }

  const recommendedPicks = useMemo(() => {
    const picks: Record<string, string> = {}
    for (const q of questions) {
      const choices = q.choices ?? []
      if (q.multiSelect || choices.length === 0) continue
      const hasExplicit = choices.some(c => RECOMMENDED_SUFFIX_RE.test(c))
      const found = choices
        .map((c, i) => parseClarifyChoice(c, i, true, choices.length, hasExplicit))
        .find(item => item.recommended)
      if (found) picks[q.qid] = found.value
    }
    return picks
  }, [questions])
  const hasRecommended = Object.keys(recommendedPicks).length > 0

  const applyRecommended = () => {
    setAnswers(prev => ({ ...recommendedPicks, ...Object.fromEntries(Object.entries(prev).filter(([, v]) => Boolean(v))) }))
  }

  const answeredCount = questions.filter(q =>
    (q.multiSelect && (multi[q.qid]?.length ?? 0) > 0) || Boolean(free[q.qid]?.trim()) || Boolean(answers[q.qid])
  ).length

  return (
    <div className="alert-ring mx-3 mb-2" data-prompt="clarify_batch"
      onKeyDown={e => {
        if (e.key === 'Escape' && !sending) { e.preventDefault(); void submit(true) }
        else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !sending) { e.preventDefault(); void submit(false) }
      }}>
      <div className="card max-h-[54vh] space-y-3 overflow-y-auto p-3" role="group" aria-label="Questions from Hermes">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-tx">{questions.length} {questions.length === 1 ? 'question' : 'questions'} from Hermes</span>
          <span className="num text-xs text-tx3">{answeredCount}/{questions.length} answered</span>
        </div>
        {questions.map((q, idx) => {
          const choices = q.choices ?? []
          const hasExplicit = choices.some(c => RECOMMENDED_SUFFIX_RE.test(c))
          const parsed = choices.map((c, i) => ({ raw: c, ...parseClarifyChoice(c, i, !q.multiSelect, choices.length, hasExplicit) }))
          const picked = answers[q.qid] ?? null
          const pickedList = multi[q.qid] ?? []
          return (
            <div key={q.qid} className="space-y-1.5 rounded-md border border-ln/80 bg-sunk/40 p-2.5">
              <p className="whitespace-pre-wrap break-words text-sm text-tx">
                <span className="num mr-1.5 text-xs text-tx3">{idx + 1}.</span>{q.question}
              </p>
              {q.multiSelect && parsed.length > 0 ? (
                <div className="space-y-0.5">
                  {parsed.map(item => (
                    <label key={item.raw} className="row w-full cursor-pointer !items-start text-left text-sm">
                      <input type="checkbox" className="mt-0.5 shrink-0" checked={pickedList.includes(item.value)}
                        onChange={e => setMulti(prev => ({ ...prev, [q.qid]: e.target.checked ? [...pickedList, item.value] : pickedList.filter(x => x !== item.value) }))} />
                      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{item.label}</span>
                      {item.recommended ? <span className="rec-pill">Recommended</span> : null}
                    </label>
                  ))}
                </div>
              ) : parsed.length > 0 ? (
                <div className="space-y-0.5">
                  {parsed.map(item => {
                    const active = picked === item.value && !free[q.qid]?.trim()
                    return (
                      <button key={item.raw} type="button" className={`row w-full cursor-pointer !items-start text-left text-sm ${active ? 'bg-sf2 text-tx' : ''}`}
                        aria-pressed={active} onClick={() => { setAnswers(prev => ({ ...prev, [q.qid]: item.value })); setFree(prev => ({ ...prev, [q.qid]: '' })) }}>
                        {active ? <Check size={14} strokeWidth={1.75} className="mt-0.5 shrink-0 text-ac" /> : <Circle size={14} strokeWidth={1.5} className="mt-0.5 shrink-0 text-tx3" />}
                        <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{item.label}</span>
                        {item.recommended ? <span className="rec-pill">Recommended</span> : null}
                      </button>
                    )
                  })}
                </div>
              ) : null}
              <input className="input !py-1 text-xs" placeholder={choices.length > 0 ? 'Other: type a custom answer' : 'Type your answer'}
                value={free[q.qid] ?? ''} onChange={e => setFree(prev => ({ ...prev, [q.qid]: e.target.value }))}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && questions.length === 1 && !sending) { e.preventDefault(); void submit(false) } }}
                aria-label={q.question} />
            </div>
          )
        })}
        {failed ? <p role="alert" className="text-xs text-rk">Answer not sent: {failed}</p> : null}
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          {hasRecommended ? (
            <button type="button" className="btn btn-quiet mr-auto text-xs text-ac" disabled={sending} onClick={applyRecommended}
              title="Fill unanswered questions with the recommended option so you can review or submit">
              Use recommended
            </button>
          ) : null}
          <button type="button" className="btn btn-quiet" disabled={sending} onClick={() => void submit(true)}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={sending} onClick={() => void submit(false)}>
            {sending ? 'Sending...' : 'Submit answers'}
          </button>
        </div>
      </div>
    </div>
  )
}

function ServerPromptCard({ prompt }: { prompt: Prompt }) {
  const useChat = useChatStore()
  const answerServerPrompt = useChat(s => s.answerServerPrompt)
  const method = prompt.serverMethod ?? 'secret'
  const params = prompt.serverParams ?? {}
  const [val, setVal] = useState('')
  const [identifier, setIdentifier] = useState('')
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)

  const submit = async (value: string) => {
    setSending(true); setFailed(null)
    try {
      await answerServerPrompt(prompt.promptId, value)
    } catch (error) {
      setFailed(String((error as Error).message))
      setSending(false)
    } finally {
      setVal(''); setIdentifier('')
    }
  }

  const title =
    method === 'secret' ? `Provide secret: ${params.env_var || 'credential'}`
      : method === 'sudo' ? 'Administrator password required'
        : method === 'vault.code' ? `Verification code${params.site ? ` for ${params.site}` : ''}`
          : method === 'vault.save_login' ? `Save login for ${params.site || params.origin || 'this site'}`
            : `Unlock ${params.display_name || params.backend || 'credential vault'}`

  const subtitle =
    method === 'secret' ? String(params.prompt || 'Entered privately and sent directly to Hermes; never shown in the transcript.')
      : method === 'sudo' ? String(params.command || 'Enter sudo password for the requested command.')
        : method === 'vault.code' ? String(params.hint || 'Enter the one-time 2FA / verification code.')
          : method === 'vault.save_login' ? `Saved encrypted in Hermes's vault for ${params.origin || params.site || 'this site'} and filled without exposing the password to the model.`
            : 'Enter your vault unlock password to continue.'

  const isSaveLogin = method === 'vault.save_login'
  const isCode = method === 'vault.code'
  const canSend = isSaveLogin ? Boolean(identifier.trim() && val) : Boolean(val.trim())

  return (
    <div className="alert-ring mx-3 mb-2" data-prompt={method}>
      <form className="card space-y-2.5 p-3" role="group" aria-label={title}
        onSubmit={e => {
          e.preventDefault()
          if (!canSend || sending) return
          void submit(isSaveLogin ? JSON.stringify({ identifier: identifier.trim(), password: val }) : (isCode ? val.trim() : val))
        }}>
        <p className="text-sm font-medium text-tx">{title}</p>
        <p className="text-xs leading-5 text-tx2">{subtitle}</p>
        {isSaveLogin ? (
          <div className="space-y-2">
            <input className="input !py-1.5 text-sm" autoComplete="username" placeholder="Email or username" value={identifier} disabled={sending} onChange={e => setIdentifier(e.target.value)} />
            <input className="input !py-1.5 text-sm" type="password" autoComplete="current-password" placeholder="Password" value={val} disabled={sending} onChange={e => setVal(e.target.value)} />
          </div>
        ) : (
          <input className="input !py-1.5 text-sm" type={isCode ? 'text' : 'password'} inputMode={isCode ? 'numeric' : undefined}
            autoComplete={isCode ? 'one-time-code' : 'off'} placeholder={isCode ? '123 456' : 'Enter value privately'}
            value={val} disabled={sending} onChange={e => setVal(e.target.value)} />
        )}
        {failed ? <p role="alert" className="text-xs text-rk">{failed}</p> : null}
        <div className="flex items-center justify-end gap-2 pt-0.5">
          <button type="button" className="btn btn-quiet" disabled={sending} onClick={() => void submit('')}>Skip</button>
          <button type="submit" className="btn btn-primary" disabled={sending || !canSend}>{sending ? 'Sending...' : isSaveLogin ? 'Save & fill' : 'Submit'}</button>
        </div>
      </form>
    </div>
  )
}

function PromptCard({ prompt }: { prompt: Prompt }) {
  if (prompt.kind === 'clarify_batch') return <ClarifyBatchCard prompt={prompt} />
  if (prompt.kind === 'server_prompt') return <ServerPromptCard prompt={prompt} />
  return <SinglePromptCard prompt={prompt} />
}

const RUNS_ON_LABELS: Record<string, string> = {
  user_device: 'Your computer (outside sandbox)',
  device: 'Your computer (outside sandbox)',
  docker: 'Docker sandbox',
  ssh: 'Remote SSH host',
  modal: 'Modal sandbox',
  daytona: 'Daytona sandbox',
  singularity: 'Singularity sandbox'
}

function ApprovalDisclosures({ prompt }: { prompt: Prompt }) {
  const runsOn = prompt.runsOn && prompt.runsOn !== 'local' ? prompt.runsOn : null
  const targetsDevice = runsOn === 'user_device' || runsOn === 'device' || prompt.boundary?.host === 'device'
  const boundary = prompt.boundary
  const effect = prompt.effect
  const why = prompt.why
  if (!runsOn && !boundary && !effect && !why) return null
  const filesText = boundary
    ? boundary.mounts.scope === 'listed'
      ? (boundary.mounts.paths?.length ? boundary.mounts.paths.join(', ') : boundary.mounts.paths ? 'None' : 'Unknown')
      : boundary.mounts.scope === 'host' ? 'Full host filesystem'
      : boundary.mounts.scope === 'device' ? 'Your computer filesystem'
      : 'Unknown'
    : ''
  const effectTarget = effect?.action === 'draft' ? 'Draft for' : effect?.action === 'delete' ? 'Deletes in' : 'Sends to'
  const undoNote = effect
    ? effect.reversible === true ? 'Reversible'
      : effect.reversible === false ? 'Cannot be undone'
      : 'Reversibility unknown'
    : ''
  return (
    <div className="mt-2 flex flex-col gap-1.5 text-xs" data-approval-disclosures>
      {runsOn ? (
        <p className={targetsDevice ? 'font-medium text-ng' : 'text-tx2'} data-approval-runs-on={runsOn}>
          Runs on: {RUNS_ON_LABELS[runsOn] ?? runsOn}
        </p>
      ) : null}
      {boundary?.availability === 'unavailable' ? (
        <p role="alert" className="rounded bg-sunk px-2 py-1 font-medium text-rk" data-approval-unavailable>
          Configured sandbox is unavailable. Verify before approving.
        </p>
      ) : null}
      {boundary ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 rounded bg-sunk px-2.5 py-1.5" data-approval-boundary>
          <dt className="text-tx3">Host</dt>
          <dd className="min-w-0 break-words text-tx2">{boundary.host === 'device' ? 'Your computer' : 'Agent host'} · {boundary.availability}</dd>
          <dt className="text-tx3">Files</dt>
          <dd className="min-w-0 break-words text-tx2">{filesText}{boundary.mounts.host_access ? ' · host access' : ''}</dd>
          <dt className="text-tx3">Network</dt>
          <dd className="min-w-0 break-words text-tx2">{boundary.network.policy}</dd>
        </dl>
      ) : null}
      {effect ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 rounded bg-sunk px-2.5 py-1.5" data-approval-effect={effect.action}>
          <dt className="text-tx3">{effectTarget}</dt>
          <dd className="min-w-0 break-words text-tx">{effect.recipients?.length ? effect.recipients.join(', ') : 'Not readable from arguments'}</dd>
          <dt className="text-tx3">Acts as</dt>
          <dd className="min-w-0 break-words text-tx2">{effect.account || 'Unknown account'}</dd>
          {effect.unreadable?.length ? (
            <>
              <dt className="text-tx3">Unread</dt>
              <dd className="min-w-0 break-words text-tx2">{effect.unreadable.join(', ')}</dd>
            </>
          ) : null}
          <dd className="col-span-2 text-tx3">{effect.action === 'draft' ? `Saves a draft (not sent). ${undoNote}.` : `${undoNote}.`}</dd>
        </dl>
      ) : null}
      {why ? (
        <p className="text-tx2" data-approval-why>
          {why.split('`').map((part, i) => (i % 2 ? <code key={i} className="num text-tx">{part}</code> : part))}
        </p>
      ) : null}
    </div>
  )
}

/** Desktop's words for the answers of a schedule or file card; a command card keeps the gateway's own choice text. */
const PLAIN_CHOICE: Record<string, string> = { once: 'Allow', session: 'Allow for this chat', always: 'Always allow new jobs…', deny: 'Deny' }
/** A command's own: the four words Hermes names its choices by say little to someone who meets the card for the first time. */
const COMMAND_CHOICE: Record<string, string> = { ...PLAIN_CHOICE, once: 'Allow once', always: 'Always allow' }
const CHOICE_TIP: Record<string, string> = { once: 'Run this command now. The next one like it asks again.', session: 'Do not ask again about this kind of command in this conversation.', always: 'Never ask about this again. Takes a second click.', deny: 'Do not run it. Hermes is told that you refused.' }
const ALWAYS_JOBS = 'Jobs Hermes suggests that only message you will save without asking first. Jobs that post anywhere else, and every change to a job, still ask. To be asked again, remove cron_create from command_allowlist in config.yaml.'
/** Jobs unticked on a schedule card, by prompt: a card drawn again (another conversation and back) shows the same ticks. */
const untickedJobs = new Map<string, number[]>()

/** A guarded file write: the change itself (`file_diff`), in place of the command text. */
function ApprovalFileChange({ change }: { change: NonNullable<Prompt['fileDiff']> }) {
  const { lines, more } = diffLines(change.diff)
  return (
    <div className="mt-2" data-approval-diff>
      <ToolLine text={change.path} name="patch" diff={change.diff} wrap />
      {/* Lines wrap: what is being approved must not sit off to the right. */}
      <div className="proj-diff !mx-0 !mb-0 mt-1 !max-h-[24vh] [&>div]:!w-auto [&>div]:!whitespace-pre-wrap [&>div]:[overflow-wrap:anywhere]">
        {lines.map((line, i) => <div key={i} data-k={line.kind}>{line.text || ' '}</div>)}
        {more ? <div data-k="hunk">{more} more lines are not shown</div> : null}
      </div>
      {change.partial ? <p className="mt-1 text-xs text-tx2">This change is too long to show in full: its middle is left out.</p> : null}
    </div>
  )
}

function SinglePromptCard({ prompt }: { prompt: Prompt }) {
  const useChat = useChatStore()
  const answer = useChat(s => s.answer)
  const [sent, setSent] = useState<string | null>(null)
  const [free, setFree] = useState('')
  const [failed, setFailed] = useState<string | null>(null)
  const [picked, setPicked] = useState<number[]>([])
  const { jobs, fileDiff } = prompt
  const schedule = prompt.approvalKind?.startsWith('schedule') ?? false
  const spend = prompt.approvalKind === 'spend'
  const [unticked, setUnticked] = useState<number[]>(() => untickedJobs.get(prompt.promptId) ?? [])
  const include = jobs?.filter(job => !unticked.includes(job.index)).map(job => job.index)
  const toggleJob = (index: number) => {
    const next = unticked.includes(index) ? unticked.filter(i => i !== index) : [...unticked, index]
    untickedJobs.set(prompt.promptId, next)
    setUnticked(next)
  }
  const twoClick = useTwoClick()
  const send = (value: string, shown = value) => {
    setSent(shown)
    setFailed(null)
    answer(prompt, value, include).then(() => { untickedJobs.delete(prompt.promptId) }, error => { setSent(null); setFailed(String(error.message)) })
  }
  const isApproval = prompt.kind === 'approval'
  const choices = prompt.choices ?? []
  const many = !isApproval && prompt.multiSelect && choices.length > 0
  // A choice is one full-width row whose text wraps: a long choice in a one-line button ran out of the card.
  const option = 'row w-full cursor-pointer !items-start text-left text-sm'
  const words = 'min-w-0 flex-1 whitespace-pre-wrap break-words'
  return (
    <div className="alert-ring mx-3 mb-2" data-prompt={prompt.kind}>
    <div className="card max-h-[50vh] overflow-y-auto p-3" role="group" aria-label={isApproval ? 'Approval needed' : 'Question from Hermes'}>
      {/* The command of a schedule or a paid job is a placeholder: its description says what runs, when or for how much. */}
      <p className="whitespace-pre-wrap break-words text-sm text-tx">{!isApproval ? prompt.question : spend ? 'Start this paid video?' : schedule
        ? prompt.approvalKind === 'schedule_edit' ? 'Change this job?' : jobs ? 'Schedule these jobs?' : 'Schedule this job?'
        : prompt.description ?? 'Hermes asks to run a command.'}</p>
      {(schedule || spend) && prompt.description ? <p className="mt-1 whitespace-pre-wrap break-words text-xs text-tx2">{prompt.description}</p> : null}
      {jobs ? (
        <div className="mt-2 flex flex-col gap-1 text-xs text-tx" data-approval-jobs>
          {jobs.map(job => (
            <label key={job.index} className="flex min-w-0 cursor-pointer items-start gap-2">
              <input type="checkbox" className="mt-0.5 shrink-0" checked={!unticked.includes(job.index)} disabled={Boolean(sent)} onChange={() => toggleJob(job.index)} />
              <span className="min-w-0 break-words">{job.index}. {job.name || job.summary}</span>
            </label>
          ))}
          <p className="text-tx3">{include?.length ? `${include.length} of ${jobs.length} selected` : 'Select at least one job to allow'}</p>
        </div>
      ) : null}
      {isApproval && fileDiff ? <ApprovalFileChange change={fileDiff} />
        : isApproval && !schedule && !spend && prompt.command ? <pre className="num mt-2 overflow-x-auto rounded bg-sunk px-3 py-2 text-xs text-tx2">{prompt.command}</pre> : null}
      {isApproval ? <ApprovalDisclosures prompt={prompt} /> : null}
      {sent ? <p className="num mt-2 break-words text-xs text-tx3">Answered: {sent}</p> : isApproval ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {/* A choice this window has no words for keeps the gateway's. "always" is permanent, so it takes two clicks. */}
          {choices.map(choice => {
            const label = (schedule || spend || fileDiff ? PLAIN_CHOICE : COMMAND_CHOICE)[choice] ?? choice
            const armed = choice === 'always' && twoClick.armed === choice
            return (
              <button key={choice} type="button" className={`btn ${choice === 'once' ? 'btn-primary' : ''} ${armed ? '!text-rk' : ''}`} disabled={choice !== 'deny' && include?.length === 0}
                title={schedule || spend || fileDiff ? (choice === 'always' ? CHOICE_TIP.always : undefined) : CHOICE_TIP[choice]}
                onClick={() => { if (choice !== 'always' || twoClick.confirm(choice)) send(choice, label) }}>
                {armed ? `Click again: ${schedule ? 'never ask about new jobs' : 'always allow'}` : label}
              </button>
            )
          })}
          {schedule && twoClick.armed === 'always' ? <p className="w-full text-xs text-tx2">{ALWAYS_JOBS}</p> : null}
        </div>
      ) : (
        <div className="mt-2">
          {(() => {
            const hasExplicit = choices.some(c => RECOMMENDED_SUFFIX_RE.test(c))
            const parsed = choices.map((c, i) => ({ raw: c, ...parseClarifyChoice(c, i, !many, choices.length, hasExplicit) }))
            return many ? parsed.map((item, i) => (
              <label key={item.raw} className={option}>
                <input type="checkbox" className="mt-0.5 shrink-0" checked={picked.includes(i)} onChange={e => { const on = e.target.checked; setPicked(prev => (on ? [...prev.filter(x => x !== i), i].sort((a, b) => a - b) : prev.filter(x => x !== i))) }} />
                <span className={words}>{item.label}</span>
                {item.recommended ? <span className="rec-pill">Recommended</span> : null}
              </label>
            )) : parsed.map(item => (
              // One click answers. Strips an explicit "(Recommended)" display suffix so Hermes receives the bare choice, matching Desktop.
              <button key={item.raw} type="button" className={option} onClick={() => send(item.value, item.label)}>
                <Circle size={14} strokeWidth={1.5} className="mt-0.5 shrink-0 text-tx3" aria-hidden="true" />
                <span className={words}>{item.label}</span>
                {item.recommended ? <span className="rec-pill">Recommended</span> : null}
              </button>
            ))
          })()}
          {/* A multi-select answer is a JSON array of the chosen labels, exactly as shown: the clarify tool decodes that (numbers arrive as one literal string). */}
          {many ? <button type="button" className="btn mt-2" disabled={picked.length === 0} onClick={() => {
            const hasExplicit = choices.some(c => RECOMMENDED_SUFFIX_RE.test(c))
            const vals = picked.map(i => parseClarifyChoice(choices[i], i, false, choices.length, hasExplicit).value)
            send(JSON.stringify(vals), vals.join(', '))
          }}>Send selection</button> : null}
          <form className="mt-2" onSubmit={e => { e.preventDefault(); if (free.trim()) send(free.trim()) }}>
            <input className="input !py-1" placeholder={choices.length > 0 ? 'Other: type a custom answer' : 'Type an answer'} value={free} onChange={e => setFree(e.target.value)} aria-label="Type an answer" />
          </form>
        </div>
      )}
      {failed ? <p role="alert" className="mt-2 text-xs text-rk">Answer not sent: {failed}</p> : null}
    </div>
    </div>
  )
}

const ipcMessage = (error: unknown) => String((error as Error)?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

type Dictation = ReturnType<typeof useDictation>
type Talk = ReturnType<typeof useVoice>
/** Dictation through this window's own microphone: the system default as Windows has it now, so a microphone plugged in
 *  after Hermes started works at once (Hermes's own capture reads the device list once, when the gateway starts using it).
 *  Main has the gateway's own speech to text read the recording; the words land in the message field for review. */
export type DictationMode = 'draft' | 'send'
export const PTT_HOLD_DELAY_MS = 160 // wait before opening mic/interrupting TTS so Alt+Tab & Alt+<key> shortcuts never glitch

export function useDictation(onText: (text: string, mode: DictationMode, at: number) => void, onError: (text: string) => void) {
  const [state, setState] = useState<'idle' | 'recording' | 'reading' | 'failed'>('idle')
  const [mode, setMode] = useState<DictationMode>('draft')
  const [hasMic, setHasMic] = useState<boolean | null>(null)
  const [since, setSince] = useState(0)
  const [, tick] = useState(0)
  const [partial, setPartial] = useState('') // live words while it records (`liveWords.ts`): display only, the final text is the transcript's
  const bars = useRef<Array<HTMLSpanElement | null>>([null, null, null, null, null])
  const live = useRef<{ recorder: MediaRecorder; timer: number; stream: MediaStream; ear: ReturnType<typeof listenTo> } | null>(null)
  const starting = useRef(false) // set before the microphone is asked for: a second click meanwhile must not open a second stream
  const cancelPending = useRef(false) // set if cancel/early release happened while getUserMedia was still resolving
  const gone = useRef(false)
  const lastPartial = useRef('') // the words heard so far, kept if the recording cannot be read
  const retryTake = useRef<{ blob: Blob; mode: DictationMode; at: number } | null>(null)
  const onTextRef = useRef(onText)
  const onErrorRef = useRef(onError)
  onTextRef.current = onText
  onErrorRef.current = onError
  // Do not call navigator.mediaDevices.enumerateDevices() at launch: Chromium spawns VideoCaptureService + AudioService for device probes even when no camera or mic is used.
  useEffect(() => { if (state !== 'recording') return; const t = setInterval(() => tick(n => n + 1), 1000); return () => clearInterval(t) }, [state])
  const resetFailed = () => { retryTake.current = null; lastPartial.current = ''; setPartial(''); setState('idle') }
  const cancel = () => {
    if (starting.current) cancelPending.current = true
    const r = live.current
    if (!r) { if (state === 'failed') resetFailed(); return }
    live.current = null
    clearTimeout(r.timer)
    r.recorder.ondataavailable = null
    r.recorder.onstop = null
    if (r.recorder.state !== 'inactive') r.recorder.stop()
    r.stream.getTracks().forEach(track => track.stop())
    r.ear.close(); r.ear.words?.cancel()
    retryTake.current = null
    lastPartial.current = ''
    setPartial('')
    setState('idle')
  }
  const stop = (): boolean => {
    if (starting.current) { cancelPending.current = true; return false }
    const r = live.current
    if (!r) return false
    live.current = null
    clearTimeout(r.timer)
    if (r.recorder.state !== 'inactive') {
      r.recorder.stop()
    } else {
      // Recorder already stopped (e.g. device disconnect): release mic stream, Web Audio ear, and reset state cleanly.
      r.stream.getTracks().forEach(track => track.stop())
      r.ear.close(); r.ear.words?.cancel()
      setPartial('')
      setState('idle')
    }
    return true
  }
  // Closing the tab while it records: the microphone and the timer go, and nothing is read or put in a field that is gone.
  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
      const r = live.current
      if (!r) return
      live.current = null; clearTimeout(r.timer)
      r.recorder.ondataavailable = null; r.recorder.onstop = null
      if (r.recorder.state !== 'inactive') r.recorder.stop()
      r.stream.getTracks().forEach(track => track.stop())
      r.ear.close(); r.ear.words?.cancel()
    }
  }, [])
  /** `at`: the caller's mark of the conversation the recording began in, handed back with the words. */
  const readTake = (blob: Blob, nextMode: DictationMode, at: number, ear?: ReturnType<typeof listenTo>) => {
    setState('reading')
    // A live wire's final transcript is the text; otherwise (a preview, no wire, a failure) the recording is read as before.
    void (ear?.words ? ear.words.finish(LIVE_FINAL_MS.dictation) : Promise.resolve(null))
      .then(heard => heard !== null ? { text: heard } : blob.arrayBuffer().then(audio => window.voice.transcribe(audio, blob.type)))
      .then(({ text }) => {
        if (gone.current) return
        if (String(text ?? '').trim()) {
          retryTake.current = null
          lastPartial.current = ''
          setPartial('')
          setState('idle')
          onTextRef.current(text, nextMode, at)
          return
        }
        retryTake.current = { blob, mode: nextMode, at }
        setState('failed')
        onErrorRef.current('Nothing was heard in that recording. The words so far are kept: press Retry to read it again, or dictate again.')
      })
      .catch(error => {
        // Its tab closed while the recording was read: there is no field to put the words in, and no place to say it failed.
        if (gone.current) return
        retryTake.current = { blob, mode: nextMode, at }
        setState('failed')
        onErrorRef.current(`The recording was not read: ${ipcMessage(error)}. The words so far are kept: press Retry to read it again.`)
      })
  }
  const start = async (nextMode: DictationMode = 'draft', at = 0) => {
    if (live.current || starting.current || state === 'reading') return
    starting.current = true
    cancelPending.current = false
    retryTake.current = null
    lastPartial.current = ''
    setPartial('')
    setMode(nextMode)
    void window.voice.warm().catch(() => {}) // the ticket service starts while the user speaks
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints(useVoicePrefs.getState().prefs.inputDeviceId || undefined) })
    } catch (error) {
      const name = (error as { name?: string })?.name
      if (name === 'NotFoundError' || name === 'DevicesNotFoundError') setHasMic(false)
      starting.current = false; cancelPending.current = false
      onErrorRef.current(`The microphone did not start: ${ipcMessage(error)}`)
      return
    }
    setHasMic(true)
    starting.current = false
    if (gone.current || cancelPending.current) { cancelPending.current = false; stream.getTracks().forEach(track => track.stop()); return }
    let recorder: MediaRecorder
    try {
      recorder = new MediaRecorder(stream, MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? { mimeType: 'audio/webm;codecs=opus' } : {})
    } catch (error) {
      stream.getTracks().forEach(track => track.stop())
      onErrorRef.current(`The microphone did not start: ${ipcMessage(error)}`)
      return
    }
    const chunks: Blob[] = []
    let ear: ReturnType<typeof listenTo> | null = null
    try {
      // The bars and the live words come from a tap beside the recorder; the recording itself is untouched.
      ear = listenTo(stream, 'dictation', level => meter(bars.current, level), text => { if (!gone.current) { lastPartial.current = text; setPartial(text) } })
      recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data) }
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop()) // the microphone is let go as soon as the recording ends
        ear?.close()
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' })
        if (!blob.size) {
          ear?.words?.cancel()
          const kept = lastPartial.current.trim()
          if (kept) {
            lastPartial.current = ''
            setPartial('')
            setState('idle')
            onTextRef.current(kept, nextMode, at)
          } else {
            resetFailed()
            onErrorRef.current('Nothing was heard in that recording.')
          }
          return
        }
        readTake(blob, nextMode, at, ear ?? undefined)
      }
      recorder.start(1000)
    } catch (error) {
      stream.getTracks().forEach(track => track.stop())
      ear?.close()
      ear?.words?.cancel()
      onErrorRef.current(`Recording did not start: ${(error as Error).message}`)
      return
    }
    // shortcut: a five-minute cap instead of Hermes's silence detection; add voice-activity stop if hands-free use is wanted.
    live.current = { recorder, stream, ear, timer: window.setTimeout(() => stop(), 300_000) }
    setSince(Date.now())
    setState('recording')
  }
  const retry = () => {
    const take = retryTake.current
    if (!take || state === 'recording' || state === 'reading') return
    retryTake.current = null
    readTake(take.blob, take.mode, take.at)
  }
  const seconds = state === 'recording' ? Math.floor((Date.now() - since) / 1000) : 0
  return { state, mode, hasMic, seconds, partial, bars, start, stop, cancel, retry, toggle: () => (live.current ? stop() : void start('draft')) }
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

/** One-click browser workflow recorder sitting beside the Voice button: active only when a canvas browser tab is open (or while recording so Stop stays reachable). */
function WorkflowRecordButton({ onError }: { onError(text: string): void }) {
  const tabs = useTabs(s => s.tabs)
  const activeTab = useTabs(s => s.active)
  const phase = useWorkflowRecord(s => s.phase)
  const steps = useWorkflowRecord(s => s.steps)
  const startedAt = useWorkflowRecord(s => s.startedAt)
  const toggle = useWorkflowRecord(s => s.toggle)
  const [, tick] = useState(0)

  const target = useMemo(() => pickRecordableTab(tabs, activeTab), [tabs, activeTab])
  useEffect(() => {
    if (phase !== 'recording') return
    const timer = setInterval(() => tick(n => n + 1), 1000)
    return () => clearInterval(timer)
  }, [phase])

  const recording = phase === 'recording'
  const busy = phase === 'starting' || phase === 'stopping'
  const disabled = busy || (!recording && !target)
  const seconds = recording && startedAt ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) : 0
  const countWord = `${steps} ${steps === 1 ? 'step' : 'steps'}`
  const tip = recording
    ? `Stop recording and load /learn into the message field. ${countWord} captured so far`
    : phase === 'starting'
      ? 'Attaching the workflow recorder to the browser tab'
      : phase === 'stopping'
        ? 'Saving the recorded browser workflow'
        : target
          ? 'Record a browser workflow in the canvas tab. Stop loads /learn into the message field with passwords masked'
          : 'Record a browser workflow for /learn. Open a browser tab in the canvas first'

  return (
    <button
      type="button"
      className={`menu-btn shrink-0 ${recording ? '!bg-rks !text-rk !shadow-[inset_0_0_0_1px_var(--rk)]' : ''}`}
      data-workflow-record={phase}
      aria-label={recording ? `Stop workflow recording (${countWord})` : 'Record browser workflow'}
      aria-pressed={recording}
      title={tip}
      disabled={disabled}
      onClick={() => void toggle(onError)}
    >
      {busy ? (
        <TerminalSpinner size={14} loop="tide" />
      ) : recording ? (
        <Square size={10} strokeWidth={2} className="shrink-0 fill-current" />
      ) : (
        <CircleDot size={14} strokeWidth={1.5} className="shrink-0 text-tx3" />
      )}
      {recording ? (
        <span className="num">{steps > 0 ? `${clock(seconds)} · ${steps}` : clock(seconds)}</span>
      ) : (
        <span className="record-label">{phase === 'starting' ? 'Starting' : phase === 'stopping' ? 'Saving' : 'Flow'}</span>
      )}
    </button>
  )
}

const IDLE_BARS = [0.35, 0.55, 0.72, 0.55, 0.35]
/** The 5-bar live microphone meter; `meter` in `useVoice.ts` moves the bars outside React. */
function MicBars({ bars, className = '' }: { bars: { current: Array<HTMLSpanElement | null> }; className?: string }) {
  return (
    <span className={`flex h-3.5 items-center gap-0.5 ${className}`} aria-hidden="true" data-mic-bars>
      {IDLE_BARS.map((h, i) => (
        <span key={i} ref={el => { bars.current[i] = el }} className="h-full w-0.5 origin-center rounded-full bg-current transition-transform duration-75" style={{ transform: `scaleY(${h})` }} />
      ))}
    </span>
  )
}

/** Live hands-free voice chat controls: 5-bar real-time mic meter, Mute/Unmute, Send now or Skip speech, and End (Esc). */
function ConversationButton({ talk }: { talk: Talk }) {
  const words = talk.muted ? 'Muted' : wordsOf(talk.loop)
  const listening = !talk.muted && (talk.loop.phase === 'listening' || talk.loop.phase === 'hearing')
  return (
    <div className="flex shrink-0 items-center gap-1.5 rounded border border-ln-soft bg-sf2 px-2 py-0.5" data-voice-conversation={talk.loop.phase}>
      {listening ? (
        <MicBars bars={talk.bars} className="text-ac" />
      ) : (
        <AudioLines size={13} strokeWidth={1.6} className={`shrink-0 ${talk.muted ? 'text-tx3' : 'text-ac'}`} />
      )}
      <span className="max-w-[110px] truncate text-xs font-medium text-tx">{words}</span>
      <span className="h-3.5 w-px shrink-0 bg-ln" aria-hidden="true" />
      <button type="button" className={`icon-btn !h-6 !w-6 shrink-0 ${talk.muted ? '!bg-rks !text-rk' : 'bg-sf3 !text-tx2 hover:!bg-sf4 hover:!text-tx'}`}
        aria-label={talk.muted ? 'Unmute microphone' : 'Mute microphone'}
        aria-pressed={talk.muted}
        title={talk.muted ? 'Unmute microphone and resume listening' : 'Mute microphone without ending voice chat'}
        onClick={talk.toggleMute}>
        {talk.muted ? <MicOff size={13} strokeWidth={1.6} /> : <Mic size={13} strokeWidth={1.6} />}
      </button>
      {!talk.muted && talk.loop.phase === 'hearing' ? (
        <button type="button" className="btn btn-quiet !h-6 shrink-0 bg-ac/15 !px-2 text-xs !text-ac hover:!bg-ac/25"
          aria-label="Send spoken message now" title="Stop waiting for silence and send what you just said now"
          onClick={talk.sendNow}>
          Send
        </button>
      ) : null}
      {talk.loop.phase === 'speaking' ? (
        <button type="button" className="icon-btn !h-6 !w-6 shrink-0 bg-sf3 !text-tx2 hover:!bg-sf4 hover:!text-tx" aria-label="Skip current spoken reply" title="Silence the current reply and listen again (Space)" onClick={stopSpeech}>
          <VolumeX size={13} strokeWidth={1.6} />
        </button>
      ) : null}
      <button type="button" className="btn !h-6 shrink-0 !border-transparent !bg-rks !px-2 text-xs font-medium !text-rk hover:!bg-rk/25"
        aria-label={`Conversation: ${words}. Click to end it (Esc)`}
        title={`End hands-free voice chat. Right now: ${words.toLowerCase()} (Esc)`}
        onClick={() => talk.set({ conversation: false })}>
        <Square size={9} strokeWidth={2} className="fill-current" />
        <span>End</span>
      </button>
    </div>
  )
}

/** The microphone in the message field: click dictates into the box; holding Left Alt speaks & sends directly. */
function DictateButton({ dictation, pushToTalk }: { dictation: Dictation; pushToTalk?: boolean }) {
  const { state, mode, hasMic, seconds, bars, toggle } = dictation
  const pttLive = state === 'recording' && mode === 'send'
  const label = pttLive
    ? `Push-to-talk listening ${clock(seconds)}: release Left Alt to send`
    : state === 'recording'
      ? `Recording ${clock(seconds)}: click to stop and read it`
      : state === 'reading'
        ? 'Reading the recording'
        : state === 'failed'
          ? 'Dictation failed: click to dictate again'
          : hasMic === false
            ? 'No microphone is connected'
            : 'Dictate a message'
  return (
    <button type="button" className={`icon-btn shrink-0 ${state === 'recording' ? '!w-auto px-2 !text-rk' : ''}`} aria-label={label}
      data-ptt-recording={pttLive ? 'true' : undefined}
      title={pttLive
        ? `Listening (${clock(seconds)}). Release Left Alt to stop the mic and send to Hermes`
        : state === 'recording'
          ? `Stop recording (${clock(seconds)}) and write what you said into the message field`
          : state === 'reading'
            ? 'Turning your recording into text'
            : state === 'failed'
              ? 'The last recording was not read. Click to start a new recording, or use Retry in the message below'
              : hasMic === false
                ? 'No microphone is connected. Connect one to dictate a message'
                : pushToTalk
                  ? 'Dictate into the box without sending, or hold Left Alt while typing to speak & send'
                  : 'Dictate into the message field. Nothing is sent until you send it'}
      aria-pressed={state === 'recording'}
      disabled={state === 'reading' || (hasMic === false && state === 'idle')} onClick={toggle}>
      {state === 'reading' ? <TerminalSpinner size={15} loop="wave" />
        : pttLive ? <span className="num flex items-center gap-1.5 text-xs"><MicBars bars={bars} />Release L-Alt · {clock(seconds)}</span>
          : state === 'recording' ? <span className="num flex items-center gap-1 text-xs"><Square size={10} strokeWidth={2} className="fill-current" /><MicBars bars={bars} />{clock(seconds)}</span>
            : <Mic size={16} strokeWidth={1.5} />}
    </button>
  )
}

/** Voice split control: left side is a direct 1-click On/Off listening toggle; right chevron opens Voice input & spoken output options. */
function ListeningMenu({ dictation, talk, speech, voiceError, pane }: { onError?: (text: string) => void; dictation: Dictation; talk: Talk; speech: Speech; voiceError: string | null; pane: boolean }) {
  const recording = dictation.state === 'recording'
  const pttLive = recording && dictation.mode === 'send'
  const live = talk.prefs.conversation
  const wake = useWakeWord()
  const wakeListening = !pane && wake.listening
  const micSummary = talk.prefs.inputDeviceLabel || 'System default'
  const voiceState = voiceButtonState({
    conversation: live,
    muted: talk.muted,
    loopPhase: talk.loop.phase,
    dictationState: dictation.state === 'failed' ? 'idle' : dictation.state,
    speechState: speech.state,
    error: voiceError,
    wakeListening
  })
  const Icon = recording ? Mic : live ? (talk.muted ? MicOff : AudioLines) : AudioLines
  const buttonLabel = pttLive ? 'Listening' : recording ? 'Recording' : live ? (talk.muted ? 'Muted' : 'Voice On') : 'Voice'
  const activeStyle = voiceState === 'error' ? 'text-rk' : voiceState === 'working' ? 'text-ps' : voiceState === 'ready' ? 'text-[color:var(--g-new)]' : ''
  const toggleDisabled = pane
    ? (dictation.state === 'reading' || (dictation.hasMic === false && !recording))
    : (!live && (dictation.state !== 'idle' || dictation.hasMic === false))
  const toggleTitle = voiceState === 'error' && voiceError
    ? `Voice error: ${voiceError}. Click to retry`
    : pane
      ? (recording ? 'Stop dictation and insert text' : 'Dictate into the message box')
      : live
        ? 'Turn Voice off and stop listening (Alt+Shift+V or Esc)'
        : wakeListening
          ? `Listening for "${wake.phrase}" — or click to talk now (Alt+Shift+V)`
          : dictation.hasMic === false
            ? 'No microphone detected. Connect a microphone to turn Voice on'
            : talk.prefs.pushToTalk
              ? 'Turn continuous Voice on (Alt+Shift+V), or hold Left Alt in the message box for push-to-talk'
              : 'Turn Voice on and start listening hands-free (Alt+Shift+V)'

  return (
    <div className="voice-split no-drag" data-voice-state={voiceState !== 'idle' ? voiceState : undefined}>
      <button
        type="button"
        data-voice-toggle
        className="voice-split-main"
        aria-pressed={pane ? recording : live}
        disabled={toggleDisabled}
        title={toggleTitle}
        onClick={() => { if (pane) dictation.toggle(); else talk.set({ conversation: !live }) }}
      >
        <Icon size={14} strokeWidth={1.5} className={activeStyle} />
        <span className={`voice-label ${activeStyle}`}>{buttonLabel}</span>
      </button>
      <span aria-hidden className="voice-split-sep" />
      <Menu
        up
        title="Listening"
        tip="Open voice input and spoken output options"
        trigger="voice-split-caret"
        icon={<ChevronDown size={14} strokeWidth={1.5} className="shrink-0" />}
        width={300}
      >
        {close => (
          <div data-voice-menu>
            {pane ? null : (
              <>
                <div className="label px-2 py-1">Voice input</div>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={talk.prefs.pushToTalk}
                  className="menu-item"
                  title="While the message box is focused, hold Left Alt to activate your mic. Releasing stops the mic, sends to Hermes, and keeps spoken updates & replies playing"
                  onClick={() => talk.set({ pushToTalk: !talk.prefs.pushToTalk })}
                >
                  <Mic size={14} strokeWidth={1.6} className={talk.prefs.pushToTalk ? 'text-ac' : 'text-tx3'} />
                  <span className="flex-1">Hold to speak</span>
                  <kbd className="kbd">L-Alt</kbd>
                  <span className={`set-chip ${talk.prefs.pushToTalk ? 'bg-ps/15 text-ps' : 'bg-sf3 text-tx3'}`}>{talk.prefs.pushToTalk ? 'On' : 'Off'}</span>
                </button>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={live}
                  className="menu-item"
                  disabled={!live && (dictation.state !== 'idle' || dictation.hasMic === false)}
                  title={live ? 'Turn Voice off and stop listening (Alt+Shift+V)' : 'Turn continuous Voice on so Hermes listens hands-free and speaks replies (Alt+Shift+V)'}
                  onClick={() => { close(); talk.set({ conversation: !live }) }}
                >
                  <AudioLines size={14} strokeWidth={1.6} className={live ? 'text-[color:var(--g-new)]' : 'text-tx3'} />
                  <span className="flex-1">Voice listening</span>
                  <span className={`set-chip ${live ? 'bg-ps/15 text-ps' : 'bg-sf3 text-tx3'}`}>{live ? 'On' : 'Off'}</span>
                </button>
                {live ? (
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={talk.muted}
                    className="menu-item"
                    title={talk.muted ? 'Unmute microphone and keep listening (or hold Left Alt to talk)' : 'Pause the microphone while keeping Voice on'}
                    onClick={() => talk.toggleMute()}
                  >
                    <MicOff size={14} strokeWidth={1.5} className={talk.muted ? 'text-rk' : 'text-tx3'} />
                    <span className="flex-1">Mute microphone</span>
                    <span className={`set-chip ${talk.muted ? 'bg-rk/15 text-rk' : 'bg-sf3 text-tx3'}`}>{talk.muted ? 'Muted' : 'Live'}</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={wake.enabled}
                  className="menu-item"
                  disabled={wake.pending}
                  title={wake.hint || (wake.listening ? `Listening for "${wake.phrase}". Click to turn off` : `Listen hands-free for "${wake.phrase}" to start voice chat`)}
                  onClick={() => { void wake.setEnabled(!wake.enabled) }}
                >
                  <MicVocal size={14} strokeWidth={1.6} className={wake.listening ? 'text-[color:var(--g-new)]' : wake.enabled ? 'text-tx2' : 'text-tx3'} />
                  <span className="flex-1 truncate">&ldquo;{wake.phrase}&rdquo; wake</span>
                  <span className={`set-chip ${wake.listening ? 'bg-ps/15 text-ps' : wake.paused ? 'bg-sf3 text-tx2' : 'bg-sf3 text-tx3'}`}>
                    {wake.pending ? '…' : wake.listening ? 'Listening' : wake.paused ? 'Paused' : wake.enabled ? 'On' : 'Off'}
                  </span>
                </button>
              </>
            )}
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              disabled={dictation.state === 'reading' || live || (dictation.hasMic === false && !recording)}
              title={recording ? 'Stop dictation and insert text into the message box' : live ? 'Turn Voice off before using one-shot dictation' : 'Transcribe once into the message box without sending'}
              onClick={() => { close(); dictation.toggle() }}
            >
              <Mic size={14} strokeWidth={1.5} className={recording ? 'text-rk' : 'text-tx3'} />
              <span className="flex-1">{recording ? 'Stop dictation' : 'Dictate into box'}</span>
            </button>
            {dictation.hasMic === false ? <p className="px-2 pb-1 text-xs text-tx3">No microphone detected on this computer.</p> : null}
            {pane ? null : (
              <>
                <div className="divider my-1" />
                <div className="label px-2 py-1">Spoken output</div>
                <button type="button" role="menuitemcheckbox" aria-checked={talk.prefs.readAloud} className="menu-item"
                  title={talk.prefs.readAloud ? 'Stop automatically speaking updates & replies for typed messages' : 'Automatically speak 80 s updates & replies even for typed messages (Hold Left Alt always speaks replies)'}
                  onClick={() => talk.set({ readAloud: !talk.prefs.readAloud })}>
                  <Volume2 size={14} strokeWidth={1.5} className="text-tx3" />
                  <span className="flex-1">Auto-read replies</span>
                  {talk.prefs.readAloud ? <Check size={14} strokeWidth={1.6} className="text-ac" /> : null}
                </button>
                <button type="button" role="menuitemcheckbox" aria-checked={talk.prefs.narrateProgress} className="menu-item"
                  title="Speak as Hermes in first person with articulate briefings and 80-second insight updates during long tasks"
                  onClick={() => talk.set({ narrateProgress: !talk.prefs.narrateProgress })}>
                  <AudioWaveform size={14} strokeWidth={1.5} className="text-tx3" />
                  <span className="flex-1">Conversational updates</span>
                  {talk.prefs.narrateProgress ? <Check size={14} strokeWidth={1.6} className="text-ac" /> : null}
                </button>
                {!talk.prefs.narrateProgress ? (
                  <button type="button" role="menuitemcheckbox" aria-checked={talk.prefs.streamSpeech} className="menu-item"
                    title={talk.prefs.streamSpeech ? 'Wait until a reply finishes before speaking it' : 'Speak each sentence as Hermes generates it instead of waiting for the full reply'}
                    onClick={() => talk.set({ streamSpeech: !talk.prefs.streamSpeech })}>
                    <AudioWaveform size={14} strokeWidth={1.5} className="text-tx3" />
                    <span className="flex-1">Stream speech</span>
                    {talk.prefs.streamSpeech ? <Check size={14} strokeWidth={1.6} className="text-ac" /> : null}
                  </button>
                ) : null}
                <button type="button" role="menuitemcheckbox" aria-checked={talk.prefs.bargeIn} className="menu-item"
                  title={talk.prefs.bargeIn ? 'Do not stop spoken replies when you talk' : 'While Voice or Hold Left Alt is used, speaking stops Hermes mid-sentence'}
                  onClick={() => talk.set({ bargeIn: !talk.prefs.bargeIn })}>
                  <MicVocal size={14} strokeWidth={1.5} className="text-tx3" />
                  <span className="flex-1">Interrupt by speaking</span>
                  {talk.prefs.bargeIn ? <Check size={14} strokeWidth={1.6} className="text-ac" /> : null}
                </button>
              </>
            )}
            <div className="divider my-1" />
            <button type="button" role="menuitem" className="menu-item" title={`Configure microphone (${micSummary}), speaker, speed, and voice providers`}
              onClick={() => { close(); openSettings('voice', 'conversation') }}>
              <SlidersHorizontal size={14} strokeWidth={1.5} className="text-tx3" />
              <span className="flex-1">Voice settings…</span>
              <span className="max-w-28 truncate text-xs text-tx3">{micSummary}</span>
            </button>
          </div>
        )}
      </Menu>
    </div>
  )
}

const kb = (n: number) => (n >= 1_048_576 ? `${+(n / 1_048_576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`)
// A file chip needs a shape, not a picture: its extension, or FILE.
const badge = (name: string) => (name.includes('.') ? name.split('.').pop()!.slice(0, 4).toUpperCase() : 'FILE')

const QUEUE_FOLD = 'hermes-workstation:v1:queue-folded'
const stateWord = { sending: 'Sending', unknown: 'Lost in restart', queued: '', held: 'Held' }

/** What waits behind the running turn, in order: Steer now, Edit and Remove per message (what each is allowed is the store's `canSteer` / `canReplace`). */
function QueueStrip() {
  const useChat = useChatStore()
  const queue = useChat(s => s.queue)
  const busy = useChat(s => s.turn.busy)
  const [folded, setFolded] = useState(() => { try { return localStorage.getItem(QUEUE_FOLD) === '1' } catch { return false } })
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const [failures, setFailures] = useState<Record<string, string>>({})
  const [resuming, setResuming] = useState(false) // a second click while a Resume runs would send the same messages twice
  const twoClick = useTwoClick()
  if (queue.length === 0) return null

  const fold = () => { const next = !folded; setFolded(next); try { localStorage.setItem(QUEUE_FOLD, next ? '1' : '0') } catch { /* a blocked store only loses the preference */ } }
  const run = (id: string, job: Promise<unknown>, done?: () => void) => {
    setFailures(f => ({ ...f, [id]: '' }))
    job.then(done, error => setFailures(f => ({ ...f, [id]: String((error as Error).message) })))
  }
  const save = (id: string, before: string) => {
    if (!editing) return
    const typed = editing.text.trim()
    if (typed === before.trim()) { setEditing(null); return }
    run(id, useChat.getState().replaceQueued(id, typed), () => setEditing(null))
  }
  const resume = (id: string, only?: string) => { setResuming(true); run(id, useChat.getState().resumeHeld(only).finally(() => setResuming(false))) }
  const icon = 'icon-btn !h-6 !w-6 shrink-0'
  // A folded strip still shows a row that failed: its reason must not hide behind the fold.
  const shown = folded ? queue.filter(e => failures[e.id]) : queue
  const held = queue.filter(e => e.status === 'held').length
  const first = queue.find(e => e.status === 'queued')?.id

  return (
    <div className="mb-2 rounded-md bg-sf2 p-1" role="region" aria-label="Waiting messages">
      <button type="button" className="row w-full cursor-pointer text-xs" aria-expanded={!folded} title={folded ? 'Show the messages waiting behind the running reply' : 'Fold the waiting messages to one line'} onClick={fold}>
        {folded ? <ChevronRight size={12} strokeWidth={1.5} className="shrink-0 text-tx3" /> : <ChevronDown size={12} strokeWidth={1.5} className="shrink-0 text-tx3" />}
        <Layers size={12} strokeWidth={1.5} className="shrink-0 text-tx3" />
        <span className="min-w-0 flex-1 truncate text-left">{queueHeading(queue.length, held)}</span>
      </button>
      {/* Stop held them: nothing goes until the user says so. Outside the fold button: a button cannot hold a button. */}
      {held ? (
        <div className="flex items-center gap-2 px-2 pb-1 text-xs text-tx3">
          <span className="min-w-0 flex-1 truncate">Stop held {held === 1 ? 'this message' : 'these messages'}. Nothing is sent until you resume.</span>
          <button type="button" className="btn btn-quiet !h-6 shrink-0 !px-2 text-xs" title={resuming ? 'The held messages are being sent' : 'Send every held message to Hermes, in order'} disabled={resuming} onClick={() => resume('held')}><Play size={12} strokeWidth={1.5} />Resume</button>
        </div>
      ) : null}
      {failures.held ? <p role="alert" className="px-2 pb-1 text-xs text-rk">{failures.held}</p> : null}
      {shown.map(entry => {
        // A skill command of this window is named, not spelled out: `text` is what Hermes runs for it.
        const shownText = entry.label ? cleanUserPrompt(entry.label) : cleanUserPrompt(entry.text)
        const editingThis = editing?.id === entry.id
        const removeId = `remove:${entry.id}`
        return (
          <div key={entry.id} data-queued={entry.id}>
            <div className="row">
              {editingThis ? (
                <input className="input min-w-0 flex-1 !py-1 text-sm" autoFocus value={editing.text} aria-label="Edit the waiting message" title="Edit this waiting message. Enter saves it and Esc cancels."
                  onChange={e => setEditing({ id: entry.id, text: e.target.value })}
                  onKeyDown={e => {
                    if (e.key === 'Escape') { e.preventDefault(); setEditing(null) }
                    else if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); save(entry.id, shownText) }
                  }} />
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate text-xs text-tx" title={shownText}>{shownText}</span>
                  {stateWord[entry.status] ? <span className="shrink-0 text-xs text-tx3" title={entry.status === 'unknown' ? 'Hermes restarted during the turn and lost this message. Remove it so the ones behind it can run.' : entry.status === 'held' ? 'Stop took this message back, so it has not been sent. Resume sends it.' : 'Sent to Hermes, which has not confirmed it yet'}>{stateWord[entry.status]}</span> : null}
                  {entry.status === 'held' ? (
                    <button type="button" className={icon} aria-label="Send this held message" title={resuming ? 'The held messages are being sent' : 'Send this held message to Hermes now'} disabled={resuming} onClick={() => resume(entry.id, entry.id)}><Play size={13} strokeWidth={1.5} /></button>
                  ) : null}
                  {(busy || entry.canSendNext) && entry.admissionId && entry.status === 'queued' ? (
                    <button type="button" className={icon} aria-label="Send next" title={`${busy ? 'Stop the running reply and run' : 'Run'} this message now${entry.id === first ? '' : ', before the ones ahead of it'}`} onClick={() => run(entry.id, useChat.getState().nextQueued(entry.id))}><ListStart size={13} strokeWidth={1.5} /></button>
                  ) : null}
                  {busy && entry.admissionId && entry.status === 'queued' ? (
                    <button type="button" className={icon} aria-label="Steer now" title="Send this message into the running reply at its next step" onClick={() => run(entry.id, useChat.getState().steerQueued(entry.id))}><Navigation size={13} strokeWidth={1.5} /></button>
                  ) : null}
                  {(entry.admissionId && entry.status === 'queued') || entry.status === 'held' ? (
                    <button type="button" className={icon} aria-label="Edit waiting message" disabled={Boolean(entry.label)} title={entry.label ? 'A skill command cannot be edited here. Remove it and type it again.' : entry.status === 'held' ? 'Edit this held message' : 'Edit this waiting message. It moves to the back of the queue.'} onClick={() => setEditing({ id: entry.id, text: shownText })}><Pencil size={13} strokeWidth={1.5} /></button>
                  ) : null}
                  <button type="button" className={`${icon} ${twoClick.armed === removeId ? '!w-auto px-1.5 !text-rk' : ''}`} disabled={entry.status === 'sending'} aria-label={twoClick.armed === removeId ? 'Click again to remove' : 'Remove waiting message'}
                    title={entry.status === 'sending' ? 'Hermes has not confirmed this message yet, so it cannot be removed. Try again in a moment.' : twoClick.armed === removeId ? 'Click again to remove it. It will not be sent' : 'Remove this message from the queue. Takes a second click.'}
                    onClick={() => { if (twoClick.confirm(removeId)) run(entry.id, useChat.getState().removeQueued(entry.id)) }}>
                    {twoClick.armed === removeId ? <span className="text-xs">Remove?</span> : <X size={13} strokeWidth={1.5} />}
                  </button>
                </>
              )}
            </div>
            {failures[entry.id] ? <p role="alert" className="px-2 pb-1 text-xs text-rk">{failures[entry.id]}</p> : null}
          </div>
        )
      })}
    </div>
  )
}

/** `pane`: the message field of a conversation open beside the right column. Its Listening menu has no Read replies aloud or Conversation (they follow the right column), and it does not take the focus by itself. */
export function Composer({ pane = false }: { pane?: boolean }) {
  const actions = useRowMenu() // of the attachments
  const useChat = useChatStore()
  // Subscribe only to fields Composer renders so streamed text/reasoning/tool deltas never re-render the entire 1,400-line Composer.
  const sessionId = useChat(s => s.sessionId)
  const warm = useChat(s => s.warm)
  const turnBusy = useChat(s => s.turn.busy)
  const turnPrompt = useChat(s => s.turn.prompt)
  const waiting = useChat(s => s.turn.waiting?.length ?? 0)
  const turnNotice = useChat(s => s.turn.notice)
  const turnNoticeOp = useChat(s => s.turn.noticeOp)
  const turnConnection = useChat(s => s.turn.connection)
  const policy = useChat(s => s.busyMode)
  const attachments = useChat(s => s.attachments)
  const elsewhere = useElsewhere(s => s.name) // the machine the chats run on, '' for this one
  const suggestion = useChat(s => s.suggestion)
  const autopredict = useComposerAutopredict()
  const { send, stop, steer, redirect, attach, attachBlob, detach, dismissSuggestion } = useChat.getState()
  const turn = { busy: turnBusy, prompt: turnPrompt, notice: turnNotice, noticeOp: turnNoticeOp, connection: turnConnection }
  const draftKey = draftKeyFor(sessionId, warm)
  const draftKeyRef = useRef(draftKey)
  draftKeyRef.current = draftKey
  const text = useDrafts(s => s.drafts[draftKey] ?? '')
  const setText = useCallback((next: string | ((current: string) => string), key = draftKeyRef.current, opts?: DraftEditOptions) => {
    const current = useDrafts.getState().drafts[key] ?? ''
    const value = typeof next === 'function' ? next(current) : next
    useDrafts.getState().setDraft(key, value, opts ?? { discrete: true, prevCaret: box.current?.selectionStart ?? current.length })
  }, [])
  const [failed, setFailed] = useState<string | null>(null)
  const [dictationError, setDictationError] = useState<string | null>(null)
  const [slash, setSlash] = useState<SlashItem[]>([])
  const slashCatalog = useSlashCatalog(s => (sessionId ? s.sessionCatalogs[sessionId]?.catalog : null) ?? s.catalog)
  const slashLoading = useSlashCatalog(s => s.loading)
  const [dismissedText, setDismissedText] = useState<string | null>(null)
  // The list holds `@` files and folders (not slash commands) while this is true; one list at a time.
  const [atOpen, setAtOpen] = useState(false)
  const atOpenRef = useRef(false)
  const sessionIdRef = useRef(sessionId)
  useEffect(() => { sessionIdRef.current = sessionId }, [sessionId])
  const [caret, setCaret] = useState(0)
  const [steering, setSteering] = useState(false)
  const caretTo = useRef<number | null>(null)
  const askNow = useRef(false)
  const [active, setActive] = useState(0)
  const picked = useRef<string | undefined>(undefined) // the highlighted entry
  picked.current = slash[active]?.text
  const listedFor = useRef('') // the word the command list was last built for
  const [dropping, setDropping] = useState(false)
  const [spellBusy, setSpellBusy] = useState(false)
  const rapidOpen = useRapidAsk(s => s.open)
  const rapidStreaming = useRapidAsk(s => Object.keys(s.streamingByTab).length > 0)
  const toggleRapidAsk = useRapidAsk(s => s.toggleWindow)
  const slashBox = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const lastSubmitError = useRef('')
  const textRef = useRef(text)
  textRef.current = text
  const pttHoldRef = useRef<'none' | 'arming' | 'dictate' | 'unmute'>('none')
  const pttArmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Counts real changes of conversation. A new conversation getting its session id is the same one (`warm`, as useAnnotate tells it); `open()` clears `warm`.
  const moved = useRef(0)
  useEffect(() => useChat.subscribe((s, before) => { if (s.sessionId !== before.sessionId && !(before.sessionId === null && s.warm === s.sessionId)) moved.current++ }), [useChat])
  // Draft dictation lands in the field for review; Hold Left Alt (`send`) stops the mic on release, sends to the conversation the user spoke to, and arms TTS only after send succeeds.
  const dictation = useDictation((spoken, recMode, recMoved) => {
    setDictationError(null)
    if (recMode === 'send') {
      if (recMoved !== moved.current) {
        // Never sent into a conversation the user was not speaking to, and never lost: the words wait in the field.
        setText(current => (current.trim() ? `${current.trimEnd()} ${spoken}` : spoken))
        window.dispatchEvent(new CustomEvent('hw:toast', { detail: 'You switched conversations while speaking, so your words are in the message box and were not sent.' }))
        box.current?.focus()
        return
      }
      const existing = textRef.current.trim()
      const combined = existing ? `${existing} ${spoken}` : spoken
      const wasBusy = useChat.getState().turn.busy
      // Keep a typed draft on the main model even when the last words came from push-to-talk.
      void submit(combined, !existing).then(ok => {
        if (!ok) {
          // Never lose spoken words on a failed send: put them in the box beside any draft, and do not arm PTT TTS.
          setText(c => (c.trim() === existing ? combined : `${c.trimEnd()} ${spoken}`.trim()))
          return
        }
        if (existing) { setText(current => (current.trim() === existing ? '' : current)); setSlash([]) } // words typed while it was on its way stay
        const cur = useChat.getState()
        // Only arm when a turn actually started (not a local/no-turn slash command) and still on the same conversation.
        if (cur.sessionId && cur.turn.busy && recMoved === moved.current) useVoicePrefs.getState().armPttSpeech(cur.sessionId, wasBusy)
      })
      box.current?.focus()
      return
    }
    setText(current => (current.trim() ? `${current.trimEnd()} ${spoken}` : spoken))
    useChat.getState().prepare()
    box.current?.focus()
  }, msg => {
    setDictationError(msg)
    setFailed(msg)
  })
  const talk = useVoice(words => submit(words), setFailed, Boolean(pane)) // beside the right column: dictation only (`inert`)
  const pttRef = useRef({ dictation, talk, pane })
  pttRef.current = { dictation, talk, pane }

  // Release/cancel window listeners while Left Alt is arming or held so Alt+Tab, Alt+<key> combos, quick taps, or unmounts never flash the mic or kill TTS.
  useEffect(() => {
    if (pane) return
    const clearArmTimer = () => {
      if (pttArmTimerRef.current !== null) { clearTimeout(pttArmTimerRef.current); pttArmTimerRef.current = null }
    }
    const endPtt = (cancelOnly: boolean) => {
      clearArmTimer()
      const active = pttHoldRef.current
      if (active === 'none') return
      pttHoldRef.current = 'none'
      if (active === 'arming') return // released or combo'd before hold threshold: zero side effects
      if (active === 'unmute') {
        if (!cancelOnly) pttRef.current.talk.sendNow()
        if (useVoicePrefs.getState().prefs.conversation) useVoicePrefs.getState().setMuted(true)
        return
      }
      if (cancelOnly) pttRef.current.dictation.cancel()
      else pttRef.current.dictation.stop()
    }
    const onWinKeyDown = (e: globalThis.KeyboardEvent) => {
      if (pttHoldRef.current === 'none') return
      if (e.code !== 'AltLeft') endPtt(true) // Alt+Tab, Alt+Shift+V, Alt+Arrow, etc. -> cancel cleanly
    }
    const onWinKeyUp = (e: globalThis.KeyboardEvent) => {
      if (pttHoldRef.current === 'none' || e.code !== 'AltLeft') return
      if (pttHoldRef.current !== 'arming') e.preventDefault() // avoid menu-bar focus on real push-to-talk release
      endPtt(false)
    }
    const onWinBlur = () => endPtt(true)
    window.addEventListener('keydown', onWinKeyDown, true)
    window.addEventListener('keyup', onWinKeyUp, true)
    window.addEventListener('blur', onWinBlur)
    return () => {
      endPtt(true)
      window.removeEventListener('keydown', onWinKeyDown, true)
      window.removeEventListener('keyup', onWinKeyUp, true)
      window.removeEventListener('blur', onWinBlur)
    }
  }, [pane])
  const speech = useSpeech()
  const speechErr = useSpeechError()
  useEffect(() => { if (dictation.state !== 'idle') setDictationError(null) }, [dictation.state])
  const voiceError = talk.error || dictationError || (!pane && talk.prefs.conversation ? speechErr : null)
  // What the user is saying now, before the transcript lands (dictation, Hold Left Alt or voice chat): display only.
  const liveWords = (dictation.state !== 'idle' ? dictation.partial : '') || talk.partial

  // Refocus only on mount and real conversation switches — never when a warm session receives its id 3-5 s after the first key (avoids stealing focus from a terminal or browser tab).
  const prevFocusSession = useRef<string | null | undefined>(undefined)
  useEffect(() => {
    const prev = prevFocusSession.current
    prevFocusSession.current = sessionId
    if (pane) return
    if (prev === null && warm === sessionId) return
    if (dialogOpen()) return
    box.current?.focus()
  }, [pane, sessionId, warm])
  useEffect(() => {
    const restored = useDrafts.getState().drafts[draftKey] ?? ''
    setCaret(restored.length)
    caretTo.current = restored.length
    setSlash([])
    setAtOpen(false)
    atOpenRef.current = false
    setDismissedText(null)
    setFailed(null)
  }, [draftKey])
  useEffect(() => {
    slashBox.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active, slash.length])
  useEffect(() => { // grow from 2 to 8 lines
    const el = box.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 44), 8 * 20)}px`
  }, [text])

  useEffect(() => { // the caret goes where a taken reference ended, after React has written the new text
    if (caretTo.current !== null) { box.current?.setSelectionRange(caretTo.current, caretTo.current); setCaret(caretTo.current); caretTo.current = null }
  }, [text, draftKey])

  // Slash completion resolves immediately from the pre-warmed cached catalog (zero RPC per keystroke, never cancelled by `session.create`),
  // anchored to the `/...` token at the caret so `/` still works when surrounding draft text already exists.
  // `@` completion comes from `completeAt`: asked 150 ms after the last key, an answer that is no longer the newest is dropped.
  const slashTok = slashToken(text, caret)
  const slashOpen = slashTok !== null
  const slashRaw = slashTok?.raw ?? ''
  const slashKey = slashTok ? `${slashTok.start}:${slashTok.raw}` : null
  const slashDismissed = dismissedText !== null && dismissedText === slashKey
  const loadedSlashes = useMemo(() => detectLoadedSlashes(text, slashCatalog, OWN_SLASH_NAMES), [text, slashCatalog])
  const armedKind = loadedSlashes.some(s => s.kind === 'skill') ? 'skill' : loadedSlashes.length > 0 ? 'command' : null
  useEffect(() => {
    if (text.includes('/') && !slashCatalog) void useSlashCatalog.getState().ensure(sessionIdRef.current)
  }, [text, slashCatalog])
  const at = slashOpen ? null : atToken(text, caret)
  const asked = slashOpen ? slashRaw : at?.query ?? null
  useEffect(() => {
    if (!slashOpen) { setDismissedText(null); return }
    if (slashDismissed) return
    const sid = sessionIdRef.current
    if (slashCatalog) {
      atOpenRef.current = false
      setAtOpen(false)
      const items = buildSlashItems(slashCatalog, slashRaw, OWN_SLASH_NAMES)
      // Only the catalog changed (the session's took the global one's place): the highlight stays on its command, so Enter takes that one.
      const kept = listedFor.current === slashRaw ? items.findIndex(i => i.text === picked.current) : -1
      listedFor.current = slashRaw
      setSlash(items)
      setActive(Math.max(0, kept))
      // Respect the 1-hour TTL and warm per-session project-local skills quietly in the background (no-op while fresh).
      void useSlashCatalog.getState().ensure(sid)
      return
    }
    atOpenRef.current = false
    setAtOpen(false)
    setSlash([])
    let stale = false
    const run = () => {
      void useSlashCatalog.getState().ensure(sid).then(cat => {
        if (stale) return
        if (cat) { atOpenRef.current = false; setAtOpen(false); setSlash(buildSlashItems(cat, slashRaw, OWN_SLASH_NAMES)); setActive(0); return }
        // Fallback if `commands.catalog` is unavailable on an older/busy gateway.
        const currentSid = sessionIdRef.current
        return window.gw.request<{ items: SlashItem[] }>('complete.slash', { text: slashRaw, ...(currentSid ? { session_id: currentSid } : {}) })
          .then(r => (r.items ?? []).filter(i => i.kind === 'skill' || isRunnableSlash(i.text, DEFAULT_SLASH_META, OWN_SLASH_NAMES)))
          .then(items => { if (!stale) { atOpenRef.current = false; setAtOpen(false); setSlash(items.slice(0, 40)); setActive(0) } })
          .catch(() => { if (!stale) setSlash([]) })
      })
    }
    // Debounce retries by 80 ms if `commands.catalog` just failed so rapid typing never floods the gateway; cold boot asks at once.
    const timer = useSlashCatalog.getState().lastFailedAt ? setTimeout(run, 80) : (run(), undefined)
    return () => { stale = true; if (timer !== undefined) clearTimeout(timer) }
  }, [slashOpen, slashRaw, slashCatalog, slashDismissed])
  useEffect(() => {
    if (slashOpen) return
    if (asked === null) { setSlash([]); return }
    // Until the answer for these letters lands, the list keeps only what still matches them: Enter must never take an
    // entry of the previous list that the typed word no longer names (a search of a large folder takes seconds).
    if (!atOpenRef.current) setSlash([])
    if (!slashOpen) { const word = asked.toLowerCase(); setSlash(items => items.filter(i => `${i.text} ${i.display ?? ''}`.toLowerCase().includes(word))); setActive(0) }
    let stale = false
    const delay = askNow.current ? 0 : 150 // a folder just taken lists its contents at once
    askNow.current = false
    const timer = setTimeout(() => {
      useChat.getState().completeAt(asked)
        .then(items => { if (!stale) { setAtOpen(true); atOpenRef.current = true; setSlash(items.slice(0, 40)); setActive(0) } })
        .catch(() => { if (!stale) setSlash([]) })
    }, delay)
    return () => { stale = true; clearTimeout(timer) }
    // An `@` list is asked again when its word or session changes, not on every key.
  }, [slashOpen, asked, sessionId, useChat])

  const canSend = Boolean(text.trim() || attachments.length > 0)
  const submit = (said?: unknown, voiceTurn = true): Promise<boolean> => { // `said`: the conversation's words, sent as they are while what is typed stays in the field (a click passes its event: not words)
    const spoken = typeof said === 'string' ? said : undefined
    const typed = (spoken ?? text).trim()
    if (!typed && attachments.length === 0) return Promise.resolve(false)
    const plain = typed || (attachments.length > 0 ? 'See attached.' : '')
    // A prompt sent from the shell carries the window's tab context only when talking to the local workstation instance.
    const tag = useInstances.getState().activeId === 'local' ? workstationTag(pilotTabs(), knownSites().map(site => site.host), explorerLine()) : ''
    const value = typed.startsWith('/') ? plain : plain + tag
    const originKey = draftKeyRef.current
    if (spoken === undefined) setText('')
    if (spoken === undefined) setSlash([])
    setFailed(null)
    lastSubmitError.current = ''
    return (spoken === undefined || !voiceTurn ? send(value) : send(value, undefined, true)).then(() => {
      if (spoken === undefined && !useDrafts.getState().drafts[originKey]) useDrafts.getState().clearDraft(originKey)
      return true
    }, error => {
      lastSubmitError.current = String(error.message)
      // A new conversation's draft key moved to its session while the first message was on its way (`send` names it).
      const key = error.sessionId && useChat.getState().sessionId === error.sessionId ? String(error.sessionId) : originKey
      // Ahead of whatever was typed meanwhile, never over it.
      if (spoken === undefined) setText(current => (current.trim() && current.trim() !== typed ? `${typed}\n${current}` : typed), key)
      if (draftKeyRef.current === key || draftKeyRef.current === originKey) setFailed(String(error.message))
      return false
    }) // a failed send gives the text back to the conversation it started in
  }
  const complete = (item: SlashItem) => {
    if (atOpen) {
      const next = insertReference(text, box.current?.selectionStart ?? caret, item.text)
      askNow.current = !next.done // a folder or a bare `@file:` was taken: the list opens again on what is inside
      if (next.draft !== text) caretTo.current = next.caret
      setText(next.draft); setCaret(next.caret); setSlash([])
      box.current?.focus()
      return
    }
    const next = insertSlash(text, box.current?.selectionStart ?? caret, item.text)
    caretTo.current = next.caret
    setText(next.draft); setCaret(next.caret); setSlash([])
    box.current?.focus()
  }
  const stopTurn = () => { if (!pane) useVoicePrefs.getState().clearPttSpeech(); if (dictation.state === 'recording' && dictation.mode === 'draft') dictation.stop(); void stop().catch(e => setFailed(`Stop failed: ${e.message}`)) }
  const blocked = steerBlock(text, attachments.length, Boolean(turn.prompt || turn.connection))
  // What Enter does while a reply runs: Hermes's busy input policy for text that can reach the reply, else queue.
  const enterDoes = busyAction(policy, blocked)
  const steerNow = async (verb: 'steer' | 'redirect' = 'steer') => {
    if (blocked || steering) return
    const typed = text.trim()
    const originKey = draftKeyRef.current
    setSteering(true); setFailed(null)
    try {
      const out = await (verb === 'steer' ? steer(typed) : redirect(typed))
      // Nothing in the reply saw it (the reply had just ended): send only if still on the originating session so another tab's draft is never submitted.
      if (out === 'undelivered') {
        if (draftKeyRef.current === originKey) void submit()
        return
      }
      const notice = steerNotice(out)
      if (notice) {
        if (draftKeyRef.current === originKey) setFailed(notice)
      } else {
        setText(current => (current.trim() === typed ? '' : current), originKey) // words typed while it was on its way stay
      }
    } catch (error) {
      if (draftKeyRef.current === originKey) setFailed(`${verb === 'steer' ? 'Steer' : 'Interrupt'} failed: ${(error as Error).message}`)
    } finally { setSteering(false) }
  }

  const offeredSuggestion = autopredict && suggestion
    ? offeredPromptSuggestion(suggestion, { hasDraft: Boolean(text || attachments.length), busy: turn.busy, blocked: Boolean(turn.prompt || turn.connection || turn.notice) })
    : null

  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Deterministic per-draft Undo / Redo (Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y) so undo works across typed bursts, programmatic
    // insertions (spell check, prompt library, dictation, slash/@ completion, clipboard paste) and session switches.
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.nativeEvent.isComposing) {
      const k = event.key.toLowerCase()
      const isUndo = (k === 'z' || event.code === 'KeyZ') && !event.shiftKey
      const isRedo = ((k === 'z' || event.code === 'KeyZ') && event.shiftKey) || ((k === 'y' || event.code === 'KeyY') && !event.shiftKey)
      if (isUndo || isRedo) {
        event.preventDefault()
        const curCaret = box.current?.selectionStart ?? caret
        const snap = isUndo
          ? useDrafts.getState().undoDraft(draftKeyRef.current, curCaret)
          : useDrafts.getState().redoDraft(draftKeyRef.current, curCaret)
        if (snap) {
          caretTo.current = snap.caret
          setCaret(snap.caret)
          setSlash([])
        }
        return
      }
    }
    // Hold Left Alt while the message box is focused to activate push-to-talk after a brief 160 ms hold gate (so Alt+Tab & Alt+<key> shortcuts stay untouched).
    // When Fast Voice Control is active (`observe` or `on`), `voiceControlEngine` owns Left Alt universally across Composer, Canvas, Popouts, and Windows.
    if (!pane && useVoiceControl.getState().prefs.mode === 'off' && talk.prefs.pushToTalk && event.code === 'AltLeft' && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      if (event.repeat || pttHoldRef.current !== 'none') return
      const startedIn = moved.current
      pttHoldRef.current = 'arming'
      pttArmTimerRef.current = setTimeout(() => {
        pttArmTimerRef.current = null
        if (pttHoldRef.current !== 'arming') return
        const { talk: liveTalk, dictation: liveDict } = pttRef.current
        if (liveTalk.prefs.conversation) {
          if (liveTalk.muted) {
            pttHoldRef.current = 'unmute'
            useVoicePrefs.getState().setMuted(false)
          } else {
            pttHoldRef.current = 'none'
          }
          return
        }
        if (liveDict.state === 'idle' && liveDict.hasMic !== false) {
          pttHoldRef.current = 'dictate'
          if (liveTalk.prefs.bargeIn && isSpeaking()) stopSpeech()
          void liveDict.start('send', startedIn)
        } else {
          pttHoldRef.current = 'none'
        }
      }, PTT_HOLD_DELAY_MS)
      return
    }
    if (slash.length > 0) {
      if (event.key === 'ArrowDown') { event.preventDefault(); setActive(i => (i + 1) % slash.length); return }
      if (event.key === 'ArrowUp') { event.preventDefault(); setActive(i => (i - 1 + slash.length) % slash.length); return }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) { event.preventDefault(); complete(slash[active] ?? slash[0]); return }
      if (event.key === 'Escape') setDismissedText(slashKey)
      if (event.key === 'Escape') { event.preventDefault(); setSlash([]); return } // consumed: it must not also end a live conversation
    }
    if (slashOpen && !slashCatalog && slashLoading && !slashDismissed && event.key === 'Escape') { event.preventDefault(); setDismissedText(slashKey); return }
    if (offeredSuggestion) {
      if (acceptsPromptSuggestion({ key: event.key, altKey: event.altKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing }, { menuOpen: slash.length > 0 })) {
        event.preventDefault()
        setText(offeredSuggestion)
        setCaret(offeredSuggestion.length)
        caretTo.current = offeredSuggestion.length
        useChat.getState().prepare()
        return
      }
      if (event.key === 'Escape') {
        // Active TTS always silences first on Escape before dismissing a ghost prompt suggestion.
        if (!pane && isSpeaking()) { event.preventDefault(); stopSpeech(); return }
        event.preventDefault()
        dismissSuggestion()
        return
      }
    }
    // The first Esc ends a dictation; the next silences what is being read (the right column's voice: a pane's field leaves it alone), then stops the reply.
    // Hold to talk sends what it hears, so there Esc throws the recording away.
    if (event.key === 'Escape' && dictation.state === 'recording' && !(!pane && talk.prefs.conversation)) { event.preventDefault(); if (dictation.mode === 'send') dictation.cancel(); else dictation.stop(); return }
    if (event.key === 'Escape' && turn.busy && !text) { event.preventDefault(); if (!pane && isSpeaking()) stopSpeech(); else stopTurn(); return }
    // The keys of native Desktop: while a reply runs Enter follows Hermes's busy input policy (interrupt, steer or queue)
    // and Ctrl+Enter queues; with no reply running both send.
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      if (turn.busy && !(event.ctrlKey || event.metaKey) && enterDoes !== 'queue') void steerNow(enterDoes === 'steer' ? 'steer' : 'redirect')
      else submit()
    }
  }

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const image = [...event.clipboardData.items].find(i => i.type.startsWith('image/'))?.getAsFile()
    if (!image) return
    event.preventDefault()
    const reader = new FileReader()
    reader.onload = () => { void attachBlob(image.name || 'pasted-image.png', String(reader.result).split(',')[1] ?? '', image.size) }
    reader.readAsDataURL(image)
  }

  // A command or skill chosen in the palette (string) or a batch of browser annotations ({ text, append }) arrives in this field, never as a blind send.
  useEffect(() => {
    const put = (event: Event) => {
      const detail = (event as CustomEvent).detail
      if (!composesInto(useChat)) return // it goes to the message field that last had focus, the right column's when none had
      const next = typeof detail === 'string' ? detail : typeof detail?.text === 'string' ? detail.text : ''
      if (!next) return
      const append = typeof detail === 'object' && detail !== null && detail.append === true
      setText(current => composeInto(current, next, append))
      const afterLen = (useDrafts.getState().drafts[draftKeyRef.current] ?? '').length
      setCaret(afterLen)
      caretTo.current = afterLen
      useChat.getState().prepare()
      box.current?.focus()
    }
    const clear = () => {
      if (!composesInto(useChat)) return
      setText('')
      setCaret(0)
      caretTo.current = 0
    }
    const fire = () => {
      if (!composesInto(useChat)) return
      void sdRef.current.submit()
    }
    window.addEventListener('hw:compose', put)
    window.addEventListener('hw:compose-clear', clear)
    window.addEventListener('hw:compose-submit', fire)
    return () => {
      window.removeEventListener('hw:compose', put)
      window.removeEventListener('hw:compose-clear', clear)
      window.removeEventListener('hw:compose-submit', fire)
    }
  }, [useChat, setText])

  const drop = async (event: React.DragEvent) => {
    event.preventDefault()
    setDropping(false)
    const paths = [...event.dataTransfer.files].map(file => window.shell.pathForFile(file)).filter(Boolean)
    // A row dragged from the Project tab carries its reference as text, other dropped text is plain text: both go into the field as Add to chat puts them.
    const dropped = paths.length ? '' : event.dataTransfer.getData('text/plain')
    if (dropped.trim()) { setText(current => composeInto(current, dropped, true)); box.current?.focus(); return }
    if (!paths.length) return
    try { const files = await window.shell.attachPaths(paths); if (files.length) void attach(files) } catch (e) { setFailed(`Files were not attached: ${(e as Error).message}`) }
  }

  const pick = () => { void window.shell.pickAttachments().then(files => { if (files.length) void attach(files) }).catch(e => setFailed(`Files were not attached: ${e.message}`)) }

  // Keep global voice store aware of dictation/mic state so Alt+Shift+V and Palette never double-open the mic.
  const vcActive = useVoiceControl(s => s.phase === 'listening' || s.phase === 'transcribing')
  useEffect(() => {
    if (!pane) useVoicePrefs.getState().setDictationMeta({ dictating: dictation.state !== 'idle' || vcActive, hasMic: dictation.hasMic })
  }, [pane, dictation.state, dictation.hasMic, vcActive])

  // Expose live dictation and submit controls to the Stream Deck bridge (no DOM scraping).
  const sdRef = useRef({ dictation, talk, canSend, submit, pane, hasAttachments: attachments.length > 0 })
  sdRef.current = { dictation, talk, canSend, submit, pane, hasAttachments: attachments.length > 0 }
  useEffect(() => registerComposer(useChat, {
    dictationState: () => {
      const { dictation: d, talk: t, pane: isPane } = sdRef.current
      const vcPhase = useVoiceControl.getState().phase
      if (!isPane && vcPhase === 'listening') return 'recording'
      if (!isPane && vcPhase === 'transcribing') return 'transcribing'
      if (d.state === 'recording') return 'recording'
      if (d.state === 'reading') return 'transcribing'
      if (!isPane && t.prefs.conversation && !t.muted) {
        if (t.loop.phase === 'listening' || t.loop.phase === 'hearing') return 'recording'
        if (t.loop.phase === 'transcribing') return 'transcribing'
      }
      return 'idle'
    },
    toggleDictation: () => {
      const { dictation: d, talk: t, pane: isPane } = sdRef.current
      if (!isPane && useVoiceControl.getState().phase === 'listening') {
        useVoiceControl.getState().cancelActiveCapture()
        return { ok: true }
      }
      if (!isPane && t.prefs.conversation) return { ok: false, reason: 'conversation mode is active' }
      if (d.state === 'reading' || (!isPane && useVoiceControl.getState().phase === 'transcribing')) return { ok: false, reason: 'still transcribing' }
      if (d.hasMic === false && d.state === 'idle') return { ok: false, reason: 'no microphone connected' }
      d.toggle()
      return { ok: true }
    },
    hasDraft: () => sdRef.current.canSend,
    hasAttachments: () => sdRef.current.hasAttachments,
    isFocused: () => Boolean(box.current) && box.current!.ownerDocument.activeElement === box.current,
    submitDraft: async () => {
      if (!sdRef.current.canSend) return { ok: false, reason: 'draft is empty' }
      const ok = await sdRef.current.submit()
      return ok ? { ok: true } : { ok: false, reason: lastSubmitError.current || 'message not sent' }
    },
    focus: () => { box.current?.focus() }
  }), [useChat])
  useEffect(() => { notifyStreamDeck() }, [dictation.state, talk.prefs.conversation, talk.loop.phase, talk.muted])

  const attachBox = useRef<HTMLDivElement>(null)
  const attachCount = useRef(attachments.length)
  useLayoutEffect(() => {
    const el = attachBox.current
    if (el && attachments.length > attachCount.current) el.scrollTop = el.scrollHeight
    attachCount.current = attachments.length
  }, [attachments.length])

  const runSpellCheckAll = async () => {
    const snapshot = textRef.current
    const startMoved = moved.current
    if (!snapshot.trim() || spellBusy || typeof window.shell?.spellCheckAll !== 'function') return
    setSpellBusy(true)
    setFailed(null)
    try {
      const res = await window.shell.spellCheckAll(snapshot, useChat.getState().sessionId)
      if (moved.current !== startMoved || textRef.current !== snapshot) {
        window.dispatchEvent(new CustomEvent('hw:toast', { detail: 'Draft changed while spell checking; kept your latest edits.' }))
        return
      }
      if (!res.changed) {
        window.dispatchEvent(new CustomEvent('hw:toast', { detail: 'No misspellings found' }))
        return
      }
      const prevCaret = box.current?.selectionStart ?? snapshot.length
      const nextCaret = prevCaret >= snapshot.length ? res.text.length : Math.min(prevCaret, res.text.length)
      caretTo.current = nextCaret
      setText(res.text)
      setCaret(nextCaret)
      box.current?.focus()
      window.dispatchEvent(new CustomEvent('hw:toast', {
        detail: {
          text: res.count === 1 ? 'Fixed 1 misspelled word' : `Fixed ${res.count} misspelled words`,
          actionLabel: 'Undo',
          onAction: () => {
            if (moved.current === startMoved && textRef.current === res.text) {
              caretTo.current = snapshot.length
              setText(snapshot)
              setCaret(snapshot.length)
              box.current?.focus()
            }
          }
        }
      }))
    } catch (error) {
      setFailed(`Spell check failed: ${ipcMessage(error)}`)
    } finally {
      setSpellBusy(false)
    }
  }

  return (
    <div className="relative shrink-0">
      {turn.prompt ? <PromptCard key={turn.prompt.promptId} prompt={turn.prompt} /> : null}
      {waiting ? <p role="status" className="mb-2 px-1 text-xs text-tx3">{waiting === 1 ? '1 more request waits' : `${waiting} more requests wait`} behind this one.</p> : null}
      {turn.connection && sessionId && !turn.prompt ? (
        <ConnectionCard
          key={turn.connection.opId}
          sessionId={sessionId}
          request={turn.connection}
          onUpdated={next => useChat.setState(s => {
            if (s.sessionId !== sessionId || s.turn.connection?.opId !== turn.connection?.opId) return s
            return {
              turn: {
                ...s.turn,
                connection: next.settled ? null : s.turn.connection ? { ...s.turn.connection, ...next } : s.turn.connection
              }
            }
          })}
        />
      ) : null}
      {turn.notice && !turn.prompt && !turn.connection ? (
        <div className="card mx-3 mb-2 flex flex-wrap items-center gap-2 p-3" role="status">
          <p className="min-w-0 flex-1 text-sm text-tx2">Hermes is waiting on {turn.notice === 'connection.request' ? 'its connect-an-app card' : `a prompt (${turn.notice})`}, which this window cannot show yet. Answer it in Hermes Desktop{turn.notice === 'connection.request' && turn.noticeOp ? ', or continue without connecting.' : '.'}</p>
          {turn.notice === 'connection.request' && turn.noticeOp && sessionId ? (
            <button type="button" className="btn btn-secondary" title="Continue this turn without connecting the requested app"
              onClick={() => void window.gw.request('connection.respond', { owner: { type: 'session', session_id: sessionId }, op_id: turn.noticeOp, result: { settled_by: 'continue' } }).catch(error => setFailed(`Could not continue without connecting: ${ipcMessage(error)}`))}>
              Continue without connecting
            </button>
          ) : null}
          <button type="button" className="btn" onClick={() => void window.shell.openNative().then(error => { if (error) setFailed(`Hermes Desktop did not open: ${error}`) }).catch(error => setFailed(`Hermes Desktop did not open: ${ipcMessage(error)}`))}>Open Hermes Desktop</button>
        </div>
      ) : null}
      {slash.length > 0 ? (
        <div ref={slashBox} className="menu-panel absolute bottom-full left-3 right-3 z-40 mb-1 max-h-[300px] overflow-y-auto" role="listbox" aria-label={atOpen ? 'Files and folders' : 'Commands'}>
          {slash.map((item, i) => (
            <button key={`${item.kind ?? 'cmd'}:${item.text}`} type="button" role="option" aria-selected={i === active} data-active={i === active} className="menu-item" onMouseDown={e => e.preventDefault()} onMouseMove={() => setActive(i)} onClick={() => complete(item)}>
              {atOpen
                ? (item.kind === 'folder' ? <Folder size={14} strokeWidth={1.5} className="shrink-0 text-tx3" /> : item.kind === 'file' ? <File size={14} strokeWidth={1.5} className="shrink-0 text-tx3" /> : <AtSign size={14} strokeWidth={1.5} className="shrink-0 text-tx3" />)
                : (item.kind === 'skill' ? <Sparkles size={13} strokeWidth={1.5} className="shrink-0 text-ac" /> : <Terminal size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />)}
              <span className={`num truncate text-tx ${atOpen ? 'min-w-0 flex-1' : 'w-[160px] shrink-0'}`}>{item.display || `/${item.text}`}</span>
              <span className={`truncate text-xs text-tx3 ${atOpen ? 'max-w-[60%] shrink-0' : 'min-w-0 flex-1'}`} title={atOpen ? item.text : undefined}>{(atOpen && atWhere(item)) || item.meta}</span>
              {item.kind === 'skill' ? <span className="rec-pill">skill</span> : null}
            </button>
          ))}
        </div>
      ) : slashOpen && !slashCatalog && slashLoading && !slashDismissed ? (
        <div className="menu-panel absolute bottom-full left-3 right-3 z-40 mb-1" role="status">
          <div className="menu-item text-xs text-tx3">
            <TerminalSpinner size={14} loop="grid" />
            <span>Loading commands...</span>
          </div>
        </div>
      ) : null}
      {/* 10 px over the field, so the conversation never runs into it; the dropdown row has 8 px above and below. */}
      <div className={`composer px-4 pb-2 pt-2.5 ${dropping ? 'rounded-lg outline-dashed outline-1 outline-[var(--ac)]' : ''}`}
        data-slash-armed={armedKind ?? undefined}
        onDragOver={e => { e.preventDefault(); if (!dropping) setDropping(true) }}
        onDragLeave={e => { if (e.currentTarget === e.target) setDropping(false) }}
        onDrop={e => void drop(e)}>
        <QueueStrip />
        {actions.menu}
        {attachments.length > 0 ? (
          <div ref={attachBox} className="mb-2 flex max-h-[40dvh] flex-wrap gap-2 overflow-y-auto overscroll-contain">
            {attachments.map((a, i) => {
              // On another machine the path is a file over there: nothing here reads, opens or reveals it.
              const previewSrc = a.thumb || (a.image && a.path && !elsewhere ? mediaUrl(a.path) : undefined)
              return (
                <HoverPreview
                  key={a.path || `${a.name}:${a.size}:${i}`}
                  image={previewSrc}
                  filePath={!previewSrc && !elsewhere ? a.path : undefined}
                  title={a.name}
                  detail={[a.mime, a.size ? kb(a.size) : 'size unknown', a.path ? (elsewhere ? `On ${elsewhere}` : 'Click to open in canvas') : ''].filter(Boolean).join(' · ')}
                  className="num flex max-w-[230px] items-center gap-1.5 rounded-sm bg-sf2 py-1 pl-1 pr-1 text-xs text-tx2"
                >
                  <button
                    type="button"
                    disabled={!a.path}
                    onContextMenu={e => { if (a.path) actions.open(e, a.name, referenceFor(a.path, false), [...(elsewhere ? [] : [...fileItems(a.path), 'line' as const]), { icon: X, label: 'Remove from the message', on: () => detach(i) }]) }}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left transition-colors enabled:hover:text-tx"
                    title={a.path ? `Open ${a.name} in a canvas tab` : a.name}
                    onClick={() => { if (a.path) openChatFile(a.path) }}
                  >
                    {previewSrc ? <img src={previewSrc} alt="" className="h-7 w-7 shrink-0 rounded-sm object-cover" />
                      : <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm bg-sunk text-xs uppercase tracking-wide text-tx3">{badge(a.name)}</span>}
                    <span className="min-w-0 flex-1 truncate">{a.name}<span className="ml-1 text-tx3">{a.size ? kb(a.size) : ''}</span></span>
                  </button>
                  <button type="button" className="icon-btn !h-5 !w-5 shrink-0" aria-label={`Remove ${a.name}`} title="Remove this attachment from the message" onClick={() => detach(i)}><X size={10} strokeWidth={1.5} /></button>
                </HoverPreview>
              )
            })}
          </div>
        ) : null}
        <div className="input flex flex-col gap-1 !p-1.5 focus-within:shadow-[inset_0_0_0_1px_var(--lnh)]">
          {loadedSlashes.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 px-2 pt-1" data-loaded-slash>
              {loadedSlashes.map(hit => (
                <span key={`${hit.kind}:${hit.name}`}
                  className={`slash-chip ${hit.kind === 'skill' ? 'slash-chip-skill' : 'slash-chip-cmd'}`}
                  data-loaded-slash-item={hit.name}
                  data-loaded-slash-kind={hit.kind}
                  title={hit.description ? `${hit.command} — ${hit.description}` : `${hit.command} (${hit.kind})`}>
                  {hit.kind === 'skill' ? <Sparkles size={12} strokeWidth={1.6} className="shrink-0" /> : <Terminal size={12} strokeWidth={1.6} className="shrink-0" />}
                  <span className="font-medium">{hit.command}</span>
                  <span className="opacity-75">{hit.kind === 'skill' ? 'Skill loaded' : 'Command'}</span>
                  <button type="button" className="slash-chip-x"
                    aria-label={`Remove ${hit.command}`} title={`Remove ${hit.command} from this message`}
                    onClick={() => {
                      const next = removeLoadedSlash(text, hit)
                      setText(next)
                      setCaret(Math.min(hit.start, next.length))
                      box.current?.focus()
                    }}>
                    <X size={11} strokeWidth={1.75} />
                  </button>
                </span>
              ))}
            </div>
          ) : null}
          {liveWords ? <p className="px-2 pt-1 text-sm text-tx3" data-live-words>{liveWords.length > 240 ? `…${liveWords.slice(-240)}` : liveWords}</p> : null}
          <div className="relative">
            <textarea ref={box} data-composer-input spellCheck rows={2} className={`min-h-[44px] w-full resize-none bg-transparent py-1 pl-2 ${offeredSuggestion ? 'pr-10' : 'pr-2'} text-sm text-tx outline-none placeholder:text-n1`}
              placeholder={turn.busy ? 'Adjust or continue' : offeredSuggestion ?? 'Message Hermes, or type / for commands'} value={text}
              onChange={e => { setText(e.target.value, draftKeyRef.current, { prevCaret: caret, discrete: false }); setCaret(e.target.selectionStart); if (e.target.value.trim()) useChat.getState().prepare() }} onSelect={e => { if (caretTo.current === null) setCaret(e.currentTarget.selectionStart) }} onFocus={() => focusCompose(useChat)} onKeyDown={onKey} onPaste={onPaste} aria-label="Message" />
            {offeredSuggestion ? <kbd className="kbd pointer-events-none absolute right-2 top-1.5 opacity-75" aria-hidden>Tab</kbd> : null}
          </div>
          <div className="flex items-center justify-between gap-1">
            <Menu bare up align="left" width={250} icon={<Plus size={16} strokeWidth={1.5} />} title="Attach files" tip="Attach files to this message, or open the file explorer. You can also drop files on the message field or paste an image.">
              {close => (
                <>
                  <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); pick() }}><Paperclip size={14} strokeWidth={1.5} className="shrink-0 text-tx3" /><span className="flex-1">Attach files</span></button>
                  <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); void openExplorer() }}><FolderOpen size={14} strokeWidth={1.5} className="shrink-0 text-tx3" /><span className="flex-1">File explorer</span><span className="text-xs text-tx3">Ctrl+Shift+E</span></button>
                </>
              )}
            </Menu>
            <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
              {talk.prefs.conversation ? (
                <ConversationButton talk={talk} />
              ) : dictation.state !== 'idle' ? (
                <DictateButton dictation={dictation} pushToTalk={!pane && talk.prefs.pushToTalk} />
              ) : (
                <>
                  <button
                    type="button"
                    className="icon-btn shrink-0 text-tx2 hover:text-tx"
                    data-spellcheck-all
                    disabled={spellBusy || !text.trim()}
                    aria-label="Spell check all"
                    title={spellBusy ? 'Checking spelling...' : !text.trim() ? 'Type a message first to spell check' : 'Intelligently fix all misspelled words in this draft'}
                    onClick={() => void runSpellCheckAll()}
                  >
                    {spellBusy ? <TerminalSpinner size={16} loop="ratchet" /> : <SpellCheck size={15} strokeWidth={1.7} />}
                  </button>
                  <PromptLibraryButton
                    currentText={text}
                    onInsert={next => {
                      caretTo.current = next.length
                      setText(next)
                      setCaret(next.length)
                      if (next.trim()) useChat.getState().prepare()
                      box.current?.focus()
                    }}
                  />
                  <button
                    type="button"
                    className={`icon-btn relative shrink-0 ${rapidOpen ? '!text-ac bg-ac/20 ring-1 ring-ac/40' : 'text-tx2 hover:text-ac'}`}
                    data-rapid-ask-btn
                    aria-label="Rapid Response"
                    aria-pressed={rapidOpen}
                    title="Open Rapid Response (Ctrl+Shift+Q) — fast direct side chat with its own saved tabs, isolated from this session's cache and tools"
                    onClick={toggleRapidAsk}
                  >
                    <Zap size={15} strokeWidth={1.8} />
                    {rapidStreaming ? <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-ac animate-pulse" aria-hidden="true" /> : null}
                  </button>
                </>
              )}
              {turn.busy ? (
                <>
                  {canSend ? (
                    <>
                      {/* The one Enter does is marked; the other two are a click away. */}
                      <button type="button" className={`btn btn-quiet shrink-0 !px-2 text-xs ${enterDoes === 'queue' ? '!text-ac' : ''}`} aria-label="Queue message" title={`Send this when the running reply ends${enterDoes === 'queue' ? '. Enter does this too.' : ''} (Ctrl+Enter)`} onClick={submit}>Queue</button>
                      <button type="button" className={`btn btn-quiet shrink-0 !px-2 text-xs ${enterDoes === 'steer' ? '!text-ac' : ''}`} aria-label="Steer the running reply" title={blocked ?? `Send this into the running reply at its next step${enterDoes === 'steer' ? ' (Enter)' : ''}`} disabled={Boolean(blocked) || steering} onClick={() => void steerNow('steer')}>Steer</button>
                      <button type="button" className={`btn btn-quiet shrink-0 !px-2 text-xs ${enterDoes === 'interrupt' ? '!text-ac' : ''}`} aria-label="Interrupt the running reply" title={blocked ?? `Stop the running reply and send this instead${enterDoes === 'interrupt' ? ' (Enter)' : ''}`} disabled={Boolean(blocked) || steering} onClick={() => void steerNow('redirect')}>Interrupt</button>
                    </>
                  ) : null}
                  <button type="button" className="icon-btn shrink-0" aria-label="Stop the running turn" title="Stop the running reply. Messages that wait are held until you resume them. Esc does it too while the message field is empty." onClick={stopTurn}>
                    <Square size={14} strokeWidth={1.5} />
                  </button>
                </>
              ) : !canSend && !pane && !talk.prefs.conversation ? (
                <button
                  type="button"
                  className="icon-btn shrink-0 hover:!text-ac"
                  disabled={dictation.state !== 'idle' || dictation.hasMic === false}
                  aria-label="Start voice chat"
                  data-start-voice-btn
                  title={dictation.hasMic === false ? 'No microphone detected. Connect a microphone to start voice chat' : dictation.state !== 'idle' ? 'Finish dictation first' : 'Start hands-free voice chat (Alt+Shift+V)'}
                  onClick={() => talk.set({ conversation: true })}
                >
                  <AudioLines size={16} strokeWidth={1.6} />
                </button>
              ) : talk.prefs.conversation && !canSend ? null : (
                <button type="button" className={`icon-btn shrink-0 ${canSend ? '!text-ac' : ''}`} disabled={!canSend} aria-label="Send message" title={canSend ? 'Send this message to Hermes (Enter)' : 'Nothing to send yet. Type a message or attach a file'} onClick={submit}>
                  <ArrowUp size={15} strokeWidth={1.75} />
                </button>
              )}
            </div>
          </div>
        </div>
        {failed ? <p role="alert" className="flex items-center gap-2 pt-1 text-xs text-rk"><span className="min-w-0 flex-1">{failed}</span>{dictation.state === 'failed' ? <button type="button" className="btn btn-quiet !h-5 shrink-0 !px-1.5 text-xs" title="Read the recording again" onClick={() => { setFailed(null); setDictationError(null); dictation.retry() }}>Retry</button> : null}<button type="button" className="icon-btn !h-5 !w-5" aria-label="Dismiss" title="Hide this message" onClick={() => { setFailed(null); setDictationError(null); talk.clearError(); if (dictation.state === 'failed') dictation.cancel() }}><X size={12} strokeWidth={1.5} /></button></p> : null}
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5"><ModelControls onError={setFailed} /></div>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {speech.state !== 'idle' ? (
              <button type="button" className="icon-btn" aria-label="Stop reading aloud" title={pane ? 'Stop the reply being read aloud' : 'Stop the reply being read aloud (Esc)'} onClick={stopSpeech}>
                {speech.state === 'loading' ? <TerminalSpinner size={15} loop="wave" /> : <Volume2 size={14} strokeWidth={1.5} className="text-ac" />}
              </button>
            ) : null}
            <WorkflowRecordButton onError={setFailed} />
            <ListeningMenu onError={setFailed} dictation={dictation} talk={talk} speech={speech} voiceError={voiceError} pane={pane} />
          </div>
        </div>
      </div>
    </div>
  )
}