/**
 * Unified Left Alt Fast Voice Control orchestrator & Zustand store.
 *
 * Coordinates warm local GPU Whisper startup, ticket-helper TTL, universal Left Alt capture
 * (Composer, Canvas webviews, Popout windows, and opt-in Global Windows), 20 ms raw PCM WAV capture,
 * the 5-lane control-first router, direct Canvas / Loadout / Bookmark / Windows 11 execution,
 * session-scoped continuity receipts, Spoken Clarification Loop (with cached ElevenLabs prompts),
 * Fast Stateless Side-Answers (zero new session), smart Hermes session escalation, and latency traces.
 */
import { create } from 'zustand'
import type { VoicePttEvent, VoiceWarmResult } from '../../shared/types'
import {
  buildHarnessClarification,
  buildIntentRequest,
  DEFAULT_VOICE_CONTROL_PREFS,
  hasDeicticReference,
  isRestrictedSurface,
  parseIntentReply,
  resolveClarificationReply,
  routeVoiceUtterance,
  searchEngineUrl,
  type DirectAction,
  type RouteTabCandidate,
  type VoiceActionReceipt,
  type VoiceClarification,
  type VoiceClarifyOption,
  type VoiceControlPrefs,
  type VoiceRecipe,
  type VoiceRouteDecision,
  type VoiceTimingTrace
} from '../../shared/voiceControl'
import { useCronPanel } from '../cron/CronPanel'
import { useStatusPanel } from '../context/statusPanel'
import { usePalette } from '../palette/Palette'
import { pluginTabById, usePluginTabs } from '../plugins/registry'
import { useSessions } from '../sessions/useSessions'
import { usePanelControl } from '../shell/panelControl'
import { useBookmarks } from '../viewport/bookmarks'
import { getTabCandidates, holdMovedTab, pilotTabs, runDirectCanvas } from '../viewport/bridgeHost'
import { restoreLoadoutWindows, useLoadouts } from '../viewport/loadouts'
import { knownSites } from '../viewport/sites'
import { explorerLine, voiceExplorer } from '../explorer/explorerBridge'
import { closeExplorer, frontWindow, showExplorer, useExplorer } from '../explorer/useExplorer'
import { useKanbanStore } from '../kanban/useKanbanStore'
import { bringUp } from '../ui/host'
import { useLabAsk } from '../viewport/useModelLab'
import { terminalFor } from '../viewport/terminalRegistry'
import { openSettings, useTabs } from '../viewport/useTabs'
import { useWorkflowRecord } from '../viewport/useWorkflowRecord'
import { webviewFor } from '../viewport/webviews'
import { focusCompose, focusedCompose } from './ChatContext'
import { NEW_SESSION_DRAFT_KEY, useDrafts } from './drafts'
import { startPcmCapture, releaseHotMic, type PcmCaptureSession } from './pcmRecorder'
import { isSpeaking, playDataUrl, speak as speakReply, stop as stopSpeech } from './speech'
import { composerFor, notifyStreamDeck } from './streamdeck'
import { workstationTag } from './transcriptLogic'
import { useChat } from './useChat'
import { useRapidAsk } from './useRapidAsk'
import { useVoicePrefs } from './voicePrefs'

const STORAGE_KEY = 'hermes-workstation:v1:voice-control'
const PTT_HOLD_MS = 160
const CLARIFY_TTL_MS = 30_000
const NUMBERS_TTL_MS = 20_000
const RESULT_LINGER_MS = 3_200
const MAX_TRACES = 30
const ARMED_TICKET_IDLE_MS = 30 * 60_000
const DEFAULT_TICKET_IDLE_MS = 60_000

export type VoiceControlPhase = 'idle' | 'arming' | 'listening' | 'transcribing' | 'resolving' | 'executing' | 'clarifying' | 'quick-answering'
export type VoiceWarmState = 'idle' | 'warming' | 'ready' | 'error'

export interface LockedTarget {
  source: 'main' | 'webview' | 'popout' | 'global'
  label: string
  sessionId: string | null
  tab: RouteTabCandidate | null
  slot: string | null
  foreground: { processName: string; title: string } | null
}

export interface VoiceResultCard {
  id: string
  kind: 'direct' | 'observe' | 'draft' | 'hermes' | 'error'
  transcript: string
  lane: string
  summary: string
  elapsedMs: number
  canUndo: boolean
  canEscalate: boolean
}

export interface VoiceQuickCard {
  id: string
  question: string
  answer: string
  elapsedMs: number
  speaking: boolean
}

function readPrefs(): VoiceControlPrefs {
  const hasBridge = typeof window !== 'undefined' && Boolean(window.voiceControl)
  const fallback: VoiceControlPrefs = { ...DEFAULT_VOICE_CONTROL_PREFS, ...(hasBridge ? {} : { mode: 'off' as const }) }
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<VoiceControlPrefs>
    return {
      ...fallback,
      ...parsed,
      // Revision 93: the three-way question was the stored default; a choice saved before it moves to `smart` once.
      ...((parsed.rev ?? 1) < 2 && parsed.unprefixedHarness === 'clarify' ? { unprefixedHarness: 'smart' as const } : {}),
      rev: DEFAULT_VOICE_CONTROL_PREFS.rev,
      approvedApps: Array.isArray(parsed.approvedApps) ? parsed.approvedApps.filter(x => typeof x === 'string') : [...DEFAULT_VOICE_CONTROL_PREFS.approvedApps],
      recipes: Array.isArray(parsed.recipes) ? parsed.recipes : [],
      surfaceChoice: parsed.surfaceChoice && typeof parsed.surfaceChoice === 'object' ? parsed.surfaceChoice : {}
    }
  } catch {
    return fallback
  }
}

function writePrefs(prefs: VoiceControlPrefs): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs)) } catch { /* ignore */ }
}

/** Brief subtle two-tone chime via Web Audio (no external audio assets). */
function playChime(ok = true): void {
  let ctx: AudioContext | null = null
  try {
    ctx = new AudioContext()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(ok ? 660 : 320, ctx.currentTime)
    osc.frequency.exponentialRampToValueAtTime(ok ? 880 : 240, ctx.currentTime + 0.09)
    gain.gain.setValueAtTime(0.06, ctx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.13)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start()
    osc.stop(ctx.currentTime + 0.14)
    const closing = ctx
    setTimeout(() => { void closing.close().catch(() => {}) }, 220)
  } catch {
    void ctx?.close().catch(() => {})
  }
}

let promptSeq = 0

function stopPromptAudio(): void {
  promptSeq += 1
  if (isSpeaking()) stopSpeech()
}

/** Plays a short cached TTS clip through the single `speech.ts` player so `isSpeaking()` stays accurate and barge-in/cancel never race across the IPC await. Returns true when playback completed naturally (not interrupted). */
async function playCachedVoicePrompt(text: string): Promise<boolean> {
  if (!window.voice?.speakCached) return true
  const mine = ++promptSeq
  const epoch = captureEpoch
  try {
    if (isSpeaking()) stopSpeech()
    const res = await window.voice.speakCached(text)
    if (promptSeq !== mine || captureEpoch !== epoch) return false
    if (!res?.data_url) return true
    const completed = await playDataUrl(res.data_url, 'voice-prompt')
    return completed && promptSeq === mine && captureEpoch === epoch
  } catch {
    return false
  }
}

interface VoiceControlStoreState {
  prefs: VoiceControlPrefs
  phase: VoiceControlPhase
  level: number
  warmState: VoiceWarmState
  warmInfo: VoiceWarmResult | null
  lockedTarget: LockedTarget | null
  resultCard: VoiceResultCard | null
  quickCard: VoiceQuickCard | null
  clarification: VoiceClarification | null
  numbersTabId: string | null
  lastReceipt: VoiceActionReceipt | null
  closedTabUndo: { url: string; title?: string; profile?: 'work' | 'personal' } | null
  traces: VoiceTimingTrace[]
  /** What Windows lists, read by main: the Start menu's apps and the folders pinned to Quick access (names only). */
  installedApps: string[]
  pinnedFolders: string[]
  setPrefs(patch: Partial<VoiceControlPrefs>): void
  addRecipe(recipe: VoiceRecipe): void
  removeRecipe(id: string): void
  toggleRecipe(id: string): void
  warmEngine(force?: boolean): Promise<VoiceWarmResult | null>
  releaseWarmLease(): void
  cancelActiveCapture(): void
  dismissResult(): void
  dismissQuick(): void
  dismissClarification(): void
  chooseClarification(optionId: string): Promise<void>
  escalateResultToHermes(newSession?: boolean): void
  promoteQuickToHermes(newSession?: boolean): void
  undoLastAction(): Promise<void>
  consumeReceiptContext(promptText: string, newSession: boolean): string
  clearTraces(): void
}

let armTimer: ReturnType<typeof setTimeout> | null = null
let resultTimer: ReturnType<typeof setTimeout> | null = null
let clarifyTimer: ReturnType<typeof setTimeout> | null = null
let numbersTimer: ReturnType<typeof setTimeout> | null = null
let autoReplyTimer: ReturnType<typeof setTimeout> | null = null
let autoReplyStopTimer: ReturnType<typeof setTimeout> | null = null
let autoReplyCheckTimer: ReturnType<typeof setInterval> | null = null
let activeCapture: PcmCaptureSession | null = null
let captureStartedAt = 0
let keyDownAt = 0
let captureEpoch = 0

function clearAutoReplyTimers(): void {
  if (autoReplyTimer) { clearTimeout(autoReplyTimer); autoReplyTimer = null }
  if (autoReplyStopTimer) { clearTimeout(autoReplyStopTimer); autoReplyStopTimer = null }
  if (autoReplyCheckTimer) { clearInterval(autoReplyCheckTimer); autoReplyCheckTimer = null }
}

function clearTimers(): void {
  if (armTimer) { clearTimeout(armTimer); armTimer = null }
  clearAutoReplyTimers()
}

function clearResultTimer(): void {
  if (resultTimer) { clearTimeout(resultTimer); resultTimer = null }
}

function scheduleResultDismiss(): void {
  clearResultTimer()
  resultTimer = setTimeout(() => {
    resultTimer = null
    useVoiceControl.setState({ resultCard: null })
    void window.voiceControl?.hudUpdate({ visible: false }).catch(() => {})
  }, RESULT_LINGER_MS)
}

function syncMainOptions(prefs: VoiceControlPrefs): void {
  const active = prefs.mode !== 'off'
  const globalAlt = active && prefs.scope === 'global'
  const ticketIdleMs = active ? ARMED_TICKET_IDLE_MS : DEFAULT_TICKET_IDLE_MS
  if (!prefs.keepMicHot || !active) releaseHotMic()
  if (!active) {
    abortActiveCapture()
    void window.voice?.releaseLease?.().catch(() => {})
    useVoiceControl.setState({ warmState: 'idle', warmInfo: null })
  }
  void window.voiceControl?.setOptions({ globalAlt, ticketIdleMs }).catch(() => {})
  if (active) void refreshCatalog()
}

/** Asks main for the apps and pinned folders Windows lists now. Called when voice is switched on and on every key press, so the list is current by the time the words are routed. */
function refreshCatalog(): Promise<void> {
  return (window.voiceControl?.windowsAct({ action: 'catalog' }) ?? Promise.resolve(null)).then(res => {
    if (res?.ok && res.apps) useVoiceControl.setState({ installedApps: res.apps, pinnedFolders: res.folders ?? [] })
  }).catch(() => {})
}

function buildTargetLock(ev: VoicePttEvent): LockedTarget {
  const candidates = getTabCandidates()
  const store = focusedCompose()
  const sessionId = store.getState().sessionId
  if (ev.source === 'global') {
    const fg = ev.foreground ?? null
    const name = fg?.processName || fg?.title || 'Windows desktop'
    return { source: 'global', label: `Windows · ${name}`, sessionId, tab: null, slot: null, foreground: fg }
  }
  if (ev.source === 'popout' && ev.slot) {
    const tab = candidates.find(t => t.slot === ev.slot && t.active) ?? candidates.find(t => t.slot === ev.slot) ?? null
    const label = tab ? `Popout ${ev.slot} · ${tab.title.slice(0, 26)}` : `Browser Window ${ev.slot}`
    return { source: 'popout', label, sessionId, tab, slot: ev.slot, foreground: null }
  }
  const activeId = useTabs.getState().active
  const tab = candidates.find(t => t.id === activeId && !t.slot) ?? null
  const ctrl = composerFor(store)
  const hasDraft = Boolean(ctrl?.hasDraft())
  if (ev.source === 'webview' && tab) {
    return { source: 'webview', label: `Tab ${tab.index} · ${tab.title.slice(0, 26)}`, sessionId, tab, slot: null, foreground: null }
  }
  if (hasDraft) {
    return { source: 'main', label: 'Hermes Chat · Draft', sessionId, tab, slot: null, foreground: null }
  }
  return {
    source: 'main',
    label: tab && (tab.kind === 'web' || tab.kind === 'mail') ? `Tab ${tab.index} · ${tab.title.slice(0, 26)}` : 'Workstation',
    sessionId,
    tab,
    slot: null,
    foreground: null
  }
}

function buildRouteContext(locked: LockedTarget, prefs: VoiceControlPrefs) {
  const tabs = getTabCandidates()
  const bookmarks = useBookmarks
    .getState()
    .nodes.filter(n => n.kind === 'link' && n.url)
    .map(n => ({ title: n.title, url: n.url! }))
  const loadouts = useLoadouts.getState().loadouts.map(l => ({ id: l.id, name: l.name }))
  const store = focusedCompose()
  const ctrl = composerFor(store)
  const state = useVoiceControl.getState()
  return {
    source: locked.source,
    activeTab: locked.tab,
    tabs,
    bookmarks,
    loadouts,
    recipes: prefs.recipes,
    approvedApps: prefs.approvedApps,
    hasDraft: Boolean(ctrl?.hasDraft()),
    hasAttachments: Boolean(ctrl?.hasAttachments?.()),
    numbersActive: Boolean(state.numbersTabId && locked.tab && state.numbersTabId === locked.tab.id),
    lastReceipt: state.lastReceipt,
    now: Date.now(),
    unprefixedHarness: prefs.unprefixedHarness,
    foregroundApp: locked.foreground,
    surfaceChoice: prefs.surfaceChoice,
    installedApps: state.installedApps,
    pinnedFolders: state.pinnedFolders,
    usedSites: knownSites().map(s => s.host),
    explorerOpen: useExplorer.getState().windows.length > 0
  }
}

function setNumbersActive(tabId: string | null): void {
  if (numbersTimer) { clearTimeout(numbersTimer); numbersTimer = null }
  useVoiceControl.setState({ numbersTabId: tabId })
  if (tabId) {
    numbersTimer = setTimeout(() => {
      numbersTimer = null
      const cur = useVoiceControl.getState().numbersTabId
      if (cur) {
        useVoiceControl.setState({ numbersTabId: null })
        const tab = getTabCandidates().find(t => t.id === cur)
        if (tab) void runDirectCanvas('act', { tab: tab.index, action: 'numbers-hide' }).catch(() => {})
      }
    }, NUMBERS_TTL_MS)
  }
}

function stageIntoComposer(text: string, newSession: boolean, autoSubmit = false): void {
  if (newSession) {
    useSessions.getState().select(null)
    void useChat.getState().open(null)
    focusCompose(useChat)
  }
  const store = focusedCompose()
  if (autoSubmit) {
    const prefs = useVoiceControl.getState().prefs
    const receiptNote = useVoiceControl.getState().consumeReceiptContext(text, newSession)
    const plain = receiptNote ? `${text}\n\n${receiptNote}` : text
    // Attach live Workstation tab tag just like `Composer.submit()` so Hermes always sees open Canvas tabs!
    const tagged = plain.startsWith('/') ? plain : plain + workstationTag(pilotTabs(), knownSites().map(s => s.host), explorerLine())
    const useVoiceRoute = !prefs.deepUseSessionModel
    const wasBusy = store.getState().turn.busy
    void store.getState().send(tagged, undefined, useVoiceRoute).then(
      () => {
        const cur = store.getState()
        if (cur.sessionId && cur.turn.busy) useVoicePrefs.getState().armPttSpeech(cur.sessionId, wasBusy)
      },
      () => {
        // Restore spoken words into the draft box if sending failed so nothing is ever lost.
        window.dispatchEvent(new CustomEvent('hw:compose', { detail: { text, append: false } }))
      }
    )
    return
  }
  if (newSession) {
    // Write directly to the canonical new-session draft key so it never races React's `draftKeyRef` update!
    const existing = useDrafts.getState().drafts[NEW_SESSION_DRAFT_KEY] ?? ''
    useDrafts.getState().setDraft(NEW_SESSION_DRAFT_KEY, existing ? `${existing} ${text}` : text)
    setTimeout(() => { composerFor(useChat)?.focus() }, 20)
    return
  }
  window.dispatchEvent(new CustomEvent('hw:compose', { detail: { text, append: true } }))
}

async function sleepInactiveViaViewport(): Promise<number> {
  return new Promise(resolve => {
    let settled = false
    const onDone = (ev: Event) => {
      if (settled) return
      settled = true
      window.removeEventListener('hw:sleep-inactive-done', onDone)
      const count = Number((ev as CustomEvent<{ count?: number }>).detail?.count ?? 0)
      resolve(Number.isFinite(count) ? count : 0)
    }
    window.addEventListener('hw:sleep-inactive-done', onDone)
    window.dispatchEvent(new CustomEvent('hw:sleep-inactive-tabs'))
    setTimeout(() => {
      if (settled) return
      settled = true
      window.removeEventListener('hw:sleep-inactive-done', onDone)
      resolve(0)
    }, 300)
  })
}

async function openRapid(): Promise<void> {
  const rapid = useRapidAsk.getState()
  rapid.openWindow()
  bringUp('rapid')
  if (!rapid.loaded) await rapid.load()
}

async function executeDirectAction(
  action: DirectAction,
  locked: LockedTarget,
  prefs: VoiceControlPrefs
): Promise<{ summary: string; receipt?: VoiceActionReceipt; nextTab?: RouteTabCandidate | null; clarify?: VoiceRouteDecision }> {
  const activeIdx = locked.tab?.index

  switch (action.kind) {
    case 'shell': {
      switch (action.action) {
        case 'new-session':
          useSessions.getState().select(null)
          void useChat.getState().open(null)
          focusCompose(useChat)
          composerFor(useChat)?.focus()
          return { summary: 'Opened new session' }
        case 'stop-turn': {
          const st = focusedCompose().getState()
          if (st.turn.busy) { await st.stop(); return { summary: 'Stopped active turn' } }
          stopPromptAudio()
          if (isSpeaking()) { stopSpeech(); return { summary: 'Stopped voice playback' } }
          return { summary: 'Nothing running' }
        }
        case 'clear-draft':
          window.dispatchEvent(new CustomEvent('hw:compose-clear'))
          return { summary: 'Cleared input box' }
        case 'send-draft':
          window.dispatchEvent(new CustomEvent('hw:compose-submit'))
          return { summary: 'Submitted query' }
        case 'open-settings': openSettings(); return { summary: 'Opened Settings' }
        case 'open-voice-settings': openSettings('voice', 'conversation'); return { summary: 'Opened Voice settings' }
        case 'open-graph': useTabs.getState().activate('graph'); return { summary: 'Opened Knowledge Graph' }
        case 'open-terminal': useTabs.getState().openTerminal(); return { summary: 'Opened PowerShell tab' }
        case 'open-artifacts': useTabs.getState().openArtifacts(); return { summary: 'Opened Artifacts' }
        case 'open-project': useTabs.getState().openProject(); return { summary: 'Opened Project tab' }
        case 'open-capabilities': useTabs.getState().openCapabilities(); return { summary: 'Opened Capabilities' }
        case 'open-explorer': bringUp(`fx:${showExplorer()}`); return { summary: 'Opened the file explorer' }
        case 'close-explorer': { const w = frontWindow(); return { summary: !w ? 'No explorer is open' : closeExplorer(w.id) ? 'Closed the explorer' : 'The preview has edits that are not saved' } }
        case 'open-rapid': await openRapid(); return { summary: 'Opened Rapid Response' }
        case 'close-rapid': useRapidAsk.getState().closeWindow(); return { summary: 'Closed Rapid Response' }
        case 'new-rapid': await openRapid(); await useRapidAsk.getState().createTab(); return { summary: 'New Rapid Response chat' }
        case 'open-model-lab': bringUp(); useTabs.getState().openModelLab(); return { summary: 'Opened Model Lab' }
        case 'open-kanban': bringUp(); useTabs.getState().openKanban(); return { summary: 'Opened Kanban' }
        case 'clip-page': {
          const cur = locked.tab
          if (!cur || (cur.kind !== 'web' && cur.kind !== 'mail')) throw new Error('Open a web tab first to clip it to Notes-Vault.')
          const res = await window.vaultClip.save({
            kind: 'page',
            url: cur.url,
            title: cur.title,
            profile: cur.profile
          })
          return { summary: res.ok ? `Clipped "${res.title}" to Notes-Vault` : `Clip failed: ${res.error || 'unknown'}` }
        }
        case 'open-cron': useCronPanel.getState().setOpen(true); return { summary: 'Opened Scheduled jobs' }
        case 'open-palette': usePalette.getState().toggle(); return { summary: 'Opened Command palette' }
        case 'toggle-sidebar': usePanelControl.getState().toggleLeft(); return { summary: 'Toggled sidebar' }
        case 'show-sidebar': if (usePanelControl.getState().leftCollapsed) usePanelControl.getState().toggleLeft(); return { summary: 'Showing sidebar' }
        case 'hide-sidebar': if (!usePanelControl.getState().leftCollapsed) usePanelControl.getState().toggleLeft(); return { summary: 'Hid sidebar' }
        case 'toggle-metrics': useStatusPanel.getState().toggle(); return { summary: 'Toggled session metrics' }
        case 'collapse-metrics': if (!useStatusPanel.getState().collapsed) useStatusPanel.getState().toggle(); return { summary: 'Collapsed metrics' }
        case 'expand-metrics': if (useStatusPanel.getState().collapsed) useStatusPanel.getState().toggle(); return { summary: 'Expanded metrics' }
        case 'focus-chat': focusCompose(useChat); composerFor(useChat)?.focus(); return { summary: 'Focused chat box' }
        case 'sleep-inactive-tabs': {
          const count = await sleepInactiveViaViewport()
          return { summary: count > 0 ? `Slept ${count} inactive ${count === 1 ? 'tab' : 'tabs'}` : 'No inactive tabs to sleep' }
        }
        case 'start-record':
          if (useWorkflowRecord.getState().phase === 'idle') await useWorkflowRecord.getState().toggle()
          return { summary: 'Started workflow recording' }
        case 'stop-record':
          if (useWorkflowRecord.getState().phase === 'recording') await useWorkflowRecord.getState().toggle()
          return { summary: 'Stopped workflow recording' }
        case 'annotate':
          window.dispatchEvent(new CustomEvent('hw:annotate-toggle'))
          return { summary: 'Toggled Annotate' }
        case 'undo':
          await useVoiceControl.getState().undoLastAction()
          return { summary: 'Undid last action' }
        case 'forget-voice-choices':
          useVoiceControl.getState().setPrefs({ surfaceChoice: {} })
          return { summary: 'Forgot remembered Windows or Workstation choices' }
      }
      break
    }

    case 'search': {
      const url = searchEngineUrl(action.query, prefs.searchEngine)
      const id = useTabs.getState().openWeb(url, false, true, undefined, action.profile)
      const tab = getTabCandidates().find(t => t.id === id) ?? null
      return {
        summary: `Searching ${prefs.searchEngine} for "${action.query}"`,
        nextTab: tab,
        receipt: { at: Date.now(), action: 'search', summary: `Searched for "${action.query}"`, tabId: id, tabIndex: tab?.index, tabTitle: action.query, tabUrl: url, profile: action.profile }
      }
    }

    case 'find-on-page': {
      if (locked.tab && !locked.slot && (locked.tab.kind === 'web' || locked.tab.kind === 'mail')) {
        const wv = webviewFor(locked.tab.id)
        if (wv && typeof (wv as unknown as { findInPage?: (q: string) => void }).findInPage === 'function') {
          ;(wv as unknown as { findInPage: (q: string) => void }).findInPage(action.query)
          return { summary: `Finding "${action.query}" on page` }
        }
      }
      throw new Error('Find on page requires an active Canvas browser tab in the main window.')
    }

    case 'loadout': {
      const found = useLoadouts.getState().loadouts.find(l => l.id === action.id)
      if (!found) throw new Error(`Loadout "${action.name}" not found.`)
      const applied = useTabs.getState().applyLoadout(found.items, found.activeIndex)
      const winRes = await restoreLoadoutWindows(found.windows)
      return { summary: `Loaded ${found.name} (${applied.opened + applied.existing} tabs${winRes.windowsOpened ? `, +${winRes.windowsOpened} windows` : ''})` }
    }

    case 'recipe': {
      const ran: string[] = []
      for (const step of action.recipe.steps.slice(0, 8)) {
        if (step.kind === 'loadout') {
          const found = useLoadouts.getState().loadouts.find(l => l.name.toLowerCase() === step.target.toLowerCase())
          if (found) { useTabs.getState().applyLoadout(found.items, found.activeIndex); await restoreLoadoutWindows(found.windows); ran.push(found.name) }
        } else if (step.kind === 'open-url') {
          if (!/^https?:\/\//i.test(step.target.trim())) throw new Error('Recipe URLs must start with http:// or https://.')
          useTabs.getState().openWeb(step.target.trim(), false, false, undefined, step.profile ?? 'work')
          ran.push(step.target)
        } else if (step.kind === 'open-app') {
          const res = await window.voiceControl.windowsAct({ action: 'open-app', app: step.target, approvedApps: prefs.approvedApps })
          if (!res.ok) throw new Error(res.summary)
          ran.push(step.target)
        } else if (step.kind === 'open-tab') {
          const key = step.target.trim().toLowerCase()
          if (key === 'graph') useTabs.getState().activate('graph')
          else if (key === 'model-lab' || key === 'model lab') useTabs.getState().openModelLab()
          else if (key === 'kanban') useTabs.getState().openKanban()
          else if (key === 'explorer') bringUp(`fx:${showExplorer()}`)
          else if (key === 'rapid') await openRapid()
          else if (key === 'artifacts') useTabs.getState().openArtifacts()
          else if (key === 'project') useTabs.getState().openProject()
          else if (key === 'capabilities') useTabs.getState().openCapabilities()
          else if (key === 'terminal' || key === 'powershell') useTabs.getState().openTerminal()
          else if (key === 'settings') openSettings()
          else {
            if (!usePluginTabs.getState().loaded) await usePluginTabs.getState().refresh().catch(() => {})
            if (!pluginTabById(key)) throw new Error(`Unknown recipe tab "${step.target}".`)
            useTabs.getState().openPlugin(key)
          }
          ran.push(`tab:${key}`)
        } else if (step.kind === 'prompt') {
          const body = step.target.trim()
          if (body) {
            stageIntoComposer(body, false, Boolean(step.submit))
            ran.push(step.submit ? 'sent prompt' : 'staged prompt')
          }
        } else if (step.kind === 'win-snap') {
          const dir = step.target.trim().toLowerCase()
          if (dir === 'maximize' || dir === 'minimize' || dir === 'snap-left' || dir === 'snap-right') {
            const res = await window.voiceControl.windowsAct({ action: 'window-state', state: dir })
            if (!res.ok) throw new Error(res.summary)
            ran.push(dir)
          } else if (dir === 'left' || dir === 'right' || dir === 'top' || dir === 'bottom' || dir === 'main') {
            const res = await window.voiceControl.windowsAct({ action: 'move-monitor', target: 'this', direction: dir })
            if (!res.ok) throw new Error(res.summary)
            ran.push(`monitor:${dir}`)
          }
        } else if (step.kind === 'clip-page') {
          const cur = locked.tab
          if (cur && (cur.kind === 'web' || cur.kind === 'mail')) {
            const res = await window.vaultClip.save({ kind: 'page', url: cur.url, title: cur.title, profile: cur.profile })
            if (!res.ok) throw new Error(res.error || 'Could not clip page to Notes-Vault.')
            ran.push('clipped page')
          }
        }
      }
      return { summary: `Ran recipe ${action.recipe.label} (${ran.length} ${ran.length === 1 ? 'step' : 'steps'})` }
    }

    case 'tab-show': {
      const targetTab = getTabCandidates().find(t => t.id === action.id) ?? null
      if (action.slot) {
        await runDirectCanvas('activate', { tab: action.index })
      } else {
        useTabs.getState().activate(action.id)
      }
      return {
        summary: `Switched to Tab ${action.index} · ${action.title}`,
        nextTab: targetTab,
        receipt: { at: Date.now(), action: 'tab-show', summary: `Switched to ${action.title}`, tabIndex: action.index, tabId: action.id, tabTitle: action.title, tabUrl: targetTab?.url, profile: targetTab?.profile, slot: action.slot }
      }
    }

    case 'tab-open-url': {
      const id = useTabs.getState().openWeb(action.url, false, false, undefined, action.profile ?? 'work')
      const tab = getTabCandidates().find(t => t.id === id) ?? null
      return {
        summary: `Opened ${action.label}`,
        nextTab: tab,
        receipt: { at: Date.now(), action: 'tab-open-url', summary: `Opened ${action.label}`, tabId: id, tabIndex: tab?.index, tabTitle: action.label, tabUrl: action.url, profile: action.profile }
      }
    }

    case 'tab-nav': {
      // Popout window tab close routes cleanly to the popout window via tab bridge, never touching the main window's active tab!
      if (locked.slot && action.action === 'close' && activeIdx) {
        await runDirectCanvas('close', { tab: activeIdx })
        return { summary: `Closed popout tab ${activeIdx}` }
      }
      if (locked.slot && (action.action === 'next' || action.action === 'prev' || action.action === 'popout')) {
        throw new Error(`Use tab numbers or Ctrl+Tab inside browser window ${locked.slot}.`)
      }
      const s = useTabs.getState()
      const idx = s.tabs.findIndex(t => t.id === s.active)
      if (action.action === 'next' && s.tabs.length > 1) {
        const next = s.tabs[(idx + 1) % s.tabs.length]
        s.activate(next.id)
        const nextCandidate = getTabCandidates().find(t => t.id === next.id) ?? null
        return { summary: 'Next tab', nextTab: nextCandidate }
      }
      if (action.action === 'prev' && s.tabs.length > 1) {
        const prev = s.tabs[(idx - 1 + s.tabs.length) % s.tabs.length]
        s.activate(prev.id)
        const prevCandidate = getTabCandidates().find(t => t.id === prev.id) ?? null
        return { summary: 'Previous tab', nextTab: prevCandidate }
      }
      if (action.action === 'new') {
        const id = s.openWeb('about:blank', false, true)
        return { summary: 'Opened new tab', nextTab: getTabCandidates().find(t => t.id === id) ?? null }
      }
      if (action.action === 'close') {
        const cur = s.tabs[idx]
        if (!cur || cur.kind === 'graph') throw new Error('Graph tab stays open.')
        if (s.dirty[cur.id]) throw new Error('This file has unsaved edits; save or close it manually.')
        if (terminalFor(cur.id)?.busy()) throw new Error('A command is still running in this terminal.')
        if (cur.kind === 'web') useVoiceControl.setState({ closedTabUndo: { url: cur.url, title: cur.title, profile: cur.profile } })
        s.close(cur.id)
        return { summary: 'Closed tab', receipt: { at: Date.now(), action: 'close-tab', summary: 'Closed tab', undoable: 'reopen-tab' } }
      }
      if (action.action === 'reopen') {
        const prev = useVoiceControl.getState().closedTabUndo
        if (!prev?.url) throw new Error('No recently closed tab to reopen.')
        const id = s.openWeb(prev.url, false, true, undefined, prev.profile)
        useVoiceControl.setState({ closedTabUndo: null })
        return { summary: `Reopened ${prev.title || prev.url}`, nextTab: getTabCandidates().find(t => t.id === id) ?? null }
      }
      if (action.action === 'popout') {
        const cur = s.tabs[idx]
        if (!cur || (cur.kind !== 'web' && cur.kind !== 'mail')) throw new Error('Only browser tabs can pop out.')
        holdMovedTab(cur.id)
        const owner = s.owner[cur.id]
        const payload = cur.kind === 'web'
          ? { kind: 'web' as const, url: cur.url, id: cur.id, profile: cur.profile, ...(cur.title ? { title: cur.title } : {}), ...(cur.favicon ? { favicon: cur.favicon } : {}), ...(owner ? { owner } : {}) }
          : { kind: 'mail' as const, account: cur.account, id: cur.id, ...(cur.title ? { title: cur.title } : {}), ...(owner ? { owner } : {}) }
        const ok = await window.shell.popout.open(payload)
        if (!ok) throw new Error('Could not open another browser window (at most eight).')
        s.close(cur.id)
        return { summary: 'Popped tab into browser window' }
      }
      return { summary: 'No tab action taken' }
    }

    case 'page-scroll': {
      if (!activeIdx) throw new Error('No active Canvas page to scroll.')
      const pixels = action.direction === 'up' ? -action.amount : action.amount
      const res = (await runDirectCanvas('act', { tab: activeIdx, action: 'scroll', pixels })) as { y?: number }
      const yText = typeof res?.y === 'number' ? ` (y=${Math.round(res.y)})` : ''
      return {
        summary: `Scrolled ${action.direction}${yText}`,
        receipt: {
          at: Date.now(),
          action: 'page-scroll',
          summary: `Scrolled ${action.direction}`,
          tabIndex: activeIdx,
          tabId: locked.tab?.id,
          tabTitle: locked.tab?.title,
          tabUrl: locked.tab?.url,
          direction: action.direction,
          undoable: 'scroll-reverse',
          undoPayload: String(-pixels)
        }
      }
    }

    case 'page-edge': {
      if (!activeIdx) throw new Error('No active Canvas page.')
      await runDirectCanvas('act', { tab: activeIdx, action: 'scroll', to: action.edge })
      return { summary: `Scrolled to ${action.edge}` }
    }

    case 'page-nav': {
      if (!activeIdx) throw new Error('No active Canvas page.')
      if (action.action === 'back' || action.action === 'forward' || action.action === 'reload') {
        const res = (await runDirectCanvas('act', { tab: activeIdx, action: action.action })) as { title?: string }
        return { summary: `${action.action[0].toUpperCase()}${action.action.slice(1)}${res?.title ? ` · ${res.title}` : ''}` }
      }
      const wv = locked.tab && !locked.slot ? webviewFor(locked.tab.id) : null
      if (wv && typeof wv.getZoomFactor === 'function' && typeof wv.setZoomFactor === 'function') {
        const cur = wv.getZoomFactor() || 1
        const next = action.action === 'zoom-reset' ? 1 : action.action === 'zoom-in' ? Math.min(2.5, cur + 0.15) : Math.max(0.5, cur - 0.15)
        wv.setZoomFactor(next)
        return { summary: `Zoom ${Math.round(next * 100)}%` }
      }
      throw new Error('Zoom is unavailable on this tab.')
    }

    case 'page-numbers': {
      if (!activeIdx || !locked.tab) throw new Error('No active Canvas page.')
      if (action.action === 'show') {
        const res = (await runDirectCanvas('act', { tab: activeIdx, action: 'numbers-show' })) as { shown?: number }
        if (res?.shown && res.shown > 0) {
          setNumbersActive(locked.tab.id)
          return { summary: `Showing ${res.shown} numbers · say "click N"` }
        }
        return { summary: 'No clickable controls visible' }
      }
      if (action.action === 'hide') {
        setNumbersActive(null)
        await runDirectCanvas('act', { tab: activeIdx, action: 'numbers-hide' })
        return { summary: 'Numbers hidden' }
      }
      if (action.action === 'click' && action.number) {
        setNumbersActive(null)
        await runDirectCanvas('act', { tab: activeIdx, action: 'numbers-hide' }).catch(() => {})
        const res = (await runDirectCanvas('act', { tab: activeIdx, action: 'click', ref: String(action.number) })) as { done?: boolean; title?: string; url?: string }
        if (res?.done === false) throw new Error(`Number ${action.number} not found.`)
        return {
          summary: `Clicked #${action.number}`,
          receipt: { at: Date.now(), action: 'click', summary: `Clicked #${action.number}`, tabIndex: activeIdx, tabId: locked.tab.id, tabTitle: res?.title ?? locked.tab.title, tabUrl: res?.url ?? locked.tab.url }
        }
      }
      return { summary: 'No number action' }
    }

    case 'page-click-label': {
      if (!activeIdx || !locked.tab) throw new Error('No active Canvas page.')
      const res = (await runDirectCanvas('act', { tab: activeIdx, action: 'click', text: action.label })) as { done?: boolean; why?: string; title?: string; url?: string }
      if (res?.done === false) throw new Error(res.why || `No exact control matched "${action.label}".`)
      return {
        summary: `Clicked "${action.label}"`,
        receipt: { at: Date.now(), action: 'click', summary: `Clicked "${action.label}"`, tabIndex: activeIdx, tabId: locked.tab.id, tabTitle: res?.title ?? locked.tab.title, tabUrl: res?.url ?? locked.tab.url }
      }
    }

    case 'type': {
      if (locked.source === 'global') {
        const res = await window.voiceControl.windowsAct({ action: 'type', text: action.text })
        if (!res.ok) throw new Error(res.summary)
        return { summary: res.summary }
      }
      if (activeIdx && (locked.source === 'webview' || locked.source === 'popout')) {
        const res = (await runDirectCanvas('act', { tab: activeIdx, action: 'type-focused', text: action.text })) as { done?: boolean; why?: string }
        if (res?.done) return { summary: 'Typed into page' }
      }
      window.dispatchEvent(new CustomEvent('hw:compose', { detail: { text: action.text, append: true } }))
      return { summary: 'Typed into query box' }
    }

    case 'win-open-app': {
      const res = await window.voiceControl.windowsAct({ action: 'open-app', app: action.app, approvedApps: prefs.approvedApps })
      if (!res.ok) throw new Error(res.summary)
      return { summary: res.summary }
    }
    case 'win-open-folder': {
      const res = await window.voiceControl.windowsAct({ action: action.windows ? 'open-folder' : 'find-folder', target: action.query })
      if (res.ambiguous?.length) {
        return {
          summary: res.summary,
          clarify: {
            lane: 'clarify',
            prompt: `Which "${action.query}" folder should I open?`,
            transcript: `Open ${action.query} folder`,
            options: res.ambiguous.slice(0, 3).map((folderPath, idx) => ({
              id: `folder-${idx}`,
              label: folderPath,
              spokenMatches: [folderPath, String(idx + 1), idx === 0 ? 'first' : idx === 1 ? 'second' : 'third'],
              decision: { lane: 'direct', actions: [{ kind: 'win-open-folder', query: folderPath, ...(action.windows ? { windows: true as const } : {}) }], label: `Open ${folderPath}` }
            }))
          }
        }
      }
      if (!res.ok) throw new Error(res.summary)
      if (!action.windows && res.path) { bringUp(`fx:${showExplorer(res.path)}`); return { summary: `Opened ${res.path}` } }
      return { summary: res.summary }
    }
    case 'explorer': return { summary: voiceExplorer(action.action, action.query) }
    case 'rapid-ask': {
      await openRapid()
      const { activeTabId, send } = useRapidAsk.getState()
      if (!activeTabId) throw new Error('Rapid Response has no chat open.')
      void send(activeTabId, action.text) // the answer streams in its own window
      return { summary: 'Asked Rapid Response' }
    }
    case 'kanban': {
      const board = useKanbanStore.getState()
      bringUp()
      useTabs.getState().openKanban()
      if (action.action === 'new-card') { board.requestNewTask('ready', action.text); return { summary: 'New card is open to check and create' } }
      if (action.action === 'search') { board.setFilter('search', action.text ?? ''); return { summary: `Searching Kanban for "${action.text}"` } }
      if (action.action === 'clear-search') { board.clearFilters(); return { summary: 'Cleared the Kanban filters' } }
      await board.refreshAll()
      return { summary: 'Refreshed Kanban' }
    }
    case 'model-lab': {
      bringUp()
      useTabs.getState().openModelLab()
      useLabAsk.setState(s => ({ asks: [...s.asks, { action: action.action, text: action.text }] }))
      return { summary: `Model Lab: ${action.action}` }
    }
    case 'win-focus-window': {
      const res = await window.voiceControl.windowsAct({ action: 'focus-window', target: action.target, approvedApps: prefs.approvedApps })
      if (res.ambiguous?.length) {
        return {
          summary: res.summary,
          clarify: {
            lane: 'clarify',
            prompt: `Which ${action.target} window should I focus?`,
            transcript: `Focus ${action.target}`,
            options: res.ambiguous.slice(0, 3).map((label, idx) => ({
              id: `focus-${idx}`,
              label,
              spokenMatches: [label, String(idx + 1), idx === 0 ? 'first' : idx === 1 ? 'second' : 'third'],
              decision: { lane: 'direct', actions: [{ kind: 'win-focus-window', target: label.split(': ').slice(1).join(': ') || label }], label: `Focus ${label}` }
            }))
          }
        }
      }
      if (!res.ok) throw new Error(res.summary)
      return { summary: res.summary }
    }
    case 'win-move-monitor': {
      const res = await window.voiceControl.windowsAct({ action: 'move-monitor', target: action.target, direction: action.direction })
      if (res.ambiguous?.length) {
        return {
          summary: res.summary,
          clarify: {
            lane: 'clarify',
            prompt: `Which ${action.target} window should move ${action.direction}?`,
            transcript: `Move ${action.target} to ${action.direction} monitor`,
            options: res.ambiguous.slice(0, 3).map((label, idx) => ({
              id: `win-${idx}`,
              label,
              spokenMatches: [label, String(idx + 1), idx === 0 ? 'first' : idx === 1 ? 'second' : 'third'],
              decision: { lane: 'direct', actions: [{ kind: 'win-move-monitor', target: label.split(': ').slice(1).join(': ') || label, direction: action.direction }], label: `Move ${label}` }
            }))
          }
        }
      }
      if (!res.ok) throw new Error(res.summary)
      return { summary: res.summary }
    }
    case 'win-state': {
      const res = await window.voiceControl.windowsAct({ action: 'window-state', state: action.state, target: action.target })
      if (!res.ok) throw new Error(res.summary)
      return { summary: res.summary }
    }
    case 'win-close-app': {
      const res = await window.voiceControl.windowsAct({ action: 'close-window', target: action.target })
      if (res.ambiguous?.length) {
        return {
          summary: res.summary,
          clarify: {
            lane: 'clarify',
            prompt: `Which ${action.target} window should I close?`,
            transcript: `Close ${action.target}`,
            options: res.ambiguous.slice(0, 3).map((label, idx) => ({
              id: `close-${idx}`,
              label,
              spokenMatches: [label, String(idx + 1), idx === 0 ? 'first' : idx === 1 ? 'second' : 'third'],
              decision: { lane: 'direct', actions: [{ kind: 'win-close-app', target: label.split(': ').slice(1).join(': ') || label }], label: `Close ${label}` }
            }))
          }
        }
      }
      if (!res.ok) throw new Error(res.summary)
      return { summary: res.summary }
    }
    case 'win-media': {
      const res = await window.voiceControl.windowsAct({ action: 'media', key: action.key })
      if (!res.ok) throw new Error(res.summary)
      return { summary: res.summary }
    }
    case 'win-switch-apps': {
      const res = await window.voiceControl.windowsAct({ action: 'switch-apps' })
      if (!res.ok) throw new Error(res.summary)
      return { summary: res.summary }
    }
    case 'win-press': {
      const res = await window.voiceControl.windowsAct({ action: 'press', text: action.chord })
      if (!res.ok) throw new Error(res.summary)
      return { summary: action.label }
    }
    case 'win-scroll': {
      const res = await window.voiceControl.windowsAct({ action: 'scroll', direction: action.direction, amount: action.amount })
      if (!res.ok) throw new Error(res.summary)
      return {
        summary: res.summary,
        receipt: { at: Date.now(), action: 'win-scroll', summary: res.summary, direction: action.direction, windowName: locked.foreground?.processName }
      }
    }
  }
  return { summary: 'Done' }
}

async function runDecision(
  decision: VoiceRouteDecision,
  transcript: string,
  locked: LockedTarget,
  timingBase: { micReadyMs?: number; recordMs?: number; transcribeMs?: number; routeMs: number; startedWall: number; viaModel?: boolean }
): Promise<void> {
  const { prefs } = useVoiceControl.getState()
  const observedOnly = prefs.mode === 'observe'
  const recordTrace = (rawLane: string, summary: string, executeMs: number) => {
    const lane = timingBase.viaModel ? `model:${rawLane}` : rawLane
    const totalMs = Math.round(performance.now() - timingBase.startedWall)
    const trace: VoiceTimingTrace = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      at: Date.now(),
      transcript,
      lane,
      summary,
      observedOnly,
      micReadyMs: timingBase.micReadyMs,
      recordMs: timingBase.recordMs,
      transcribeMs: timingBase.transcribeMs,
      routeMs: timingBase.routeMs,
      executeMs,
      totalMs
    }
    useVoiceControl.setState(s => ({ traces: [trace, ...s.traces].slice(0, MAX_TRACES) }))
    // Main keeps the last of these on disk for a later audit; nothing is written while privacy pause is on.
    if (!prefs.privacyPaused) void window.voiceControl?.trace?.(trace).catch(() => {})
    return totalMs
  }

  if (decision.lane === 'noop') {
    useVoiceControl.setState({ phase: 'idle', lockedTarget: null })
    if (decision.reason && decision.reason !== 'empty transcript') {
      useVoiceControl.setState({
        resultCard: { id: String(Date.now()), kind: 'observe', transcript, lane: 'Notice', summary: decision.reason, elapsedMs: Math.round(performance.now() - timingBase.startedWall), canUndo: false, canEscalate: false }
      })
      scheduleResultDismiss()
    }
    return
  }

  if (observedOnly) {
    const label = decision.lane === 'direct' ? decision.label : decision.lane === 'clarify' ? `Clarify: ${decision.prompt}` : decision.lane
    const totalMs = recordTrace(`observe:${decision.lane}`, label, 0)
    useVoiceControl.setState({
      phase: 'idle',
      lockedTarget: null,
      resultCard: {
        id: String(Date.now()),
        kind: 'observe',
        transcript,
        lane: `Observe · ${decision.lane}`,
        summary: `Would run: ${label}`,
        elapsedMs: totalMs,
        canUndo: false,
        canEscalate: true
      }
    })
    scheduleResultDismiss()
    return
  }

  if (decision.lane === 'resolve') {
    // No rule knew these words: a fast model picks among the same actions, asks its own question, or leaves it to Hermes.
    useVoiceControl.setState({ phase: 'resolving', resultCard: null })
    const t0 = performance.now()
    let next: VoiceRouteDecision | null = null
    try {
      const list = await window.voiceControl.windowsAct({ action: 'list' }).catch(() => null)
      const res = await window.voice.resolveIntent(buildIntentRequest(decision.transcript, buildRouteContext(locked, prefs), (list?.windows ?? []).map(w => w.processName)))
      // Checked against the tabs as they are now: one may have closed while the model answered.
      next = res.text ? parseIntentReply(res.text, decision.transcript, buildRouteContext(locked, prefs)) : null
    } catch { /* no answer: Hermes takes it */ }
    next ??= { lane: 'hermes-submit', text: decision.transcript, newSession: false, explicit: false }
    // The user changed conversation while the model answered: the words wait in the box instead of being sent to the wrong one.
    if (next.lane === 'hermes-submit' && !next.newSession && focusedCompose().getState().sessionId !== locked.sessionId) {
      next = { lane: 'query-draft', text: next.text, newSession: false }
    }
    await runDecision(next, transcript, locked, { ...timingBase, routeMs: timingBase.routeMs + Math.round(performance.now() - t0), viaModel: true })
    return
  }

  const execT0 = performance.now()

  if (decision.lane === 'query-draft') {
    stageIntoComposer(decision.text, decision.newSession, false)
    const totalMs = recordTrace('query-draft', decision.newSession ? 'New session draft' : 'Staged in query box', Math.round(performance.now() - execT0))
    useVoiceControl.setState({
      phase: 'idle',
      lockedTarget: null,
      resultCard: { id: String(Date.now()), kind: 'draft', transcript: decision.text, lane: decision.newSession ? 'New Query' : 'Query Box', summary: 'Ready in input box · press Enter or say "send"', elapsedMs: totalMs, canUndo: false, canEscalate: false }
    })
    scheduleResultDismiss()
    return
  }

  if (decision.lane === 'hermes-submit') {
    stageIntoComposer(decision.text, decision.newSession, true)
    const totalMs = recordTrace('hermes-submit', decision.newSession ? 'New Hermes session' : 'Sent to Hermes', Math.round(performance.now() - execT0))
    useVoiceControl.setState({
      phase: 'idle',
      lockedTarget: null,
      resultCard: { id: String(Date.now()), kind: 'hermes', transcript: decision.text, lane: decision.newSession ? 'New Session' : 'Hermes', summary: 'Sent to Hermes session', elapsedMs: totalMs, canUndo: false, canEscalate: false }
    })
    scheduleResultDismiss()
    return
  }

  if (decision.lane === 'clarify') {
    if (clarifyTimer) clearTimeout(clarifyTimer)
    clearAutoReplyTimers()
    const createdAt = Date.now()
    const clarification: VoiceClarification = {
      id: `cl-${createdAt}`,
      prompt: decision.prompt,
      transcript: decision.transcript,
      createdAt,
      expiresAt: createdAt + CLARIFY_TTL_MS,
      options: decision.options
    }
    recordTrace('clarify', decision.prompt, Math.round(performance.now() - execT0))
    useVoiceControl.setState({ phase: 'clarifying', clarification, lockedTarget: locked, resultCard: null })
    void window.voiceControl?.hudUpdate({ visible: true, mode: 'clarify', badge: 'Clarify', title: decision.prompt, subtitle: `"${decision.transcript}"` }).catch(() => {})
    clarifyTimer = setTimeout(() => {
      clarifyTimer = null
      if (useVoiceControl.getState().clarification?.id === clarification.id) {
        useVoiceControl.getState().dismissClarification()
      }
    }, CLARIFY_TTL_MS)
    const finishedPrompt = await playCachedVoicePrompt(decision.prompt)
    const voiceAllowed = decision.options.some(o => o.spokenMatches.length > 0)
    if (finishedPrompt && voiceAllowed && useVoiceControl.getState().phase === 'clarifying' && useVoiceControl.getState().clarification?.id === clarification.id && prefs.clarifyReply === 'auto') {
      autoReplyTimer = setTimeout(() => {
        autoReplyTimer = null
        void captureAutoClarifyReply(clarification.id, locked)
      }, 280)
    }
    return
  }

  if (decision.lane === 'quick-answer') {
    const runEpoch = captureEpoch
    useVoiceControl.setState({ phase: 'quick-answering', resultCard: null })
    let pageTitle: string | undefined
    let pageUrl: string | undefined
    let pageExcerpt: string | undefined
    const tab = locked.tab
    if (decision.includePage && tab && (tab.kind === 'web' || tab.kind === 'mail') && !prefs.privacyPaused && !isRestrictedSurface(tab.url, tab.title)) {
      try {
        const readRes = (await runDirectCanvas('read', { tab: tab.index, max: 2000 })) as { title?: string; url?: string; text?: string }
        pageTitle = readRes?.title ?? tab.title
        pageUrl = readRes?.url ?? tab.url
        pageExcerpt = readRes?.text
      } catch { /* proceed without excerpt */ }
    }
    if (captureEpoch !== runEpoch) return
    let res: { text?: string; escalate?: boolean }
    try {
      res = await window.voice.quickAnswer({
        question: decision.question,
        sessionId: locked.sessionId,
        pageTitle,
        pageUrl,
        pageExcerpt
      })
    } catch (error) {
      if (captureEpoch !== runEpoch) return
      const msg = String((error as Error)?.message ?? error)
      const totalMs = recordTrace('quick-answer-error', msg, Math.round(performance.now() - execT0))
      useVoiceControl.setState({
        phase: 'idle',
        lockedTarget: null,
        resultCard: { id: String(Date.now()), kind: 'error', transcript, lane: 'Quick answer failed', summary: msg, elapsedMs: totalMs, canUndo: false, canEscalate: true }
      })
      scheduleResultDismiss()
      return
    }
    if (captureEpoch !== runEpoch) return
    const execMs = Math.round(performance.now() - execT0)
    if (res.escalate || !res.text) {
      // Non-recursive escalation straight to Hermes clarification / draft / submit (never loops back into quick-answer!).
      useVoiceControl.setState({ phase: 'idle' })
      const q = decision.question
      let next: VoiceRouteDecision = prefs.unprefixedHarness === 'clarify' && !decision.explicit
        ? buildHarnessClarification(q)
        : prefs.unprefixedHarness === 'draft'
          ? { lane: 'query-draft', text: q, newSession: false }
          : { lane: 'hermes-submit', text: q, newSession: false, explicit: false }
      // Post-await session invariant: if the user switched sessions while Quick Answer was in flight, never auto-submit into the new session.
      if (next.lane === 'hermes-submit' && !next.newSession && focusedCompose().getState().sessionId !== locked.sessionId) {
        next = { lane: 'query-draft', text: q, newSession: false }
      }
      await runDecision(next, q, locked, timingBase)
      return
    }
    const totalMs = recordTrace('quick-answer', res.text.slice(0, 60), execMs)
    const quickId = `quick-${Date.now()}`
    useVoiceControl.setState({
      phase: 'idle',
      lockedTarget: null,
      quickCard: { id: quickId, question: decision.question, answer: res.text, elapsedMs: totalMs, speaking: true }
    })
    void window.voiceControl?.hudUpdate({ visible: true, mode: 'quick', badge: `Quick · ${totalMs} ms`, title: decision.question, subtitle: res.text }).catch(() => {})
    // `speak(text, who)` — text first, identifier second!
    void speakReply(res.text, quickId)
      .catch(() => {})
      .finally(() => {
        useVoiceControl.setState(s => (s.quickCard?.id === quickId ? { quickCard: { ...s.quickCard, speaking: false } } : s))
      })
    return
  }

  // --- Direct Control Execution (Lane 2 & Lane 3) ---
  useVoiceControl.setState({ phase: 'executing' })
  try {
    const summaries: string[] = []
    let latestReceipt: VoiceActionReceipt | undefined
    // Refresh `stepLocked` between chained steps so "Switch to Supabase and scroll down" scrolls Supabase!
    const stepLocked: LockedTarget = { ...locked }
    for (const step of decision.actions) {
      const out = await executeDirectAction(step, stepLocked, prefs)
      if (out.clarify) {
        await runDecision(out.clarify, transcript, stepLocked, timingBase)
        return
      }
      summaries.push(out.summary)
      if (out.receipt) latestReceipt = out.receipt
      if (out.nextTab) {
        stepLocked.tab = out.nextTab
        stepLocked.slot = out.nextTab.slot ?? null
        stepLocked.source = out.nextTab.slot ? 'popout' : 'webview'
      }
    }
    const summary = summaries.join(' · ')
    const execMs = Math.round(performance.now() - execT0)
    const totalMs = recordTrace('direct', summary, execMs)
    useVoiceControl.setState({
      phase: 'idle',
      lockedTarget: null,
      ...(latestReceipt ? { lastReceipt: latestReceipt } : {}),
      resultCard: {
        id: String(Date.now()),
        kind: 'direct',
        transcript,
        lane: `Local · ${totalMs} ms`,
        summary,
        elapsedMs: totalMs,
        canUndo: Boolean(latestReceipt?.undoable),
        canEscalate: true
      }
    })
    void window.voiceControl?.hudUpdate({ visible: true, mode: 'result', badge: `Local · ${totalMs} ms`, title: summary, subtitle: `"${transcript}"` }).catch(() => {})
    if (prefs.feedback === 'chime') playChime(true)
    else if (prefs.feedback === 'spoken' && !summary.startsWith('Scrolled')) void playCachedVoicePrompt(summary)
    scheduleResultDismiss()
  } catch (error) {
    const msg = String((error as Error)?.message ?? error)
    const totalMs = recordTrace('direct-error', msg, Math.round(performance.now() - execT0))
    useVoiceControl.setState({
      phase: 'idle',
      lockedTarget: null,
      resultCard: {
        id: String(Date.now()),
        kind: 'error',
        transcript,
        lane: 'Direct failed',
        summary: msg,
        elapsedMs: totalMs,
        canUndo: false,
        canEscalate: true
      }
    })
    if (prefs.feedback === 'chime') playChime(false)
    scheduleResultDismiss()
  }
}

/** Optional 5 s hands-free reply window strictly after a spoken clarification finishes playing. */
async function captureAutoClarifyReply(clarifyId: string, locked: LockedTarget): Promise<void> {
  if (useVoiceControl.getState().clarification?.id !== clarifyId || activeCapture) return
  const epoch = ++captureEpoch
  try {
    const deviceId = useVoicePrefs.getState().prefs.inputDeviceId || undefined
    let heardSpeech = false
    let quietTicks = 0
    const cap = await startPcmCapture({
      deviceId,
      keepMicHot: useVoiceControl.getState().prefs.keepMicHot,
      onLevel: lvl => {
        if (captureEpoch !== epoch) return
        useVoiceControl.setState({ level: lvl })
        if (lvl > 0.09) { heardSpeech = true; quietTicks = 0 }
        else if (heardSpeech) quietTicks += 1
      }
    })
    if (captureEpoch !== epoch || useVoiceControl.getState().clarification?.id !== clarifyId || activeCapture) {
      cap.cancel()
      return
    }
    activeCapture = cap
    const stopAfter = async () => {
      clearAutoReplyTimers()
      if (activeCapture !== cap) return
      activeCapture = null
      const clip = await cap.stop()
      if (!clip || !heardSpeech || captureEpoch !== epoch || useVoiceControl.getState().clarification?.id !== clarifyId) return
      try {
        const t0 = performance.now()
        const { text } = await window.voice.transcribe(clip.wav, clip.mime)
        if (captureEpoch !== epoch || useVoiceControl.getState().clarification?.id !== clarifyId) return
        await handleTranscript(text, locked, { micReadyMs: cap.micReadyMs, recordMs: clip.durationMs, transcribeMs: Math.round(performance.now() - t0), startedWall: performance.now() })
      } catch { /* fallback to click or Left Alt */ }
    }
    autoReplyCheckTimer = setInterval(() => {
      if (activeCapture !== cap || captureEpoch !== epoch) { clearAutoReplyTimers(); return }
      if (heardSpeech && quietTicks >= 16) void stopAfter()
    }, 30)
    autoReplyStopTimer = setTimeout(() => { void stopAfter() }, 5_000)
  } catch { /* fallback to Left Alt / click */ }
}

function rememberSurface(opt: VoiceClarifyOption): void {
  if (!opt.remember) return
  const { prefs, setPrefs } = useVoiceControl.getState()
  setPrefs({ surfaceChoice: { ...prefs.surfaceChoice, [opt.remember.target]: opt.remember.surface } })
}

async function handleTranscript(
  rawText: string,
  locked: LockedTarget,
  meta: { micReadyMs: number; recordMs: number; transcribeMs: number; startedWall: number }
): Promise<void> {
  const transcript = rawText.trim()
  if (!transcript) {
    useVoiceControl.setState(s => ({ phase: s.clarification ? 'clarifying' : 'idle', lockedTarget: s.clarification ? s.lockedTarget : null }))
    void window.voiceControl?.hudUpdate({ visible: false }).catch(() => {})
    return
  }

  const pending = useVoiceControl.getState().clarification
  if (pending) {
    const match = resolveClarificationReply(transcript, pending)
    if (match === 'cancel') {
      useVoiceControl.getState().dismissClarification()
      useVoiceControl.setState({
        resultCard: { id: String(Date.now()), kind: 'direct', transcript, lane: 'Cancelled', summary: 'Cancelled', elapsedMs: Math.round(performance.now() - meta.startedWall), canUndo: false, canEscalate: false }
      })
      scheduleResultDismiss()
      return
    }
    if (match) {
      useVoiceControl.getState().dismissClarification()
      rememberSurface(match)
      await runDecision(match.decision, pending.transcript, locked, { ...meta, routeMs: 1 })
      return
    }
    useVoiceControl.getState().dismissClarification()
  }

  // The first words after a start can arrive before main has read the Start menu: wait for that reading, a second and a half at most.
  if (!useVoiceControl.getState().installedApps.length) await Promise.race([refreshCatalog(), new Promise(resolve => setTimeout(resolve, 1_500))])
  const routeT0 = performance.now()
  const { prefs } = useVoiceControl.getState()
  const ctx = buildRouteContext(locked, prefs)
  const decision = routeVoiceUtterance(transcript, ctx)
  const routeMs = Math.max(0, Math.round(performance.now() - routeT0))
  await runDecision(decision, transcript, locked, { ...meta, routeMs })
}

function abortActiveCapture(): void {
  captureEpoch += 1
  clearTimers()
  stopPromptAudio()
  activeCapture?.cancel()
  activeCapture = null
  useVoiceControl.setState(s => ({
    phase: s.clarification ? 'clarifying' : 'idle',
    level: 0,
    lockedTarget: s.clarification ? s.lockedTarget : null
  }))
  notifyStreamDeck()
  void window.voiceControl?.hudUpdate({ visible: false }).catch(() => {})
}

export const useVoiceControl = create<VoiceControlStoreState>((set, get) => ({
  prefs: readPrefs(),
  phase: 'idle',
  level: 0,
  warmState: 'idle',
  warmInfo: null,
  lockedTarget: null,
  resultCard: null,
  quickCard: null,
  clarification: null,
  numbersTabId: null,
  lastReceipt: null,
  closedTabUndo: null,
  traces: [],
  installedApps: [],
  pinnedFolders: [],

  setPrefs: patch => {
    const next = { ...get().prefs, ...patch }
    writePrefs(next)
    set({ prefs: next })
    syncMainOptions(next)
  },

  addRecipe: recipe => {
    const next = { ...get().prefs, recipes: [...get().prefs.recipes.filter(r => r.id !== recipe.id), recipe] }
    writePrefs(next)
    set({ prefs: next })
  },

  removeRecipe: id => {
    const next = { ...get().prefs, recipes: get().prefs.recipes.filter(r => r.id !== id) }
    writePrefs(next)
    set({ prefs: next })
  },

  toggleRecipe: id => {
    const next = { ...get().prefs, recipes: get().prefs.recipes.map(r => (r.id === id ? { ...r, enabled: !r.enabled } : r)) }
    writePrefs(next)
    set({ prefs: next })
  },

  warmEngine: async (force = false) => {
    if (!window.voice?.warm) return null
    set({ warmState: 'warming' })
    try {
      const res = await window.voice.warm(force)
      set({ warmState: res?.ok ? 'ready' : 'error', warmInfo: res ?? null })
      return res ?? null
    } catch (error) {
      const res: VoiceWarmResult = { ok: false, error: String((error as Error)?.message ?? error) }
      set({ warmState: 'error', warmInfo: res })
      return res
    }
  },

  releaseWarmLease: () => {
    void window.voice?.releaseLease?.().catch(() => {})
    set({ warmState: 'idle', warmInfo: null })
  },

  cancelActiveCapture: () => {
    abortActiveCapture()
  },

  dismissResult: () => {
    clearResultTimer()
    set({ resultCard: null })
    void window.voiceControl?.hudUpdate({ visible: false }).catch(() => {})
  },

  dismissQuick: () => {
    if (isSpeaking()) stopSpeech()
    set({ quickCard: null })
    void window.voiceControl?.hudUpdate({ visible: false }).catch(() => {})
  },

  dismissClarification: () => {
    if (clarifyTimer) { clearTimeout(clarifyTimer); clarifyTimer = null }
    clearAutoReplyTimers()
    stopPromptAudio()
    captureEpoch += 1
    if (activeCapture && get().phase === 'clarifying') {
      activeCapture.cancel()
      activeCapture = null
    }
    set(s => ({ clarification: null, level: 0, phase: s.phase === 'clarifying' ? 'idle' : s.phase, lockedTarget: s.phase === 'clarifying' ? null : s.lockedTarget }))
    void window.voiceControl?.hudUpdate({ visible: false }).catch(() => {})
  },

  chooseClarification: async optionId => {
    const pending = get().clarification
    const locked = get().lockedTarget ?? { source: 'main', label: 'Workstation', sessionId: focusedCompose().getState().sessionId, tab: null, slot: null, foreground: null }
    if (!pending) return
    const opt: VoiceClarifyOption | undefined = pending.options.find(o => o.id === optionId)
    get().dismissClarification()
    if (!opt) return
    rememberSurface(opt)
    await runDecision(opt.decision, pending.transcript, locked, { routeMs: 0, startedWall: performance.now() })
  },

  escalateResultToHermes: (newSession = false) => {
    const card = get().resultCard
    if (!card?.transcript) return
    get().dismissResult()
    stageIntoComposer(card.transcript, newSession, false)
  },

  promoteQuickToHermes: (newSession = false) => {
    const card = get().quickCard
    if (!card) return
    get().dismissQuick()
    stageIntoComposer(`${card.question}\n\n(Quick answer context: ${card.answer})`, newSession, false)
  },

  undoLastAction: async () => {
    const r = get().lastReceipt
    if (!r?.undoable) return
    if (r.undoable === 'reopen-tab') {
      const prev = get().closedTabUndo
      if (prev?.url) {
        useTabs.getState().openWeb(prev.url, false, true, undefined, prev.profile)
        set({ closedTabUndo: null, lastReceipt: null })
      }
      return
    }
    if (r.undoable === 'scroll-reverse' && r.tabIndex && r.undoPayload) {
      await runDirectCanvas('act', { tab: r.tabIndex, action: 'scroll', pixels: Number(r.undoPayload) }).catch(() => {})
      set({ lastReceipt: null })
    }
  },

  consumeReceiptContext: (promptText: string, newSession: boolean) => {
    const r = get().lastReceipt
    if (!r || newSession || Date.now() - r.at > 90_000) return ''
    if (!hasDeicticReference(promptText)) return ''
    if (get().prefs.privacyPaused || isRestrictedSurface(r.tabUrl, r.tabTitle)) return ''
    set({ lastReceipt: null })
    const parts = [`[Recent voice action: ${r.summary}`]
    if (r.tabIndex) parts.push(`tab ${r.tabIndex}`)
    if (r.tabTitle) parts.push(`"${r.tabTitle}"`)
    if (r.tabUrl) parts.push(`(${r.tabUrl})`)
    return `${parts.join(' · ')}]`
  },

  clearTraces: () => { set({ traces: [] }); void window.voiceControl?.trace?.({ clear: true }).catch(() => {}) }
}))

/** Processes one Left Alt key event forwarded from main, a Canvas `<webview>`, a Popout window, or the Global Windows watcher. */
function onPttEvent(ev: VoicePttEvent): void {
  // Always let `cancel` and `up` settle an active arming/listening capture even if focus, scope, mode, or conversation prefs changed mid-hold (prevents stuck mic leaks).
  if (ev.type === 'cancel') {
    const ph = useVoiceControl.getState().phase
    if (ph === 'arming' || ph === 'listening' || activeCapture) abortActiveCapture()
    return
  }

  if (ev.type === 'up') {
    clearTimers()
    const current = useVoiceControl.getState()
    if (current.phase === 'arming') {
      captureEpoch += 1
      useVoiceControl.setState(s => ({ phase: s.clarification ? 'clarifying' : 'idle', lockedTarget: s.clarification ? s.lockedTarget : null }))
      return
    }
    if (current.phase !== 'listening') return
    const locked = current.lockedTarget ?? buildTargetLock(ev)
    const cap = activeCapture
    activeCapture = null
    if (!cap) {
      captureEpoch += 1
      useVoiceControl.setState(s => ({ phase: s.clarification ? 'clarifying' : 'idle', level: 0, lockedTarget: s.clarification ? s.lockedTarget : null }))
      void window.voiceControl?.hudUpdate({ visible: false }).catch(() => {})
      return
    }
    const epoch = captureEpoch
    const releaseWall = performance.now()
    useVoiceControl.setState({ phase: 'transcribing', level: 0 })
    notifyStreamDeck()
    void (async () => {
      try {
        const clip = await cap.stop()
        if (captureEpoch !== epoch) return
        if (!clip) {
          useVoiceControl.setState(s => ({ phase: s.clarification ? 'clarifying' : 'idle', lockedTarget: s.clarification ? s.lockedTarget : null }))
          void window.voiceControl?.hudUpdate({ visible: false }).catch(() => {})
          return
        }
        const t0 = performance.now()
        const { text } = await window.voice.transcribe(clip.wav, clip.mime)
        if (captureEpoch !== epoch) return
        const transcribeMs = Math.round(performance.now() - t0)
        await handleTranscript(text, locked, {
          micReadyMs: cap.micReadyMs,
          recordMs: Math.round(releaseWall - (captureStartedAt || keyDownAt)),
          transcribeMs,
          startedWall: releaseWall
        })
      } catch (error) {
        if (captureEpoch !== epoch) return
        useVoiceControl.setState({
          phase: 'idle',
          lockedTarget: null,
          resultCard: { id: String(Date.now()), kind: 'error', transcript: '', lane: 'STT error', summary: String((error as Error)?.message ?? error), elapsedMs: Math.round(performance.now() - releaseWall), canUndo: false, canEscalate: false }
        })
        scheduleResultDismiss()
      } finally {
        notifyStreamDeck()
      }
    })()
    return
  }

  const { prefs, phase, clarification, lockedTarget } = useVoiceControl.getState()
  if (prefs.mode === 'off') return
  const voicePrefs = useVoicePrefs.getState().prefs
  if (!voicePrefs.pushToTalk) return
  if (prefs.scope === 'composer') {
    if (ev.source !== 'main') return
    if (!composerFor(focusedCompose())?.isFocused?.()) return
  }
  if (prefs.scope === 'workstation' && ev.source === 'global') return
  if (voicePrefs.conversation) return

  if (ev.type === 'down') {
    if (phase === 'arming' || phase === 'listening') return
    clearTimers()
    stopPromptAudio()
    if (activeCapture) { activeCapture.cancel(); activeCapture = null }
    keyDownAt = performance.now()
    void refreshCatalog()
    // Preserve an open clarification's original locked target so answering by voice runs against the tab/window that triggered it.
    const locked = clarification && lockedTarget ? lockedTarget : buildTargetLock(ev)
    const epoch = ++captureEpoch
    useVoiceControl.setState({ phase: 'arming', lockedTarget: locked, resultCard: null })
    armTimer = setTimeout(async () => {
      armTimer = null
      if (captureEpoch !== epoch || useVoiceControl.getState().phase !== 'arming') return
      stopPromptAudio()
      if (useVoicePrefs.getState().prefs.bargeIn && isSpeaking()) stopSpeech()
      useVoiceControl.setState({ phase: 'listening' })
      notifyStreamDeck()
      void window.voiceControl?.hudUpdate({
        visible: true,
        mode: 'listening',
        badge: prefs.mode === 'observe' ? 'Observe · Listening' : 'Listening',
        title: locked.label,
        subtitle: 'Release Left Alt to act'
      }).catch(() => {})
      try {
        const deviceId = useVoicePrefs.getState().prefs.inputDeviceId || undefined
        const cap = await startPcmCapture({
          deviceId,
          keepMicHot: prefs.keepMicHot,
          onLevel: lvl => { if (captureEpoch === epoch) useVoiceControl.setState({ level: lvl }) },
          onMaxDuration: () => {
            if (captureEpoch === epoch && useVoiceControl.getState().phase === 'listening') {
              onPttEvent({ type: 'up', source: locked.source, slot: locked.slot })
            }
          }
        })
        if (captureEpoch !== epoch || useVoiceControl.getState().phase !== 'listening') {
          cap.cancel()
          return
        }
        activeCapture = cap
        captureStartedAt = performance.now()
      } catch (error) {
        if (captureEpoch !== epoch) return
        useVoiceControl.setState({
          phase: 'idle',
          lockedTarget: null,
          resultCard: { id: String(Date.now()), kind: 'error', transcript: '', lane: 'Mic error', summary: String((error as Error)?.message ?? error), elapsedMs: 0, canUndo: false, canEscalate: false }
        })
        scheduleResultDismiss()
      }
    }, PTT_HOLD_MS)
  }
}

let wired = false

/** Wires main-process Left Alt events, ticket idle TTL, startup GPU Whisper pre-warm, and Escape dismissal. */
export function watchVoiceControl(): () => void {
  if (wired) return () => {}
  wired = true

  const prefs = useVoiceControl.getState().prefs
  syncMainOptions(prefs)

  const maybePrewarm = () => {
    const p = useVoiceControl.getState().prefs
    if (p.mode === 'off' || !p.prewarmOnStart) return
    void useVoiceControl.getState().warmEngine(false).catch(() => {})
  }

  const offPtt = window.voiceControl?.onPttKey ? window.voiceControl.onPttKey(onPttEvent) : () => {}
  const offGw = window.gw?.onStatus
    ? window.gw.onStatus(status => {
        if (status.state === 'ready') maybePrewarm()
      })
    : () => {}
  void window.gw?.status?.().then(status => { if (status?.state === 'ready') maybePrewarm() }).catch(() => {})

  const dismissTransient = (): boolean => {
    const st = useVoiceControl.getState()
    let handled = false
    if (st.phase === 'arming' || st.phase === 'listening' || st.phase === 'transcribing' || st.phase === 'resolving' || st.phase === 'quick-answering') {
      abortActiveCapture()
      handled = true
    }
    if (st.clarification) { st.dismissClarification(); handled = true }
    if (st.quickCard) { st.dismissQuick(); handled = true }
    if (st.numbersTabId) {
      const tab = getTabCandidates().find(t => t.id === st.numbersTabId)
      setNumbersActive(null)
      if (tab) void runDirectCanvas('act', { tab: tab.index, action: 'numbers-hide' }).catch(() => {})
      handled = true
    }
    return handled
  }

  const onEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    if (dismissTransient()) event.preventDefault()
  }
  const onAltWheel = (event: WheelEvent) => {
    if (!event.altKey) return
    const ph = useVoiceControl.getState().phase
    if (ph === 'arming' || ph === 'listening') abortActiveCapture()
  }
  window.addEventListener('keydown', onEscape)
  window.addEventListener('wheel', onAltWheel, { capture: true, passive: true })
  const offViewportEsc = window.viewportKeys?.onShortcut
    ? window.viewportKeys.onShortcut(key => { if (key === 'escape') dismissTransient() })
    : () => {}

  return () => {
    wired = false
    clearTimers()
    clearResultTimer()
    stopPromptAudio()
    if (clarifyTimer) { clearTimeout(clarifyTimer); clarifyTimer = null }
    if (numbersTimer) { clearTimeout(numbersTimer); numbersTimer = null }
    activeCapture?.cancel()
    activeCapture = null
    releaseHotMic()
    offPtt()
    offGw()
    offViewportEsc()
    window.removeEventListener('keydown', onEscape)
    window.removeEventListener('wheel', onAltWheel, { capture: true })
  }
}
