export interface GwEvent { type: string; session_id?: string; seq?: number; execution_generation?: number; payload?: any }
export type ConnState = 'connecting' | 'ready' | 'reconnecting' | 'incompatible' | 'down'
export interface ConnStatus { state: ConnState; detail?: string }
export interface GatewayPort {
  request<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>
  respondClarify(requestId: string, result: { answers?: Record<string, string | null> | null; outcome?: 'submitted' | 'cancelled' }): Promise<boolean>
  respondServerRequest(requestId: string, result: Record<string, unknown>): Promise<boolean>
  onEvent(listener: (event: GwEvent) => void): () => void
  onStatus(listener: (status: ConnStatus) => void): () => void
  status(): Promise<ConnStatus>
  /** `provider.auth.refresh`, called by main: it changes credentials, so `request` does not carry it. */
  refreshProviderAuth(provider: string, profile?: string | null): Promise<{ health?: unknown }>
}
/** One OpenRouter model: price per million tokens (a peak price when it costs more at certain hours) and its thinking levels. */
/** Artificial Analysis indexes, 0 to 100, as OpenRouter lists them with each model. */
export type IndexKey = 'intelligence' | 'codingAgent' | 'engineering' | 'strategy' | 'finance' | 'legal' | 'economics' | 'healthcare'
export interface CatalogModel {
  id: string; name?: string; context?: number; in?: number; out?: number; inPeak?: number; outPeak?: number
  efforts?: string[]; defaultEffort?: string
  indexes?: Partial<Record<IndexKey, number>>
  /** Set when an optional local routing policy pins this model to specific endpoint(s) whose pricing overrides OpenRouter's default. */
  pinnedProvider?: string; marketIn?: number; marketOut?: number; cacheRead?: number; cacheReadPeak?: number; pinUnavailable?: boolean
}
/** One model's attributed spend inside a session cost breakdown (reconciled to match total). */
export interface SessionCostModelRow {
  model: string
  provider?: string
  role: 'main' | 'aux' | 'subagent'
  cost: number
  calls: number
  tasks?: string[]
}
/** Session cost breakdown in USD from Hermes's ledger (main loop + auxiliary models + sub-agents, compression lineage included). */
export interface SessionCostBreakdown { total: number; main: number; aux: number; subagents: number; models?: SessionCostModelRow[] }
/** Maximum number of recent text snippets or images retained in the RAM-only clipboard ring. */
export const MAX_CLIPBOARD_HISTORY = 10
/** One entry in the session-only RAM clipboard history ring (last 10 copied text snippets or images). */
export interface ClipboardHistoryEntry {
  id: string
  kind: 'text' | 'image'
  copiedAt: number
  preview: string
  charCount?: number
  lineCount?: number
  thumbDataUrl?: string
  width?: number
  height?: number
  bytes?: number
}
export interface HostContextMenuPayload {
  x: number
  y: number
  word: string
  suggestions: string[]
  contentsId?: number
  /** The popup window the click was in (`shared/float.ts`); none: this window. */
  float?: string
  selectionText?: string
  isEditable?: boolean
  editFlags?: { canCut?: boolean; canCopy?: boolean; canPaste?: boolean; canSelectAll?: boolean; canDelete?: boolean }
}
/** OpenRouter's model list plus the ids an optional routing policy governs. `error` is set when the list could not be fetched. */
export interface ModelCatalog { models: CatalogModel[]; policy: string[]; fetchedAt?: number; error?: string }
export interface PickedAttachment { path: string; name: string; size: number; image: boolean; media?: boolean; base64?: string; error?: string }
export interface ShellPort {
  minimize(): Promise<void>
  toggleMaximize(): Promise<void>
  close(): Promise<void>
  isMaximized(): Promise<boolean>
  onMaximized(listener: (maximized: boolean) => void): () => void
  isFocused(): Promise<boolean>
  onFocus(listener: (focused: boolean) => void): () => void
  /** Resolves to an error text, or an empty string when native Desktop was launched. */
  openNative(): Promise<string>
  /** Tells main whether any conversation of this window has a turn running, so the machine is kept awake while one does. */
  setBusy(busy: boolean): void
  sessionCost(id: string): Promise<number | null>
  /** Session cost split into main, auxiliary models, and sub-agents (compression lineage included). */
  sessionCostBreakdown?(id: string): Promise<SessionCostBreakdown | null>
  /** Every stored session's cost in USD by id, in one read (the session list's Cost order). */
  sessionCosts(): Promise<Record<string, number>>
  /** Calls, cache share and billing platform of a stored session, read from Hermes's ledger without attaching to it. */
  sessionFigures(id: string): Promise<{ calls?: number; cache_hit_pct?: number; provider?: string }>
    /** User-uploaded and Hermes-generated files across the whole session (including older pages and compacted turns). */
  sessionFiles(id: string): Promise<import('./sessionFiles').StoredSessionFiles>
  /** Finished and live peer (`api_server`) sessions + metadata enriched from Hermes's store. */
  peerSessions?(): Promise<{ sessions: Array<Record<string, unknown>>; meta: Record<string, { from?: string; firstBody?: string; isNoise: boolean }> }>
  /** Latest successful peer steer/answer audit mark per session from `peerlink/control-audit.jsonl`. */
  peerAudit?(): Promise<Record<string, import('./peerJobs').PeerAuditMark>>
  modelCatalog(force?: boolean): Promise<ModelCatalog>
  pickAttachments(): Promise<PickedAttachment[]>
  /** Files dropped on the window, read by the main process; the page never touches the disk. */
  attachPaths(paths: string[]): Promise<PickedAttachment[]>
  pathForFile(file: File): string
  logins: {
    list(): Promise<PublicLogin[]>
    save(input: { site: string; username: string; password?: string; id?: string }): Promise<PublicLogin>
    remove(id: string): Promise<boolean>
    /** Fills a saved login into a guest page, in main. Refused unless the page's host matches the saved site. No password comes back. */
    fill(id: string, contentsId: number): Promise<{ site: string; username: string; user: boolean; passwords: number }>
    /** Opens a CSV file dialog in main, parses and encrypts browser exports in main, and returns counts only. */
    importCsv(): Promise<CsvImportSummary>
    /** Accepts, dismisses, or permanently mutes a main-held save/update login offer without ever sending a password to the window. */
    respondOffer(offerId: string, decision: 'accept' | 'dismiss' | 'never', username?: string): Promise<{ ok: boolean; expired?: boolean; action?: string; site?: string; login?: PublicLogin }>
    neverList(): Promise<string[]>
    neverRemove(site: string): Promise<string[]>
    onOffer(listener: (offer: LoginOffer) => void): () => void
    onOfferCleared(listener: (event: { offerId: string; contentsId: number }) => void): () => void
    onFormState(listener: (event: BrowserFormState) => void): () => void
  }
  /** Open or close the page inspector on a webview guest. */
  toggleDevTools(contentsId: number): Promise<boolean>
  /** DPR-safe bitmap crop of a webview guest viewport, used by visual Annotate pins. */
  captureWebviewCrop(contentsId: number, rect?: { x: number; y: number; width: number; height: number }, viewport?: { width: number; height: number }): Promise<{ dataUrl: string; bytes: number }>
  /** Deep cross-origin iframe probe (hover, pick, wheel) for Annotate on embedded apps. */
  annotateFrame(contentsId: number, req: {
    mode: 'hover' | 'pick' | 'wheel'
    x: number
    y: number
    iframeSrc: string
    iframeName?: string
    iframeRect: { x: number; y: number; width: number; height: number }
    deltaX?: number
    deltaY?: number
  }): Promise<{
    rect?: { x: number; y: number; width: number; height: number }
    label?: string
    frameUrl?: string
    scrolled?: boolean
    identity?: { tag: string; selector: string; text: string; html: string; css: Record<string, string>; frameUrl: string }
  } | null>
  /** Open a link in the default browser (only http and https). */
  openUrl(url: string): Promise<void>
  /** Put text on the clipboard from the main process; a focused window is not needed. */
  copy(text: string): Promise<boolean>
  /** The clipboard's text, read in the main process (paste in a terminal tab). */
  paste(): Promise<string>
  /** Runs a standard Chromium edit command (cut/copy/paste/delete/selectAll) on the focused host window or a named guest webview. */
  editAction?(action: 'cut' | 'copy' | 'paste' | 'delete' | 'selectAll', contentsId?: number | string): Promise<void>
  /** RAM-only history of the last 10 text snippets and images seen on the Windows clipboard. */
  clipboardHistory?: {
    list(): Promise<ClipboardHistoryEntry[]>
    onChange(listener: (entries: ClipboardHistoryEntry[]) => void): () => void
    recopy(id: string): Promise<boolean>
    readEntry(id: string): Promise<{ kind: 'text'; text: string } | { kind: 'image'; base64: string; bytes: number } | null>
    remove(id: string): Promise<boolean>
    clear(): Promise<boolean>
  }
  /** Right-click context menu for host UI text selection, editable fields, or misspelled words (and local file pages). */
  onSpellMenu(listener: (menu: HostContextMenuPayload) => void): () => void
  /** Replaces the misspelled word under the caret in the window or the named guest webview. */
  /** `contentsId`: a page by its number, or a popup window by its name; none: this window. */
  spellReplace(word: string, contentsId?: number | string): Promise<void>
  spellLearn(word: string, contentsId?: number | string): Promise<boolean>
  /** Intelligently fixes all misspelled words in a Composer draft via main-process `llm.oneshot`, preserving code/URLs/paths/slash commands. */
  spellCheckAll?(text: string, sessionId?: string | null): Promise<{ text: string; changed: boolean; count: number; fixes: Array<{ from: string; to: string }> }>
  /** Registers a validated website favicon URL in main and returns a CSP-safe `hw-file://favicon/<key>` URL. */
  registerFavicon(url: string, pageUrl?: string): Promise<string | null>
  /** A desktop notification, shown only while the window is out of sight. Clicking it opens the session. */
  notify(note: { title: string; body: string; sessionId?: string | null; silent?: boolean }): Promise<boolean>
  onNotifyOpen(listener: (sessionId: string | null) => void): () => void
  /** "Ask in chat" from a window that has no message field: main hands the text to the Workstation's. */
  askInChat?(text: string): Promise<boolean>
  onAskInChat?(listener: (text: string) => void): () => void
  onDownload(listener: (download: { filename: string; path: string; failed?: boolean }) => void): () => void
  /** A page asked for a new tab. `from` is the asking page's webContents id; `background` when it was a Ctrl or middle click; `profile` carries the opener's browser profile. */
  onBrowserOpenTab(listener: (request: { url: string; from?: number; background?: boolean; always?: boolean; profile?: import('./browserProfiles').BrowserProfile }) => void): () => void
  /** A page refused to leave (beforeunload); the window asks Leave or Stay. */
  onLeaveQuestion?(listener: (question: { contentsId: number; url: string }) => void): () => void
  /** Lets the next unload of that page through once. */
  /** `again`: nothing repeats the navigation, so the person's next press is let through instead. */
  allowLeave?(contentsId: number, again?: boolean): Promise<boolean>
  /** Whether closing that page would lose unsaved text. */
  pageUnsaved?(contentsId: number): Promise<boolean>
  /** Interactive browser device pickers (WebHID/WebUSB/WebSerial/Bluetooth/Display) and site permission prompts for `persist:hw-browser`. */
  browserPrompts: {
    onDevicePrompt(listener: (prompt: BrowserDevicePrompt) => void): () => void
    onDeviceUpdate(listener: (prompt: BrowserDevicePrompt) => void): () => void
    onDeviceClosed(listener: (event: { id: string }) => void): () => void
    respondDevice(id: string, deviceId: string | null): Promise<boolean>
    onPermissionPrompt(listener: (prompt: BrowserPermissionPrompt) => void): () => void
    onPermissionClosed(listener: (event: { id: string }) => void): () => void
    respondPermission(id: string, decision: BrowserPermissionDecision): Promise<boolean>
  }
  bookmarks: {
    /** the user picks the HTML file another browser exported; main reads it and returns its bookmarks as a list (see shared/bookmarksHtml.ts). */
    importHtml(): Promise<{ canceled: boolean; filename?: string; items: import('./bookmarksHtml').ImportedBookmark[] }>
  }
  popout: {
    /** Moves a tab (or, with null, an empty tab) into a browser window of its own; `at` is a point on screen for a tab dragged out. False when no more windows can be opened. */
    open(tab: import('./popout').PopoutTab | null, at?: { x: number; y: number }): Promise<boolean>
    /** Opens a saved multi-tab browser window from a loadout at its saved bounds & maximized state. */
    openWindow(spec: import('./popout').PopoutWindowSpec): Promise<boolean>
    /** One-shot retrieval of a large loadout's tab list inside a newly opened popout window. */
    takeInit?(): Promise<{ tabs: import('./popout').PopoutTab[]; activeIndex: number } | null>
    /** Main window only: flushes browser cookie jars and returns every open browser window's geometry + tabs for saving a loadout. */
    layoutSnapshot(): Promise<import('./popout').PopoutWindowSpec[]>
    /** From a browser window: hands a tab, or a file a page asked to open, to the canvas. */
    dock(item: import('./popout').DockItem): Promise<boolean>
    onDocked(listener: (item: import('./popout').DockItem) => void): () => void
    /** Cross-window tab drag & merge (Canvas <-> Popout, Popout <-> Popout). */
    dragStart?(tab: import('./popout').PopoutTab): Promise<boolean>
    dragCancel?(): Promise<boolean>
    claimDrop?(tabId: string, insertIndex?: number): Promise<{ ok: boolean; tab?: import('./popout').PopoutTab; insertIndex?: number }>
    dropAt?(tab: import('./popout').PopoutTab, opts?: { outside?: boolean; above?: boolean; singleTabPopout?: boolean }): Promise<{ outcome: import('./popout').PopoutDropOutcome }>
    onReceiveTab?(listener: (transfer: import('./popout').TabTransfer) => void): () => void
    onTabTransferred?(listener: (event: { tabId: string }) => void): () => void
    /** From a browser window: what its tabs are now, so the Workstation window can name them to Hermes. */
    tabs(list: import('./popout').RemoteTab[]): void
    /** In the Workstation window: every browser window's tabs by slot, now and whenever they change. */
    allTabs(): Promise<Record<string, import('./popout').RemoteTab[]>>
    onTabs(listener: (bySlot: Record<string, import('./popout').RemoteTab[]>) => void): () => void
    /** In the Workstation window: has the browser window `slot` act on one of its tabs (`args.id`). Rejects with that window's own words. */
    ask(slot: string, request: { action: import('./popout').FarAction; args: Record<string, unknown> }): Promise<unknown>
    onAsk(handler: (request: { action: string; args?: Record<string, unknown> }) => Promise<unknown>): () => void
    /** From a browser window: comments made on a page, for the message field of the conversation open in the Workstation window. */
    handoff(pins: import('./annotate').AnnotatePin[], url: string): Promise<{ added: number; droppedImages: number }>
    onHandoff(handler: (request: { pins: import('./annotate').AnnotatePin[]; url: string }) => Promise<unknown>): () => void
  }
  setDirtyCount(count: number): void
  setWarmSessions?(list: Array<{ id: string; revision: number | null; generation: number | null; subscriptionId: string | null }>): void
}
export interface PublicLogin { id: string; site: string; username: string; updated: string }
export interface CsvImportSummary { canceled: boolean; filename?: string; format?: string; added: number; updated: number; unchanged: number; skipped: number; total: number }
export interface LoginOffer { offerId: string; contentsId: number; kind: 'save' | 'update'; site: string; username: string }
export interface BrowserFormState { contentsId: number; hasPasswordForm: boolean; url: string }
export type BrowserDeviceKind = 'hid' | 'usb' | 'serial' | 'bluetooth' | 'display'
export interface BrowserDeviceItem { id: string; name: string; detail?: string }
export interface BrowserDevicePrompt { id: string; kind: BrowserDeviceKind; origin: string; devices: BrowserDeviceItem[] }
export type BrowserPermissionDecision = 'allow' | 'allow-once' | 'deny' | 'dismiss'
export interface BrowserPermissionPrompt { id: string; origin: string; permission: string; label: string; detail?: string }
export interface AboutInfo { version: string; packaged: boolean; electron: string; chrome: string; gatewaySha: string | null; clientSha: string; clientSyncedAt: string; home: string; profile: string }
/** `GET /api/tools/browser/real-profile`: what real-profile browsing can use on this computer, and what is wrong with the
 *  saved choice. Keys are `browser.real_profile_browser`'s values, `directory` is `browser.real_profile_pin`'s. */
export interface RealProfiles {
  supported: boolean; detected_default: string | null; resolved_browser: string | null; error: string | null
  browsers: Array<{ key: string; label: string; installed: boolean; has_profile: boolean; profiles: Array<{ directory: string; name: string; last_used: boolean }> }>
}
export interface SettingsPort {
  /** Every Hermes setting with its stored value, default and type. Credentials arrive masked. `force` also refetches Hermes's schema and defaults. */
  load(force?: boolean): Promise<{ fields: import('./settings').SettingField[]; note?: string }>
  /** Writes one setting through Hermes's local HTTP API (`PUT /api/config`) and returns the list as stored afterwards. */
  set(key: string, value: unknown): Promise<{ fields: import('./settings').SettingField[]; note?: string }>
  /** Removes the stored value so Hermes's default applies again. */
  reset(key: string): Promise<{ fields: import('./settings').SettingField[]; note?: string }>
  exportConfig(): Promise<Record<string, unknown>>
  importConfig(config: Record<string, unknown>): Promise<{ fields: import('./settings').SettingField[]; note?: string }>
  resetAll(): Promise<{ fields: import('./settings').SettingField[]; note?: string }>
  envList(): Promise<Record<string, any>>
  envSet(name: string, value: string, providerSetup?: boolean): Promise<Record<string, any>>
  envDelete(name: string): Promise<Record<string, any>>
  voiceEngines(force?: boolean): Promise<{ localPackages: Record<string, boolean>; cudaDevices: number; checked: boolean }>
  elevenlabsVoices(force?: boolean): Promise<{ available: boolean; voices: Array<{ voice_id: string; name: string; label: string }>; error?: string }>
  realProfile(): Promise<RealProfiles>
  providerValidate(key: string, value: string, apiKey?: string): Promise<{ ok: boolean; reachable: boolean; message: string; models?: string[] }>
  modelSet(body: Record<string, unknown>): Promise<any>
  moaGet(): Promise<any>
  moaSave(body: Record<string, unknown>): Promise<any>
  delegationGet(): Promise<any>
  delegationBackend(backend: string): Promise<any>
  delegationModelMap(routes: Record<string, unknown>): Promise<any>
  oauthList(): Promise<{ providers: any[] }>
  oauthStart(providerId: string, account?: string): Promise<any>
  oauthPoll(providerId: string, sessionId: string): Promise<any>
  oauthSubmit(providerId: string, sessionId: string, code: string): Promise<any>
  oauthCancel(providerId: string, sessionId: string): Promise<any>
  oauthDisconnect(providerId: string): Promise<{ ok: boolean; revoke_error?: string | null }>
  oauthAccounts(providerId: string): Promise<{ provider?: string; accounts: Array<{ id: string; label: string; state: string; reset_at?: number | null; can_sign_in?: boolean }> }>
  oauthAccountRemove(providerId: string, entryId: string): Promise<{ ok?: boolean }>
  customEndpointsList(): Promise<{ endpoints: any[]; current?: any }>
  customEndpointsSave(ep: Record<string, unknown>): Promise<any>
  customEndpointsValidate(ep: Record<string, unknown>): Promise<{ ok: boolean; message?: string; models?: string[] }>
  customEndpointsActivate(id: string): Promise<any>
  customEndpointsDelete(id: string): Promise<any>
  memoryStatus(): Promise<any>
  memoryProviderGet(provider: string): Promise<any>
  memoryProviderSave(provider: string, values: Record<string, string>): Promise<{ ok: boolean }>
  curatorGet(): Promise<any>
  curatorPause(paused: boolean): Promise<{ ok: boolean; paused: boolean }>
  curatorRun(): Promise<any>
  archivedSessions(): Promise<{ sessions: any[]; total: number }>
  sessionsEmptyCount(): Promise<{ count: number }>
  sessionsEmptyDelete(): Promise<{ ok: boolean; deleted: number }>
  memoryPending(): Promise<{ write_approval?: boolean; items?: Array<{ id: string; target?: string; action?: string; created_at?: number; summary?: string; stale?: boolean; unpinned?: boolean; origin?: string; operations?: unknown[] }> }>
  memoryPendingApprove(id: string, ids?: string[]): Promise<{ ok?: boolean; applied?: number; failed?: Array<{ id?: string; error?: string }>; warnings?: string[]; remaining?: number }>
  memoryPendingDiscard(id: string, ids?: string[]): Promise<{ ok?: boolean; discarded?: number; failed?: Array<{ id?: string; error?: string }>; remaining?: number }>
  about(): Promise<AboutInfo>
}
export interface ArtifactsPort {
  list(): Promise<{ artifacts: import('./artifacts').ArtifactRecord[]; scannedSessions: number; skippedSessions: number }>
  thumb(path: string): Promise<string | null>
}
/** A hit of the full-text search over every session (`GET /api/sessions/search`, read in main). */
export interface SessionHit { session_id: string; title: string | null; model: string | null; snippet: string; last_active: number | null }
/** An older row read past the first 200 through `GET /api/sessions?offset=` (fewer fields than a live row). */
export interface OlderSessionRow {
  session_id: string; title: string; source: string; model: string; message_count: number
  started_at: number; last_active_at?: number; preview?: string; cwd?: string
  pinned?: boolean; unread?: boolean; last_read_at?: number | null
}
export interface SessionSearchPort { find(query: string): Promise<SessionHit[]>; older(offset: number): Promise<OlderSessionRow[]> }
declare global { interface Window { sessionSearch: SessionSearchPort } }
export interface CapabilitiesPort {
  skills(): Promise<any[]>
  skillContent(name: string): Promise<{ content: string; name: string; path: string }>
  skillToggle(name: string, enabled: boolean): Promise<{ ok: boolean; name: string; enabled: boolean }>
  skillLock(name: string, locked: boolean): Promise<{ ok: boolean; name: string; locked: boolean }>
  skillsOfficial(): Promise<{ skills: any[] }>
  skillsSearch(query: string, source?: string): Promise<any>
  skillsInstall(identifier: string): Promise<any>
  skillsUninstall(name: string): Promise<any>
  skillsUpdate(): Promise<any>
  actionStatus(id: string): Promise<any>
  toolsets(): Promise<any[]>
  toolsetToggle(name: string, enabled: boolean): Promise<{ ok: boolean; name: string; enabled: boolean }>
  mcpList(): Promise<{ servers: any[] }>
  mcpToggle(name: string, enabled: boolean): Promise<{ ok: boolean }>
  mcpTest(name: string, refresh?: boolean): Promise<{
    ok: boolean; error?: string; prompts?: number; resources?: number
    tools?: Array<{
      name: string; description?: string; schema_chars?: number | null
      annotations?: { readOnlyHint?: boolean | null; destructiveHint?: boolean | null; idempotentHint?: boolean | null; openWorldHint?: boolean | null } | null
    }>
  }>
  mcpAdd(body: Record<string, unknown>): Promise<any>
  mcpRemove(name: string): Promise<any>
  mcpAuth(name: string): Promise<any>
  mcpSignOut(name: string): Promise<{ ok: boolean }>
  pluginsHub(): Promise<{ plugins?: any[] }>
  pluginToggle(key: string, enabled: boolean): Promise<{ ok?: boolean; name?: string; unchanged?: boolean; restart_required?: boolean; gateway_reloaded?: boolean; activation?: unknown; error?: string }>
  pluginsCatalog(): Promise<{ entries: import('./pluginOutcome').CatalogEntry[] }>
  pluginsInstall(body: Record<string, unknown>): Promise<any>
  pluginsUpdate(name: string, opts?: { accept_capabilities?: boolean; force?: boolean }): Promise<any>
  pluginsUpdateAll(): Promise<any>
  pluginsRemove(name: string): Promise<any>
  pluginsAutoUpdateGet(): Promise<{ auto_apply?: boolean; check_hours?: number }>
  pluginsAutoUpdateSet(body: Record<string, unknown>): Promise<any>
  pluginsRescan(): Promise<any>
  mcpTools(name: string, filter: { include?: string[]; exclude?: string[] }): Promise<{ ok?: boolean; name?: string; tools?: { include?: string[]; exclude?: string[] } | null }>
  skillsUpdates(): Promise<{ updates?: Array<{ name?: string; identifier?: string; source?: string }>; provider_errors?: Array<{ source?: string; code?: string; message?: string }>; canUpdateOne?: boolean }>
  skillsUpdateOne(name: string): Promise<any>
}
export interface PluginsPort {
  status(force?: boolean): Promise<Record<string, boolean>>
  manifests?(force?: boolean): Promise<import('./pluginManifest').DynamicPluginTabManifest[]>
  rest<T = any>(pluginId: string, path: string, opts?: { method?: string; body?: unknown; timeoutMs?: number }): Promise<T>
}
export interface ModelLabPort {
  telemetry(days?: number, force?: boolean): Promise<import('../main/modelLab').ModelLabTelemetry>
  /** Models the OpenRouter account may use; null when that cannot be read. */
  allowed(): Promise<string[] | null>
  benchmarks(models: string[], force?: boolean): Promise<Record<string, import('../main/modelLab').OpenRouterModelBenchmark>>
  run(req: import('../main/modelLab').ArenaRunRequest): Promise<{ ok: boolean; runId: string }>
  cancel(runId: string): Promise<boolean>
  onDelta(listener: (ev: import('../main/modelLab').ArenaDeltaEvent) => void): () => void
  /** Saves a comparison and rebuilds the table and summary; `stale` names those of the two that could not be written. */
  saveRun(run: import('./modelLabRecord').RunRecord): Promise<{ file: string; stale: string[] }>
  /** Saved comparisons without their long texts, newest first, and the routes set in Hermes now. */
  runs(): Promise<{ dir: string; runs: import('./modelLabRecord').RunRecord[]; unreadable: number; routes: import('./modelLabRecord').RouteInfo[] }>
  openRun(id: string): Promise<import('./modelLabRecord').RunRecord>
  trashRun(id: string): Promise<{ stale: string[] }>
}
export interface VaultClipPort {
  save(input: import('./vaultClip').VaultClipInput): Promise<import('./vaultClip').VaultClipResult>
  onClipped(listener: (res: import('./vaultClip').VaultClipResult) => void): () => void
}
export interface TabsPort {
  /** Handle one tab command from main; the returned value is the bridge's answer. */
  onRequest(handler: (request: { id: string; action: string; args?: Record<string, unknown> }) => Promise<unknown>): () => void
}
/** One Windows PowerShell per terminal tab, run by main on a real console. */
export interface TermPort {
  /** Starts the tab's shell (replacing one that is already there) at this size. */
  /** `cwd`: the folder it starts in ("Terminal here" in the explorer); the home folder without it. */
  start(id: string, cols: number, rows: number, cwd?: string): Promise<{ pid: number; shell: string }>
  input(id: string, data: string): void
  resize(id: string, cols: number, rows: number): void
  kill(id: string): void
  onData(listener: (chunk: { id: string; data: string }) => void): () => void
  onExit(listener: (exit: { id: string; code: number }) => void): () => void
}
/** A maintenance operation: one of Hermes's own commands, run by main as its own process. The window names it, never a command. */
export const UPDATE_CHANNELS = ['main', 'canary', 'stable'] as const
export type UpdateChannel = typeof UPDATE_CHANNELS[number]
export type UpdateTarget = UpdateChannel | `branch:${string}`
export type OpId = 'doctor' | 'audit' | 'backup' | 'update-check' | 'update-plan' | 'restart'
/** The settings of a scheduled job the window may write (`cronFields` in main checks them); null clears script, workdir, timezone, model, provider, run limit, remembered run or the missed-run policy. */
export interface CronFields {
  name?: string; prompt?: string; schedule?: string; deliver?: string; skills?: string[]
  script?: string | null; workdir?: string | null; timezone?: string | null; catch_up?: boolean | null
  model?: string | null; provider?: string | null; repeat?: number | null; context_from?: string[] | null
}
export interface CronEditable {
  id: string; name: string; prompt: string; deliver: string; schedule: string; skills: string[]; script: string; workdir: string; timezone: string
  catch_up: boolean | null; no_agent: boolean; model: string; provider: string; repeat: number | null; context_from: string[]
}
/** One scheduled-job template as `GET /api/cron/blueprints` lists it. */
export interface CronBlueprintField { name: string; type: string; label: string; default?: unknown; options?: string[]; optional?: boolean; help?: string }
export interface CronBlueprint { key: string; title: string; description: string; fields: CronBlueprintField[] }
/** One finished scheduled run filed into the Inbox (`inbox.list`). */
export interface InboxItem { session_id: string; job_id: string; job_name: string; delivered_at: number; preview: string; unread: boolean; running: boolean }
/** One run of a job. `source` is `cron` for a session (`id` opens it) and `cron_output` for a run that left only its output. `at` is epoch seconds. */
export interface CronRun { id: string; source: string; title: string; preview: string; at: number }
export interface OpRun {
  id: OpId; lines: string[]; running: boolean; code: number | null; startedAt: number
  /** Where a backup is being written. */
  archive: string | null
  /** What an update check found. */
  target?: UpdateTarget
  update?: { rollback?: boolean; upToDate: boolean; channel: string | null; /** The check itself failed: nothing is known. */ failed?: boolean }
}
/** The gateway's own account of itself (its public status page), the end of its log, and whether native Desktop is open. */
export interface BackendStatus {
  reachable: boolean; version: string | null; sha: string | null; state: string | null; overall: string | null
  activeSessions: number | null; since: string | null; canUpdate: boolean
  components: Record<string, string>; platforms: Array<{ name: string; state: string; attention: boolean }>
  diskUsedPercent: number | null; log: string[]; logPath: string; desktopRunning: boolean
}
export interface HermesUpdateInfo {
  install_method?: string; current_version?: string; behind?: number | null
  channel_selectable?: boolean; rollback_to?: string | null
  update_available?: boolean; can_apply?: boolean; update_command?: string
  message?: string | null; channel?: string | null; branch?: string | null
  source_version?: string | null; ahead_of_release?: boolean | null; held?: string | boolean | null
  commits?: Array<{ sha?: string; summary?: string; author?: string; at?: string }>
}

/** One thing Hermes would have to finish before it can update. `kind` is Hermes's own word (chat, delegation, process, cron, api). */
export interface UpdateWork { kind: string; title: string; sessionId: string | null; tool: string | null; elapsedS: number | null; waitingForUser: boolean }
/** An update between the click and the moment this app closes for it. `failed` is said once, for an update that could not start after waiting. */
export interface UpdateGateState {
  phase: 'waiting' | 'countdown' | 'starting' | 'handed-over' | 'failed'
  since: number; work: UpdateWork[]
  /** Why Hermes could not be asked, or why the update did not start. */
  detail?: string
}
export interface PostUpdateNotice {
  kind: 'updated' | 'manual' | 'failed' | 'drift'
  message?: string
  warnings?: string[]
  fromSha?: string | null
  toSha?: string | null
  clientSha?: string | null
  target?: string | null
  runDoctor?: boolean
}

export interface GpuSample {
  name: string
  utilPercent: number
  vramUsedMb: number
  vramTotalMb: number
  tempC: number | null
}
export interface SystemResources {
  cpuPercent: number | null
  cpuCores: number
  ramUsedBytes: number
  ramTotalBytes: number
  ramPercent: number
  gpu: GpuSample | null
  sampledAt: number
}
export interface OpsPort {
  state(): Promise<OpRun | null>
  /** Starts an operation. Refused while another is running. */
  run(id: OpId, target?: UpdateTarget): Promise<OpRun>
  updateBranches(): Promise<string[]>
  saveChannel(channel: UpdateChannel): Promise<HermesUpdateInfo>
  stop(): Promise<boolean>
  onLine(listener: (event: { id: OpId; line: string }) => void): () => void
  onDone(listener: (run: OpRun) => void): () => void
  status(force?: boolean): Promise<BackendStatus>
  pulse?(): Promise<import('../main/opsPulse').OpsPulseSnapshot>
  /** Drops the connection to the gateway so the client dials again. Interrupts nothing. */
  reconnect(): Promise<boolean>
  /** Starts Hermes's own Windows updater. `closeDesktop` allows it to close native Desktop first, which the update requires.
   *  `runDoctor` defaults to true so Workstation launches `/hermes-workstation-doctor` automatically when it reopens.
   *  Resolves once the updater has started, or with `waiting` when Hermes is at work: the update then starts by itself when it is idle
   *  (`onUpdateGate` says how that goes, `updateCancel` takes it back). `stopWork` stops that work instead.
   *  This app closes when Hermes stops for the update; `reopens` says whether the updater will start it again. */
  update(options: { closeDesktop: boolean; target: UpdateTarget; rollback: boolean; runDoctor?: boolean; stopWork?: boolean }): Promise<{ reopens: boolean; waiting: boolean }>
  /** What Hermes would have to finish first. */
  updateWork(): Promise<UpdateWork[]>
  updateGate(): Promise<UpdateGateState | null>
  updateCancel(): Promise<boolean>
  onUpdateGate(listener: (state: UpdateGateState | null) => void): () => void
  /** The updater ended while this window was still open, so nothing was installed. */
  onUpdateEnded(listener: () => void): () => void
  /** Checks and consumes any completed Workstation-started Hermes update result (or reports external upstream gateway drift). */
  postUpdate?(): Promise<PostUpdateNotice | null>
  /** Runs a scheduled job now, as its own Hermes process. Resolves once it has started; `onCronDone` says when it ended. */
  cronRun(jobId: string): Promise<boolean>
  /** The jobs this window started that are still running. */
  cronRunning(): Promise<string[]>
  /** Asks Hermes to stop the running run of a scheduled job. */
  cronCancel(jobId: string): Promise<boolean>
  /** The jobs Hermes itself reports as running now, whoever started them. */
  cronLive(): Promise<string[]>
  /** One job's settings as the edit form needs them, read from Hermes's own record. */
  cronJob(jobId: string): Promise<CronEditable>
  /** Edits a job: only the fields named change, every other field stays as Hermes holds it. */
  cronUpdate(jobId: string, updates: CronFields): Promise<CronEditable>
  /** Removes a job Hermes saved without a card and tells the conversation that saved it. */
  cronUndo(jobId: string, sessionId: string): Promise<boolean>
  cronCreate(job: CronFields): Promise<CronEditable>
  /** The newest runs of a job: sessions, and the output of runs that have none (script-only, gated, harvested). */
  cronRuns(jobId: string): Promise<CronRun[]>
  /** Where a job may deliver, as Hermes lists it (`ready` is false for a platform without a home channel). */
  cronTargets(): Promise<Array<{ id: string; name: string; ready: boolean }>>
  onCronDone(listener: (event: { jobId: string; code: number | null; /** Hermes's own words when the run could not start or failed. */ error?: string }) => void): () => void
  updateCheck(force?: boolean): Promise<HermesUpdateInfo>
  workstationUpdateCheck(): Promise<import('./workstationUpdate').WorkstationUpdateInfo>
  gatewayRestart(): Promise<{ ok?: boolean; pid?: number }>
  gatewayStart(): Promise<{ ok?: boolean; pid?: number }>
  gatewayStop(): Promise<{ ok?: boolean }>
  analyticsUsage(days?: number): Promise<{ daily?: any[] }>
  analyticsModels(days?: number): Promise<{ models?: any[] }>
  profilesList(): Promise<{ profiles?: any[]; active?: string }>
  profileActivate(name: string): Promise<any>
  profilesCreate(body: Record<string, unknown>): Promise<any>
  profilesRename(name: string, newName: string): Promise<any>
  profilesDelete(name: string): Promise<any>
  messagingPlatforms(): Promise<{ platforms?: any[]; available?: any[] }>
  messagingPlatformSave(platformId: string, body: Record<string, unknown>): Promise<any>
  messagingPlatformTest(platformId: string): Promise<{ ok?: boolean; state?: string; message?: string; auth_posture?: string }>
  messagingInstall(name: string): Promise<any>
  pairingList(): Promise<{ pending?: any[]; approved?: any[] }>
  pairingApprove(platform: string, requestId: string): Promise<any>
  pairingRevoke(platform: string, userId: string): Promise<any>
  webhooksList(): Promise<{ enabled?: boolean; base_url?: string; subscriptions?: any[] }>
  webhooksEnable(): Promise<{ ok?: boolean; restart_started?: boolean; needs_restart?: boolean; restart_error?: string; restart_busy?: boolean }>
  webhooksCreate(body: Record<string, unknown>): Promise<any>
  webhooksToggle(name: string, enabled: boolean): Promise<any>
  webhooksDelete(name: string): Promise<any>
  checkpointsList(): Promise<{ sessions?: any[]; total_bytes?: number }>
  checkpointsPrune(): Promise<any>
  snapshotBackup(): Promise<any>
  /** Saves a copy of a backup archive Hermes made, where the person chooses. Null when the dialog was cancelled. */
  backupDownload(archive: string): Promise<string | null>
  systemResources(): Promise<SystemResources>
  /** The scheduled-job templates Hermes offers; empty when the gateway has no blueprint catalog. */
  cronBlueprints(): Promise<CronBlueprint[]>
  /** Creates a job from one template, filling its slots. */
  cronBlueprintCreate(input: { blueprint: string; values: Record<string, string> }): Promise<CronEditable>
}
export interface VoiceNarrateRequest {
  sessionId?: string | null
  kind: 'progress' | 'final' | 'prompt'
  userQuery?: string
  tools?: string[]
  assistantText?: string
  previousUpdates?: string[]
  elapsedSec?: number
}
export type VoiceStreamEvent =
  | { streamId: string; type: 'start'; sampleRate: number; channels: number }
  | { streamId: string; type: 'pcm'; chunk: Uint8Array }
  | { streamId: string; type: 'end' }
  | { streamId: string; type: 'fallback'; reason?: string }
  | { streamId: string; type: 'error'; reason?: string }
/** A partial transcript of the recording now running: display only, never sent. */
export interface VoiceListenEvent { listenId: string; text: string }
/** Result of warming local STT / gateway tickets via `voice:warm`. */
export interface VoiceWarmResult {
  ok: boolean
  provider?: string
  action?: string
  elapsedMs?: number
  error?: string
}
/** Stateless quick-answer request routed through main's bounded `llm.oneshot` call (never touches session history). */
export interface VoiceQuickAnswerRequest {
  question: string
  sessionId?: string | null
  pageTitle?: string
  pageUrl?: string
  pageExcerpt?: string
}
export interface VoiceQuickAnswerResult {
  text: string
  escalate: boolean
  elapsedMs: number
}
/** Left Alt key event forwarded from main, guest `<webview>`, popout window, or global Windows watcher. */
export interface VoicePttEvent {
  type: 'down' | 'up' | 'cancel'
  source: 'main' | 'webview' | 'popout' | 'global'
  slot?: string | null
  contentsId?: number | null
  foreground?: { processName: string; title: string } | null
}
export interface WindowsActionRequest {
  action:
    | 'open-app'
    | 'open-folder'
    | 'find-folder'
    | 'focus-window'
    | 'move-monitor'
    | 'window-state'
    | 'switch-apps'
    | 'scroll'
    | 'type'
    | 'press'
    | 'front'
    | 'list'
    | 'close-window'
    | 'media'
    | 'catalog'
  app?: string
  approvedApps?: string[]
  target?: string
  direction?: 'left' | 'right' | 'top' | 'bottom' | 'main' | 'up' | 'down'
  state?: 'maximize' | 'minimize' | 'snap-left' | 'snap-right'
  text?: string
  amount?: number
  key?: import('./voiceControl').VoiceMediaKey
}
export interface WindowsActionResult {
  ok: boolean
  summary: string
  front?: { processName: string; title: string } | null
  windows?: Array<{ title: string; processName: string }>
  ambiguous?: string[]
  /** `find-folder`: where it is. */
  path?: string
  error?: string
  /** `catalog`: names of the Start menu's apps and of the folders pinned to Quick access. */
  apps?: string[]
  folders?: string[]
}
export interface VoiceControlPort {
  setOptions(opts: { globalAlt: boolean; ticketIdleMs: number }): Promise<void>
  onPttKey(listener: (ev: VoicePttEvent) => void): () => void
  windowsAct(req: WindowsActionRequest): Promise<WindowsActionResult>
  hudUpdate(payload: { visible: boolean; mode?: 'listening' | 'result' | 'clarify' | 'quick'; title?: string; subtitle?: string; badge?: string }): Promise<void>
  /** One routed utterance (words, lane, outcome, timings) for `voice-traces.jsonl` in the profile folder. */
  trace(entry: import('./voiceControl').VoiceTimingTrace | { clear: true }): Promise<void>
}
/** Dictation, read-aloud TTS & parallel conversational narration: main talks to Hermes's local audio & oneshot routes. */
export interface VoicePort {
  /** Gets the ticket service and local STT engines warm while the user speaks, returning readiness telemetry. */
  warm(force?: boolean): Promise<VoiceWarmResult>
  /** Releases Workstation's local STT warm lease cleanly when voice control turns off. */
  releaseLease(): Promise<void>
  transcribe(audio: ArrayBuffer, mime: string): Promise<{ text: string }>
  speak(text: string): Promise<{ ok?: boolean; data_url?: string; mime_type?: string; provider?: string }>
  /** Synthesizes or replays a locally cached short deterministic voice prompt (e.g. clarification questions). */
  speakCached(text: string): Promise<{ ok?: boolean; data_url?: string; mime_type?: string; cached?: boolean }>
  /** Fast stateless answer via main-shaped `llm.oneshot` (never writes to any session or sidebar). */
  quickAnswer(input: VoiceQuickAnswerRequest): Promise<VoiceQuickAnswerResult>
  /** The intent model's raw reply for words no command matched (main builds the prompt from these names; `text` is empty on failure). */
  resolveIntent(input: import('./voiceControl').VoiceIntentRequest): Promise<{ text: string; elapsedMs: number }>
  /** Opens a main-process WebSocket to `/api/audio/speak-stream` (tickets stay in main) for low-latency 24 kHz PCM playback. */
  streamStart(): Promise<{ streamId: string }>
  streamSend(streamId: string, frame: { text?: string; done?: boolean }): Promise<void>
  streamStop(streamId: string): Promise<void>
  onStreamEvent(listener: (event: VoiceStreamEvent) => void): () => void
  /** Summarizes live turn progress or a completed reply into brief conversational speech via stateless `llm.oneshot` (never touches session history). */
  narrate(input: VoiceNarrateRequest): Promise<{ text: string }>
  /** Live words while the window records: main opens `/api/audio/transcribe-stream` when the host offers live STT (`preview`: its words are
   *  display only); null when it does not. */
  listenStart(purpose: 'dictation' | 'conversation', sampleRate: number): Promise<{ listenId: string; preview: boolean } | null>
  /** One chunk of s16le mono PCM at the announced rate. */
  listenAudio(listenId: string, chunk: ArrayBuffer): Promise<void>
  /** The live wire's final transcript, or null (a preview, a failure, a timeout): then the recording is transcribed as before. */
  listenStop(listenId: string): Promise<{ text: string | null }>
  listenCancel(listenId: string): Promise<void>
  onListenEvent(listener: (event: VoiceListenEvent) => void): () => void
}
export type ProjectScope = 'uncommitted' | 'lastTurn' | 'branch'
/** One entry of a folder, one level. */
export interface ProjectEntry { name: string; dir: boolean; size: number; mtimeMs: number }
export interface ProjectList { entries: ProjectEntry[]; /** The real number of entries when `capped`. */ total: number; capped: boolean }
/** One changed path as git lists it: `x` the staged state and `y` the working-tree state (git's letters, `.` for none, `?` untracked), or the letter of a branch or turn comparison in `x`. */
export interface ProjectChange { x: string; y: string; path: string; from?: string; conflict?: boolean }
export type ProjectChanges =
  | { repo: false; error: string; /** Git said this is simply not a repository. */ none: boolean }
  | { repo: true; root: string; branch: string | null; detached: boolean; upstream: string | null; ahead: number; behind: number; head: string | null
      entries: ProjectChange[]; more: number; /** The unified diffs behind the list, cut at 400 KB. */ staged: string; changes: string; cut: boolean; note: string
      /** The repository is inside Hermes's own folder: read only. */ locked: boolean }
export interface ProjectPort {
  list(dir: string): Promise<ProjectList>
  status(root: string, scope: ProjectScope, base?: string): Promise<ProjectChanges>
  /** The commit HEAD points at, or null (no repository, no commit). */
  head(root: string): Promise<string | null>
  untrackedDiff(root: string, path: string): Promise<{ text: string; cut: boolean; note: string }>
  stage(root: string, path: string | null): Promise<void>
  unstage(root: string, path: string | null): Promise<void>
  discard(root: string, path: string): Promise<void>
  /** Discards every Changes or Untracked file git lists (never Staged), stops at the first failure; answers how many went. `shown` is the paths the window listed: main refuses, discarding nothing, when git's list now differs. */
  discardAll(root: string, group: 'changes' | 'untracked', shown: string[]): Promise<number>
  /** `path` is under `root`, absolute or relative. New names and drop targets are checked in main; nothing is overwritten. */
  rename(root: string, path: string, newName: string): Promise<void>
  move(root: string, path: string, toDir: string): Promise<void>
  /** To the Recycle Bin, never for good. */
  trash(root: string, path: string): Promise<void>
  /** A commit message for the staged files from Hermes's model; `previous` is the text now in the box, `sessionId` the open conversation. */
  message(root: string, previous: string, sessionId: string | null): Promise<string>
  commit(root: string, message: string): Promise<string>
  push(root: string): Promise<string>
  pr(root: string, create: boolean): Promise<{ url: string | null }>
}
export interface WorkflowRecordStopResult {
  saved: boolean
  path?: string
  steps: number
  url: string
  prompt?: string
  reason?: string
}
export interface WorkflowRecordPort {
  start(contentsId: number): Promise<{ ok: boolean; url: string; startedAt: number }>
  stop(): Promise<WorkflowRecordStopResult>
  status(): Promise<{ recording: boolean; steps: number; startedAt: number | null; url: string }>
  onStep(listener: (event: { steps: number }) => void): () => void
  onEnded(listener: (result: WorkflowRecordStopResult) => void): () => void
}
export type HermesInstanceKind = 'local' | 'cloud' | 'lan'
export type HermesInstanceState = 'online' | 'asleep' | 'connecting' | 'offline' | 'unknown'
export interface HermesInstance {
  id: string
  name: string
  kind: HermesInstanceKind
  state: HermesInstanceState
  detail: string
  note?: string
  dashboardUrl?: string | null
  error?: string
  /** True when a LAN peer exposes `peerlink-control`; false when confirmed absent. */
  peerControl?: boolean | null
}
export interface InstancesSnapshot {
  activeId: string
  instances: HermesInstance[]
}
export interface InstancesPort {
  list(force?: boolean): Promise<InstancesSnapshot>
  select(id: string): Promise<{ ok: boolean; activeId: string; error?: string }>
  wake(id: string): Promise<{ ok: boolean; state?: HermesInstance['state']; error?: string }>
  quickSend(id: string, message: string): Promise<{ ok: boolean; reply?: string; sessionId?: string; error?: string }>
  onChanged(listener: (snapshot: InstancesSnapshot) => void): () => void
}
export interface RapidAskMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  reasoning?: string
  model?: string
  effort?: string
  provider?: string
  ttftMs?: number
  elapsedMs?: number
  tokensPerSec?: number
  promptTokens?: number
  completionTokens?: number
  reasoningTokens?: number
  costUsd?: number
  finishReason?: string
  stopped?: boolean
  createdAt: number
}
export interface RapidAskTab {
  id: string
  title: string
  customTitle?: boolean
  model: string
  effort: string
  createdAt: number
  updatedAt: number
  messages: RapidAskMessage[]
}
export interface RapidAskSettings {
  model: string
  effort: string
  enforcePolicy: boolean
  systemPrompt: string
}
export interface RapidAskState {
  version: 1
  storagePath: string
  settings: RapidAskSettings
  activeTabId: string
  tabs: RapidAskTab[]
}
export interface RapidAskDeltaEvent {
  tabId: string
  messageId: string
  model: string
  type: 'start' | 'reasoning' | 'delta' | 'done' | 'error'
  text?: string
  ttftMs?: number
  elapsedMs?: number
  tokensPerSec?: number
  promptTokens?: number
  completionTokens?: number
  reasoningTokens?: number
  costUsd?: number
  provider?: string
  finishReason?: string
  policyPinned?: string[]
  error?: string
}
export interface RapidAskPort {
  load(): Promise<RapidAskState>
  saveSettings(patch: Partial<RapidAskSettings>): Promise<RapidAskState>
  createTab(opts?: { title?: string; model?: string; effort?: string }): Promise<RapidAskState>
  selectTab(tabId: string): Promise<RapidAskState>
  renameTab(tabId: string, title: string): Promise<RapidAskState>
  updateTabModel(tabId: string, model: string, effort?: string): Promise<RapidAskState>
  clearTab(tabId: string): Promise<RapidAskState>
  deleteTab(tabId: string): Promise<RapidAskState>
  send(req: { tabId: string; prompt?: string; regenerate?: boolean; model?: string; effort?: string }): Promise<{ ok: boolean; tabId: string; messageId: string }>
  cancel(tabId: string): Promise<boolean>
  onDelta(listener: (event: RapidAskDeltaEvent) => void): () => void
  onState(listener: (state: RapidAskState) => void): () => void
}
export type { StreamDeckAck, StreamDeckCommand, StreamDeckPhase, StreamDeckPort, StreamDeckState } from './streamdeck'
declare global { interface Window { project: ProjectPort; streamdeck: import('./streamdeck').StreamDeckPort; workflowRecord: WorkflowRecordPort; voiceControl: VoiceControlPort; modelLab: ModelLabPort; vaultClip: VaultClipPort; instances?: InstancesPort; rapidAsk?: RapidAskPort; kanban?: import('./kanban').KanbanPort } }
declare global { interface Window { gw: GatewayPort; shell: ShellPort; tabs: TabsPort; settings: SettingsPort; artifacts: ArtifactsPort; capabilities: CapabilitiesPort; plugins: PluginsPort; term: TermPort; ops: OpsPort; voice: VoicePort } }
