import { Check, ChevronDown, ChevronRight, Square, SquareTerminal, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { formatElapsed } from '../../shared/kanban'
import { useTwoClick } from '../ui/twoClick'
import { useChatStore } from './ChatContext'
import { failed, type Proc, shortCommand, shownProcesses } from './processes'

const FOLD = 'hermes-workstation:v1:background-folded'

/** `Running · 4m`, `Done · 12s`, `Failed, exit 3 · 2s`: the state in words, with how long it ran. */
const stateOf = (p: Proc, now: number): string => {
  const state = p.running ? 'Running' : p.stopped ? 'Stopped' : failed(p) ? `Failed, exit ${p.exitCode}` : 'Done'
  const until = p.running ? now : p.exitedAt
  return p.startedAt === null || until === null ? state : `${state} · ${formatElapsed((until - p.startedAt) / 1000)}`
}

/** The conversation's background processes above the message field, in the look of the standing-work and queue strips: what
 *  each runs, how long, the latest line it printed, Stop (two clicks) while it runs and Dismiss once it has ended. */
export function BackgroundWork() {
  const useChat = useChatStore()
  const processes = useChat(s => s.processes)
  const [folded, setFolded] = useState(() => { try { return localStorage.getItem(FOLD) === '1' } catch { return false } })
  const [failures, setFailures] = useState<Record<string, string>>({})
  const [, setTick] = useState(0)
  const two = useTwoClick()
  const now = Date.now()
  const rows = shownProcesses(processes, now)
  const any = rows.length > 0
  // A clock for the elapsed times and for finished rows leaving: nothing here calls Hermes.
  useEffect(() => {
    if (!any) return
    const timer = setInterval(() => setTick(n => n + 1), 1000)
    return () => clearInterval(timer)
  }, [any])
  if (!any) return null

  const fold = () => { const next = !folded; setFolded(next); try { localStorage.setItem(FOLD, next ? '1' : '0') } catch { /* a blocked store only loses the preference */ } }
  const stop = (id: string) => {
    setFailures(f => ({ ...f, [id]: '' }))
    useChat.getState().stopProcess(id).catch(error => setFailures(f => ({ ...f, [id]: String((error as Error).message) })))
  }
  const running = rows.filter(p => p.running).length
  const icon = 'icon-btn !h-6 !w-6 shrink-0'

  return (
    <div className="shrink-0 px-4 pt-2.5">
      <div className="rounded-md bg-sf2 p-1" role="region" aria-label="Background processes">
        <button type="button" className="row w-full cursor-pointer text-xs" aria-expanded={!folded} title={folded ? 'Show the background processes of this conversation' : 'Fold the background processes to one line'} onClick={fold}>
          {folded ? <ChevronRight size={12} strokeWidth={1.5} className="shrink-0 text-tx3" /> : <ChevronDown size={12} strokeWidth={1.5} className="shrink-0 text-tx3" />}
          <SquareTerminal size={12} strokeWidth={1.5} className="shrink-0 text-tx3" />
          <span className="min-w-0 flex-1 truncate text-left">Background processes · {running ? `${running} running` : rows.length}</span>
        </button>
        <div className="max-h-48 overflow-y-auto">
          {(folded ? rows.filter(p => failures[p.id]) : rows).map(p => {
            const armed = two.armed === p.id
            return (
              <div key={p.id} data-background={p.id}>
                <div className="row">
                  {p.running ? <span className="flex w-3 shrink-0 justify-center" aria-hidden><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-ac" /></span> : failed(p) ? <X size={12} strokeWidth={1.5} className="shrink-0 text-rk" aria-hidden /> : p.stopped ? <Square size={12} strokeWidth={1.5} className="shrink-0 text-tx3" aria-hidden /> : <Check size={12} strokeWidth={1.5} className="shrink-0 text-tx3" aria-hidden />}
                  <span className="min-w-0 flex-1 truncate text-xs text-tx" title={p.command}>{shortCommand(p.command)}</span>
                  <span className={`num shrink-0 text-xs ${failed(p) ? 'text-rk' : 'text-tx3'}`}>{stateOf(p, now)}</span>
                  {p.running ? (
                    <button type="button" className={`${icon} ${armed ? '!w-auto px-1.5 !text-rk' : ''}`} aria-label={armed ? 'Click again to stop' : 'Stop this process'}
                      title={armed ? 'Click again to stop it' : 'Stop this background process. Takes a second click.'} onClick={() => { if (two.confirm(p.id)) stop(p.id) }}>
                      {armed ? <span className="text-xs">Stop?</span> : <Square size={13} strokeWidth={1.5} />}
                    </button>
                  ) : (
                    <button type="button" className={icon} aria-label="Dismiss finished process" title="Take this finished process off the list" onClick={() => useChat.getState().dismissProcess(p.id)}><X size={13} strokeWidth={1.5} /></button>
                  )}
                </div>
                {p.line ? <div className="num truncate pb-1 pl-7 pr-2 text-xs text-tx3" title={p.line} data-background-line>{p.line}</div> : null}
                {failures[p.id] ? <p role="alert" className="px-2 pb-1 text-xs text-rk">{failures[p.id]}</p> : null}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
