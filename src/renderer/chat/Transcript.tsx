import { withoutLineReference } from '@hermes/shared/file-url'
import { ArrowDown, CalendarClock, Check, ChevronRight, Clock, Copy, CornerDownRight, ExternalLink, GitBranch, Hammer, Hourglass, Image as ImageIcon, ListTree, Loader, MessageCircleQuestion, Pencil, PenLine, Pin, PinOff, RefreshCw, RotateCcw, Sparkles, Square, Target, Terminal, TextCursor, Undo2, Volume2, X } from 'lucide-react'
import { createContext, memo, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { create } from 'zustand'
import { asWindowsPath, deliveredFiles, isFilePath, mediaUrl, viewerFor, withoutDeliveries } from '../../shared/canvasFiles'
import { extractUserAttachments, resolveSessionFiles, type UserAttachmentItem } from '../../shared/sessionFiles'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { HoverPreview } from '../ui/HoverPreview'
import { LinkContextMenu, type LinkMenuTarget, resolveLinkTarget, safeMarkdownUrl } from '../ui/LinkContextMenu'
import { Menu } from '../ui/Menu'
import { remarkWindowsPaths } from '../ui/windowsPaths'
import { useTwoClick } from '../ui/twoClick'
import { ipcMessage } from '../ui/ipcMessage'
import { useInstances } from '../sessions/useInstances'
import { useSessions } from '../sessions/useSessions'
import { FileIcon, fileTypeMeta } from '../viewport/fileIcon'
import { openWeb } from '../viewport/useTabs'
import { useFolds } from './folds'
import { branchable, failedQuestion, rewindable } from './history'
import { actionBlock, heldShown } from './messageActions'
import { type Now, nowOf } from './nowLine'
import { waitsAtHermes } from './queue'
import type { HeldStatus, ToolRow, TurnState } from './reduceTurn'
import { openChatFile, otherMachine, useElsewhere } from './remoteFile'
import { diagramSource, MdQuote, RichDiagram, StreamingContext } from './richMarkdown'
import { SessionFilesPanel } from './SessionFilesPanel'
import { splitLeadingSlash, useSlashCatalog } from './slashCatalog'
import { ModelPicker, useModelCatalog } from './ModelMenus'
import { formatDuration, formatStamp } from './stamp'
import { StepIcon } from './stepIcon'
import { speak, stop as stopSpeech, useSpeech } from './speech'
import { diffStat, type SavedJob, toolText } from './toolLines'
import { buildFlow, changedFiles, cleanUserPrompt, DELIVERED_KINDS, deliveredText, isGoalStep, latestThought, liveSeq, processLines, reviewParts, storedSeq, stripAttachedContext, stripWorkstationTag, thoughtNow, thoughtParts, thoughtTitle } from './transcriptLogic'
import { excerptForPin, pinKeyForRow, useTurnPins } from './turnPins'
import { OWN_SLASH_NAMES, type Row, sentHere } from './useChat'
import { focusCompose, useChatStore } from './ChatContext'
import { useOpenTabs } from '../sessions/openTabs'
import { hostOf, useHost } from '../ui/host'
import { copyText, useRowMenu } from '../ui/rowMenu'
import { askQuote } from '../../shared/askText'

const scrollCache = new Map<string, { top: number; pinned: boolean }>()
useOpenTabs.subscribe(state => {
  const open = new Set(state.ids)
  for (const id of [...scrollCache.keys()]) if (!open.has(id)) scrollCache.delete(id)
})

// A table or a code block gets its own copy button: the useful unit when a reply holds several.
function Copyable({ children, label }: { children: React.ReactNode; label: string }) {
  const box = useRef<HTMLDivElement>(null)
  const [copied, setCopied] = useState(false)
  return (
    <div className="group/copy relative">
      <div ref={box}>{children}</div>
      <button type="button" className="icon-btn absolute right-1 top-1 !h-6 !w-6 bg-pop/80 opacity-0 transition-opacity focus-visible:opacity-100 group-hover/copy:opacity-100"
        aria-label={`Copy this ${label}`} title={`Copy this ${label} to the clipboard`}
        onClick={() => { void window.shell.copy(box.current?.innerText ?? '').then(ok => { if (ok) { setCopied(true); setTimeout(() => setCopied(false), 1500) } }) }}>
        {copied ? <Check size={13} strokeWidth={1.5} className="text-ps" /> : <Copy size={13} strokeWidth={1.5} />}
      </button>
    </div>
  )
}

const LinkMenuContext = createContext<((target: LinkMenuTarget, event: React.MouseEvent) => void) | null>(null)
// The conversation's working folder: what a relative file link is relative to.
const FolderContext = createContext<string | undefined>(undefined)

function MdLink(props: any) {
  const openMenu = useContext(LinkMenuContext)
  const folder = useContext(FolderContext)
  const target = resolveLinkTarget(typeof props.href === 'string' ? props.href : null, folder)
  return (
    <a
      {...props}
      target="_blank"
      rel="noreferrer"
      onClick={(e: React.MouseEvent<HTMLAnchorElement>) => {
        if (target?.kind === 'file') { e.preventDefault(); openChatFile(target.path) }
      }}
      onContextMenu={(e: React.MouseEvent<HTMLAnchorElement>) => {
        if (!target || !openMenu) return
        e.preventDefault()
        openMenu(target, e)
      }}
    />
  )
}

function MdCode({ node: _node, className, children, ...rest }: any) {
  const openMenu = useContext(LinkMenuContext)
  const bare = !className && typeof children === 'string' ? withoutLineReference(children) ?? children : '' // `main.py:42` opens main.py
  const path = isFilePath(bare) ? asWindowsPath(bare) : null
  return path ? (
    <code {...rest} role="link" tabIndex={0} title="Open this file in the canvas (Enter). Right-click for file actions." className="cursor-pointer hover:underline"
      onClick={() => openChatFile(path)}
      onContextMenu={(e: React.MouseEvent) => { if (!openMenu) return; e.preventDefault(); openMenu({ kind: 'file', path }, e) }}
      onKeyDown={(e: React.KeyboardEvent) => { if (e.key === 'Enter') openChatFile(path) }}>
      {children}
    </code>
  ) : <code className={className} {...rest}>{children}</code>
}

function MdImg(props: any) {
  const openMenu = useContext(LinkMenuContext)
  const raw = typeof props.src === 'string' ? props.src.trim() : ''
  const alt = typeof props.alt === 'string' ? props.alt.trim() : ''
  if (!raw) return null
  if (raw.startsWith('data:image/')) {
    return <img src={raw} alt={alt} className="my-2 max-h-[260px] max-w-full rounded-md bg-sunk/60 object-contain" />
  }
  const target = resolveLinkTarget(raw)
  if (target?.kind === 'file' && viewerFor(target.path) === 'image') {
    return <span className="my-2 block"><FileChip path={target.path} /></span>
  }
  if (target?.kind === 'url') {
    let host = target.url
    try { host = new URL(target.url).hostname } catch { /* keep full url */ }
    return (
      <button type="button" data-remote-image className="my-1.5 inline-flex max-w-full items-center gap-2 rounded-md bg-sf px-2.5 py-1.5 text-left text-xs text-tx2 shadow-card transition-colors hover:bg-sf2 hover:text-tx"
        title={`Open remote image in canvas (${target.url})`}
        onClick={() => openWeb(target.url)}
        onContextMenu={e => { if (!openMenu) return; e.preventDefault(); openMenu(target, e) }}>
        <ImageIcon size={14} strokeWidth={1.5} className="shrink-0 text-ac" />
        <span className="min-w-0 truncate">{alt || host}</span>
        <ExternalLink size={12} strokeWidth={1.5} className="shrink-0 text-tx3" />
      </button>
    )
  }
  return null
}

// Links open in the default browser (main denies in-app navigation); local file links open in canvas. Raw HTML is never rendered.
const MD_COMPONENTS = {
  a: MdLink,
  img: MdImg,
  table: (props: any) => <Copyable label="table"><table {...props} /></Copyable>,
  // A ```mermaid block is drawn as the diagram it describes; every other block is code with its copy button.
  pre: (props: any) => { const source = diagramSource(props.children); return source ? <RichDiagram code={source} /> : <Copyable label="code"><pre {...props} /></Copyable> },
  // `> [!NOTE]` and its four siblings are callouts; any other quote is a quote.
  blockquote: MdQuote,
  // Inline code that is nothing but the path of a file opens that file in the canvas.
  code: MdCode
}

function parentFolderLabel(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.length >= 2 ? parts[parts.length - 2] : ''
}

/** A file the reply delivers (a MEDIA line, an inline widget, or a local markdown image):
 *  - Images render an inline thumbnail card right in the session panel (click opens full-size in canvas).
 *  - Audio & video render an inline player + canvas button.
 *  - Documents, spreadsheets, decks, code, PDFs & HTML widgets render a filetype thumbnail badge card. */
function FileChip({ path }: { path: string }) {
  const openMenu = useContext(LinkMenuContext)
  const [imgBroken, setImgBroken] = useState(false)
  const meta = fileTypeMeta(path)
  const name = path.split(/[\\/]/).pop() ?? path
  const folder = parentFolderLabel(path)
  const onMenu = (e: React.MouseEvent) => { if (!openMenu) return; e.preventDefault(); openMenu({ kind: 'file', path }, e) }
  // Another machine's file: nothing is read from this computer under its path, so no picture, player or preview.
  const remote = useElsewhere(s => s.name)

  if (meta.viewer === 'image' && !imgBroken && !remote) {
    const src = mediaUrl(path)
    return (
      <HoverPreview className="inline-flex max-w-full" image={src} title={path} detail="Opens full size in canvas · Right-click for file actions">
        <button type="button" data-file-chip data-file-kind="image" className="file-thumb-card w-full max-w-[300px] text-left"
          onClick={() => openChatFile(path)} onContextMenu={onMenu}>
          <div className="flex max-h-[200px] min-h-[72px] w-full items-center justify-center overflow-hidden bg-sunk/60">
            <img src={src} alt={name} loading="lazy" className="max-h-[200px] w-full object-contain" onError={() => setImgBroken(true)} />
          </div>
          <div className="flex items-center gap-2 px-2.5 py-1.5 text-xs text-tx2">
            <FileIcon path={path} size={13} className="shrink-0 text-ac" />
            <span className="min-w-0 flex-1 truncate text-tx">{name}</span>
            <span className="num shrink-0 text-tx3">{meta.label}</span>
          </div>
        </button>
      </HoverPreview>
    )
  }

  if (meta.viewer === 'media' && !remote) {
    const src = mediaUrl(path)
    return (
      <div data-file-chip data-file-kind={meta.isAudio ? 'audio' : 'video'} className="file-thumb-card w-full max-w-[320px]" onContextMenu={onMenu}>
        {meta.isAudio ? (
          <div className="bg-sunk/50 px-2.5 pt-2.5">
            <audio controls preload="metadata" src={src} className="h-9 w-full" />
          </div>
        ) : (
          <div className="flex max-h-[200px] items-center justify-center overflow-hidden bg-sunk">
            <video controls preload="metadata" src={src} className="max-h-[200px] w-full object-contain" />
          </div>
        )}
        <button type="button" className="flex items-center gap-2 px-2.5 py-1.5 text-left text-xs text-tx2 transition-colors hover:text-tx"
          onClick={() => openChatFile(path)} title={`${path} — Open in canvas`}>
          <FileIcon path={path} size={13} className="shrink-0 text-nu" />
          <span className="min-w-0 flex-1 truncate text-tx">{name}</span>
          <span className="shrink-0 text-tx3">Open in canvas</span>
        </button>
      </div>
    )
  }

  return (
    <HoverPreview className="inline-flex max-w-full" image={!remote && meta.viewer === 'image' && !imgBroken ? mediaUrl(path) : undefined} filePath={!remote && (meta.viewer !== 'image' || imgBroken) ? path : undefined} title={path} detail={remote ? `On ${remote}` : 'Opens in canvas · Right-click for file actions'}>
      <button type="button" data-file-chip data-file-kind="file" data-file-ext={meta.ext || 'file'}
        className="file-thumb-card flex-row items-center gap-2.5 px-2 py-2 text-left max-w-full min-w-[190px]"
        onClick={() => openChatFile(path)} onContextMenu={onMenu}>
        <span className="file-badge" data-tone={meta.tone} aria-hidden="true">
          <FileIcon path={path} size={14} className="mb-0.5 shrink-0" />
          <span>{meta.label}</span>
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-tx">{name}</span>
          <span className="block truncate text-xs text-tx3">{remote ? `On ${remote}` : folder ? `${folder} · Open in canvas` : 'Open in canvas'}</span>
        </span>
      </button>
    </HoverPreview>
  )
}

const Prose = memo(({ text, streaming = false }: { text: string; streaming?: boolean }) => {
  const files = deliveredFiles(text)
  return (
    <>
      <div className={`prose-hw ${streaming ? '[&>*:last-child]:stream-caret' : ''}`}><StreamingContext.Provider value={streaming}><Markdown remarkPlugins={[remarkGfm, remarkWindowsPaths]} urlTransform={safeMarkdownUrl} components={MD_COMPONENTS}>{files.length ? withoutDeliveries(text) : text}</Markdown></StreamingContext.Provider></div>
      {files.length ? <div className="mt-2 flex flex-wrap gap-2">{files.map(path => <FileChip key={path} path={path} />)}</div> : null}
    </>
  )
})

export function ToolLine({ text, name, diff, state, wrap = false, unsure = false, progress }: { text: string; name?: string; diff?: string | null; state?: ToolRow['status']; /** Show the whole line on as many lines as it needs, instead of cutting it at the edge. */ wrap?: boolean; /** An app call that may have run although it failed. */ unsure?: boolean; /** An MCP tool's own progress while it runs. */ progress?: ToolRow['progress'] }) {
  const stat = diffStat(diff)
  const how = state === 'running' && progress ? progress.message || (progress.percent !== undefined ? `${progress.percent}%` : '') : ''
  // The icon says what kind of work the call is; its colour says how it stands: accent and pulsing while it runs, red when it failed.
  return (
    <div className={`proc tool-line ml-[5px] flex gap-2 border-l pl-2 ${wrap ? 'items-start' : 'items-center'} ${state === 'running' ? 'border-ac text-tx' : state === 'failed' ? 'border-rk/50 text-rk' : 'border-ln text-tx3'}`} data-step={state === 'running' ? 'now' : undefined} title={state === 'failed' ? 'This step failed' : state === 'running' ? 'This action is running now' : undefined}>
      <StepIcon name={name} className={`${wrap ? 'mt-[2px]' : ''} ${state === 'running' ? 'animate-pulse text-ac' : ''}`} />
      <span className={`min-w-0 ${wrap ? 'whitespace-pre-wrap break-words' : 'truncate'}`}>{text}</span>
      {how ? <span className="num max-w-[45%] shrink-0 truncate text-tx2" data-tool-progress title={how}>{how}</span> : null}
      {stat ? <span className="shrink-0"><span className="text-ps">+{stat.added}</span> <span className="text-rk">-{stat.removed}</span></span> : null}
      {unsure ? <span className="shrink-0 text-ng" title="No answer came back, so this may already have happened in the app. If it changes something there, check before trying again.">May have run: check before retrying</span> : null}
    </div>
  )
}

/** Schedules taken back in this window, by job id: the same job is drawn again by the rows kept after its turn. */
export const useUndone = create<Record<string, 'removing' | 'removed' | { error: string }>>(() => ({}))
/** Drops the undo marks of jobs no row holds any more (a row that left the conversation cannot show its Undo again). */
export function pruneUndone(alive: Iterable<string>): void {
  const keep = new Set(alive)
  useUndone.setState(state => Object.fromEntries(Object.entries(state).filter(([id]) => keep.has(id))), true)
}

/** A job Hermes saved without a card, with the way to take it back. Below the tree, so a folded stretch of work never hides it. */
function SavedJobLine({ job }: { job: SavedJob }) {
  const useChat = useChatStore()
  const sessionId = useChat(s => s.sessionId)
  // The delete goes to this computer's Hermes: a job another machine saved is not offered here.
  const local = useInstances(s => s.activeId === 'local')
  const state = useUndone(s => s[job.jobId])
  const two = useTwoClick()
  const armed = two.armed === job.jobId
  const undo = () => {
    if (!two.confirm(job.jobId) || !sessionId) return
    useUndone.setState({ [job.jobId]: 'removing' })
    window.ops.cronUndo(job.jobId, sessionId).then(
      () => useUndone.setState({ [job.jobId]: 'removed' }),
      error => useUndone.setState({ [job.jobId]: { error: ipcMessage(error) } }))
  }
  return (
    <div className="proc flex min-w-0 flex-wrap items-center gap-2 text-xs text-tx3" data-saved-job={job.jobId}>
      <CalendarClock size={12} strokeWidth={1.5} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate">Saved a schedule{job.name ? `: ${job.name}` : ''}</span>
      {state === 'removed' ? <span className="text-tx2">Removed</span> : local && sessionId ? (
        <button type="button" className={`btn btn-quiet !h-6 !px-1.5 text-xs ${armed ? '!text-rk' : ''}`} disabled={state === 'removing'}
          title={state === 'removing' ? 'Hermes is removing it' : armed ? 'Click again to remove this schedule' : 'Remove the schedule Hermes saved without asking. Takes a second click.'} onClick={undo}>
          {armed ? 'Remove this schedule?' : 'Undo'}
        </button>
      ) : null}
      {typeof state === 'object' ? <span role="alert" className="text-rk">Not removed: {state.error}</span> : null}
    </div>
  )
}

/** A thought's text: a title the model gave a part reads as a title, the rest keeps its line breaks. */
function ThoughtText({ text, caret = false, quiet = false }: { text: string; caret?: boolean; /** A thought that is over: its titles keep their weight, not their brightness. */ quiet?: boolean }) {
  const parts = thoughtParts(text)
  return <>{parts.map((part, i) => (
    <p key={i} className={`${part.heading ? `font-medium ${quiet ? 'text-tx2' : 'text-tx'} ${i ? 'mt-2' : ''}` : 'whitespace-pre-wrap'} ${caret && i === parts.length - 1 ? 'stream-caret' : ''}`}>{part.text}</p>
  ))}</>
}

/** A thought in the tree. Finished: one quiet line that opens on click; folded it shows how the thought begins, so a tree of
 *  them can be read down without opening each. Still streaming (`live`): the tree's newest line, lit, naming what it is about;
 *  its text is read in the strip under the conversation, not here. */
function Thought({ text, live = false }: { text: string; live?: boolean }) {
  if (live) return (
    <div className="proc flex min-w-0 items-center gap-1.5 text-xs text-tx" data-step="now" title="Hermes is thinking this now. The text streams in the strip under the conversation.">
      <StepIcon thought className="animate-pulse text-ac" />
      <span className="min-w-0 truncate">{thoughtNow(text) || 'Thinking'}</span>
    </div>
  )
  return (
    <details className="proc group text-xs text-tx3">
      <summary className="flex min-w-0 cursor-default select-none list-none items-center gap-1.5 hover:text-tx2">
        <StepIcon thought />
        <span className="min-w-0 truncate text-tx2 group-open:hidden">{thoughtTitle(text)}</span>
        <span className="num hidden group-open:inline">Thought</span>
        <ChevronRight size={12} strokeWidth={1.5} className="shrink-0 transition-transform group-open:rotate-90" />
      </summary>
      <div className="mb-1 mt-0.5 pl-3 leading-[18px] shadow-[inset_2px_0_0_var(--ln)]"><ThoughtText text={text} quiet /></div>
    </details>
  )
}

interface TreeTool { key: string | number; text: string; name?: string; diff?: string | null; state?: ToolRow['status']; progress?: ToolRow['progress']; saved?: SavedJob; unsure?: boolean }
interface TreeBranch { key: string | number; thought: string | null; tools: TreeTool[]; /** Its thought is the step still streaming. */ live?: boolean }
const counted = (n: number, word: string) => (n ? `${n} ${word}${n === 1 ? '' : 's'}` : '')

/** One stretch of work as one line ("6 thoughts · 23 actions") that opens into a tree: each thought, with the tool calls it
 *  led to nested under it. While the turn runs, the folded line names what is in progress (`now`): the action or the thought. */
function ProcessTree({ branches, folded, onToggle, now }: { branches: TreeBranch[]; folded: boolean; onToggle(): void; now?: string | null }) {
  const tools = branches.flatMap(b => b.tools)
  const failed = tools.filter(t => t.state === 'failed').length
  const unsure = tools.filter(t => t.unsure).length
  const counts = [counted(branches.filter(b => b.thought !== null).length, 'thought'), counted(tools.length, 'action')].filter(Boolean).join(' · ')
  return (
    <div className="proc rounded-md bg-sf/40 px-2 py-1" data-process={folded ? 'folded' : 'open'}>
      <button type="button" className="flex min-h-5 w-full min-w-0 items-center gap-1.5 rounded-sm text-left text-xs text-tx3 hover:text-tx2" aria-expanded={!folded}
        title={folded ? 'Show every thought and action in this stretch of work' : 'Fold these thoughts and actions into one line'} onClick={onToggle}>
        <ListTree size={12} strokeWidth={1.5} className={`shrink-0 ${now ? 'animate-pulse text-ac' : ''}`} />
        <span className="num shrink-0">{counts}</span>
        {failed ? <span className="num shrink-0 text-rk">· {failed} failed</span> : null}
        {unsure ? <span className="num shrink-0 text-ng">· {unsure} may have run</span> : null}
        {now && folded ? <span className="num min-w-0 truncate text-tx" data-step="now">· {now}</span> : null}
        <ChevronRight size={12} strokeWidth={1.5} className={`shrink-0 transition-transform ${folded ? '' : 'rotate-90'}`} />
      </button>
      {folded ? null : (
        <div className="mt-1 space-y-1.5">
          {branches.map(branch => (
            <div key={branch.key} className="flow-tight">
              {branch.thought !== null ? <Thought text={branch.thought} live={branch.live} /> : null}
              {branch.tools.map(t => <ToolLine key={t.key} text={t.text} name={t.name} diff={t.diff} state={t.state} progress={t.progress} unsure={t.unsure} />)}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** A block that would take one or two lines inline stays inline; anything longer is one tree line. */
function Process({ branches, folded, onToggle, now }: { branches: TreeBranch[]; folded: boolean; onToggle(): void; now?: string | null }) {
  const saved = branches.flatMap(b => b.tools).map(t => (t.saved ? <SavedJobLine key={`s${t.key}`} job={t.saved} /> : null))
  if (processLines(branches) >= 3) return <><ProcessTree branches={branches} folded={folded} onToggle={onToggle} now={now} />{saved}</>
  // Inline, a thought still streaming is not drawn: the strip right under the conversation holds it, and one line more here would only repeat it.
  return <>{branches.flatMap(b => [...(b.thought !== null && !b.live ? [<Thought key={`t${b.key}`} text={b.thought} />] : []), ...b.tools.map(t => <ToolLine key={t.key} text={t.text} name={t.name} diff={t.diff} state={t.state} progress={t.progress} unsure={t.unsure} />)])}{saved}</>
}

/** A stored block, folded until opened. */
function StoredProcess({ branches }: { branches: TreeBranch[] }) {
  const [folded, setFolded] = useState(true)
  return <Process branches={branches} folded={folded} onToggle={() => setFolded(f => !f)} />
}

function CopyButton({ text, label = 'Copy this response' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button type="button" className="icon-btn !h-6 !w-6 opacity-0 transition-opacity focus-visible:opacity-100 group-hover/msg:opacity-100" aria-label={label} title={`${label} to the clipboard`}
      onClick={() => { void window.shell.copy(text).then(ok => { if (ok) { setCopied(true); setTimeout(() => setCopied(false), 1500) } }) }}>
      {copied ? <Check size={14} strokeWidth={1.5} className="text-ps" /> : <Copy size={14} strokeWidth={1.5} />}
    </button>
  )
}

const Marker = ({ text }: { text: string }) => (
  <div className="flex items-center gap-3 py-1"><div className="divider flex-1" /><span className="text-xs text-tx3">{text}</span><div className="divider flex-1" /></div>
)

/** A delivered result (background process, Kanban card, sub-agent): the marker opens to what came in, folded until then. */
function DeliveredRow({ label, text }: { label: string; text: string }) {
  return (
    <details className="group" data-delivered>
      <summary className="flex cursor-pointer select-none list-none items-center gap-3 py-1" title="Show or hide what was delivered">
        <div className="divider min-w-6 flex-1" />
        <span className="flex min-w-0 items-center gap-1 text-xs text-tx3"><span className="line-clamp-2 text-center">{label}</span><ChevronRight size={12} strokeWidth={1.5} className="shrink-0 transition-transform group-open:rotate-90" /></span>
        <div className="divider min-w-6 flex-1" />
      </summary>
      <pre className="num max-h-80 overflow-y-auto whitespace-pre-wrap break-words rounded bg-sunk px-3 py-2 text-xs text-tx2">{text}</pre>
    </details>
  )
}

/** Why a stored turn failed, as Hermes kept it on the row that closes it (Desktop's `failedTurnError`). Empty for a turn that was only stopped. */
export const storedFailure = (row: Row | undefined): string =>
  row?.display_kind === 'failed_turn' ? (row.display_metadata?.error?.trim() || row.display_metadata?.error_surface?.code || '') : ''

const MARKERS: Record<string, string> = { failed_turn: 'This turn was stopped before it finished', async_delegation_complete: 'A sub-agent finished', process_complete: 'A background process finished' }

/** What Hermes did by itself once the turn was over (its background review): the title it gives, then each thing it did.
 *  In the blue the globe uses for what was written, because that is what these are: knowledge saved. Native Desktop prints
 *  the same line in a colour gradient; gradient text is not used in this window. */
function ReviewNote({ row }: { row: Row }) {
  const useChat = useChatStore()
  const { title, items } = reviewParts(row.text ?? '')
  const folded = useFolds(s => s.review)
  const toggle = useFolds(s => s.toggle)
  const dismiss = useChat(s => s.dismiss)
  // The title line folds the list (and the next report arrives as it was left); the cross takes this report away.
  return (
    <div className="rounded-md bg-sf/40 px-3 py-1.5" data-review>
      <div className="flex items-center gap-1 text-[color:var(--g-new)]">
        <button type="button" className="flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left" aria-expanded={!folded} title={folded ? 'Show each change in this report' : 'Hide the changes in this report'} onClick={() => toggle('review')}>
          <Sparkles size={13} strokeWidth={1.5} className="shrink-0" />
          <span className="num truncate text-xs uppercase tracking-[0.08em]">{title}</span>
          {folded ? <span className="num shrink-0 text-xs text-tx3">{items.length === 1 ? '1 change' : `${items.length} changes`}</span> : null}
          <ChevronRight size={12} strokeWidth={1.5} className={`shrink-0 text-tx3 transition-transform ${folded ? '' : 'rotate-90'}`} />
        </button>
        <button type="button" className="icon-btn !h-5 !w-5 shrink-0" aria-label="Dismiss this report" title="Hide this report from the conversation" onClick={() => dismiss(row)}><X size={12} strokeWidth={1.5} /></button>
      </div>
      {folded ? null : (
        <ul className="mt-1 space-y-0.5 pl-[21px] text-xs leading-[18px] text-tx2">
          {items.map((item, i) => <li key={i}>{item}</li>)}
        </ul>
      )}
    </div>
  )
}

/** Live cue rendered at the bottom of the transcript while the post-turn self-improvement review fork is running, in the
 *  exact visual grammar (and slot) where `ReviewNote` lands once changes are saved. */
function ReviewActive() {
  return (
    <div className="rounded-md bg-sf/40 px-3 py-1.5" data-review-active role="status" aria-live="polite">
      <div className="flex items-center gap-2 text-[color:var(--g-new)]">
        <Sparkles size={13} strokeWidth={1.5} className="shrink-0 animate-pulse" aria-hidden="true" />
        <span className="num shrink-0 text-xs uppercase tracking-[0.08em]">Self-improvement review</span>
        <span className="route-track route-flow-review" aria-hidden="true" />
        <span className="num shrink-0 text-xs text-tx3">Reviewing turn</span>
      </div>
    </div>
  )
}

/** The files the latest turn changed, with the lines added and removed in each. A row opens that file in the canvas; right-click reveals or copies. */
function ChangedFiles({ rows }: { rows: Row[] }) {
  const openMenu = useContext(LinkMenuContext)
  const files = changedFiles(rows)
  if (!files.length) return null
  const local = (path: string) => /^[A-Za-z]:[\\/]/.test(path)
  return (
    <div className="rounded-md bg-sf px-2 py-1.5 shadow-card" data-changed-files>
      <div className="px-1 pb-1 text-xs text-tx">{files.length === 1 ? '1 file changed' : `${files.length} files changed`}</div>
      <div className="max-h-40 overflow-y-auto">
        {files.map(file => (
          <button key={file.path} type="button" disabled={!local(file.path)} title={local(file.path) ? `Open this file in the canvas: ${file.path}. Right-click for file actions.` : `Cannot open ${file.path} in the canvas: only files with a full Windows path can be opened`}
            className="flex w-full items-center gap-2 rounded px-1 py-1 text-left text-xs text-tx2 transition-colors enabled:hover:bg-sf3 enabled:hover:text-tx"
            onClick={() => openChatFile(file.path)}
            onContextMenu={e => { if (!local(file.path) || !openMenu) return; e.preventDefault(); openMenu({ kind: 'file', path: file.path }, e) }}>
            <FileIcon path={file.path} size={13} />
            <span className="min-w-0 flex-1 truncate">{file.name}</span>
            {file.added || file.removed ? <span className="num shrink-0"><span className="text-ps">+{file.added}</span> <span className="text-rk">-{file.removed}</span></span> : <span className="shrink-0 text-tx3">written</span>}
          </button>
        ))}
      </div>
    </div>
  )
}

/** Reads one message through the shared player (`speech.ts`), so this button, the automatic reading and the spoken
 *  conversation are never two voices at once; `who` tells this button that it is the one speaking. */
function SpeakButton({ text }: { text: string }) {
  const who = useId()
  const speech = useSpeech()
  const state = speech.who === who ? speech.state : 'idle'
  const toggle = async () => {
    if (state !== 'idle') { stopSpeech(); return }
    try { await speak(text, who) } catch (err) {
      const msg = String((err as Error)?.message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
      window.dispatchEvent(new CustomEvent('hw:toast', { detail: { text: `Read aloud failed: ${msg || 'TTS unavailable'}` } }))
    }
  }
  return (
    <button type="button" onClick={() => void toggle()}
      className={`icon-btn !h-6 !w-6 transition-opacity ${state !== 'idle' ? 'opacity-100 text-ac' : 'opacity-0 focus-visible:opacity-100 group-hover/msg:opacity-100'}`}
      aria-label={state === 'playing' ? 'Stop reading aloud' : 'Read message aloud'}
      title={state === 'playing' ? 'Stop reading this message aloud' : state === 'loading' ? 'Preparing the speech. Press to cancel it.' : 'Read this message aloud'}>
      {state === 'loading' ? <Loader size={12} strokeWidth={1.5} className="animate-spin" />
        : state === 'playing' ? <Square size={11} strokeWidth={1.6} />
          : <Volume2 size={13} strokeWidth={1.5} />}
    </button>
  )
}

/** What the Branch button and the menu's row do. */
async function branchFrom(store: ReturnType<typeof useChatStore>, row: Row): Promise<void> {
    const out = await store.getState().branch(row)
    if (!out.text) return
    // The new conversation opens first: its message field is the one the text belongs in.
    for (let i = 0; i < 40 && (store.getState().sessionId ?? '') !== out.child; i += 1) await new Promise(resolve => setTimeout(resolve, 100))
    focusCompose(store) // a branch made in a pane opens in that pane: the text goes to its field
    window.dispatchEvent(new CustomEvent('hw:compose', { detail: out.text }))
}

/** Branch from here (Desktop's Branch in new chat): a new conversation, opened as soon as Hermes has made it, holding everything up to
 *  and including a reply, or everything before one of the user's own messages with that message in the message field to change and send.
 *  The original is not touched. Needs the message's stored id and an idle session, like Edit and Rewind. */
function BranchButton({ row, dead, block, run, fade }: { row: Row; dead: boolean; block: string; run: (task: () => Promise<unknown>) => void; fade?: boolean }) {
  const useChat = useChatStore()
  return (
    <button type="button" className={`icon-btn !h-6 !w-6 ${fade ? `transition-opacity focus-visible:opacity-100 group-hover/msg:opacity-100 ${dead && !block ? 'opacity-100' : 'opacity-0'}` : ''}`} disabled={dead} aria-label="Branch from here"
      title={block || (row.role === 'user' ? 'Open a new conversation from everything before this message. This message goes in its message field to change and send. This conversation stays as it is.' : 'Open a new conversation from everything up to this reply. This conversation stays as it is.')}
      onClick={() => run(() => branchFrom(useChat, row))}>
      <GitBranch size={13} strokeWidth={1.5} />
    </button>
  )
}

const USER_IMAGE_LINE_RE = /^@image:(?:`([^`\n]+)`|"([^"\n]+)"|'([^'\n]+)'|(\S+))\s*$/

/** Splits persisted `@image:<path>` lines out of a user message so Workstation renders inline thumbnails instead of raw directives. */
export function extractUserImages(text: string): { cleanText: string; images: string[] } {
  if (!text.includes('@image:')) return { cleanText: text, images: [] }
  const keep: string[] = []
  const images: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const m = USER_IMAGE_LINE_RE.exec(line.trim())
    if (m) {
      const raw = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').trim()
      if (raw && isFilePath(raw)) { images.push(asWindowsPath(raw)); continue }
    }
    keep.push(line)
  }
  return { cleanText: keep.join('\n').trim(), images }
}

export interface SettledClarifyItem { question: string; answer: string | null; status: string }

/** Extracts settled Q&A pairs from a stored `clarify` tool row's JSON content (matches Desktop's settled clarify card). */
export function parseSettledClarify(content: unknown): SettledClarifyItem[] {
  if (!content) return []
  let parsed: any = content
  if (typeof content === 'string') {
    const trimmed = content.trim()
    if (!trimmed.startsWith('{')) return []
    try { parsed = JSON.parse(trimmed) } catch { return [] }
  }
  if (!parsed || typeof parsed !== 'object') return []
  if (Array.isArray(parsed.responses)) {
    const out: SettledClarifyItem[] = []
    for (const r of parsed.responses) {
      if (!r || typeof r !== 'object') continue
      const q = typeof r.question === 'string' ? r.question.trim() : ''
      if (!q) continue
      const status = typeof r.status === 'string' ? r.status : 'answered'
      const rawAns = r.user_response
      let answer: string | null = null
      if (typeof rawAns === 'string' && rawAns.trim()) {
        if (rawAns.trim().startsWith('[')) {
          try { const arr = JSON.parse(rawAns); answer = Array.isArray(arr) ? arr.join(', ') : rawAns.trim() } catch { answer = rawAns.trim() }
        } else {
          answer = rawAns.trim()
        }
      } else if (Array.isArray(rawAns)) {
        answer = rawAns.map(String).join(', ')
      }
      out.push({ question: q, answer, status })
    }
    return out
  }
  return []
}

function SettledClarifyCard({ items }: { items: SettledClarifyItem[] }) {
  return (
    <div className="card space-y-1.5 px-3 py-2 text-xs" data-clarify-settled>
      <div className="flex items-center gap-1.5 text-tx3">
        <MessageCircleQuestion size={13} strokeWidth={1.5} className="shrink-0 text-ac" />
        <span className="num uppercase tracking-[0.06em]">Answered {items.length === 1 ? 'question' : `${items.length} questions`}</span>
      </div>
      <div className="space-y-1.5">
        {items.map((item, i) => (
          <div key={`${i}:${item.question}`} className="clarify-qa-row">
            <p className="text-tx2">{item.question}</p>
            <p className={`mt-0.5 ${item.answer ? 'text-tx font-medium' : 'text-tx3'}`}>
              {item.answer ?? (item.status === 'skipped' ? 'Skipped' : 'Unanswered')}
            </p>
          </div>
        ))}
      </div>
    </div>
  )
}

function UserFileThumb({ item, openMenu }: { item: UserAttachmentItem; openMenu: ((target: LinkMenuTarget, event: React.MouseEvent) => void) | null }) {
  const remote = useElsewhere(s => s.name)
  const meta = fileTypeMeta(item.path)
  const folder = parentFolderLabel(item.path)
  return (
    <HoverPreview className="inline-flex max-w-full" filePath={item.local && !remote ? item.path : undefined} title={item.path} detail={item.local ? 'Open in canvas · Right-click for file actions' : 'Attached file reference'}>
      <button
        type="button"
        data-user-file
        data-file-ext={meta.ext || 'file'}
        disabled={!item.local}
        className="file-thumb-card flex-row items-center gap-2 px-1.5 py-1.5 text-left max-w-[230px]"
        onClick={() => { if (item.local) openChatFile(item.path) }}
        onContextMenu={e => { if (!item.local || !openMenu) return; e.preventDefault(); openMenu({ kind: 'file', path: item.path }, e) }}
        title={item.name}
      >
        <span className="file-badge" data-tone={meta.tone} aria-hidden="true">
          <FileIcon path={item.path} size={14} className="mb-0.5 shrink-0" />
          <span>{meta.label}</span>
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-medium text-tx">{item.name}</span>
          <span className="block truncate text-xs text-tx3">{folder || meta.label}</span>
        </span>
      </button>
    </HoverPreview>
  )
}

function UserImageThumb({ item, openMenu }: { item: UserAttachmentItem; openMenu: ((target: LinkMenuTarget, event: React.MouseEvent) => void) | null }) {
  const [imgState, setImgState] = useState<'media' | 'thumb' | 'broken'>('media')
  const remote = useElsewhere(s => s.name)
  const mediaSrc = item.local && !remote ? mediaUrl(item.path) : undefined
  const src = imgState === 'media' ? (mediaSrc ?? item.thumb) : imgState === 'thumb' ? item.thumb : undefined
  if (!src || imgState === 'broken') return <UserFileThumb item={item} openMenu={openMenu} />
  return (
    <HoverPreview image={src} title={item.path} detail={item.local ? 'Open in canvas · Right-click for file actions' : 'Attached image'} className="inline-flex">
      <button
        type="button"
        data-user-image
        disabled={!item.local}
        className="overflow-hidden rounded border border-ln/80 bg-sunk/60 transition-opacity hover:opacity-90"
        onClick={() => { if (item.local) openChatFile(item.path) }}
        onContextMenu={e => { if (!item.local || !openMenu) return; e.preventDefault(); openMenu({ kind: 'file', path: item.path }, e) }}
        title={item.name}
      >
        <img
          src={src}
          alt={item.name}
          loading="lazy"
          className="h-20 max-w-[160px] object-cover"
          onError={() => setImgState(cur => (cur === 'media' && item.thumb ? 'thumb' : 'broken'))}
        />
      </button>
    </HoverPreview>
  )
}

function UserAttachmentsStrip({ images, files, hasText, openMenu }: {
  images: UserAttachmentItem[]
  files: UserAttachmentItem[]
  hasText: boolean
  openMenu: ((target: LinkMenuTarget, event: React.MouseEvent) => void) | null
}) {
  if (images.length === 0 && files.length === 0) return null
  return (
    <div className={`space-y-1.5 ${hasText ? 'mb-2' : ''}`}>
      {images.length > 0 ? (
        <div className="flex flex-wrap gap-1.5" data-user-images>
          {images.map(item => <UserImageThumb key={item.path.toLowerCase()} item={item} openMenu={openMenu} />)}
        </div>
      ) : null}
      {files.length > 0 ? (
        <div className="flex flex-wrap gap-1.5" data-user-files>
          {files.map(item => <UserFileThumb key={item.path.toLowerCase()} item={item} openMenu={openMenu} />)}
        </div>
      ) : null}
    </div>
  )
}

/** A message from the user: its time and Copy on hover or focus, and, when it has a stored copy, Edit, Retry and Rewind to here (Desktop's
 *  Edit message and Restore checkpoint). The three need an idle session; Retry and Rewind drop what follows, so they take two clicks. */
function UserMessage({ row, index }: { row: Row; index: number }) {
  const useChat = useChatStore()
  const sessionId = useChat(s => s.sessionId)
  const sessionCwd = useSessions(s => (sessionId ? s.rows.find(r => r.session_id === sessionId)?.cwd : undefined))
  const busy = useChat(s => s.turn.busy)
  const waiting = useChat(s => waitsAtHermes(s.queue))
  const slashCatalog = useSlashCatalog(s => (sessionId ? s.sessionCatalogs[sessionId]?.catalog : null) ?? s.catalog)
  const openMenu = useContext(LinkMenuContext)
  const { edit, retry, rewind } = useChat.getState()
  const two = useTwoClick()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const shown = useMemo(() => stripAttachedContext(stripWorkstationTag(row.text)), [row.text])
  const { cleanText, images: allImages, files: allFiles } = useMemo(
    () => extractUserAttachments(row.text, { cwd: sessionCwd, images: row.images, files: row.files, thumbs: row.thumbs }),
    [row.text, sessionCwd, row.images, row.files, row.thumbs]
  )
  const leadingSlash = useMemo(() => {
    const lead = splitLeadingSlash(cleanText)
    if (!lead) return null
    const lower = lead.name.toLowerCase()
    const skillsMap = slashCatalog?.skills ?? {}
    const isSkill = row.display_kind === 'skill_invocation' || Boolean(skillsMap[`/${lead.name}`] ?? skillsMap[lead.name] ?? skillsMap[`/${lower}`] ?? skillsMap[lower])
    if (isSkill) return { ...lead, kind: 'skill' as const }
    const isCmd = OWN_SLASH_NAMES.has(lower) || Boolean(slashCatalog?.pairs?.some(p => p[0]?.replace(/^\/+/, '').toLowerCase() === lower))
    if (isCmd) return { ...lead, kind: 'command' as const }
    return null
  }, [cleanText, row.display_kind, slashCatalog])
  const stamp = formatStamp(row.timestamp)
  const stored = rewindable(row)
  // A turn Hermes kept for show only (stopped before it started, or refused): greyed, with the reason it gave.
  const refused = row.display_kind === 'content_refused' ? (row.display_metadata as { content_refused?: { notice?: string } } | undefined)?.content_refused?.notice || 'Hermes did not process this message.' : ''
  const block = actionBlock(busy, waiting)
  const run = (task: () => Promise<unknown>) => {
    setError('')
    setWorking(true)
    task().catch(e => setError(String((e as Error)?.message ?? e))).finally(() => setWorking(false))
  }
  const send = () => { if (draft.trim() && !working) run(() => edit(row, draft)) }
  const dead = Boolean(block) || working
  // The armed button names what the second click does; it stays in view until it is clicked or expires.
  const guarded = (id: 'retry' | 'rewind', label: string, armedLabel: string, Icon: typeof Undo2, act: () => Promise<unknown>) => two.armed === id ? (
    <button type="button" className="btn btn-quiet !h-6 text-xs text-ac" disabled={dead} onClick={() => { if (two.confirm(id)) run(act) }}>{armedLabel}</button>
  ) : (
    <button type="button" className="icon-btn !h-6 !w-6" disabled={dead} aria-label={label} title={block || (id === 'retry' ? 'Ask Hermes this message again. Everything after it is removed. Takes a second click.' : 'Remove this message and everything after it, and put its text back in the message field. Takes a second click.')} onClick={() => { two.confirm(id) }}><Icon size={13} strokeWidth={1.5} /></button>
  )
  const canPin = Boolean(sessionId && typeof row.row_id === 'number')
  const pinKey = canPin ? pinKeyForRow(row.row_id, index) : ''
  const isPinned = useTurnPins(s => Boolean(canPin && sessionId && s.bySession[sessionId]?.some(p => p.key === pinKey)))
  const togglePin = () => {
    if (!canPin || !sessionId) return
    useTurnPins.getState().toggle(sessionId, { key: pinKey, rowId: row.row_id, index, role: 'user', excerpt: excerptForPin(shown) })
  }
  const startEdit = () => { setDraft(shown); setError(''); setEditing(true) }
  const goBack = async () => {
    const out = await rewind(row)
    // The text goes back into the message field through the palette's channel, so nothing typed is lost.
    if (out.text) { focusCompose(useChat); window.dispatchEvent(new CustomEvent('hw:compose', { detail: out.text })) }
  }
  const actions = useRowMenu()
  const onMenu = (e: React.MouseEvent) => editing ? undefined : actions.open(e, 'Message', () => askQuote(shown, 'my message'), [
    { icon: Copy, label: 'Copy message', on: () => copyText(shown) },
    canPin && { icon: isPinned ? PinOff : Pin, label: isPinned ? 'Unpin' : 'Pin', on: togglePin },
    stored && 'line',
    stored && { icon: Pencil, label: 'Edit and send again', off: dead, on: startEdit },
    branchable(row) && { icon: GitBranch, label: 'Branch from here', off: dead, on: () => run(() => branchFrom(useChat, row)) },
    stored && { icon: RotateCcw, label: 'Retry from here', off: dead, sure: 'Click again: removes what follows', on: () => run(() => retry(row)) },
    stored && { icon: Undo2, label: 'Rewind to here', off: dead, sure: 'Click again: removes this and after', on: () => run(goBack) }
  ])
  return (
    <div data-query={index} data-pin-key={pinKey || undefined} className="group/msg flex flex-col items-end gap-1 pt-2" onContextMenu={onMenu}>
      {actions.menu}
      {editing ? (
        <div className="w-[85%] space-y-1.5">
          <textarea autoFocus className="input text-sm" rows={Math.min(8, Math.max(2, draft.split('\n').length))} value={draft} aria-label="Edit this message" disabled={working}
            onFocus={e => e.currentTarget.setSelectionRange(draft.length, draft.length)} onChange={e => setDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEditing(false) }
              else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() }
            }} />
          <p className="text-xs text-tx3">The messages after this one will be removed.</p>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn btn-quiet !h-6 text-xs" disabled={working} onClick={() => setEditing(false)}>Cancel</button>
            <button type="button" className="btn btn-primary !h-6 text-xs" disabled={working || !draft.trim()} onClick={send}>{working ? 'Sending…' : 'Send'}</button>
          </div>
        </div>
      ) : (
        <div className="relative max-w-[85%]">
          <div className={`whitespace-pre-wrap rounded-lg bg-sf2 px-3 py-2 text-sm text-tx [overflow-wrap:anywhere] ${isPinned ? 'ring-1 ring-ac/50' : ''} ${refused ? 'opacity-60' : ''}`}>
            {isPinned ? <Pin size={10} strokeWidth={1.8} className="float-right ml-1.5 mt-0.5 text-ac" aria-label="Pinned message" /> : null}
            <UserAttachmentsStrip images={allImages} files={allFiles} hasText={Boolean(cleanText)} openMenu={openMenu} />
            {leadingSlash ? (
              <>
                <span className={`slash-chip mr-1.5 ${leadingSlash.kind === 'skill' ? 'slash-chip-skill' : 'slash-chip-cmd'}`} data-user-slash={leadingSlash.name} data-user-slash-kind={leadingSlash.kind}>
                  {leadingSlash.kind === 'skill' ? <Sparkles size={12} strokeWidth={1.6} className="shrink-0" /> : <Terminal size={12} strokeWidth={1.6} className="shrink-0" />}
                  <span className="font-medium">{leadingSlash.command}</span>
                </span>
                {leadingSlash.rest}
              </>
            ) : cleanText}
          </div>
          {/* Floats over the bubble's lower edge so a message does not grow a line; invisible and inert until the row is hovered or focused. */}
          <div className={`glass-menu absolute -bottom-3 right-1 z-10 flex h-6 items-center gap-0.5 rounded-md px-1 transition-opacity group-focus-within/msg:pointer-events-auto group-focus-within/msg:opacity-100 group-hover/msg:pointer-events-auto group-hover/msg:opacity-100 ${two.armed || working ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'}`}>
            {stamp ? <span className="num px-1 text-xs text-tx3">{stamp}</span> : null}
            {canPin ? (
              <button type="button" className={`icon-btn !h-6 !w-6 ${isPinned ? '!text-ac' : ''}`} aria-pressed={isPinned}
                aria-label={isPinned ? 'Unpin this message' : 'Pin this message'} title={isPinned ? 'Remove pin from this message' : 'Pin this message for quick jump in this conversation'} onClick={togglePin}>
                {isPinned ? <PinOff size={13} strokeWidth={1.6} /> : <Pin size={13} strokeWidth={1.5} />}
              </button>
            ) : null}
            {stored ? <button type="button" className="icon-btn !h-6 !w-6" disabled={dead} aria-label="Edit message" title={block || 'Edit this message and send it again. Sending removes the messages after it.'} onClick={startEdit}><Pencil size={13} strokeWidth={1.5} /></button> : null}
            {stored ? guarded('retry', 'Retry from here', 'Ask again from here?', RotateCcw, () => retry(row)) : null}
            {stored ? guarded('rewind', 'Rewind to here', 'Remove this and everything after?', Undo2, goBack) : null}
            {branchable(row) ? <BranchButton row={row} dead={dead} block={block} run={run} /> : null}
            <CopyButton text={shown} label="Copy this message" />
          </div>
        </div>
      )}
      {refused ? <p className="mt-2 max-w-[85%] text-xs text-tx3" data-refused>{refused}</p> : null}
      {error ? <p role="alert" className="max-w-[85%] text-xs text-rk">{error}</p> : null}
    </div>
  )
}

/** Rows with a kind that are still words a person wrote, so they read as a message (Desktop draws them as the user's): a skill turn,
 *  a steer, a turn kept for show only, and a peer's message its producer declared as the user's. */
const isSaid = (row: Row): boolean => row.role === 'user' && (['skill_invocation', 'steer', 'content_refused'].includes(row.display_kind ?? '')
  || (row.display_kind === 'internal_notification' && (row.display_metadata as { presentation?: string } | undefined)?.presentation === 'user'))

const StoredRow = memo(function StoredRow({ row, index }: { row: Row; index: number }) {
  if (row.row_kind === 'compaction') return <Marker text="Earlier conversation compacted" />
  if (row.role === 'review') return <ReviewNote row={row} />
  if (isSaid(row)) return <UserMessage row={row} index={index} />
  // A turn the gateway started itself (a finished sub-agent, a background process): a marker, never a user bubble.
  if (row.display_kind === 'plugin_card') { const text = row.display_metadata?.display_text ?? row.text ?? ''; return text.trim() ? <div className="card px-3 py-2" data-plugin-card><Prose text={text} /></div> : null }
  if (row.display_kind) {
    if (row.display_kind === 'hidden') return null
    const failure = storedFailure(row)
    if (failure) return <p className="text-sm text-rk [overflow-wrap:anywhere]" data-failed-turn>This turn failed: {failure}</p>
    const label = row.display_metadata?.display_text ?? MARKERS[row.display_kind] ?? row.display_kind.replace(/_/g, ' ')
    const result = DELIVERED_KINDS.has(row.display_kind) ? deliveredText(row.text ?? '') : ''
    return result ? <DeliveredRow label={label} text={result} /> : <Marker text={label} />
  }
  if (row.role === 'tool') {
    if (row.name === 'clarify') {
      const settled = parseSettledClarify(row.content)
      if (settled.length > 0) return <SettledClarifyCard items={settled} />
    }
    return <ToolLine text={toolText(row)} name={row.name} diff={row.inline_diff} state={row.failed ? 'failed' : undefined} />
  }
  if (row.role === 'notice') return <div className="card px-3 py-2"><Prose text={row.text ?? ''} /></div>
  if (row.role === 'user' && isGoalStep(row.text)) return (
    <div className="flex items-center gap-1.5 px-1 text-xs text-tx3" data-goal-step title={cleanUserPrompt(row.text ?? '')}>
      <Target size={12} strokeWidth={1.5} className="shrink-0" /><span>Hermes carried on toward the goal</span>
    </div>
  )
  if (row.role === 'user') return <UserMessage row={row} index={index} />
  if (row.role !== 'assistant') return null
  return <ReplyRow row={row} index={index} />
})

/** A reply: its text, how long the turn took, the time, Pin, Branch from here, Speak and Copy. */
const ReplyRow = memo(function ReplyRow({ row, index }: { row: Row; index: number }) {
  const useChat = useChatStore()
  const sessionId = useChat(s => s.sessionId)
  const busy = useChat(s => s.turn.busy)
  const waiting = useChat(s => waitsAtHermes(s.queue))
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const stamp = formatStamp(row.timestamp)
  const block = actionBlock(busy, waiting)
  const canPin = Boolean(sessionId && typeof row.row_id === 'number')
  const pinKey = canPin ? pinKeyForRow(row.row_id, index) : ''
  const isPinned = useTurnPins(s => Boolean(canPin && sessionId && s.bySession[sessionId]?.some(p => p.key === pinKey)))
  const togglePin = () => {
    if (!canPin || !sessionId) return
    useTurnPins.getState().toggle(sessionId, { key: pinKey, rowId: row.row_id, index, role: 'assistant', excerpt: excerptForPin(row.text) })
  }
  const run = (task: () => Promise<unknown>) => {
    setError('')
    setWorking(true)
    task().catch(e => setError(String((e as Error)?.message ?? e))).finally(() => setWorking(false))
  }
  const actions = useRowMenu()
  const onMenu = (e: React.MouseEvent) => {
    if (!row.text) return
    const text = row.text, plain = (e.currentTarget as HTMLElement).querySelector<HTMLElement>('.prose-hw')?.innerText ?? text, dead = Boolean(block) || working
    actions.open(e, 'Reply', () => askQuote(plain, 'your reply'), [
      { icon: Copy, label: 'Copy reply', on: () => copyText(text) },
      { icon: TextCursor, label: 'Copy as plain text', on: () => copyText(plain) },
      { icon: Volume2, label: 'Read aloud', on: () => speak(text, `menu:${row.row_id ?? index}`).catch(e => window.dispatchEvent(new CustomEvent('hw:toast', { detail: `Read aloud failed: ${String((e as Error)?.message ?? e)}` }))) },
      'line',
      canPin && { icon: isPinned ? PinOff : Pin, label: isPinned ? 'Unpin' : 'Pin', on: togglePin },
      branchable(row) && { icon: GitBranch, label: 'Branch from here', off: dead, on: () => run(() => branchFrom(useChat, row)) }
    ])
  }
  return (
    <div onContextMenu={onMenu} data-pin-key={pinKey || undefined} className={`group/msg space-y-1 ${row.text ? '' : 'proc'} ${isPinned ? 'float-card-ac rounded-md px-2.5 py-1.5' : ''}`}>
      {actions.menu}
      {row.reasoning ? <Thought text={row.reasoning} /> : null}
      {row.text ? (
        <>
          <Prose text={row.text} />
          <div className="flex h-6 items-center justify-end gap-0.5">
            {/* Desktop shows the turn's length always (left of its actions) and the time on hover. */}
            {row.duration_s ? <span className="num mr-auto select-none px-0.5 text-xs text-tx3" title={`This turn took ${formatDuration(row.duration_s)}`}>Took {formatDuration(row.duration_s)}</span> : null}
            {stamp ? <span className="num mr-1 px-0.5 text-xs text-tx3 opacity-0 transition-opacity group-focus-within/msg:opacity-100 group-hover/msg:opacity-100">{stamp}</span> : null}
            {canPin ? (
              <button type="button" className={`icon-btn !h-6 !w-6 ${isPinned ? '!text-ac opacity-100' : 'opacity-0 transition-opacity group-focus-within/msg:opacity-100 group-hover/msg:opacity-100'}`}
                aria-pressed={isPinned}
                aria-label={isPinned ? 'Unpin this reply' : 'Pin this reply'}
                title={isPinned ? 'Unpin this reply' : 'Pin this reply for quick jump in this conversation'}
                onClick={togglePin}>
                {isPinned ? <PinOff size={13} strokeWidth={1.6} /> : <Pin size={13} strokeWidth={1.5} />}
              </button>
            ) : null}
            {branchable(row) ? <BranchButton row={row} dead={Boolean(block) || working} block={block} run={run} fade /> : null}
            <SpeakButton text={row.text} /><CopyButton text={row.text} />
          </div>
          {error ? <p role="alert" className="text-xs text-rk">{error}</p> : null}
        </>
      ) : null}
    </div>
  )
})

const NOW_ICON = { prompt: MessageCircleQuestion, writing: PenLine, preparing: Hammer, retrying: RefreshCw, waiting: Hourglass } as const

// When each step of a running turn was first seen in this window, by turn and step. Kept outside the strip, so a step's clock goes on
// when the strip is taken down and put back (another conversation shown, a question answered) instead of starting at 0 again.
const stepSeen = new Map<string, number>()
/** Seconds since the step `key` of the turn `scope` was first seen: the clock of the moment in progress, started again by the next one. */
function useSecondsOf(scope: string, key: string): number {
  const id = `${scope}|${key}`
  if (!stepSeen.has(id)) {
    stepSeen.set(id, Date.now())
    if (stepSeen.size > 400) stepSeen.delete(stepSeen.keys().next().value as string) // the oldest step of some earlier turn
  }
  const [, tick] = useState(0)
  useEffect(() => { const t = setInterval(() => tick(n => n + 1), 1000); return () => clearInterval(t) }, [])
  return Math.max(0, Math.round((Date.now() - (stepSeen.get(id) ?? Date.now())) / 1000))
}

/** What Hermes is doing right now, in one place that never moves: a strip under the conversation, above the message field,
 *  for as long as a turn runs. Its line says the kind of work (thinking, running an action, writing the reply, waiting for
 *  the model or for the user), what it is about, and for how long. Under the line the thought streams, large enough to read along:
 *  it follows its newest line, scrolls back with the wheel (then stays put until scrolled to the end again) and folds to the
 *  line alone. While the actions a thought led to run, that thought stays up as the latest one. Kept visible
 *  (2026-11-30): with the thought in the scrolling conversation it was hard to tell what Hermes was doing at a given moment. */
function NowStrip({ now, scope, thought, onJump }: { now: Now; /** Names the running turn (its conversation and start), so a step's clock is its own. */ scope: string; thought: { text: string; streaming: boolean } | null; onJump(): void }) {
  const seconds = useSecondsOf(scope, now.key)
  const folded = useFolds(s => s.thinking)
  const toggle = useFolds(s => s.toggle)
  const box = useRef<HTMLDivElement>(null)
  const [following, setFollowing] = useState(true)
  // Scrolled back in one thought, the next one is followed again from its first line.
  useEffect(() => setFollowing(true), [now.key])
  const active = Boolean(thought?.streaming) && now.kind === 'thinking'
  // Older lines fade out at the top only when there are lines above the box: a thought that fits is never dimmed.
  const [faded, setFaded] = useState(false)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    if (following) el.scrollTop = el.scrollHeight
    setFaded(following && el.scrollTop > 0)
  }, [thought?.text, following, folded])
  // Unfolded, the thought's own text is under the line: naming it in the line as well would say it twice.
  const subject = active && thought && !folded ? '' : now.subject
  const Icon = now.kind === 'tool' || now.kind === 'thinking' ? null : NOW_ICON[now.kind]
  const tone = now.kind === 'prompt' ? 'text-rk' : 'text-ac'
  return (
    <div className="shrink-0 px-4 pt-2">
      <div className="rounded-md bg-sf2 p-1" role="group" aria-label="What Hermes is doing now" data-now={now.kind}>
        <div className="flex min-h-7 items-center gap-1 pl-2 pr-1">
          <button type="button" className="flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left text-xs" title="What Hermes is doing right now. Press to go to the newest line of the conversation." onClick={onJump}>
            {Icon ? <Icon size={13} strokeWidth={1.5} className={`shrink-0 animate-pulse ${tone}`} aria-hidden="true" /> : <StepIcon name={now.tool} thought={now.kind === 'thinking'} className={`animate-pulse ${tone}`} />}
            <span className="shrink-0 font-medium text-tx" aria-live="polite">{now.label}</span>
            {subject ? <span className={`min-w-0 truncate ${now.kind === 'tool' ? 'num' : ''} text-tx2`} data-now-subject>{subject}</span> : null}
          </button>
          <span className="num shrink-0 px-1 text-xs text-tx3" title="How long this step has been going">{seconds}s</span>
          {thought ? (
            <button type="button" className="icon-btn !h-6 !w-6 shrink-0" aria-expanded={!folded} aria-label={folded ? 'Show the thought' : 'Hide the thought'}
              title={folded ? 'Show the thought as it streams, under this line' : 'Fold the thought away and keep this one line'} onClick={() => toggle('thinking')}>
              <ChevronRight size={12} strokeWidth={1.5} className={`transition-transform ${folded ? '' : 'rotate-90'}`} />
            </button>
          ) : null}
        </div>
        {thought && !folded ? (
          <div className="px-2 pb-1.5" data-live-thought>
            {active ? null : <p className="pb-0.5 text-xs text-tx3">Latest thought</p>}
            <div ref={box} className={`thought-stream text-[13px] leading-5 ${active ? 'text-tx2' : 'text-tx3'} ${faded ? 'thought-fade' : ''}`}
              onScroll={e => { const el = e.currentTarget; const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 12; if (atEnd !== following) setFollowing(atEnd) }}>
              <ThoughtText text={thought.text} caret={active} quiet={!active} />
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}

const HELD: Record<HeldStatus, string> = {
  sending: 'Sending',
  redirected: 'Hermes took this into the running turn',
  steered: 'Hermes reads this after its current step',
  queued: 'Queued: Hermes answers this when the running turn ends',
  sent: 'Sent'
}

/** A message sent while the turn runs, where it was sent, with how Hermes took it. */
function HeldMessage({ text, status, images, files, thumbs }: { text: string; status: HeldStatus; images?: string[]; files?: string[]; thumbs?: Record<string, string> }) {
  const useChat = useChatStore()
  const sessionId = useChat(s => s.sessionId)
  const sessionCwd = useSessions(s => (sessionId ? s.rows.find(r => r.session_id === sessionId)?.cwd : undefined))
  const openMenu = useContext(LinkMenuContext)
  const parsed = useMemo(() => extractUserAttachments(text, { cwd: sessionCwd, images, files, thumbs }), [text, sessionCwd, images, files, thumbs])
  const Icon = status === 'queued' ? Clock : status === 'sending' ? Loader : CornerDownRight
  return (
    <div className="flex flex-col items-end gap-1 pt-2" data-held={status}>
      <div className="max-w-[85%] whitespace-pre-wrap rounded-lg bg-sf2 px-3 py-2 text-sm text-tx [overflow-wrap:anywhere]">
        <UserAttachmentsStrip images={parsed.images} files={parsed.files} hasText={Boolean(parsed.cleanText)} openMenu={openMenu} />
        {parsed.cleanText}
      </div>
      <span className={`flex items-center gap-1.5 text-xs ${status === 'queued' ? 'text-ac' : 'text-tx3'}`}>
        <Icon size={12} strokeWidth={1.5} className={status === 'sending' ? 'animate-spin' : ''} aria-hidden="true" />{HELD[status]}
      </span>
    </div>
  )
}

function LiveTurn({ turn, now }: { turn: TurnState; now: Now | null }) {
  const useChat = useChatStore()
  const tools = new Map(turn.tools.map(t => [t.id, t]))
  const folded = useFolds(s => s.process)
  const toggle = useFolds(s => s.toggle)
  const flow = buildFlow(liveSeq(turn.steps))
  const queue = useChat(s => s.queue)
  const last = turn.steps[turn.steps.length - 1]
  const tool = (id: string, at: number): TreeTool | null => { const t = tools.get(id); return t ? { key: at, text: toolText(t), name: t.name, diff: t.diff, state: t.status, progress: t.progress, saved: t.saved, unsure: t.unsure } : null }
  return (
    <div className="flow-tight">
      {flow.map((item, i) => {
        if (item.kind === 'item') {
          const step = item.item
          if (step.kind === 'user') return heldShown(step.key, queue) ? <HeldMessage key={step.key} text={step.text} status={step.status} images={step.images} files={step.files} thumbs={step.thumbs} /> : null // a queued one is shown by the message field's strip
          return step.kind === 'text' ? <Prose key={item.at} text={step.text} streaming={turn.busy && item.at === turn.steps.length - 1} /> : null
        }
        // The block still being worked on ends in what happens now: a thought still streaming is its last branch, lit, and
        // the folded line names the thought or the action in progress. The thought's text streams in the strip (`NowStrip`).
        const current = turn.busy && i === flow.length - 1
        const streaming = current && last?.kind === 'thought' && now?.kind === 'thinking'
        const branches: TreeBranch[] = item.branches.map((b, at) => ({ key: b.at, thought: b.thought, tools: b.tools.map(t => tool(t.tool, t.at)).filter((t): t is TreeTool => t !== null), live: streaming && at === item.branches.length - 1 }))
        return <Process key={`p${item.at}`} branches={branches} folded={folded} onToggle={() => toggle('process')} now={current && now ? (now.kind === 'prompt' ? now.label : now.subject || now.label) : null} />
      })}
    </div>
  )
}

interface Tick { index: number; top: number; text: string }

/** One tick per question beside the scrollbar, as in native Desktop: hover shows the question, click jumps to it. */
function QueryTicks({ box, rows }: { box: React.RefObject<HTMLDivElement | null>; rows: Row[] }) {
  const [ticks, setTicks] = useState<Tick[]>([])
  const host = useHost()
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => {
      const total = el.scrollHeight || 1
      setTicks([...el.querySelectorAll<HTMLElement>('[data-query]')].map(node => ({
        index: Number(node.dataset.query), top: (node.offsetTop / total) * 100, text: stripAttachedContext(stripWorkstationTag(rows[Number(node.dataset.query)]?.text)).slice(0, 120)
      })))
    }
    measure()
    const observer = new (hostOf(el).ResizeObserver)(measure)
    observer.observe(el)
    if (el.firstElementChild) observer.observe(el.firstElementChild)
    return () => observer.disconnect()
  }, [box, rows, host])
  if (ticks.length < 2) return null
  return (
    <div className="pointer-events-none absolute bottom-2 right-[11px] top-2 w-3" aria-label="Questions in this conversation">
      {ticks.map(t => (
        <button key={t.index} type="button" title={`Scroll to this question: ${t.text}`} aria-label={`Jump to: ${t.text}`} style={{ top: `${t.top}%` }}
          className="pointer-events-auto absolute right-0 h-[3px] w-2.5 rounded-full bg-tx3/60 transition-all hover:w-3 hover:bg-ac"
          onClick={() => box.current?.querySelector(`[data-query="${t.index}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })} />
      ))}
    </div>
  )
}

/** Compact floating glass trigger showing pinned messages/replies for the active conversation; clicking a pin jumps right to it. */
function PinnedTurnsBar({ sessionId, box }: { sessionId: string; box: React.RefObject<HTMLDivElement | null> }) {
  const pins = useTurnPins(s => s.bySession[sessionId])
  if (!pins || pins.length === 0) return null
  const jumpTo = (key: string) => {
    const target = box.current?.querySelector<HTMLElement>(`[data-pin-key="${CSS.escape(key)}"]`)
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' })
    else window.dispatchEvent(new CustomEvent('hw:toast', { detail: 'Scroll up to load earlier messages to jump to this pin.' }))
  }
  return (
    <div className="pointer-events-auto absolute bottom-3 left-3 z-20" data-turn-pins-bar>
      <Menu
        up
        align="left"
        width={320}
        title="Pinned turns"
        tip="Jump to pinned questions and replies in this conversation"
        trigger="glass-menu flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-tx shadow-card hover:text-ac"
        label={
          <span className="flex items-center gap-1.5">
            <Pin size={12} strokeWidth={1.6} className="text-ac" />
            <span>Pins</span>
            <span className="num text-tx3">{pins.length}</span>
          </span>
        }
      >
        {close => (
          <div className="max-h-[340px] overflow-y-auto py-1">
            {pins.map(pin => (
              <div key={pin.key} className="group flex items-start gap-1 px-1">
                <button type="button" role="menuitem" className="menu-item min-w-0 flex-1 !h-auto flex-col !items-start gap-0.5 py-1.5 text-left"
                  onClick={() => { close(); jumpTo(pin.key) }}>
                  <span className="text-xs font-medium text-ac">{pin.role === 'user' ? 'You' : 'Hermes'}</span>
                  <span className="line-clamp-2 w-full whitespace-normal text-xs text-tx2">{pin.excerpt}</span>
                </button>
                <button type="button" className="icon-btn mt-1 !h-6 !w-6 shrink-0 opacity-0 group-hover:opacity-100 focus:opacity-100"
                  aria-label="Remove pin" title="Unpin this turn"
                  onClick={() => useTurnPins.getState().remove(sessionId, pin.key)}>
                  <X size={12} strokeWidth={1.5} />
                </button>
              </div>
            ))}
          </div>
        )}
      </Menu>
    </div>
  )
}

export function Transcript() {
  const useChat = useChatStore()
  const { sessionId, rows, turn, loading, error, olderCursor, loadingOlder, storedFiles } = useChat()
  const loadOlder = useChat(s => s.loadOlder)
  // Live, or as Hermes stored it when the conversation is opened again.
  const failure = turn.failed || storedFailure(rows.at(-1))
  const asked = turn.byItself ? undefined : failedQuestion(rows)
  const sessionCwd = useSessions(s => (sessionId ? s.rows.find(r => r.session_id === sessionId)?.cwd : undefined))
  const peerAudit = useSessions(s => (sessionId ? s.peerAudit?.[sessionId] : undefined))
  const savedJobs = useMemo(
    () => [...rows.flatMap(r => (r.saved ? [r.saved.jobId] : [])), ...turn.tools.flatMap(t => (t.saved ? [t.saved.jobId] : []))],
    [rows, turn.tools]
  )
  useEffect(() => { pruneUndone(savedJobs) }, [savedJobs])
  useEffect(() => {
    if (sessionId) void useSessions.getState().refreshPeerAudit?.()
  }, [sessionId])
  // Extract only streamed text steps that actually carry a delivery/image marker so ordinary token deltas never re-run file scanning.
  const liveFileKey = turn.steps.reduce((acc, s) => {
    if (s.kind !== 'text' || !s.text) return acc
    if (!/(?:MEDIA:|::preview\{|!\[)/i.test(s.text)) return acc
    return acc ? `${acc}\n${s.text}` : s.text
  }, '')
  const sessionFiles = useMemo(
    () => resolveSessionFiles(storedFiles, rows, { cwd: sessionCwd, liveSteps: liveFileKey ? [{ kind: 'text', text: liveFileKey }] : undefined }),
    [storedFiles, rows, sessionCwd, liveFileKey]
  )
  // Set when earlier rows are requested: the first row and the height at that moment, to put the view back afterwards.
  const anchor = useRef<{ first: number | undefined; height: number } | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const jumping = useRef(false)
  const restoredFor = useRef<string | null | undefined>(undefined)
  const [scrolledUp, setScrolledUp] = useState(false)
  const [linkMenu, setLinkMenu] = useState<{ target: LinkMenuTarget; x: number; y: number } | null>(null)
  // How far up the reader scrolled by their own motion: output that grows under them afterwards does not count.
  const readerGap = useRef(0)
  const openLinkMenu = useMemo(() => (target: LinkMenuTarget, e: React.MouseEvent) => setLinkMenu({ target, x: e.clientX, y: e.clientY }), [])

  // Stay at the bottom while new content arrives, unless the reader scrolled up (C4).
  // When unpinned in the 80–220 px hysteresis dead-zone, reveal the Latest pill once streaming pushes gap past 220 px.
  useEffect(() => {
    const el = box.current
    if (!el) return
    if (pinned.current) {
      el.scrollTop = el.scrollHeight
    } else {
      const gap = Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight)
      if (gap > 220) setScrolledUp(true)
    }
  }, [rows, turn.steps, turn.tools, turn.reviewing])
  // Sending from within about a screen of the end brings the view back to it.
  useEffect(() => {
    let fresh = false
    for (const key of [...rows.map(r => r.submission_id), ...turn.steps.map(s => (s.kind === 'user' ? s.key : undefined))]) if (key && sentHere.delete(key)) fresh = true
    const el = box.current
    if (!fresh || !el || pinned.current || readerGap.current > el.clientHeight) return
    pinned.current = true
    setScrolledUp(false)
    el.scrollTop = el.scrollHeight
  }, [rows, turn.steps])
  // Restore scroll position once loading finishes so a cache-miss open does not clamp saved.top against an empty 0-height container.
  useLayoutEffect(() => {
    anchor.current = null
    jumping.current = false
    if (loading) {
      restoredFor.current = undefined
      return
    }
    if (restoredFor.current === sessionId) return
    restoredFor.current = sessionId
    const saved = sessionId ? scrollCache.get(sessionId) : undefined
    if (saved) {
      pinned.current = saved.pinned
      setScrolledUp(!saved.pinned)
      if (box.current) box.current.scrollTop = saved.pinned ? box.current.scrollHeight : saved.top
    } else {
      pinned.current = true
      setScrolledUp(false)
      if (box.current) box.current.scrollTop = box.current.scrollHeight
    }
  }, [sessionId, loading])
  // Clear `anchor` if `loadOlder` finishes without prepending rows (transient error or empty page) so scroll-up never deadlocks.
  useEffect(() => {
    if (!loadingOlder && anchor.current && rows[0]?.row_id === anchor.current.first) {
      anchor.current = null
    }
  }, [loadingOlder, rows])
  // While a turn runs the end is where it happens: a tree opened there, the strip under the box growing, a picture loading all
  // change the height without a new step, and the newest line (the one in progress) would slip under the edge.
  const busy = turn.busy, host = useHost()
  useEffect(() => {
    const el = box.current
    if (!el || !busy) return
    const stay = () => { if (pinned.current) el.scrollTop = el.scrollHeight }
    const observer = new (hostOf(el).ResizeObserver)(stay)
    observer.observe(el)
    if (el.firstElementChild) observer.observe(el.firstElementChild)
    return () => observer.disconnect()
  }, [busy, sessionId, host])
  const jumpBottom = () => {
    pinned.current = true
    setScrolledUp(false)
    const el = box.current
    if (!el) return
    if (busy) {
      // Jump synchronously while streaming so growing scrollHeight never fights smooth-scroll frames.
      el.scrollTop = el.scrollHeight
      return
    }
    jumping.current = true
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    const clear = () => { jumping.current = false }
    el.addEventListener('scrollend', clear, { once: true })
    window.setTimeout(clear, 600)
  }
  useLayoutEffect(() => {
    const el = box.current
    const was = anchor.current
    if (!el || !was || rows[0]?.row_id === was.first) return
    el.scrollTop += el.scrollHeight - was.height // rows were added above: keep what was on screen where it was
    anchor.current = null
  }, [rows])
  const live = turn.busy || turn.steps.length > 0
  const now = nowOf(turn)
  // The review notes that close the conversation so far come after the files card: the card belongs to the reply above it.
  let cut = rows.length
  while (cut > 0 && rows[cut - 1].role === 'review') cut -= 1

  // A streamed token changes the store but not the stored rows: the same elements are handed back, so React skips them (a row's Markdown is not parsed again).
  const stored = useMemo(() => buildFlow(storedSeq(rows.slice(0, cut))).map(item => item.kind === 'process' ? (
    <StoredProcess key={`p${rows[item.at]?.row_id ?? item.at}`} branches={item.branches.map(b => ({ key: b.at, thought: b.thought, tools: b.tools.map(({ tool, at }) => ({ key: tool.row_id ?? at, text: toolText(tool), name: tool.name, diff: tool.inline_diff, saved: tool.saved, unsure: tool.unsure, ...(tool.failed ? { state: 'failed' as const } : {}) })) }))} />
  ) : (
    <StoredRow key={item.item.row_id ?? `i${item.at}`} row={item.item} index={item.at} />
  )), [rows, cut])

  return (
    <LinkMenuContext.Provider value={openLinkMenu}>
    <FolderContext.Provider value={sessionCwd}>
    <div className="flex min-h-0 flex-1 flex-col">
    <div className="relative min-h-0 flex-1">
      <div ref={box} className="fade-top h-full overflow-y-auto py-3 pl-4 pr-7"
        onScroll={e => {
          const el = e.currentTarget
          const gap = Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight)
          readerGap.current = gap
          if (jumping.current) {
            if (gap < 80) jumping.current = false
            return
          }
          pinned.current = gap < 80
          // Hysteresis (HADESK-1015): appear past 220 px, stay until within 48 px so trackpad micro-jitter near bottom never flashes the pill.
          setScrolledUp(prev => (prev ? gap > 48 : gap > 220))
          if (!loading && sessionId && useOpenTabs.getState().ids.includes(sessionId)) scrollCache.set(sessionId, { top: el.scrollTop, pinned: gap < 80 })
          if (el.scrollTop < 200 && olderCursor && !loadingOlder && !anchor.current) { anchor.current = { first: rows[0]?.row_id, height: el.scrollHeight }; void loadOlder() }
        }}>
        <div className="flow" data-transcript>
          {!sessionId ? <p className="pt-6 text-sm text-tx3">New session. Type a message below to start it.</p> : null}
          {loading ? <p className="text-sm text-tx3">Loading conversation</p> : null}
          {loadingOlder ? <p className="num text-xs text-tx3">Loading earlier messages</p> : null}
          {sessionId && !loading && !olderCursor && rows.length > 0 ? <p className="num text-xs text-tx3">Start of conversation</p> : null}
          {stored}
          {live ? <LiveTurn turn={turn} now={now} /> : null}
          {sessionId && !loading && !turn.busy ? <ChangedFiles rows={rows} /> : null}
          {rows.slice(cut).map((row, i) => <StoredRow key={`r${i}`} row={row} index={cut + i} />)}
          {sessionId && !loading && !turn.busy && turn.reviewing ? <ReviewActive /> : null}
          {sessionId && !loading && peerAudit ? (
            <p data-peer-audit className="num text-xs text-tx3" title={peerAudit.ts ? `Recorded at ${peerAudit.ts}` : undefined}>{peerAudit.label}</p>
          ) : null}
          {error ? <p role="alert" className="pt-2 text-sm text-rk">{error}</p> : null}
          {turn.error || (failure && !turn.busy) ? (
            <div className="pt-2" data-error-actions>
              {turn.error ? <p role="alert" className="text-sm text-rk">{turn.error}</p> : null}
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                {asked ? <button type="button" className="btn btn-quiet !h-7 shrink-0 text-xs" title="Ask Hermes your last message again"
                  onClick={() => {
                    const st = useChat.getState()
                    const run = rewindable(asked) ? st.retry(asked) : st.send(cleanUserPrompt(asked.text ?? ''))
                    void run.catch(err => useChat.setState({ error: `Retry failed: ${(err as Error).message}` }))
                  }}>Retry</button> : null}
                <button type="button" className="btn btn-quiet !h-7 shrink-0 text-xs" title="Copy this error to the clipboard"
                  onClick={() => { void window.shell.copy(turn.error ?? failure) }}>Copy details</button>
                <ModelPicker up align="left" width={440} value={turn.model} providerSlug={turn.provider} trigger="btn btn-quiet !h-7 shrink-0 text-xs"
                  label={<span>Switch model</span>} title="Switch model"
                  onError={text => { if (text) useChat.setState({ error: text }) }}
                  onSelect={id => { const st = useChat.getState(); const provider = st.turn.provider ?? useModelCatalog.getState().options?.provider ?? ''; void st.setModel(id, provider).catch(err => useChat.setState({ error: `Model not changed: ${(err as Error).message}` })) }} />
              </div>
            </div>
          ) : null}
        </div>
      </div>
      <ErrorBoundary name="Session files" resetKey={sessionId} quiet>
        <SessionFilesPanel key={sessionId ?? 'none'} files={sessionFiles} onContextMenu={openLinkMenu} />
      </ErrorBoundary>
      {sessionId ? <PinnedTurnsBar sessionId={sessionId} box={box} /> : null}
      {scrolledUp ? (
        <button type="button" className="glass-menu absolute bottom-3 right-8 flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-tx shadow-card transition-colors hover:text-ac"
          aria-label="Jump to latest message" title="Scroll down to the newest message" onClick={jumpBottom}>
          <ArrowDown size={13} strokeWidth={1.6} /><span>Latest</span>
        </button>
      ) : null}
      <QueryTicks box={box} rows={rows} />
    </div>
    {/* A question or approval has its own card over the message field, in the alert ring: the strip would say the same thing right above it. */}
    {now && now.kind !== 'prompt' ? <NowStrip now={now} scope={`${sessionId ?? ''}:${turn.startedAt ?? 0}`} thought={turn.busy ? latestThought(turn.steps) : null} onJump={jumpBottom} /> : null}
    </div>
    </FolderContext.Provider>
    {linkMenu ? <LinkContextMenu target={linkMenu.target} x={linkMenu.x} y={linkMenu.y} elsewhere={otherMachine()} onClose={() => setLinkMenu(null)} /> : null}
    </LinkMenuContext.Provider>
  )
}
