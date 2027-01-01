import { ArrowLeftRight, MessageSquare, Square, X } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { Orb } from '../context/Orb'
import { orbFor } from '../context/orbMap'
import { useSessions } from '../sessions/useSessions'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { useTwoClick } from '../ui/twoClick'
import { type Tab, useTabs } from '../viewport/useTabs'
import { ChatProvider, focusCompose, releaseCompose } from './ChatContext'
import { Composer } from './Composer'
import { shortModel } from './ModelMenus'
import { justOpened, paneStore, sessionTitle, swapWithRight } from './panes'
import { EMPTY_TURN } from './reduceTurn'
import { BackgroundWork } from './BackgroundWork'
import { StandingWork } from './StandingWork'
import { Transcript } from './Transcript'

type ChatTab = Extract<Tab, { kind: 'chat' }>

/** The tab's own label in the canvas strip: the conversation's title, with the mark a conversation tab of the right column has. */
export function ChatTabLabel({ tab }: { tab: ChatTab }) {
  const store = paneStore(tab.id)
  const title = useSessions(s => sessionTitle(s.rows, tab.sessionId))
  const listed = useSessions(s => Boolean(s.rows.find(r => r.session_id === tab.sessionId)?.running))
  const own = store(s => (s.turn.prompt || s.turn.connection ? 'alert' : s.turn.busy ? 'run' : ''))
  const mark = own || (listed ? 'pulse' : '')
  return (
    <>
      {mark ? <span data-tab-mark={mark} className={`h-1.5 w-1.5 shrink-0 rounded-full ${mark === 'alert' ? 'animate-pulse bg-rk' : mark === 'pulse' ? 'animate-pulse bg-ac' : 'bg-ac'}`} title={mark === 'alert' ? 'Hermes is waiting for you in this conversation' : 'A reply is running in this conversation'} data-mark={mark} /> : null}
      <span className="max-w-40 truncate" title={title}>{title}</span>
    </>
  )
}

/** A conversation beside the right column: a 36 px header in the canvas's own style, then the same transcript, standing-work strip and
 *  message field the right column has, each reading this pane's store. The column is centred at 900 px, as a file of text is. */
export function ChatPane({ tab, active }: { tab: ChatTab; active: boolean }) {
  const store = paneStore(tab.id)
  const root = useRef<HTMLDivElement>(null)
  const title = useSessions(s => sessionTitle(s.rows, tab.sessionId))
  // Narrow selectors so ChatPane's header does not re-render on every streamed token delta.
  const turnBusy = store(s => s.turn.busy)
  const turnPhase = store(s => s.turn.phase)
  const turnHasPrompt = store(s => Boolean(s.turn.prompt))
  const turnHasConnection = store(s => Boolean(s.turn.connection))
  const turnReviewing = store(s => s.turn.reviewing)
  const turnWait = store(s => s.turn.wait)
  const turnFace = store(s => s.turn.face)
  const turnVerb = store(s => s.turn.verb)
  const turnModel = store(s => s.turn.model)
  const loading = store(s => s.loading)
  const two = useTwoClick()
  const jobs = store(s => s.processes.filter(p => p.running).length)
  const plan = orbFor({ ...EMPTY_TURN, busy: turnBusy, phase: turnPhase, prompt: turnHasPrompt ? ({} as any) : null, connection: turnHasConnection ? ({} as any) : null, reviewing: turnReviewing, wait: turnWait, face: turnFace, verb: turnVerb }, jobs)
  const model = shortModel(turnModel ?? '')
  // The pane shows `tab.sessionId`; a branch made in it moves the tab (and the store has already moved itself).
  useEffect(() => { if (store.getState().sessionId !== tab.sessionId) void store.getState().open(tab.sessionId) }, [store, tab.sessionId])
  // Out of sight, the pane's message field is not where `hw:compose` goes.
  useEffect(() => { if (!active) releaseCompose(store) }, [active, store])
  useEffect(() => { if (justOpened.delete(tab.id)) root.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus() }, [tab.id])
  const toast = (text: string) => window.dispatchEvent(new CustomEvent('hw:toast', { detail: text }))
  const word = loading ? 'Loading' : plan.word

  return (
    <ChatProvider value={store}>
      <div ref={root} className="flex h-full min-h-0 flex-col bg-bg" data-chat-pane={tab.sessionId} onMouseDownCapture={() => focusCompose(store)}>
        <div className="flex h-9 shrink-0 items-center gap-2 bg-sb pl-3 pr-2 shadow-[inset_0_-1px_0_var(--ln-soft)]">
          <MessageSquare size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
          <span className="min-w-0 truncate text-sm text-tx" title={title}>{title}</span>
          <span className="flex shrink-0 items-center gap-1.5" title={`${word}: ${turnBusy ? 'this conversation is working' : jobs ? 'a background process of this conversation is running' : 'this conversation is not running'}`}>
            {turnBusy || turnHasPrompt || jobs ? <Orb loop={plan.loop} size={22} speed={plan.speed} tone={plan.alert ? 'alert' : 'normal'} /> : null}
            <span className={`num text-xs ${plan.alert ? 'text-rk' : 'text-tx3'}`}>{word}</span>
          </span>
          {model ? <span className="num min-w-0 shrink truncate text-xs text-tx3" title={`Model of this conversation: ${turnModel}`}>{model}</span> : null}
          <span className="flex-1" />
          {turnBusy ? (
            <button type="button" className="icon-btn" aria-label="Stop this conversation's reply" title="Stop the running reply in this conversation. Messages that wait are held until you resume them."
              onClick={() => void store.getState().stop().catch(e => toast(`Stop failed: ${(e as Error).message}`))}><Square size={14} strokeWidth={1.5} /></button>
          ) : null}
          <button type="button" className="icon-btn" aria-label="Swap with the right column" title="Swap places with the right column. This conversation goes there and the one there comes here." onClick={() => swapWithRight(tab.id)}>
            <ArrowLeftRight size={14} strokeWidth={1.5} />
          </button>
          {/* Closing never ends the session; one still at work asks for a second click, as a conversation tab of the right column does. */}
          <button type="button" className="icon-btn" aria-label="Close this conversation tab" title={two.armed === tab.id ? 'Click again to close the tab. The session keeps working.' : turnBusy ? 'Close this conversation tab. It is still working, so this takes a second click. The session keeps working.' : 'Close this conversation tab. The session is not ended.'}
            onClick={() => { if (!turnBusy || two.confirm(tab.id)) useTabs.getState().close(tab.id) }}>
            {two.armed === tab.id ? <span className="px-1 text-xs">Close?</span> : <X size={14} strokeWidth={1.5} />}
          </button>
        </div>
        <div className="mx-auto flex min-h-0 w-full max-w-[900px] flex-1 flex-col">
          <Transcript />
          <ErrorBoundary name="Background processes" quiet><BackgroundWork /></ErrorBoundary>
          <ErrorBoundary name="Standing work" quiet><StandingWork /></ErrorBoundary>
          <Composer pane />
        </div>
      </div>
    </ChatProvider>
  )
}
