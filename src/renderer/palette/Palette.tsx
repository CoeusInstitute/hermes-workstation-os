import { AppWindow, ArrowUpCircle, AudioLines, BookOpen, CalendarClock, Copy, CornerDownLeft, FileText, FolderTree, GripHorizontal, KanbanSquare, Layers, Mail, MessageSquare, PanelBottom, Plus, Puzzle, Search, Settings, SlidersHorizontal, SquareSlash, SunMoon, Zap, type LucideIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import { composesInto } from '../chat/ChatContext'
import { liveStores, sessionTitle } from '../chat/panes'
import { useSlashCatalog } from '../chat/slashCatalog'
import { OWN_SLASH_NAMES, useChat } from '../chat/useChat'
import { PLUGIN_TABS } from '../plugins/registry'
import { spoken, toMarkdown, wholeTranscript } from '../sessions/exportSession'
import { useCronPanel } from '../cron/CronPanel'
import { launchWorkstationUpdate } from '../backend/workstationUpdate'
import { openArtifacts, openProject, openCapabilities, openFile, openKanban, openMail, openPlugin, openSettings } from '../viewport/useTabs'
import { useKanbanStore } from '../kanban/useKanbanStore'
import { useGraphData } from '../graph/graphStore'
import { useSessions } from '../sessions/useSessions'
import { useGatewayEpoch } from '../shell/ConnectionBanner'
import { setAppearance } from '../ui/appearance'
import { useModalDrag, useModalFocus, useScrimClose } from '../ui/Modal'
import { useStatusBarPrefs } from '../shell/statusBarPrefs'
import { useVoicePrefs } from '../chat/voicePrefs'
import { restoreFocus } from '../ui/restoreFocus'
import { composerText, filterRunnableCommands, rank, sections, type PaletteEntry, type PaletteKind } from './paletteLogic'

/** `from`: what had the focus when it opened, read before the search field takes it. */
interface PaletteState { open: boolean; from: Element | null; setOpen(open: boolean): void; toggle(): void }
const opening = (open: boolean) => ({ open, from: open ? document.activeElement : null })
export const usePalette = create<PaletteState>(set => ({ open: false, from: null, setOpen: open => set(s => (s.open === open ? s : opening(open))), toggle: () => set(s => opening(!s.open)) }))

interface Command { cmd: string; hint: string }
type Entry = PaletteEntry & { path?: string; icon?: LucideIcon; note?: string }

// Each kind of thing has its icon, its heading and its type: the icon and heading in the accent, names that are identifiers
// (commands, skills) in the mono face, everything people named (sessions, notes, actions) in the UI face.
const KIND: Record<PaletteKind, { Icon: LucideIcon; mono: boolean }> = {
  action: { Icon: Zap, mono: false }, session: { Icon: MessageSquare, mono: false }, note: { Icon: FileText, mono: false },
  skill: { Icon: BookOpen, mono: true }, command: { Icon: SquareSlash, mono: true }
}

/** The conversation "Copy this conversation" reads: the one whose message field last had focus (the right column's or one beside), else the right column's. */
export const copyTarget = (): string | null => (liveStores().find(composesInto) ?? useChat).getState().sessionId

/** Copy that conversation as Markdown, for a report, a note or an email. */
export async function copyConversation(): Promise<string> {
  const sessionId = copyTarget()
  if (!sessionId) throw new Error('no session is open')
  const { rows, complete } = await wholeTranscript(sessionId)
  const text = toMarkdown(rows)
  if (!text) throw new Error('this session has nothing to copy yet')
  await window.shell.copy(text)
  return `${spoken(rows).length} messages copied${complete ? '' : ' (very long session: older messages left out)'}`
}

/** Ctrl+K: one field for sessions, notes, skills, commands and a few actions. Commands and skills land in the message field to be reviewed. */
export function Palette() {
  const open = usePalette(s => s.open)
  const setOpen = usePalette(s => s.setOpen)
  const gatewayEpoch = useGatewayEpoch()
  const rows = useSessions(s => s.rows)
  const nodes = useGraphData(s => s.data?.nodes)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const slashCatalog = useSlashCatalog(s => s.catalog)
  const commands = useMemo<Command[]>(
    () => (slashCatalog ? filterRunnableCommands(slashCatalog.pairs, slashCatalog.commands, OWN_SLASH_NAMES) : []),
    [slashCatalog]
  )
  const list = useRef<HTMLDivElement>(null)
  const drag = useModalDrag(open)
  useModalFocus(drag.panelRef, open)
  const opened = useRef(false)
  const lastEpoch = useRef(gatewayEpoch)

  useEffect(() => {
    if (!open) { opened.current = false; return }
    const epochChanged = lastEpoch.current !== gatewayEpoch
    lastEpoch.current = gatewayEpoch
    // Reset only when the palette opens: a load finishing must never wipe what is being typed.
    if (epochChanged) useSlashCatalog.getState().invalidate()
    if (!opened.current) {
      opened.current = true
      setQuery('')
      setActive(0)
      void useGraphData.getState().ensure()
      void useSlashCatalog.getState().ensure()
    } else if (epochChanged) {
      void useSlashCatalog.getState().ensure()
    }
    const from = usePalette.getState().from // where the focus goes back to when the palette closes
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); setOpen(false) } }
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true); restoreFocus(from) }
  }, [open, setOpen, gatewayEpoch])

  const entries = useMemo<Entry[]>(() => {
    if (!open) return []
    const target = copyTarget()
    const actions: Entry[] = [
      { id: 'a-new', kind: 'action', title: 'New session', detail: 'start a fresh chat', icon: Plus },
      { id: 'a-copy', kind: 'action', title: 'Copy this conversation as Markdown', detail: target ? `copies "${sessionTitle(rows, target)}"` : 'to the clipboard', icon: Copy },
      { id: 'a-tone', kind: 'action', title: 'Switch warm and cool', detail: 'appearance', icon: SunMoon },
      { id: 'a-voice', kind: 'action', title: useVoicePrefs.getState().prefs.conversation ? 'End voice chat' : 'Start voice chat', detail: 'Alt+Shift+V', icon: AudioLines },
      { id: 'a-voice-settings', kind: 'action', title: 'Voice settings', detail: 'microphone, speaker, TTS and voice chat behavior', icon: SlidersHorizontal },
      { id: 'a-statusbar', kind: 'action', title: useStatusBarPrefs.getState().visible ? 'Hide status bar' : 'Show status bar', detail: 'Ctrl+Shift+S', icon: PanelBottom },
      { id: 'a-cron', kind: 'action', title: 'Scheduled jobs', detail: 'run now, pause, resume, open the last run', icon: CalendarClock },
      { id: 'a-artifacts', kind: 'action', title: 'Artifacts', detail: 'images, files and links from recent sessions', icon: Layers },
      { id: 'a-project', kind: 'action', title: 'Project', detail: "the conversation's folder: files and git changes", icon: FolderTree },
      { id: 'a-kanban', kind: 'action', title: 'Kanban', detail: 'multi-agent task board, dispatcher queue and fleet telemetry', icon: KanbanSquare },
      { id: 'a-kanban-new', kind: 'action', title: 'Kanban: New task', detail: 'Ctrl+Alt+N — add a task to the Kanban board', icon: Plus },
      { id: 'a-capabilities', kind: 'action', title: 'Capabilities', detail: 'skills, plugins, MCP connectors and toolsets', icon: Puzzle },
      ...PLUGIN_TABS.map(p => ({ id: `a-plugin:${p.id}`, kind: 'action' as const, title: p.title, detail: p.description, icon: p.icon })),
      { id: 'a-settings', kind: 'action', title: 'Settings', detail: 'Hermes configuration, models, providers and vault', icon: Settings },
      { id: 'a-outlook', kind: 'action', title: 'Open Outlook', detail: 'Work profile', icon: Mail },
      { id: 'a-gmail', kind: 'action', title: 'Open Gmail', detail: 'Personal profile', icon: Mail },
      { id: 'a-workstation-update', kind: 'action', title: 'Update Hermes-Workstation', detail: 'open prefilled update session', icon: ArrowUpCircle },
      { id: 'a-native', kind: 'action', title: 'Open Hermes Desktop', detail: 'the native app', icon: AppWindow }
    ]
    return [
      ...actions,
      // The model is the detail the search also matches; the message count stands apart at the right.
      ...rows.map(r => ({ id: `s-${r.session_id}`, kind: 'session' as const, title: r.title || 'Untitled', detail: r.model ?? '', note: `${r.message_count}` })),
      ...(nodes ?? []).filter(n => n.kind === 'note' || n.kind === 'skill').map(n => ({ id: `n-${n.id}`, kind: n.kind === 'skill' ? ('skill' as const) : ('note' as const), title: n.title, detail: n.group, ...(n.path ? { path: n.path } : {}) })),
      ...commands.map(c => ({ id: `c-${c.cmd}`, kind: 'command' as const, title: c.cmd, detail: c.hint }))
    ]
  }, [open, rows, nodes, commands])

  // A query that starts with a slash is about commands and skills: no notes, sessions or actions in the way.
  // Strip the leading `/` when ranking so `/obs` matches skill titles like `obsidian` as well as `/clear` commands.
  const slashMode = query.trim().startsWith('/')
  const rankQuery = slashMode ? query.trim().slice(1) : query
  const found = useMemo(() => rank(slashMode ? entries.filter(e => e.kind === 'command' || e.kind === 'skill') : entries, rankQuery), [entries, slashMode, rankQuery])
  const groups = useMemo(() => sections(found), [found])
  const flat = useMemo(() => groups.flatMap(g => g.items as Entry[]), [groups])
  const scrimHandlers = useScrimClose(() => setOpen(false), open)

  const run = (entry: Entry) => {
    setOpen(false)
    if (entry.id === 'a-new') { useSessions.getState().select(null); void useChat.getState().open(null); return }
    if (entry.id === 'a-copy') { copyConversation().then(text => window.dispatchEvent(new CustomEvent('hw:toast', { detail: text }))).catch(e => window.dispatchEvent(new CustomEvent('hw:toast', { detail: `Not copied: ${e.message}` }))); return }
    if (entry.id === 'a-tone') { setAppearance({ tone: document.documentElement.dataset.tone === 'cool' ? 'warm' : 'cool' }); return }
    if (entry.id === 'a-voice') {
      const vp = useVoicePrefs.getState()
      if (!vp.prefs.conversation && vp.dictating) { window.dispatchEvent(new CustomEvent('hw:toast', { detail: 'Finish dictating before starting voice mode.' })); return }
      if (!vp.prefs.conversation && vp.hasMic === false) { window.dispatchEvent(new CustomEvent('hw:toast', { detail: 'No microphone is available for voice mode.' })); return }
      vp.set({ conversation: !vp.prefs.conversation })
      return
    }
    if (entry.id === 'a-voice-settings') { openSettings('voice', 'conversation'); return }
    if (entry.id === 'a-statusbar') { useStatusBarPrefs.getState().toggleVisible(); return }
    if (entry.id === 'a-cron') { useCronPanel.getState().setOpen(true); return }
    if (entry.id === 'a-artifacts') { openArtifacts(); return }
    if (entry.id === 'a-project') { openProject(); return }
    if (entry.id === 'a-kanban') { openKanban(); return }
    if (entry.id === 'a-kanban-new') { openKanban(); useKanbanStore.getState().requestNewTask('ready'); return }
    if (entry.id === 'a-capabilities') { openCapabilities(); return }
    if (entry.id.startsWith('a-plugin:')) { openPlugin(entry.id.slice('a-plugin:'.length) as any); return }
    if (entry.id === 'a-settings') { openSettings(); return }
    if (entry.id === 'a-outlook') { openMail('outlook'); return }
    if (entry.id === 'a-gmail') { openMail('gmail'); return }
    if (entry.id === 'a-workstation-update') {
      if (launchWorkstationUpdate({ force: false }) === 'confirm-draft') {
        openSettings('about')
        window.dispatchEvent(new CustomEvent('hw:toast', { detail: 'Your New Session already has a draft. Confirm replacement in Settings -> About.' }))
      }
      return
    }
    if (entry.id === 'a-native') { void window.shell.openNative(); return }
    if (entry.kind === 'session') { useSessions.getState().select(entry.id.slice(2)); return }
    // Notes open in the canvas; commands and skills always land in the message field unsent (matching footer hint).
    if (entry.kind === 'note' && entry.path) { openFile(entry.path); return }
    if (entry.kind === 'command' || entry.kind === 'skill') window.dispatchEvent(new CustomEvent('hw:compose', { detail: composerText(entry.kind, entry.title) }))
  }

  useEffect(() => {
    if (!open || !list.current) return
    list.current.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active, open])

  if (!open) return null
  const onKey = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive(i => Math.min(flat.length - 1, i + 1)) }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(i => Math.max(0, i - 1)) }
    else if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); const entry = flat[active]; if (entry) run(entry) }
  }

  let index = -1
  return (
    <div className="scrim fixed inset-0 z-[100] flex items-start justify-center pt-[12vh]" role="dialog" aria-modal="true" aria-label="Command palette" {...scrimHandlers}>
      <div ref={drag.panelRef} style={drag.style} className="modal-card glass no-drag w-[min(720px,92vw)] overflow-hidden">
        <div className={`flex items-center gap-2 px-3 py-2 ${drag.dragging ? 'cursor-grabbing' : 'cursor-grab'}`} title="Drag empty bar space to move. Double-click to re-center." {...drag.handleProps}>
          <Search size={14} strokeWidth={1.5} className="shrink-0 text-tx3" />
          <input autoFocus className="w-full bg-transparent py-1.5 text-sm text-tx outline-none placeholder:text-n1" aria-label="Search everything"
            placeholder="Sessions, notes, skills, commands, actions" value={query} onChange={e => { setQuery(e.target.value); setActive(0) }} onKeyDown={onKey} />
          <GripHorizontal size={14} strokeWidth={1.5} className="modal-grip shrink-0" aria-hidden="true" />
          <kbd className="kbd shrink-0">Ctrl K</kbd>
        </div>
        <div className="divider" />
        <div ref={list} role="listbox" aria-label="Command palette results" className="max-h-[56vh] overflow-y-auto pb-1.5">
          {groups.length === 0 ? <p className="px-3 py-3 text-sm text-tx3">Nothing matches.</p> : groups.map((group, g) => {
            const kind = KIND[group.items[0].kind]
            return (
              <section key={group.label} aria-label={group.label} className={g ? 'mt-1.5 shadow-[inset_0_1px_0_var(--ln2)]' : ''}>
                <div className="flex items-center gap-2 px-3 pb-1 pt-2.5">
                  <kind.Icon size={13} strokeWidth={1.5} className="shrink-0 text-ac" aria-hidden="true" />
                  <span className="text-xs font-medium text-ac">{group.label}</span>
                  <span className="num ml-auto text-xs text-tx3">{group.items.length}</span>
                </div>
                <div className="px-1.5">
                  {group.items.map(item => {
                    index += 1
                    const at = index
                    const entry = item as Entry
                    const Icon = entry.icon ?? kind.Icon
                    return (
                      <button key={entry.id} type="button" role="option" aria-selected={at === active} data-index={at} data-active={at === active}
                        className="menu-item gap-3 !py-[5px] pl-[26px]" onMouseEnter={() => setActive(at)} onClick={() => run(entry)}>
                        <Icon size={13} strokeWidth={1.5} className={`shrink-0 ${at === active ? 'text-tx2' : 'text-tx3'}`} aria-hidden="true" />
                        <span className={`min-w-0 flex-1 truncate ${kind.mono ? 'num text-xs' : ''} ${at === active ? 'text-tx' : 'text-tx2'}`}>{entry.title}</span>
                        {/* A session's model without its maker (the search still reads the whole id), so the title keeps the room. */}
                        {entry.detail ? <span className={`max-w-[38%] shrink-0 truncate text-xs text-tx3 ${entry.kind === 'session' ? 'num' : ''}`}>{entry.kind === 'session' ? entry.detail.split('/').pop() : entry.detail}</span> : null}
                        {entry.note ? <span className="num w-8 shrink-0 text-right text-xs text-tx3" title={`${entry.note} messages`}>{entry.note}</span> : null}
                        <CornerDownLeft size={12} strokeWidth={1.5} className={`shrink-0 text-tx3 ${at === active ? '' : 'invisible'}`} aria-hidden="true" />
                      </button>
                    )
                  })}
                </div>
              </section>
            )
          })}
        </div>
        <div className="divider" />
        <p className="flex items-center gap-3 px-3 py-1.5 text-xs text-tx3">
          <span className="flex items-center gap-1"><kbd className="kbd">↑</kbd><kbd className="kbd">↓</kbd> move</span>
          <span className="flex items-center gap-1"><kbd className="kbd">Enter</kbd> choose</span>
          <span className="flex items-center gap-1"><kbd className="kbd">Esc</kbd> close</span>
          <span className="ml-auto">Commands and skills land in the message field, unsent.</span>
        </p>
      </div>
    </div>
  )
}
