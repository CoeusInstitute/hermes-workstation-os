import {
  ArrowDown, ArrowUp, Check, ChevronRight, Copy, Eraser, GripHorizontal,
  MessageSquarePlus, Pencil, Plus, RotateCw, Settings, ShieldCheck, Square, X, Zap
} from 'lucide-react'
import { type KeyboardEvent, type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { RapidAskMessage, RapidAskTab } from '../../shared/types'
import { FloatButtons, useFloat } from '../ui/floatWindow'
import { clampFrame, type Frame, placeFrame, readFrame, readPlace, saveFrame, savePlace } from '../ui/frame'
import { bringHome } from '../ui/host'
import { safeMarkdownUrl } from '../ui/LinkContextMenu'
import { TerminalSpinner } from '../ui/TerminalLoader'
import { useTwoClick } from '../ui/twoClick'
import { openSettings } from '../viewport/useTabs'
import { useDrafts } from './drafts'
import { ModelPicker, shortModel, ThinkingPicker, useModelCatalog } from './ModelMenus'
import { clampEffort, effortsFor, findProvider, platforms } from './models'
import { useRapidAsk } from './useRapidAsk'

const FRAME_KEY = 'hermes-workstation:v1:rapid-ask-window'
const RAPID_MIN_W = 480
const RAPID_MIN_H = 440
const view = () => ({ width: window.innerWidth, height: window.innerHeight })

function fitRapidFrame(saved: Partial<Frame> | null, v: { width: number; height: number }): Frame {
  const base = placeFrame(saved ?? { w: 660, h: Math.min(540, Math.round(v.height * 0.7)) }, v)
  const w = Math.max(Math.min(RAPID_MIN_W, v.width - 24), base.w)
  const h = Math.max(Math.min(RAPID_MIN_H, v.height - 24), base.h)
  return clampFrame({ ...base, w, h }, v)
}

const fmtMs = (ms: number | undefined) => (ms === undefined ? '' : ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`)
const fmtCost = (usd: number | undefined) => (usd === undefined || usd <= 0 ? '' : usd < 0.0001 ? '<$0.0001' : `$${usd.toFixed(usd < 0.01 ? 4 : 2)}`)
const fmtTok = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

const RAPID_MD_COMPONENTS = {
  a: ({ node: _node, href, children, ...props }: any) => {
    const safe = safeMarkdownUrl(href)
    if (!safe) return <span className="text-tx2">{children}</span>
    return <a {...props} href={safe} target="_blank" rel="noreferrer">{children}</a>
  },
  img: ({ node: _node, src, alt }: any) => {
    const safe = safeMarkdownUrl(src)
    if (!safe) return <span className="text-xs text-tx3">{alt || 'image'}</span>
    return <a href={safe} target="_blank" rel="noreferrer" className="text-xs text-ac underline">{alt || safe}</a>
  }
}

function formatThreadMarkdown(tab: RapidAskTab): string {
  const lines = [`# ${tab.title} (${tab.model})`]
  for (const m of tab.messages) {
    lines.push('', m.role === 'user' ? '## Question' : `## Answer${m.model ? ` (${shortModel(m.model)})` : ''}`, '', m.content)
  }
  return lines.join('\n')
}

const QUICK_STARTERS = [
  { label: 'Explain simply', seed: 'Explain simply: ' },
  { label: 'Compare options', seed: 'Compare the tradeoffs between ' },
  { label: 'Rewrite clearly', seed: 'Rewrite this concisely in direct prose:\n\n' }
]

/** Draggable, resizable standalone multi-tab Rapid Response chat window that streams directly from OpenRouter
 *  without touching the main Hermes session cache, skills, or Sessions sidebar, while persisting threads for both
 *  user continuity and on-demand reference by Hermes agents. */
export function RapidAskWindow() {
  const open = useRapidAsk(s => s.open)
  const loaded = useRapidAsk(s => s.loaded)
  const tabs = useRapidAsk(s => s.tabs)
  const activeTabId = useRapidAsk(s => s.activeTabId)
  const settings = useRapidAsk(s => s.settings)
  const streamingByTab = useRapidAsk(s => s.streamingByTab)
  const errorByTab = useRapidAsk(s => s.errorByTab)
  const closeWindow = useRapidAsk(s => s.closeWindow)
  const createTab = useRapidAsk(s => s.createTab)
  const selectTab = useRapidAsk(s => s.selectTab)
  const renameTab = useRapidAsk(s => s.renameTab)
  const updateTabModel = useRapidAsk(s => s.updateTabModel)
  const clearTab = useRapidAsk(s => s.clearTab)
  const deleteTab = useRapidAsk(s => s.deleteTab)
  const send = useRapidAsk(s => s.send)
  const regenerate = useRapidAsk(s => s.regenerate)
  const cancel = useRapidAsk(s => s.cancel)

  const options = useModelCatalog(s => s.options)
  const catalog = useModelCatalog(s => s.catalog)
  const offered = useMemo(() => platforms(options?.providers ?? []), [options])
  const openRouterPlatform = useMemo(() => findProvider(offered, 'openrouter'), [offered])

  const activeTab = useMemo(
    () => tabs.find(t => t.id === activeTabId) ?? tabs[0] ?? null,
    [tabs, activeTabId]
  )
  const draftKey = activeTab ? `rapid:${activeTab.id}` : 'rapid:__default__'
  const input = useDrafts(s => s.drafts[draftKey] ?? '')
  const setDraft = useDrafts(s => s.setDraft)
  const undoDraft = useDrafts(s => s.undoDraft)
  const redoDraft = useDrafts(s => s.redoDraft)
  const clearDraft = useDrafts(s => s.clearDraft)

  const [frame, setFrame] = useState<Frame>(() => fitRapidFrame(readFrame(FRAME_KEY), view()))
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameText, setRenameText] = useState('')
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [following, setFollowing] = useState(true)
  const [caret, setCaret] = useState(0)
  const caretTo = useRef<number | null>(null)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const drag = useRef<{ x: number; y: number; from: Frame } | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const boxRef = useRef<HTMLTextAreaElement>(null)
  const followingRef = useRef(true)
  const two = useTwoClick()
  const float = useFloat({ name: 'rapid', title: 'Rapid Response', open, min: { w: RAPID_MIN_W, h: RAPID_MIN_H }, place: open ? readPlace(FRAME_KEY) : null, onPlace: place => savePlace(FRAME_KEY, place), onClose: closeWindow })

  const activeStream = activeTab ? streamingByTab[activeTab.id] : undefined
  const activeError = activeTab ? errorByTab[activeTab.id] : null
  const isStreaming = Boolean(activeStream)

  useEffect(() => {
    const onResize = () => setFrame(f => fitRapidFrame(f, view()))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current) }, [])

  useEffect(() => {
    if (!open) return
    const timer = setTimeout(() => boxRef.current?.focus(), 30)
    return () => clearTimeout(timer)
  }, [open, activeTabId])

  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 40), 6 * 20)}px`
  }, [input, open, activeTabId, float.ready])

  useEffect(() => {
    if (caretTo.current !== null && boxRef.current) {
      boxRef.current.setSelectionRange(caretTo.current, caretTo.current)
      setCaret(caretTo.current)
      caretTo.current = null
    }
  }, [input, draftKey])

  useEffect(() => {
    if (!open) return
    const el = scrollerRef.current
    if (el && followingRef.current) el.scrollTop = el.scrollHeight
  }, [open, activeTab?.messages.length, activeStream?.content, activeStream?.reasoning, float.ready])

  if (!open) return null

  const keepFrame = (next: Frame) => { setFrame(next); saveFrame(FRAME_KEY, next) }
  const resetFrame = () => keepFrame(fitRapidFrame(null, view()))
  const onGrab = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('button, input')) return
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
    if (float.isOut || panelRef.current?.ownerDocument !== document) return // the release that moved it out ends here too, a moment later
    const rect = panelRef.current?.getBoundingClientRect()
    if (rect && (Math.round(rect.width) !== frame.w || Math.round(rect.height) !== frame.h)) {
      keepFrame({ ...frame, w: Math.round(rect.width), h: Math.round(rect.height) })
    }
  }

  const copyText = (key: string, text: string) => {
    if (!text) return
    void window.shell?.copy?.(text).then(ok => {
      if (!ok) return
      setCopiedKey(key)
      if (copyTimer.current) clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopiedKey(k => (k === key ? null : k)), 1400)
    }).catch(() => {})
  }

  const sendToMainChat = (text: string) => {
    if (!text.trim()) return
    window.dispatchEvent(new CustomEvent('hw:compose', { detail: { text: text.trim(), append: true } }))
  }

  const commitRename = () => {
    if (!renamingId) return
    const next = renameText.trim()
    const target = renamingId
    setRenamingId(null)
    if (next) void renameTab(target, next)
  }

  const submitPrompt = () => {
    if (!activeTab || isStreaming) return
    const prompt = input.trim()
    if (!prompt) return
    clearDraft(draftKey)
    followingRef.current = true
    setFollowing(true)
    void send(activeTab.id, prompt)
  }

  const onInputKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.nativeEvent.isComposing) {
      const k = event.key.toLowerCase()
      const isUndo = (k === 'z' || event.code === 'KeyZ') && !event.shiftKey
      const isRedo = ((k === 'z' || event.code === 'KeyZ') && event.shiftKey) || ((k === 'y' || event.code === 'KeyY') && !event.shiftKey)
      if (isUndo || isRedo) {
        event.preventDefault()
        const curCaret = boxRef.current?.selectionStart ?? caret
        const snap = isUndo ? undoDraft(draftKey, curCaret) : redoDraft(draftKey, curCaret)
        if (snap) { caretTo.current = snap.caret; setCaret(snap.caret) }
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submitPrompt()
    }
  }

  const handleModelChange = (nextModel: string) => {
    if (!activeTab || !nextModel) return
    const validEfforts = effortsFor(nextModel, openRouterPlatform, catalog)
    const nextEffort = validEfforts.length === 0
      ? ''
      : activeTab.effort
        ? clampEffort(activeTab.effort, validEfforts) ?? validEfforts[0]
        : validEfforts[0]
    void updateTabModel(activeTab.id, nextModel, nextEffort)
  }

  const handleEffortChange = (nextEffort: string) => {
    if (!activeTab) return
    void updateTabModel(activeTab.id, activeTab.model, nextEffort)
  }

  const messages: RapidAskMessage[] = activeTab?.messages ?? []
  const lastAssistantIdx = (() => {
    for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'assistant') return i
    return -1
  })()

  return float.wrap(
    <div
      ref={panelRef}
      tabIndex={-1}
      role="dialog"
      aria-label="Rapid Response"
      data-rapid-ask-window
      data-modal-tone="accent"
      className="float-window no-drag modal-card fixed z-[92] flex flex-col outline-none"
      style={{
        left: frame.x, top: frame.y, width: frame.w, height: frame.h,
        minWidth: RAPID_MIN_W, minHeight: RAPID_MIN_H,
        maxWidth: 'calc(100vw - 24px)', maxHeight: 'calc(100vh - 24px)'
      }}
      onPointerUp={onSized}
      onKeyDown={event => {
        if (event.key === 'Escape' && !renamingId) {
          event.stopPropagation()
          closeWindow()
        }
      }}
    >
      {/* Draggable Title Bar */}
      <div
        className="modal-head shrink-0 cursor-move !gap-2.5 !px-4 !py-2.5"
        title="Drag to move Rapid Response, also out to another screen. Double-click to reset size and position. Drag bottom-right corner to resize."
        data-rapid-ask-grab
        onPointerDown={onGrab}
        onPointerMove={onMove}
        onPointerUp={onDrop}
        onPointerCancel={onDrop}
        onDoubleClick={event => { if (!(event.target as HTMLElement).closest('button')) resetFrame() }}
      >
        <GripHorizontal size={14} strokeWidth={1.5} className="modal-grip shrink-0" aria-hidden="true" />
        <span className="modal-icon !h-6 !w-6" aria-hidden="true">
          <Zap size={13} strokeWidth={1.8} />
        </span>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="text-sm font-semibold text-tx">Rapid Response</span>
          <span
            className="set-chip hidden border border-ln-soft bg-sf text-tx2 sm:inline-flex"
            title="Calls OpenRouter directly with its own lightweight tab thread. Does not load Hermes skills/tools or alter your main session cache."
          >
            Direct · Isolated
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            className="icon-btn !h-7 !w-7 text-tx2 hover:text-tx"
            disabled={!activeTab || messages.length === 0}
            aria-label="Copy entire thread"
            title="Copy all questions and answers in this tab as Markdown"
            onClick={() => activeTab && copyText('thread', formatThreadMarkdown(activeTab))}
          >
            {copiedKey === 'thread' ? <Check size={14} strokeWidth={1.7} className="text-ps" /> : <Copy size={14} strokeWidth={1.5} />}
          </button>
          <button
            type="button"
            className="icon-btn !h-7 !w-7 text-tx2 hover:text-tx"
            disabled={!activeTab || messages.length === 0}
            aria-label="Send thread to Hermes chat"
            title="Insert this full thread into your main Hermes message input"
            onClick={() => activeTab && sendToMainChat(formatThreadMarkdown(activeTab))}
          >
            <MessageSquarePlus size={14} strokeWidth={1.6} />
          </button>
          <button
            type="button"
            className={`icon-btn !h-7 text-tx2 hover:text-tx ${two.armed === `clear:${activeTab?.id}` ? '!w-auto px-2 !text-rk' : '!w-7'}`}
            disabled={!activeTab || messages.length === 0}
            aria-label={two.armed === `clear:${activeTab?.id}` ? 'Confirm clear thread' : 'Clear messages in this tab'}
            title={two.armed === `clear:${activeTab?.id}` ? 'Click again to clear all messages in this tab' : 'Clear messages in this tab (takes a second click)'}
            onClick={() => { if (activeTab && two.confirm(`clear:${activeTab.id}`)) void clearTab(activeTab.id) }}
          >
            {two.armed === `clear:${activeTab?.id}` ? <span className="text-xs">Clear?</span> : <Eraser size={14} strokeWidth={1.5} />}
          </button>
          <button
            type="button"
            className="icon-btn !h-7 !w-7 text-tx2 hover:text-tx"
            aria-label="Rapid Response model settings"
            title="Configure default Rapid Response model, thinking level, and system prompt in Settings -> Model"
            onClick={() => { openSettings('model', 'main'); bringHome() }}
          >
            <Settings size={14} strokeWidth={1.5} />
          </button>
          <span className="mx-0.5 h-4 w-px bg-ln" aria-hidden="true" />
          <FloatButtons />
          <button
            type="button"
            className="icon-btn icon-btn-close !h-7 !w-7 text-tx2"
            aria-label="Close Rapid Response"
            title="Close window (Esc). Your tabs and threads stay saved when you reopen."
            onClick={closeWindow}
          >
            <X size={14} strokeWidth={1.6} />
          </button>
        </div>
      </div>

      {/* Standalone Multi-Tab Bar */}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-ln bg-bg px-3 py-1.5" data-rapid-ask-tabs>
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pb-0.5" role="tablist" aria-label="Rapid Response threads">
          {tabs.map(tab => {
            const selected = tab.id === activeTab?.id
            const tabBusy = Boolean(streamingByTab[tab.id])
            const isRenaming = renamingId === tab.id
            const armKey = `del:${tab.id}`
            const armed = two.armed === armKey
            const exchanges = Math.ceil(tab.messages.length / 2)
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={selected}
                data-rapid-tab={tab.id}
                className={`group flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors ${
                  tabs.length <= 2 ? 'max-w-[320px]' : 'max-w-[220px]'
                } ${
                  selected ? 'border-ln2 bg-sf2 font-medium text-tx' : 'border-transparent text-tx2 hover:bg-sf hover:text-tx'
                }`}
              >
                {tabBusy ? <TerminalSpinner size={12} loop="wave" /> : null}
                {isRenaming ? (
                  <input
                    autoFocus
                    className="w-[150px] bg-transparent text-xs text-tx outline-none"
                    aria-label="Rename Rapid Response tab"
                    value={renameText}
                    onChange={e => setRenameText(e.target.value)}
                    onBlur={commitRename}
                    onKeyDown={e => {
                      if (e.key === 'Enter') { e.preventDefault(); commitRename() }
                      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setRenamingId(null) }
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="min-w-0 flex-1 truncate text-left"
                    title={`${tab.title} · ${shortModel(tab.model)} (double-click to rename)`}
                    onClick={() => void selectTab(tab.id)}
                    onDoubleClick={() => { setRenamingId(tab.id); setRenameText(tab.title) }}
                  >
                    {tab.title}
                  </button>
                )}
                {!isRenaming && exchanges > 0 ? (
                  <span
                    className="num shrink-0 rounded-sm bg-bg2 px-1 text-xs text-tx2"
                    title={`${exchanges} ${exchanges === 1 ? 'exchange' : 'exchanges'} in this thread`}
                  >
                    {exchanges}
                  </span>
                ) : null}
                {!isRenaming && selected ? (
                  <button
                    type="button"
                    className="icon-btn !h-5 !w-5 shrink-0 text-tx2 hover:text-tx"
                    aria-label={`Rename ${tab.title}`}
                    title="Rename this thread"
                    onClick={e => { e.stopPropagation(); setRenamingId(tab.id); setRenameText(tab.title) }}
                  >
                    <Pencil size={11} strokeWidth={1.6} />
                  </button>
                ) : null}
                {!isRenaming ? (
                  <button
                    type="button"
                    data-rapid-tab-delete={tab.id}
                    className={`icon-btn !h-5 shrink-0 text-tx2 hover:text-tx ${armed ? '!w-auto px-1.5 !text-rk' : '!w-5'}`}
                    aria-label={armed ? `Confirm delete ${tab.title}` : `Delete ${tab.title}`}
                    title={tab.messages.length > 0
                      ? (armed ? 'Click again to permanently delete this thread' : 'Delete this thread (takes a second click)')
                      : 'Close this empty tab'}
                    onClick={e => {
                      e.stopPropagation()
                      if (tab.messages.length === 0 || two.confirm(armKey)) void deleteTab(tab.id)
                    }}
                  >
                    {armed ? <span className="text-xs">Delete?</span> : <X size={12} strokeWidth={1.6} />}
                  </button>
                ) : null}
              </div>
            )
          })}
        </div>
        <button
          type="button"
          data-rapid-ask-new-tab
          className="icon-btn !h-7 !w-7 shrink-0 text-tx2 hover:text-tx"
          aria-label="New Rapid Response tab"
          title={`Open a new Rapid Response tab (starts on default ${shortModel(settings.model)})`}
          onClick={() => void createTab()}
        >
          <Plus size={15} strokeWidth={1.7} />
        </button>
      </div>

      {/* Transcript Body */}
      <div
        ref={scrollerRef}
        data-rapid-ask-messages
        className="fade-top relative min-h-0 flex-1 overflow-y-auto px-4 py-3.5"
        onScroll={e => {
          const el = e.currentTarget
          const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48
          followingRef.current = nearBottom
          setFollowing(nearBottom)
        }}
      >
        {!loaded && tabs.length === 0 ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-tx2">
            <TerminalSpinner size={16} loop="wave" />
            <span>Loading Rapid Response threads…</span>
          </div>
        ) : messages.length === 0 && !activeStream ? (
          <div className="flex h-full flex-col items-center justify-center px-4 text-center">
            <div className="modal-icon mb-2.5 !h-10 !w-10">
              <Zap size={18} strokeWidth={1.7} />
            </div>
            <p className="text-sm font-semibold text-tx">Fast side questions without touching Hermes</p>
            <p className="mt-1.5 max-w-[440px] text-xs leading-5 text-tx2">
              Streams directly from OpenRouter with no Hermes tools, skills, or main session cache impact. Each tab keeps its own lightweight history across reopens, and Hermes agents can reference these Q&amp;As when you ask.
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              {QUICK_STARTERS.map(s => (
                <button
                  key={s.label}
                  type="button"
                  className="btn btn-secondary !h-7 text-xs"
                  onClick={() => {
                    setDraft(draftKey, s.seed, { discrete: true })
                    caretTo.current = s.seed.length
                    boxRef.current?.focus()
                  }}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {messages.map((msg, idx) => {
              const isUser = msg.role === 'user'
              const isLastAssistant = !isUser && idx === lastAssistantIdx
              const shortMeta = !isUser ? [
                msg.model ? shortModel(msg.model) : '',
                msg.effort ? msg.effort : '',
                fmtMs(msg.ttftMs) ? fmtMs(msg.ttftMs) : '',
                fmtCost(msg.costUsd)
              ].filter(Boolean) : []
              const fullMeta = !isUser ? [
                msg.model ? shortModel(msg.model) : '',
                msg.effort ? `thinking: ${msg.effort}` : '',
                fmtMs(msg.ttftMs) ? `TTFT ${fmtMs(msg.ttftMs)}` : '',
                msg.tokensPerSec ? `${msg.tokensPerSec} tok/s` : '',
                msg.promptTokens !== undefined && msg.completionTokens !== undefined
                  ? `${fmtTok(msg.promptTokens)} in · ${fmtTok(msg.completionTokens)} out`
                  : '',
                fmtCost(msg.costUsd)
              ].filter(Boolean) : []
              return (
                <article
                  key={msg.id}
                  data-rapid-ask-msg={msg.role}
                  className={isUser
                    ? 'float-well rounded-lg px-3.5 py-2.5'
                    : 'float-card-ac rounded-lg px-4 py-3'}
                >
                  {isUser ? (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="label text-tx2">You</span>
                        <button
                          type="button"
                          data-rapid-copy={msg.id}
                          className="icon-btn -mr-1 !h-6 !w-6 shrink-0 text-tx2 hover:text-tx"
                          aria-label="Copy question"
                          title="Copy question"
                          onClick={() => copyText(msg.id, msg.content)}
                        >
                          {copiedKey === msg.id ? <Check size={12} strokeWidth={1.7} className="text-ps" /> : <Copy size={12} strokeWidth={1.5} />}
                        </button>
                      </div>
                      <p className="whitespace-pre-wrap break-words text-sm leading-[20px] text-tx">{msg.content}</p>
                    </div>
                  ) : (
                    <>
                      {msg.reasoning ? (
                        <details className="float-well mb-2.5 rounded-md px-3 py-2 text-xs">
                          <summary className="flex cursor-default select-none items-center gap-1.5 font-medium text-tx2">
                            <ChevronRight size={12} className="shrink-0" />
                            <span>Thinking</span>
                            {msg.reasoningTokens ? <span className="num text-tx3">({fmtTok(msg.reasoningTokens)} tokens)</span> : null}
                          </summary>
                          <p className="mt-1.5 whitespace-pre-wrap break-words leading-[18px] text-tx2">{msg.reasoning}</p>
                        </details>
                      ) : null}
                      <div className="prose-hw min-w-0">
                        <Markdown remarkPlugins={[remarkGfm]} components={RAPID_MD_COMPONENTS}>{msg.content}</Markdown>
                      </div>
                      <div className="mt-3 flex items-center justify-between gap-2 border-t border-ln-soft pt-2">
                        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-xs text-tx2">
                          {msg.provider ? <ShieldCheck size={12} strokeWidth={1.6} className="shrink-0 text-ps" aria-hidden="true" /> : null}
                          <span className="num truncate" title={fullMeta.join(' · ')}>
                            {shortMeta.join(' · ')}{msg.stopped ? ' · Stopped' : ''}
                          </span>
                        </div>
                        <div className="ml-auto flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            data-rapid-copy={msg.id}
                            className="btn btn-quiet !h-6 !px-2 text-xs text-tx2 hover:text-tx"
                            aria-label="Copy answer"
                            title="Copy answer to clipboard"
                            onClick={() => copyText(msg.id, msg.content)}
                          >
                            {copiedKey === msg.id ? <Check size={12} strokeWidth={1.7} className="text-ps" /> : <Copy size={12} strokeWidth={1.6} />}
                            <span>{copiedKey === msg.id ? 'Copied' : 'Copy'}</span>
                          </button>
                          <button
                            type="button"
                            data-rapid-handoff={msg.id}
                            className="btn btn-quiet !h-6 !px-2 text-xs text-tx2 hover:text-tx"
                            aria-label="Insert answer into Hermes chat"
                            title="Insert this answer into your main Hermes message input"
                            onClick={() => sendToMainChat(msg.content)}
                          >
                            <MessageSquarePlus size={12} strokeWidth={1.6} />
                            <span>To chat</span>
                          </button>
                          {isLastAssistant && !isStreaming && activeTab ? (
                            <button
                              type="button"
                              data-rapid-regenerate
                              className="btn btn-quiet !h-6 !px-1.5 text-xs text-tx2 hover:text-tx"
                              aria-label="Regenerate answer"
                              title="Regenerate this answer using the selected model and thinking level"
                              onClick={() => void regenerate(activeTab.id)}
                            >
                              <RotateCw size={12} strokeWidth={1.6} />
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </>
                  )}
                </article>
              )
            })}

            {activeStream ? (
              <article data-rapid-ask-streaming className="float-card-ac rounded-lg px-4 py-3">
                <div className="mb-2 flex items-center gap-2 text-xs text-tx2">
                  <TerminalSpinner size={15} loop="wave" />
                  <span className="font-medium text-tx">{shortModel(activeStream.model)}</span>
                  <span className="num text-tx2">
                    {activeStream.content
                      ? (activeStream.ttftMs ? `TTFT ${fmtMs(activeStream.ttftMs)}` : 'Streaming…')
                      : activeStream.reasoning
                        ? 'Thinking…'
                        : 'Waiting for first token…'}
                  </span>
                </div>
                {activeStream.reasoning ? (
                  <details open={!activeStream.content} className="float-well mb-2.5 rounded-md px-3 py-2 text-xs">
                    <summary className="flex cursor-default select-none items-center gap-1.5 font-medium text-tx2">
                      <ChevronRight size={12} className="shrink-0" />
                      <span>Thinking</span>
                    </summary>
                    <p className="mt-1.5 max-h-[140px] overflow-y-auto whitespace-pre-wrap break-words leading-[18px] text-tx2">{activeStream.reasoning}</p>
                  </details>
                ) : null}
                {activeStream.content ? (
                  <div className="prose-hw min-w-0">
                    <Markdown remarkPlugins={[remarkGfm]} components={RAPID_MD_COMPONENTS}>{activeStream.content}</Markdown>
                  </div>
                ) : null}
              </article>
            ) : null}
          </div>
        )}

        {!following && (messages.length > 0 || activeStream) ? (
          <button
            type="button"
            className="btn btn-secondary sticky bottom-2 float-right !h-7 text-xs"
            onClick={() => {
              followingRef.current = true
              setFollowing(true)
              if (scrollerRef.current) scrollerRef.current.scrollTop = scrollerRef.current.scrollHeight
            }}
          >
            <ArrowDown size={12} />Latest
          </button>
        ) : null}
      </div>

      {/* Input & Model/Thinking Controls */}
      <div className="shrink-0 border-t border-ln bg-bg px-4 pb-3 pt-3" data-rapid-ask-composer>
        {activeError ? (
          <p role="alert" className="mb-2 flex items-center gap-2 rounded-md border border-rk/40 bg-rk/15 px-3 py-2 text-xs text-tx">
            <span className="min-w-0 flex-1">{activeError}</span>
          </p>
        ) : null}
        <div className="input flex items-end gap-2 !p-2">
          <textarea
            ref={boxRef}
            data-rapid-ask-input
            spellCheck
            rows={1}
            className="min-h-[36px] min-w-0 flex-1 resize-none bg-transparent py-0.5 text-sm text-tx outline-none placeholder:text-tx3"
            placeholder={activeTab && messages.length > 0 ? 'Ask a follow-up in this thread… (Enter sends)' : 'Ask a rapid question… (Enter sends, Shift+Enter newline)'}
            value={input}
            onChange={e => {
              setDraft(draftKey, e.target.value, { prevCaret: caret, discrete: false })
              setCaret(e.target.selectionStart)
            }}
            onSelect={e => { if (caretTo.current === null) setCaret(e.currentTarget.selectionStart) }}
            onKeyDown={onInputKey}
            aria-label="Rapid Response question"
          />
          {isStreaming && activeTab ? (
            <button
              type="button"
              data-rapid-ask-stop
              className="btn btn-danger !h-7 shrink-0 !px-2.5 text-xs"
              aria-label="Stop response"
              title="Stop streaming"
              onClick={() => void cancel(activeTab.id)}
            >
              <Square size={12} strokeWidth={1.8} />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="button"
              data-rapid-ask-send
              className={`icon-btn !h-7 !w-7 shrink-0 ${input.trim() ? 'bg-ac !text-aci hover:bg-act' : 'text-tx3'}`}
              disabled={!activeTab || !input.trim()}
              aria-label="Send rapid question"
              title="Send directly to OpenRouter (Enter)"
              onClick={submitPrompt}
            >
              <ArrowUp size={15} strokeWidth={1.9} />
            </button>
          )}
        </div>

        <div className="mt-2.5 flex flex-wrap items-center gap-2 pr-3">
          <ModelPicker
            up
            align="left"
            value={activeTab?.model ?? settings.model}
            providerSlug="openrouter"
            allowCustom
            disabled={!activeTab || isStreaming}
            title="Pick the OpenRouter model for this Rapid Response tab"
            label={<span className="model-label truncate">{shortModel(activeTab?.model ?? settings.model) || 'Model'}</span>}
            onSelect={handleModelChange}
          />
          <ThinkingPicker
            up
            align="left"
            model={activeTab?.model ?? settings.model}
            providerSlug="openrouter"
            value={activeTab?.effort ?? settings.effort}
            disabled={!activeTab || isStreaming}
            title="Thinking level for this Rapid Response tab"
            onSelect={handleEffortChange}
          />
          <span
            className="ml-auto text-xs text-tx2"
            title="Saved automatically to Hermes Workstation storage so threads stay across reopens and Hermes agents can reference them on demand."
          >
            {tabs.length} {tabs.length === 1 ? 'tab' : 'tabs'} · Saved
          </span>
        </div>
      </div>
    </div>
  )
}
