import { ArrowDown, Check, ChevronDown, ChevronUp, Copy, FilePen, FileText, GripHorizontal, Square, X } from 'lucide-react'
import { type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { create } from 'zustand'
import { shortModel } from '../chat/ModelMenus'
import type { SubEntry, SubRow } from '../chat/reduceTurn'
import { StepIcon } from '../chat/stepIcon'
import { parseGatewayError, useChat } from '../chat/useChat'
import { FloatButtons, useFloat } from '../ui/floatWindow'
import { clampFrame, type Frame, placeFrame, readFrame, readPlace, saveFrame, savePlace } from '../ui/frame'
import { MdAnchor, safeMarkdownUrl } from '../ui/LinkContextMenu'
import { remarkWindowsPaths } from '../ui/windowsPaths'
import { TerminalSpinner } from '../ui/TerminalLoader'
import { useTwoClick } from '../ui/twoClick'
import { openChatFile } from '../chat/remoteFile'
import { Orb } from './Orb'
import { ORB_WORD, toolOrb } from './orbMap'
import { useSubs } from './subs'

/** Which sub-agent's window is open, by its id. Opened from its orb in Session metrics. */
export const useSubView = create<{ id: string | null; open(id: string): void; close(): void }>(set => ({ id: null, open: id => set({ id }), close: () => set({ id: null }) }))

const LIVE = new Set(['queued', 'running'])
const toast = (text: string) => window.dispatchEvent(new CustomEvent('hw:toast', { detail: text }))
export const subWord = (sub: Pick<SubRow, 'status' | 'tool'>): string =>
  sub.status === 'queued' ? 'Queued' : sub.status === 'running' ? ORB_WORD[toolOrb(sub.tool)] ?? 'Working' : sub.status === 'completed' ? 'Done' : sub.status.charAt(0).toUpperCase() + sub.status.slice(1)

const compact = (n: number) => (n >= 999_500 ? `${+(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n))
const span = (seconds: number) => (seconds >= 60 ? `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s` : `${+seconds.toFixed(1)}s`)
const fmtClock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}
const fmtOffset = (at: number, base?: number): string => {
  if (!base || at < base) return ''
  const s = Math.floor((at - base) / 1000)
  return s >= 60 ? `+${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `+${s}s`
}
const fmtCost = (usd: number) => (usd > 0 && usd < 0.0001 ? '<$0.0001' : `$${usd.toFixed(usd > 0 && usd < 0.01 ? 4 : 2)}`)

const FRAME_KEY = 'hermes-workstation:v1:sub-window'
const SUB_MIN_W = 480
const SUB_MIN_H = 440
const view = () => ({ width: window.innerWidth, height: window.innerHeight })
const LONG_GOAL_CHARS = 180

function fitSubFrame(saved: Partial<Frame> | null, v: { width: number; height: number }): Frame {
  const base = placeFrame(saved, v)
  const w = Math.max(Math.min(SUB_MIN_W, v.width - 24), base.w)
  const h = Math.max(Math.min(SUB_MIN_H, v.height - 24), base.h)
  return clampFrame({ ...base, w, h }, v)
}

type LogFilter = 'all' | 'tool' | 'thought'

function buildTraceText(sub: SubRow): string {
  const parts = [`Sub-agent S${sub.index + 1} (${subWord(sub)})${sub.model ? ` · ${sub.model}` : ''}`]
  if (sub.goal) parts.push(`\nAsked to:\n${sub.goal}`)
  if (sub.log.length) {
    parts.push('\nProcess:')
    for (const entry of sub.log) {
      parts.push(entry.kind === 'tool'
        ? `- ${entry.tool}${entry.text && entry.text !== entry.tool ? ` ${stripToolPrefix(entry.tool || '', entry.text)}` : ''}`
        : `- [thought] ${entry.text}`)
    }
  }
  if (sub.summary) parts.push(`\nHanded back:\n${sub.summary}`)
  return parts.join('\n')
}

const stripToolPrefix = (tool: string, text: string): string => {
  const t = text.trim()
  if (!t || t === tool) return ''
  return t.startsWith(`${tool} `) ? t.slice(tool.length).trimStart() : t
}

function SubToolRow({ entry, active, offset }: { entry: SubEntry; active: boolean; offset: string }) {
  const tool = entry.tool || 'tool'
  const detail = stripToolPrefix(tool, entry.text || '')
  return (
    <div
      data-step={active ? 'now' : undefined}
      className={`proc tool-line flex items-start gap-2 rounded-sm px-2.5 py-1.5 transition-colors ${active ? 'is-sel text-tx' : 'hover:bg-sf'}`}
    >
      <StepIcon name={tool} className={`mt-[2px] ${active ? 'animate-pulse text-ac' : 'text-tx2'}`} />
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words leading-[16px]">
        <span className={`inline-block rounded-sm px-1.5 py-px font-medium ${active ? 'bg-ac/20 text-ac' : 'bg-sf2 text-tx'}`}>{tool}</span>
        {detail ? <span className="ml-1.5 text-tx2">{detail}</span> : null}
      </span>
      {offset ? <span className="num shrink-0 text-tx2">{offset}</span> : null}
    </div>
  )
}

function SubThoughtRow({ entry, active, offset }: { entry: SubEntry; active: boolean; offset: string }) {
  return (
    <div
      data-step={active ? 'now' : undefined}
      className={`proc flex items-start gap-2 rounded-md px-2.5 py-2 text-xs leading-[18px] ${active ? 'border border-ac/50 bg-ac/15 text-tx' : 'float-card-ac text-tx'}`}
    >
      <StepIcon thought className={`mt-[3px] ${active ? 'animate-pulse text-ac' : 'text-ac'}`} />
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{entry.text}</span>
      {offset ? <span className="num shrink-0 text-tx2">{offset}</span> : null}
    </div>
  )
}

const EMPTY_LOG: SubEntry[] = []

const SUB_MD_COMPONENTS = {
  a: (props: any) => <MdAnchor {...props} />,
  img: ({ node: _node, src, alt }: any) => {
    const safe = safeMarkdownUrl(src)
    if (!safe) return <span className="text-xs text-tx3">{alt || 'image'}</span>
    return <a href={safe} target="_blank" rel="noreferrer" className="text-xs text-ac underline">{alt || safe}</a>
  }
}

/** What one sub-agent was asked, what it has done so far and what it handed back: everything the gateway reports about a
 *  child to its parent, as it arrives. The window stays on a sub-agent after it has finished and after the next turn
 *  starts (the last state seen is kept), and closes with the conversation.
 *
 *  It is a window, not a modal: it is moved by its title bar and resized by its corner, the rest of the app stays usable
 *  beside it (so a sub-agent can be watched while working), and it opens where and as large as it was left. */
export function SubAgentWindow() {
  const id = useSubView(s => s.id)
  const close = useSubView(s => s.close)
  const open = useSubView(s => s.open)
  const subs = useSubs()
  const sessionId = useChat(s => s.sessionId)
  const live = subs.find(s => s.id === id)
  const [kept, setKept] = useState<SubRow | null>(null)
  useEffect(() => { if (live) setKept(live) }, [live])
  useEffect(() => { close(); setKept(null) }, [sessionId, close])

  const [frame, setFrame] = useState<Frame>(() => fitSubFrame(readFrame(FRAME_KEY), view()))
  const [goalExpanded, setGoalExpanded] = useState(false)
  const [summaryExpanded, setSummaryExpanded] = useState(false)
  const [filesExpanded, setFilesExpanded] = useState(false)
  const [filter, setFilter] = useState<LogFilter>('all')
  const [copiedKey, setCopiedKey] = useState<'trace' | 'goal' | 'summary' | null>(null)
  const [following, setFollowing] = useState(true)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [steerText, setSteerText] = useState('')
  const [steerPending, setSteerPending] = useState(false)
  const [steerState, setSteerState] = useState<{ ok: boolean; text: string } | null>(null)
  const [steerUnavailable, setSteerUnavailable] = useState(false)
  const [tailOpen, setTailOpen] = useState(false)
  const [tail, setTail] = useState<{ available: boolean; text: string; truncated: boolean } | null>(null)
  const [tailUnavailable, setTailUnavailable] = useState(false)

  const two = useTwoClick()
  const panel = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; from: Frame } | null>(null)
  const log = useRef<HTMLDivElement>(null)
  const followingRef = useRef(true)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const sub = live ?? (kept?.id === id ? kept : null)
  const isOpen = Boolean(id && sub)
  const running = Boolean(sub && LIVE.has(sub.status))
  const float = useFloat({ name: 'sub', title: sub ? `Sub-agent S${sub.index + 1}` : 'Sub-agent', open: isOpen, min: { w: SUB_MIN_W, h: SUB_MIN_H }, place: isOpen ? readPlace(FRAME_KEY) : null, onPlace: place => savePlace(FRAME_KEY, place), onClose: close })

  useEffect(() => {
    setGoalExpanded(false)
    setSummaryExpanded(false)
    setFilesExpanded(false)
    setFilter('all')
    setSteerText('')
    setSteerPending(false)
    setSteerState(null)
    setSteerUnavailable(false)
    setTailOpen(false)
    setTail(null)
    setTailUnavailable(false)
    followingRef.current = true
    setFollowing(true)
  }, [id])

  useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current) }, [])

  // `no-drag` on the panel: the top strip of the app is where the operating system drags the app window, and a window of
  // ours lying over that strip would otherwise lose its mouse to it and could not be taken hold of again.
  useEffect(() => { if (isOpen) { setFrame(f => fitSubFrame(f, view())); panel.current?.focus() } }, [isOpen])
  useEffect(() => {
    if (!isOpen) return
    const onResize = () => setFrame(f => fitSubFrame(f, view()))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [isOpen])

  // Live 1 s elapsed clock while the inspected sub-agent is queued or running.
  useEffect(() => {
    if (!isOpen || !running) return
    setNowMs(Date.now())
    const timer = setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [isOpen, running])

  // The extended transcript: poll only while this window is open on a running child and the section is open.
  const subId = sub?.id
  useEffect(() => {
    if (!isOpen || !running || !tailOpen || !sessionId || tailUnavailable || !subId || /^\d+$/.test(subId)) return
    let cancelled = false
    let pending = false
    const refresh = async () => {
      if (pending || document.visibilityState === 'hidden') return
      pending = true
      try {
        const out = await window.gw.request<{ available?: boolean; text?: string; truncated?: boolean }>('subagent.tail', { session_id: sessionId, subagent_id: subId })
        if (!cancelled) setTail({ available: Boolean(out?.available), text: typeof out?.text === 'string' ? out.text.slice(-16384) : '', truncated: Boolean(out?.truncated) })
      } catch (error) {
        if (cancelled) return
        if ((parseGatewayError(error) as { code?: number }).code === -32601) setTailUnavailable(true)
        else setTail({ available: false, text: '', truncated: false })
      } finally { pending = false }
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), 2000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [isOpen, running, tailOpen, sessionId, subId, tailUnavailable])

  const logEntries = sub?.log ?? EMPTY_LOG
  const toolEntriesCount = useMemo(() => logEntries.filter(e => e.kind === 'tool').length, [logEntries])
  const thoughtEntriesCount = logEntries.length - toolEntriesCount
  const filteredLog = useMemo(
    () => (filter === 'all' ? logEntries : logEntries.filter(e => e.kind === filter)),
    [logEntries, filter]
  )

  // Follow the newest line automatically unless the user scrolled up.
  useEffect(() => {
    const el = log.current
    if (el && followingRef.current) el.scrollTop = el.scrollHeight
  }, [filteredLog.length, id, float.ready])

  if (!id || !sub) return null

  const keep = (next: Frame) => { setFrame(next); saveFrame(FRAME_KEY, next) }
  const resetFrame = () => keep(fitSubFrame(null, view()))
  const onGrab = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('button')) return
    drag.current = { x: event.clientX, y: event.clientY, from: frame }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const onMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d) return
    setFrame(clampFrame({ ...d.from, x: d.from.x + event.clientX - d.x, y: d.from.y + event.clientY - d.y }, view()))
    float.dragged(event)
  }
  const onDrop = (event: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d) return
    drag.current = null
    if (!float.dropped(event, { x: d.x - d.from.x, y: d.y - d.from.y })) saveFrame(FRAME_KEY, frame)
  }
  const onSized = () => {
    if (float.isOut || panel.current?.ownerDocument !== document) return // the release that moved it out ends here too, a moment later
    const box = panel.current?.getBoundingClientRect()
    if (box && (Math.round(box.width) !== frame.w || Math.round(box.height) !== frame.h)) keep({ ...frame, w: Math.round(box.width), h: Math.round(box.height) })
  }
  const copyText = (key: 'trace' | 'goal' | 'summary', text: string) => {
    if (!text) return
    void window.shell?.copy?.(text).then(ok => {
      if (!ok) return
      setCopiedKey(key)
      if (copyTimer.current) clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopiedKey(k => (k === key ? null : k)), 1400)
    }).catch(() => {})
  }
  const stopping = two.armed === `stop:${sub.id}`
  const stop = () => {
    if (!two.confirm(`stop:${sub.id}`)) return
    window.gw.request<{ found?: boolean }>('subagent.interrupt', { session_id: sessionId, subagent_id: sub.id }).then(
      out => toast(out?.found ? `Sub-agent S${sub.index + 1} is stopping` : `Sub-agent S${sub.index + 1} had already finished`),
      error => toast(`Sub-agent S${sub.index + 1} was not stopped: ${parseGatewayError(error).message}`)
    )
  }
  const steer = () => {
    const text = steerText.trim()
    if (!text || !sessionId || steerPending) return
    setSteerPending(true)
    setSteerState(null)
    window.gw.request<{ status?: string }>('subagent.steer', { session_id: sessionId, subagent_id: sub.id, text }).then(out => {
      if (out?.status !== 'queued') { setSteerState({ ok: false, text: 'Hermes did not take the message.' }); return }
      setSteerText('')
      setSteerState({ ok: true, text: 'Message queued for this sub-agent.' })
    }, error => {
      const parsed = parseGatewayError(error) as Error & { code?: number }
      if (parsed.code === -32601) { setSteerUnavailable(true); return }
      setSteerState({ ok: false, text: `Not sent: ${parsed.message}` })
    }).finally(() => setSteerPending(false))
  }
  const jumpLatest = () => {
    followingRef.current = true
    setFollowing(true)
    const el = log.current
    if (el) el.scrollTop = el.scrollHeight
  }

  const failed = !running && sub.status !== 'completed'
  const baseAt = sub.startedAt ?? sub.log[0]?.at
  const elapsedLabel = running && baseAt
    ? fmtClock(nowMs - baseAt)
    : sub.seconds !== undefined
      ? span(sub.seconds)
      : ''
  const goalText = sub.goal || 'No goal was reported.'
  const goalLong = goalText.length > LONG_GOAL_CHARS || goalText.split('\n').length > 3
  const filesWritten = sub.filesWritten ?? []
  const filesRead = sub.filesRead ?? []
  const totalFiles = filesWritten.length + filesRead.length

  const metrics = [
    sub.seconds !== undefined ? { label: 'Time', value: span(sub.seconds) } : null,
    sub.calls !== undefined ? { label: 'Calls', value: String(sub.calls) } : null,
    sub.toolCount ? { label: 'Tools', value: String(sub.toolCount) } : null,
    sub.tokensIn !== undefined ? { label: 'Tokens', value: `${compact(sub.tokensIn)} in · ${compact(sub.tokensOut ?? 0)} out` } : null,
    sub.costUsd !== undefined ? { label: 'Cost', value: fmtCost(sub.costUsd) } : null
  ].filter((m): m is { label: string; value: string } => Boolean(m))

  const statusTone = failed ? 'bg-rk/15 text-rk' : running ? 'bg-ac/15 text-ac' : 'bg-ps/15 text-ps'
  const showMetaStrip = subs.length > 1 || Boolean(sub.model)

  return float.wrap(
    <div
      ref={panel}
      tabIndex={-1}
      role="dialog"
      aria-label={`Sub-agent S${sub.index + 1}`}
      data-sub-window
      className="float-window no-drag modal-card fixed z-[90] flex flex-col outline-none"
      style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h, minWidth: SUB_MIN_W, minHeight: SUB_MIN_H, maxWidth: 'calc(100vw - 24px)', maxHeight: 'calc(100vh - 24px)' }}
      onPointerUp={onSized}
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); close() } }}
    >
      <div
        className="modal-head shrink-0 cursor-move !gap-2.5 !px-4 !py-2.5"
        title="Drag to move this window, also out to another screen. Double-click to reset its size and position. Drag the bottom-right corner to resize."
        data-sub-grab
        onPointerDown={onGrab}
        onPointerMove={onMove}
        onPointerUp={onDrop}
        onPointerCancel={onDrop}
        onDoubleClick={event => { if (!(event.target as HTMLElement).closest('button')) resetFrame() }}
      >
        <GripHorizontal size={14} strokeWidth={1.5} className="modal-grip shrink-0" aria-hidden="true" />
        <span className="flex h-7 w-7 shrink-0 items-center justify-center">
          {running
            ? <Orb loop={sub.status === 'queued' ? 'breathe' : toolOrb(sub.tool)} size={28} />
            : failed
              ? <span className="flex h-6 w-6 items-center justify-center rounded-full bg-rk/15 text-rk"><X size={14} strokeWidth={1.75} /></span>
              : <span className="flex h-6 w-6 items-center justify-center rounded-full bg-ps/15 text-ps"><Check size={14} strokeWidth={1.75} /></span>}
        </span>
        <span className="shrink-0 text-sm font-semibold text-tx">Sub-agent S{sub.index + 1}</span>
        <span className={`num inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs uppercase tracking-[0.06em] ${statusTone}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${running ? 'animate-pulse bg-ac' : failed ? 'bg-rk' : 'bg-ps'}`} />
          <span>{subWord(sub)}</span>
        </span>
        {elapsedLabel ? (
          <span className="num shrink-0 text-xs text-tx2" title={running ? 'Elapsed time since this sub-agent started' : 'Total duration of this sub-agent'}>
            {elapsedLabel}
          </span>
        ) : null}
        <span className="min-w-0 flex-1" />
        {/* Until Hermes has given it an id of its own (a bare number is its place in the batch) there is nothing to stop. */}
        {running && !/^\d+$/.test(sub.id) ? (
          <button type="button" className={`btn btn-quiet !h-7 shrink-0 text-xs ${stopping ? 'text-rk' : ''}`} onClick={stop}
            title={stopping ? 'Click again to stop this sub-agent. What it has found so far goes back to Hermes.' : 'Stop only this sub-agent. Hermes and the others keep working. Takes a second click.'}>
            <Square size={11} strokeWidth={1.75} />{stopping ? 'Stop it?' : 'Stop'}
          </button>
        ) : null}
        <button
          type="button"
          className="icon-btn !h-7 !w-7 shrink-0 text-tx2 hover:text-tx"
          aria-label="Copy sub-agent trace"
          title="Copy the prompt, process log and outcome to the clipboard"
          onClick={() => copyText('trace', buildTraceText(sub))}
        >
          {copiedKey === 'trace' ? <Check size={14} strokeWidth={1.6} className="text-ps" /> : <Copy size={14} strokeWidth={1.5} />}
        </button>
        <FloatButtons />
        <button
          type="button"
          className="icon-btn icon-btn-close !h-7 !w-7 shrink-0"
          aria-label="Close"
          title={running ? 'Close this window. The sub-agent keeps running in the background (Esc)' : 'Close this window (Esc)'}
          onClick={close}
        >
          <X size={14} strokeWidth={1.5} />
        </button>
      </div>

      {running && !steerUnavailable && !/^\d+$/.test(sub.id) ? (
        <form className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-ln-soft px-4 py-2" onSubmit={event => { event.preventDefault(); steer() }}>
          <input className="input !h-7 min-w-0 flex-1 !py-1 text-xs" aria-label="Message this sub-agent" placeholder="Send a note into this sub-agent" value={steerText} onChange={e => setSteerText(e.target.value)} disabled={steerPending} />
          <button type="submit" className="btn btn-secondary !h-7 shrink-0 !px-2 text-xs" disabled={steerPending || !steerText.trim()} title="Hermes adds this to the sub-agent at its next step">{steerPending ? 'Sending' : 'Steer'}</button>
          {steerState ? <p className={`w-full text-xs ${steerState.ok ? 'text-tx2' : 'text-rk'}`} role={steerState.ok ? 'status' : 'alert'}>{steerState.text}</p> : null}
        </form>
      ) : null}

      {showMetaStrip ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-ln bg-bg px-4 py-2">
          {subs.length > 1 ? (
            <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Sub-agents of this turn">
              {subs.map(s => {
                const selected = s.id === id
                const isLive = LIVE.has(s.status)
                const isFail = !isLive && s.status !== 'completed'
                return (
                  <button
                    key={s.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    title={`Switch to sub-agent S${s.index + 1} (${subWord(s)}). Asked to: ${s.goal}`}
                    onClick={() => open(s.id)}
                    className={`num flex h-6 max-w-[180px] items-center gap-1.5 rounded border px-2 text-xs transition-colors ${selected ? 'border-ac bg-ac/15 font-medium text-tx' : 'border-ln-soft bg-sf text-tx2 hover:text-tx'}`}
                  >
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${isLive ? 'animate-pulse bg-ac' : isFail ? 'bg-rk' : 'bg-ps'}`} />
                    <span className="shrink-0 font-medium">S{s.index + 1}</span>
                    <span className="truncate text-tx2">{subWord(s)}</span>
                  </button>
                )
              })}
            </div>
          ) : <span className="label !text-tx2">Model</span>}
          {sub.model ? (
            <span data-sub-model className="num max-w-[280px] truncate rounded border border-ln-soft bg-sf px-2 py-0.5 text-xs text-tx" title={`Model: ${sub.model}`}>
              {shortModel(sub.model) || sub.model}
            </span>
          ) : null}
        </div>
      ) : null}

      <div className="shrink-0 border-b border-ln-soft px-4 py-3">
        <div className="float-card rounded-lg px-3.5 py-2.5">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="label !text-tx2">Asked to</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                className="btn btn-quiet !h-6 !px-2 text-xs text-tx2 hover:text-tx"
                title="Copy the sub-agent's task prompt to the clipboard"
                onClick={() => copyText('goal', goalText)}
              >
                {copiedKey === 'goal' ? <Check size={12} strokeWidth={1.6} className="text-ps" /> : <Copy size={12} strokeWidth={1.5} />}
                <span>{copiedKey === 'goal' ? 'Copied' : 'Copy'}</span>
              </button>
              {goalLong ? (
                <button
                  type="button"
                  data-sub-goal-toggle
                  className="btn btn-quiet !h-6 !px-2 text-xs text-tx2 hover:text-tx"
                  aria-expanded={goalExpanded}
                  title={goalExpanded ? 'Collapse the task prompt to save room for the process log' : 'Expand the full task prompt'}
                  onClick={() => setGoalExpanded(v => !v)}
                >
                  {goalExpanded ? <ChevronUp size={12} strokeWidth={1.5} /> : <ChevronDown size={12} strokeWidth={1.5} />}
                  <span>{goalExpanded ? 'Collapse' : 'Show full'}</span>
                </button>
              ) : null}
            </div>
          </div>
          <div className={`whitespace-pre-wrap break-words text-sm leading-[20px] text-tx ${goalExpanded ? 'max-h-[30vh] overflow-y-auto pr-1' : goalLong ? 'line-clamp-3' : ''}`}>
            {goalText}
          </div>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="relative flex min-h-[110px] flex-1 flex-col px-4 py-3">
          <div className="mb-2 flex shrink-0 flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="label !text-tx2">Process</span>
              <span className="num text-xs text-tx2">
                {toolEntriesCount} {toolEntriesCount === 1 ? 'tool' : 'tools'}
                {thoughtEntriesCount > 0 ? ` · ${thoughtEntriesCount} ${thoughtEntriesCount === 1 ? 'thought' : 'thoughts'}` : ''}
              </span>
              {running ? (
                <span className="inline-flex min-w-0 items-center gap-1.5 rounded-sm bg-ac/15 px-1.5 py-0.5 text-xs text-ac">
                  <TerminalSpinner tone="accent" />
                  <span className="num truncate">{sub.tool || (sub.status === 'queued' ? 'Queued' : 'Working')}</span>
                </span>
              ) : null}
            </div>
            {logEntries.length > 0 && thoughtEntriesCount > 0 ? (
              <div className="segmented" role="group" aria-label="Filter process log">
                {(['all', 'tool', 'thought'] as const).map(kind => (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={filter === kind}
                    onClick={() => setFilter(kind)}
                  >
                    {kind === 'all' ? 'All' : kind === 'tool' ? 'Tools' : 'Thoughts'}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <div
            ref={log}
            data-sub-log
            className="flow-tight min-h-0 flex-1 overflow-y-auto rounded-lg border border-ln-soft bg-bg px-2.5 py-2 pb-4"
            onScroll={e => {
              const el = e.currentTarget
              const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 28
              followingRef.current = nearBottom
              setFollowing(nearBottom)
            }}
          >
            {filteredLog.length === 0 ? (
              <p className="px-1 py-2 text-xs text-tx2">
                {logEntries.length === 0
                  ? (running ? 'Waiting for the first reported step…' : 'It reported no steps.')
                  : `No ${filter === 'tool' ? 'tool calls' : 'thoughts'} recorded.`}
              </p>
            ) : (
              filteredLog.map((entry, i) => {
                const isLatest = running && i === filteredLog.length - 1
                const offset = fmtOffset(entry.at, baseAt)
                return entry.kind === 'tool'
                  ? <SubToolRow key={`${entry.at}-${i}`} entry={entry} active={isLatest} offset={offset} />
                  : <SubThoughtRow key={`${entry.at}-${i}`} entry={entry} active={isLatest} offset={offset} />
              })
            )}
          </div>

          {!following && filteredLog.length > 0 ? (
            <button
              type="button"
              data-sub-jump
              className="btn btn-secondary num absolute bottom-5 right-7 inline-flex !h-7 items-center gap-1 rounded-full !px-3 text-xs"
              title="Scroll back to the newest process step and follow live output"
              onClick={jumpLatest}
            >
              <ArrowDown size={12} strokeWidth={1.6} />
              <span>Latest</span>
            </button>
          ) : null}
        </div>

        {running && !tailUnavailable && !/^\d+$/.test(sub.id) ? (
          <details className="shrink-0 border-t border-ln-soft px-4 py-2 text-xs" data-sub-transcript onToggle={e => setTailOpen(e.currentTarget.open)}>
            <summary className="cursor-pointer select-none text-tx2 hover:text-tx">Transcript</summary>
            <div className="mt-1.5 max-h-[30vh] overflow-y-auto overscroll-contain">
              {tail?.truncated ? <p className="text-tx3">Showing only the end of the transcript.</p> : null}
              {tail?.available ? <pre className="num whitespace-pre-wrap break-words text-xs text-tx2">{tail.text}</pre> : <p className="text-tx3">{tail ? 'The transcript is not available yet.' : 'Waiting for the first line of its transcript.'}</p>}
            </div>
          </details>
        ) : null}

        {!running ? (
          <div className={`flex shrink-0 flex-col border-t border-ln px-4 py-3 ${summaryExpanded ? 'max-h-[58%]' : 'max-h-[44%]'}`}>
            <div className={`flex min-h-0 flex-1 flex-col rounded-lg px-3.5 py-2.5 ${failed ? 'float-card-rk' : 'float-card-ps'}`}>
              <div className="mb-1.5 flex shrink-0 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className={`label ${failed ? '!text-rk' : '!text-ps'}`}>{failed ? 'Ended' : 'Handed back'}</span>
                  {totalFiles > 0 ? (
                    <button
                      type="button"
                      className="num inline-flex items-center gap-1 rounded border border-ln-soft bg-bg2 px-1.5 py-0.5 text-xs text-tx2 hover:text-tx"
                      aria-expanded={filesExpanded}
                      title="Show or hide the files this sub-agent read or edited"
                      onClick={() => setFilesExpanded(v => !v)}
                    >
                      {filesExpanded ? <ChevronDown size={11} strokeWidth={1.5} /> : <ChevronUp size={11} strokeWidth={1.5} />}
                      <span>
                        {filesWritten.length ? `${filesWritten.length} written` : ''}
                        {filesWritten.length && filesRead.length ? ' · ' : ''}
                        {filesRead.length ? `${filesRead.length} read` : ''}
                      </span>
                    </button>
                  ) : null}
                </div>
                <div className="flex items-center gap-1">
                  {sub.summary ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-quiet !h-6 !px-2 text-xs text-tx2 hover:text-tx"
                        title="Copy the sub-agent's final summary to the clipboard"
                        onClick={() => copyText('summary', sub.summary!)}
                      >
                        {copiedKey === 'summary' ? <Check size={12} strokeWidth={1.6} className="text-ps" /> : <Copy size={12} strokeWidth={1.5} />}
                        <span>{copiedKey === 'summary' ? 'Copied' : 'Copy'}</span>
                      </button>
                      {sub.summary.length > 220 ? (
                        <button
                          type="button"
                          className="btn btn-quiet !h-6 !px-2 text-xs text-tx2 hover:text-tx"
                          aria-expanded={summaryExpanded}
                          title={summaryExpanded ? 'Compact the outcome view' : 'Expand the outcome view'}
                          onClick={() => setSummaryExpanded(v => !v)}
                        >
                          {summaryExpanded ? <ChevronDown size={12} strokeWidth={1.5} /> : <ChevronUp size={12} strokeWidth={1.5} />}
                          <span>{summaryExpanded ? 'Compact' : 'Expand'}</span>
                        </button>
                      ) : null}
                    </>
                  ) : null}
                </div>
              </div>

              {filesExpanded && totalFiles > 0 ? (
                <div className="mb-2 flex max-h-20 shrink-0 flex-wrap gap-1 overflow-y-auto pb-0.5">
                  {filesWritten.map(path => (
                    <button key={`w:${path}`} type="button" className="num inline-flex max-w-full items-center gap-1 rounded bg-ps/15 px-1.5 py-0.5 text-xs text-ps hover:bg-ps/25"
                      title={`Open ${path} in the canvas`} onClick={() => openChatFile(path)}>
                      <FilePen size={11} strokeWidth={1.5} className="shrink-0" /><span className="truncate">{path}</span>
                    </button>
                  ))}
                  {filesRead.map(path => (
                    <button key={`r:${path}`} type="button" className="num inline-flex max-w-full items-center gap-1 rounded border border-ln-soft bg-bg2 px-1.5 py-0.5 text-xs text-tx2 hover:text-tx"
                      title={`Open ${path} in the canvas`} onClick={() => openChatFile(path)}>
                      <FileText size={11} strokeWidth={1.5} className="shrink-0 text-tx3" /><span className="truncate">{path}</span>
                    </button>
                  ))}
                </div>
              ) : null}

              <div className="min-h-0 flex-1 overflow-y-auto pr-1">
                {sub.summary ? (
                  <div className="prose-hw text-sm">
                    <Markdown remarkPlugins={[remarkGfm, remarkWindowsPaths]} urlTransform={safeMarkdownUrl} components={SUB_MD_COMPONENTS}>
                      {sub.summary}
                    </Markdown>
                  </div>
                ) : (
                  <p className="text-sm text-tx2">Nothing was handed back.</p>
                )}
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {!running && metrics.length > 0 ? (
        <div data-sub-metrics className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-ln bg-bg px-4 py-2.5 pr-6">
          {metrics.map(m => (
            <span key={m.label} className="num inline-flex items-baseline gap-1.5 rounded border border-ln-soft bg-sf px-2 py-0.5 text-xs">
              <span className="text-tx2">{m.label}</span>
              <span className="font-medium text-tx">{m.value}</span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}
