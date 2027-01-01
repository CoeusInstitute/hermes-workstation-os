import { contextBridge, ipcRenderer, webUtils } from 'electron'

const subscribe = (channel: string) => (listener: (value: unknown) => void) => {
  const handler = (_event: unknown, value: unknown) => listener(value)
  ipcRenderer.on(channel, handler)
  return () => { ipcRenderer.removeListener(channel, handler) }
}

// A question main carries from another window of the app (see src/main/windowAsk.ts): the handler's result, or its error, goes back by id.
const answering = (channel: string) => (handler: (request: Record<string, unknown>) => Promise<unknown>) => {
  const listener = async (_event: unknown, request: Record<string, unknown>) => {
    let answer: unknown
    try { answer = { ok: true, result: await handler(request) } } catch (error) { answer = { ok: false, error: String((error as Error)?.message ?? error) } }
    ipcRenderer.send('window:answer', request.id, answer)
  }
  ipcRenderer.on(channel, listener)
  return () => { ipcRenderer.removeListener(channel, listener) }
}

contextBridge.exposeInMainWorld('gw', {
  request: (method: string, params?: Record<string, unknown>) => ipcRenderer.invoke('gw:request', method, params ?? {}),
  respondClarify: (requestId: string, result: { answers?: Record<string, string | null> | null; outcome?: 'submitted' | 'cancelled' }) =>
    ipcRenderer.invoke('gw:clarify-respond', requestId, result),
  respondServerRequest: (requestId: string, result: Record<string, unknown>) =>
    ipcRenderer.invoke('gw:server-respond', requestId, result),
  onEvent: subscribe('gw:event'),
  onStatus: subscribe('gw:status'),
  status: () => ipcRenderer.invoke('gw:status'),
  refreshProviderAuth: (provider: string, profile?: string | null) => ipcRenderer.invoke('gw:auth-refresh', provider, profile ?? null)
})

contextBridge.exposeInMainWorld('shell', {
  minimize: () => ipcRenderer.invoke('win:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('win:toggle-maximize'),
  close: () => ipcRenderer.invoke('win:close'),
  isMaximized: () => ipcRenderer.invoke('win:is-maximized'),
  onMaximized: subscribe('win:maximized'),
  isFocused: () => ipcRenderer.invoke('win:is-focused'),
  onFocus: subscribe('win:focus'),
  openNative: () => ipcRenderer.invoke('app:open-native'),
  setBusy: (busy: boolean) => ipcRenderer.send('app:busy', busy === true),
  sessionCost: (id: string) => ipcRenderer.invoke('stats:cost', id),
  sessionCostBreakdown: (id: string) => ipcRenderer.invoke('stats:cost-breakdown', id),
  sessionCosts: () => ipcRenderer.invoke('stats:costs'),
  sessionFigures: (id: string) => ipcRenderer.invoke('stats:figures', id),
  sessionFiles: (id: string) => ipcRenderer.invoke('stats:files', id),
  peerSessions: () => ipcRenderer.invoke('stats:peer-sessions'),
  peerAudit: () => ipcRenderer.invoke('stats:peer-audit'),
  modelCatalog: (force?: boolean) => ipcRenderer.invoke('models:catalog', force === true),
  pickAttachments: () => ipcRenderer.invoke('attach:pick'),
  attachPaths: (paths: string[]) => ipcRenderer.invoke('attach:paths', paths),
  /** The disk path of a dropped File; Electron hides it from page code on purpose. */
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  openUrl: (url: string) => ipcRenderer.invoke('url:open', url),
  logins: {
    list: () => ipcRenderer.invoke('logins:list'),
    save: (input: { site: string; username: string; password?: string; id?: string }) => ipcRenderer.invoke('logins:save', input),
    remove: (id: string) => ipcRenderer.invoke('logins:remove', id),
    /** Main decrypts the password and writes it into the guest page itself; only field counts come back. */
    fill: (id: string, contentsId: number) => ipcRenderer.invoke('logins:fill', id, contentsId),
    importCsv: () => ipcRenderer.invoke('logins:import-csv'),
    respondOffer: (offerId: string, decision: 'accept' | 'dismiss' | 'never', username?: string) => ipcRenderer.invoke('logins:respond-offer', offerId, decision, username),
    neverList: () => ipcRenderer.invoke('logins:never-list'),
    neverRemove: (site: string) => ipcRenderer.invoke('logins:never-remove', site),
    onOffer: subscribe('logins:offer'),
    onOfferCleared: subscribe('logins:offer-cleared'),
    onFormState: subscribe('browser:form-state')
  },
  toggleDevTools: (contentsId: number) => ipcRenderer.invoke('webview:devtools', contentsId),
  captureWebviewCrop: (contentsId: number, rect?: { x: number; y: number; width: number; height: number }, viewport?: { width: number; height: number }) =>
    ipcRenderer.invoke('webview:capture-crop', contentsId, rect, viewport),
  annotateFrame: (contentsId: number, req: unknown) => ipcRenderer.invoke('webview:annotate-frame', contentsId, req),
  copy: (text: string) => ipcRenderer.invoke('clipboard:write', text),
  paste: () => ipcRenderer.invoke('clipboard:read'),
  editAction: (action: 'cut' | 'copy' | 'paste' | 'delete' | 'selectAll', contentsId?: number | string) => ipcRenderer.invoke('edit:action', action, contentsId),
  clipboardHistory: {
    list: () => ipcRenderer.invoke('clipboard:history-list'),
    onChange: subscribe('clipboard:history-changed'),
    recopy: (id: string) => ipcRenderer.invoke('clipboard:history-recopy', id),
    readEntry: (id: string) => ipcRenderer.invoke('clipboard:history-read', id),
    remove: (id: string) => ipcRenderer.invoke('clipboard:history-remove', id),
    clear: () => ipcRenderer.invoke('clipboard:history-clear')
  },
  onSpellMenu: subscribe('spell:menu'),
  spellReplace: (word: string, contentsId?: number | string) => ipcRenderer.invoke('spell:replace', word, contentsId),
  spellLearn: (word: string, contentsId?: number | string) => ipcRenderer.invoke('spell:learn', word, contentsId),
  spellCheckAll: (text: string, sessionId?: string | null) => ipcRenderer.invoke('spell:check-all', text, sessionId),
  registerFavicon: (url: string, pageUrl?: string) => ipcRenderer.invoke('favicon:register', url, pageUrl),
  notify: (note: { title: string; body: string; sessionId?: string | null; silent?: boolean }) => ipcRenderer.invoke('notify:show', note),
  onNotifyOpen: subscribe('notify:open'),
  askInChat: (text: string) => ipcRenderer.invoke('chat:ask', text),
  onAskInChat: subscribe('chat:ask'),
  onDownload: subscribe('browser:download'),
  onBrowserOpenTab: subscribe('browser:open-tab'),
  onLeaveQuestion: subscribe('browser:leave-question'),
  allowLeave: (contentsId: number, again?: boolean) => ipcRenderer.invoke('browser:leave-allow', contentsId, again === true),
  pageUnsaved: (contentsId: number) => ipcRenderer.invoke('browser:page-unsaved', contentsId),
  browserPrompts: {
    onDevicePrompt: subscribe('browser:device-prompt'),
    onDeviceUpdate: subscribe('browser:device-update'),
    onDeviceClosed: subscribe('browser:device-closed'),
    respondDevice: (id: string, deviceId: string | null) => ipcRenderer.invoke('browser:device-respond', id, deviceId),
    onPermissionPrompt: subscribe('browser:permission-prompt'),
    onPermissionClosed: subscribe('browser:permission-closed'),
    respondPermission: (id: string, decision: string) => ipcRenderer.invoke('browser:permission-respond', id, decision)
  },
  bookmarks: { importHtml: () => ipcRenderer.invoke('bookmarks:import-html') },
  /** Browser windows of their own: a canvas browser tab moves out (`open`, from any app window) and back (`dock`, from a browser window). */
  popout: {
    open: (tab: unknown, at?: { x: number; y: number }) => ipcRenderer.invoke('popout:open', tab ?? null, at),
    openWindow: (spec: unknown) => ipcRenderer.invoke('popout:open-window', spec),
    takeInit: () => ipcRenderer.invoke('popout:take-init'),
    layoutSnapshot: () => ipcRenderer.invoke('popout:layout-snapshot'),
    dock: (item: unknown) => ipcRenderer.invoke('popout:dock', item),
    onDocked: subscribe('popout:docked'),
    dragStart: (tab: unknown) => ipcRenderer.invoke('popout:drag-start', tab),
    dragCancel: () => ipcRenderer.invoke('popout:drag-cancel'),
    claimDrop: (tabId: string, insertIndex?: number) => ipcRenderer.invoke('popout:claim-drop', tabId, insertIndex),
    dropAt: (tab: unknown, opts?: { outside?: boolean; above?: boolean; singleTabPopout?: boolean }) => ipcRenderer.invoke('popout:drop-at', tab, opts),
    onReceiveTab: subscribe('popout:receive-tab'),
    onTabTransferred: subscribe('popout:tab-transferred'),
    // Revision 52: a browser window's tabs are still Hermes's. The window reports them; the Workstation window asks it to act on one.
    tabs: (list: unknown) => ipcRenderer.send('popout:tabs', list),
    allTabs: () => ipcRenderer.invoke('popout:tabs-all'),
    onTabs: subscribe('popout:tabs'),
    ask: (slot: string, request: unknown) => ipcRenderer.invoke('popout:ask', slot, request),
    onAsk: answering('popout:ask'),
    handoff: (pins: unknown, url: string) => ipcRenderer.invoke('popout:handoff', pins, url),
    onHandoff: answering('popout:handoff')
  },
  setDirtyCount: (count: number) => ipcRenderer.send('tabs:dirty-count', count),
  setWarmSessions: (list: Array<{ id: string; revision: number | null; generation: number | null; subscriptionId: string | null }>) => ipcRenderer.send('tabs:warm-sessions', list)
})

// Hermes settings: every read and write runs through main against the same local Hermes backend as Hermes Desktop.
contextBridge.exposeInMainWorld('settings', {
  load: (force?: boolean) => ipcRenderer.invoke('settings:load', force === true),
  set: (key: string, value: unknown) => ipcRenderer.invoke('settings:set', key, value),
  reset: (key: string) => ipcRenderer.invoke('settings:reset', key),
  exportConfig: () => ipcRenderer.invoke('settings:export'),
  importConfig: (config: Record<string, unknown>) => ipcRenderer.invoke('settings:import', config),
  resetAll: () => ipcRenderer.invoke('settings:reset-all'),
  envList: () => ipcRenderer.invoke('settings:env-list'),
  envSet: (name: string, value: string, providerSetup?: boolean) => ipcRenderer.invoke('settings:env-set', name, value, providerSetup === true),
  envDelete: (name: string) => ipcRenderer.invoke('settings:env-delete', name),
  voiceEngines: (force?: boolean) => ipcRenderer.invoke('settings:voice-engines', force === true),
  elevenlabsVoices: (force?: boolean) => ipcRenderer.invoke('settings:elevenlabs-voices', force === true),
  realProfile: () => ipcRenderer.invoke('settings:real-profile'),
  providerValidate: (key: string, value: string, apiKey?: string) => ipcRenderer.invoke('settings:provider-validate', key, value, apiKey),
  modelSet: (body: Record<string, unknown>) => ipcRenderer.invoke('settings:model-set', body),
  moaGet: () => ipcRenderer.invoke('settings:moa-get'),
  moaSave: (body: Record<string, unknown>) => ipcRenderer.invoke('settings:moa-save', body),
  delegationGet: () => ipcRenderer.invoke('settings:delegation-get'),
  delegationBackend: (backend: string) => ipcRenderer.invoke('settings:delegation-backend', backend),
  delegationModelMap: (routes: Record<string, unknown>) => ipcRenderer.invoke('settings:delegation-model-map', routes),
  oauthList: () => ipcRenderer.invoke('settings:oauth-list'),
  oauthStart: (providerId: string, account?: string) => ipcRenderer.invoke('settings:oauth-start', providerId, account),
  oauthPoll: (providerId: string, sessionId: string) => ipcRenderer.invoke('settings:oauth-poll', providerId, sessionId),
  oauthSubmit: (providerId: string, sessionId: string, code: string) => ipcRenderer.invoke('settings:oauth-submit', providerId, sessionId, code),
  oauthCancel: (providerId: string, sessionId: string) => ipcRenderer.invoke('settings:oauth-cancel', providerId, sessionId),
  oauthDisconnect: (providerId: string) => ipcRenderer.invoke('settings:oauth-disconnect', providerId),
  customEndpointsList: () => ipcRenderer.invoke('settings:custom-endpoints-list'),
  customEndpointsSave: (ep: Record<string, unknown>) => ipcRenderer.invoke('settings:custom-endpoints-save', ep),
  customEndpointsValidate: (ep: Record<string, unknown>) => ipcRenderer.invoke('settings:custom-endpoints-validate', ep),
  customEndpointsActivate: (id: string) => ipcRenderer.invoke('settings:custom-endpoints-activate', id),
  customEndpointsDelete: (id: string) => ipcRenderer.invoke('settings:custom-endpoints-delete', id),
  memoryStatus: () => ipcRenderer.invoke('settings:memory-status'),
  memoryProviderGet: (provider: string) => ipcRenderer.invoke('settings:memory-provider-get', provider),
  memoryProviderSave: (provider: string, values: Record<string, string>) => ipcRenderer.invoke('settings:memory-provider-save', provider, values),
  curatorGet: () => ipcRenderer.invoke('settings:curator-get'),
  curatorPause: (paused: boolean) => ipcRenderer.invoke('settings:curator-pause', paused),
  curatorRun: () => ipcRenderer.invoke('settings:curator-run'),
  archivedSessions: () => ipcRenderer.invoke('settings:sessions-archived'),
  sessionsEmptyCount: () => ipcRenderer.invoke('settings:sessions-empty-count'),
  sessionsEmptyDelete: () => ipcRenderer.invoke('settings:sessions-empty-delete'),
  memoryPending: () => ipcRenderer.invoke('settings:memory-pending'),
  memoryPendingApprove: (id: string, ids?: string[]) => ipcRenderer.invoke('settings:memory-pending-approve', id, ids),
  memoryPendingDiscard: (id: string, ids?: string[]) => ipcRenderer.invoke('settings:memory-pending-discard', id, ids),
  oauthAccounts: (providerId: string) => ipcRenderer.invoke('settings:oauth-accounts', providerId),
  oauthAccountRemove: (providerId: string, entryId: string) => ipcRenderer.invoke('settings:oauth-account-remove', providerId, entryId),
  about: () => ipcRenderer.invoke('about:info')
})

contextBridge.exposeInMainWorld('artifacts', {
  list: () => ipcRenderer.invoke('artifacts:list'),
  thumb: (path: string) => ipcRenderer.invoke('artifacts:thumb', path)
})

contextBridge.exposeInMainWorld('sessionSearch', {
  find: (query: string) => ipcRenderer.invoke('sessions:search', query),
  older: (offset: number) => ipcRenderer.invoke('sessions:older', offset)
})

contextBridge.exposeInMainWorld('instances', {
  list: (force?: boolean) => ipcRenderer.invoke('instances:list', force === true),
  select: (id: string) => ipcRenderer.invoke('instances:select', id),
  wake: (id: string) => ipcRenderer.invoke('instances:wake', id),
  quickSend: (id: string, message: string) => ipcRenderer.invoke('instances:quick-send', id, message),
  onChanged: subscribe('instances:changed')
})

contextBridge.exposeInMainWorld('rapidAsk', {
  load: () => ipcRenderer.invoke('rapid-ask:load'),
  saveSettings: (patch: Record<string, unknown>) => ipcRenderer.invoke('rapid-ask:save-settings', patch),
  createTab: (opts?: Record<string, unknown>) => ipcRenderer.invoke('rapid-ask:create-tab', opts),
  selectTab: (tabId: string) => ipcRenderer.invoke('rapid-ask:select-tab', tabId),
  renameTab: (tabId: string, title: string) => ipcRenderer.invoke('rapid-ask:rename-tab', tabId, title),
  updateTabModel: (tabId: string, model: string, effort?: string) => ipcRenderer.invoke('rapid-ask:update-tab-model', tabId, model, effort),
  clearTab: (tabId: string) => ipcRenderer.invoke('rapid-ask:clear-tab', tabId),
  deleteTab: (tabId: string) => ipcRenderer.invoke('rapid-ask:delete-tab', tabId),
  send: (req: Record<string, unknown>) => ipcRenderer.invoke('rapid-ask:send', req),
  cancel: (tabId: string) => ipcRenderer.invoke('rapid-ask:cancel', tabId),
  onDelta: subscribe('rapid-ask:delta'),
  onState: subscribe('rapid-ask:state')
})

contextBridge.exposeInMainWorld('capabilities', {
  skills: () => ipcRenderer.invoke('cap:skills'),
  skillContent: (name: string) => ipcRenderer.invoke('cap:skill-content', name),
  skillToggle: (name: string, enabled: boolean) => ipcRenderer.invoke('cap:skill-toggle', name, enabled),
  skillLock: (name: string, locked: boolean) => ipcRenderer.invoke('cap:skill-lock', name, locked),
  skillsOfficial: () => ipcRenderer.invoke('cap:skills-official'),
  skillsSearch: (query: string, source?: string) => ipcRenderer.invoke('cap:skills-search', query, source),
  skillsInstall: (identifier: string) => ipcRenderer.invoke('cap:skills-install', identifier),
  skillsUninstall: (name: string) => ipcRenderer.invoke('cap:skills-uninstall', name),
  skillsUpdate: () => ipcRenderer.invoke('cap:skills-update'),
  actionStatus: (id: string) => ipcRenderer.invoke('cap:action-status', id),
  toolsets: () => ipcRenderer.invoke('cap:toolsets'),
  toolsetToggle: (name: string, enabled: boolean) => ipcRenderer.invoke('cap:toolset-toggle', name, enabled),
  mcpList: () => ipcRenderer.invoke('cap:mcp-list'),
  mcpToggle: (name: string, enabled: boolean) => ipcRenderer.invoke('cap:mcp-toggle', name, enabled),
  mcpTest: (name: string, refresh?: boolean) => ipcRenderer.invoke('cap:mcp-test', name, refresh === true),
  mcpAdd: (body: Record<string, unknown>) => ipcRenderer.invoke('cap:mcp-add', body),
  mcpRemove: (name: string) => ipcRenderer.invoke('cap:mcp-remove', name),
  mcpAuth: (name: string) => ipcRenderer.invoke('cap:mcp-auth', name),
  mcpSignOut: (name: string) => ipcRenderer.invoke('cap:mcp-sign-out', name),
  pluginsHub: () => ipcRenderer.invoke('cap:plugins-hub'),
  pluginToggle: (key: string, enabled: boolean) => ipcRenderer.invoke('cap:plugin-toggle', key, enabled),
  pluginsCatalog: () => ipcRenderer.invoke('cap:plugins-catalog'),
  pluginsInstall: (body: Record<string, unknown>) => ipcRenderer.invoke('cap:plugins-install', body),
  pluginsUpdate: (name: string, opts?: { accept_capabilities?: boolean; force?: boolean }) => ipcRenderer.invoke('cap:plugins-update', name, opts),
  pluginsUpdateAll: () => ipcRenderer.invoke('cap:plugins-update-all'),
  pluginsRemove: (name: string) => ipcRenderer.invoke('cap:plugins-remove', name),
  pluginsAutoUpdateGet: () => ipcRenderer.invoke('cap:plugins-auto-update-get'),
  pluginsAutoUpdateSet: (body: Record<string, unknown>) => ipcRenderer.invoke('cap:plugins-auto-update-set', body),
  pluginsRescan: () => ipcRenderer.invoke('cap:plugins-rescan'),
  mcpTools: (name: string, filter: Record<string, unknown>) => ipcRenderer.invoke('cap:mcp-tools', name, filter),
  skillsUpdates: () => ipcRenderer.invoke('cap:skills-updates'),
  skillsUpdateOne: (name: string) => ipcRenderer.invoke('cap:skills-update-one', name)
})

contextBridge.exposeInMainWorld('plugins', {
  status: (force?: boolean) => ipcRenderer.invoke('plugins:status', force === true),
  manifests: (force?: boolean) => ipcRenderer.invoke('plugins:manifests', force === true),
  rest: (pluginId: string, path: string, opts?: { method?: string; body?: unknown; timeoutMs?: number }) =>
    ipcRenderer.invoke('plugins:rest', pluginId, path, opts)
})

contextBridge.exposeInMainWorld('modelLab', {
  telemetry: (days?: number, force?: boolean) => ipcRenderer.invoke('model-lab:telemetry', days, force === true),
  allowed: () => ipcRenderer.invoke('model-lab:allowed'),
  benchmarks: (models: string[], force?: boolean) => ipcRenderer.invoke('model-lab:benchmarks', models, force === true),
  run: (req: unknown) => ipcRenderer.invoke('model-lab:run', req),
  cancel: (runId: string) => ipcRenderer.invoke('model-lab:cancel', runId),
  saveRun: (run: unknown) => ipcRenderer.invoke('model-lab:save-run', run),
  runs: () => ipcRenderer.invoke('model-lab:runs'),
  openRun: (id: string) => ipcRenderer.invoke('model-lab:open-run', id),
  trashRun: (id: string) => ipcRenderer.invoke('model-lab:trash-run', id),
  onDelta: subscribe('model-lab:delta')
})

contextBridge.exposeInMainWorld('vaultClip', {
  save: (input: unknown) => ipcRenderer.invoke('vault:clip', input),
  onClipped: subscribe('vault:clipped')
})

contextBridge.exposeInMainWorld('graph', {
  scan: () => ipcRenderer.invoke('graph:scan'),
  health: () => ipcRenderer.invoke('graph:health')
})

contextBridge.exposeInMainWorld('fx', {
  places: () => ipcRenderer.invoke('fx:places'),
  list: (path: string) => ipcRenderer.invoke('fx:list', path),
  stamp: (path: string) => ipcRenderer.invoke('fx:stamp', path),
  search: (id: string, root: string, query: string, all: boolean) => ipcRenderer.invoke('fx:search', id, root, query, all),
  stopSearch: (id: string) => ipcRenderer.send('fx:stop-search', id),
  onFound: (listener: (id: string, found: unknown) => void) => { const on = (_e: unknown, id: string, found: unknown) => listener(id, found); ipcRenderer.on('fx:found', on); return () => { ipcRenderer.off('fx:found', on) } },
  size: (id: string, path: string) => ipcRenderer.invoke('fx:size', id, path),
  peek: (path: string) => ipcRenderer.invoke('fx:peek', path),
  mini: (path: string) => ipcRenderer.invoke('fx:mini', path),
  transfer: (id: string, kind: string, paths: string[], toDir: string, conflict: string) => ipcRenderer.invoke('fx:transfer', id, kind, paths, toDir, conflict),
  stopTransfer: (id: string) => ipcRenderer.send('fx:stop-transfer', id),
  onProgress: subscribe('fx:progress'),
  rename: (path: string, name: string) => ipcRenderer.invoke('fx:rename', path, name),
  create: (dir: string, kind: string, name: string) => ipcRenderer.invoke('fx:create', dir, kind, name),
  trash: (paths: string[]) => ipcRenderer.invoke('fx:trash', paths),
  undo: () => ipcRenderer.invoke('fx:undo'),
  copy: (paths: string[], cut: boolean) => ipcRenderer.invoke('fx:copy', paths, cut),
  clipboard: () => ipcRenderer.invoke('fx:clipboard'),
  drag: (paths: string[]) => ipcRenderer.send('fx:drag', paths),
  open: (path: string) => ipcRenderer.invoke('fx:open', path),
  openWith: (path: string) => ipcRenderer.invoke('fx:open-with', path),
  menu: (paths: string[]) => ipcRenderer.invoke('fx:menu', paths),
  runMenu: (token: string, item: number) => ipcRenderer.invoke('fx:menu-run', token, item),
  properties: (paths: string[]) => ipcRenderer.invoke('fx:properties', paths),
  extract: (id: string, path: string, dir?: string) => ipcRenderer.invoke('fx:extract', id, path, dir),
  compress: (id: string, paths: string[]) => ipcRenderer.invoke('fx:compress', id, paths),
  bytes: (path: string) => ipcRenderer.invoke('fx:bytes', path),
  saveImage: (source: string, ext: string, bytes: Uint8Array, cropped?: boolean) => ipcRenderer.invoke('fx:save-image', source, ext, bytes, cropped === true),
  check: (changes: unknown) => ipcRenderer.invoke('fx:check', changes),
  apply: (id: string, changes: unknown) => ipcRenderer.invoke('fx:apply', id, changes),
  idle: () => ipcRenderer.send('fx:idle')
})
contextBridge.exposeInMainWorld('files', {
  read: (path: string) => ipcRenderer.invoke('file:read', path),
  preview: (path: string, mode?: 'preview' | 'full') => ipcRenderer.invoke('file:preview', path, mode),
  write: (path: string, text: string, force = false, base?: number) => ipcRenderer.invoke('file:write', path, text, force, base),
  writeDocx: (path: string, baseMtimeMs: number, ops: unknown[], force = false) => ipcRenderer.invoke('file:write-docx', path, baseMtimeMs, ops, force),
  writeXlsx: (path: string, baseMtimeMs: number, sheets: unknown[], force = false) => ipcRenderer.invoke('file:write-xlsx', path, baseMtimeMs, sheets, force),
  copyImage: (path: string) => ipcRenderer.invoke('file:copy-image', path),
  pdfReady: (contentsId: number) => ipcRenderer.invoke('file:pdf-ready', contentsId),
  reveal: (path: string) => ipcRenderer.invoke('file:reveal', path),
  openDownloads: () => ipcRenderer.invoke('file:open-downloads'),
  revealInWindows: (path: string) => ipcRenderer.invoke('file:reveal-windows', path),
  onReveal: subscribe('fx:show'),
  onPick: subscribe('pick:ask'),
  onPickWithdrawn: subscribe('pick:cancel'),
  onPickNote: subscribe('pick:note'),
  pickShown: (id: string) => ipcRenderer.send('pick:shown', id),
  pickDone: (id: string, answer: unknown) => ipcRenderer.invoke('pick:done', id, answer),
  copyFile: (path: string) => ipcRenderer.invoke('file:copy-file', path),
  saveCopy: (path: string) => ipcRenderer.invoke('file:save-copy', path),
  openExternal: (path: string) => ipcRenderer.invoke('file:open-external', path),
  saveText: (name: string, variants: Record<string, string>) => ipcRenderer.invoke('file:save-text', name, variants),
  pick: (kinds?: string[]) => ipcRenderer.invoke('file:pick', kinds),
  pickDirectory: () => ipcRenderer.invoke('file:pick-directory'),
  onHandedOver: subscribe('file:handed-over'),
  handedOver: () => ipcRenderer.invoke('file:handed-over'),
  types: () => ipcRenderer.invoke('file-types:get'),
  setTypes: (on: boolean) => ipcRenderer.invoke('file-types:set', on),
  chooseTypes: () => ipcRenderer.invoke('file-types:choose')
})

// The tab bridge: main asks the window for tab state and actions and gets one answer back (see src/main/tabBridge.ts).
contextBridge.exposeInMainWorld('tabs', {
  onRequest: (handler: (request: { id: string; action: string; args?: Record<string, unknown> }) => Promise<unknown>) => {
    const listener = async (_event: unknown, request: { id: string; action: string; args?: Record<string, unknown> }) => {
      let reply: unknown
      try { reply = { ok: true, result: await handler(request) } } catch (error) { reply = { ok: false, error: String((error as Error)?.message ?? error) } }
      ipcRenderer.send('bridge:reply', request.id, reply)
    }
    ipcRenderer.on('bridge:request', listener)
    return () => { ipcRenderer.removeListener('bridge:request', listener) }
  }
})

// Terminal tabs: the shell runs in main (src/main/terminal.ts); the window sends keys and receives what the shell prints.
contextBridge.exposeInMainWorld('term', {
  start: (id: string, cols: number, rows: number, cwd?: string) => ipcRenderer.invoke('term:start', id, cols, rows, cwd),
  input: (id: string, data: string) => ipcRenderer.send('term:input', id, data),
  resize: (id: string, cols: number, rows: number) => ipcRenderer.send('term:resize', id, cols, rows),
  kill: (id: string) => ipcRenderer.send('term:kill', id),
  onData: subscribe('term:data'),
  onExit: subscribe('term:exit')
})

// Maintenance and backend controls: main runs Hermes's own commands from a fixed list (src/main/ops.ts).
contextBridge.exposeInMainWorld('ops', {
  state: () => ipcRenderer.invoke('ops:state'),
  run: (id: string, target?: string) => ipcRenderer.invoke('ops:run', id, target),
  updateBranches: () => ipcRenderer.invoke('ops:update-branches'),
  saveChannel: (channel: string) => ipcRenderer.invoke('ops:save-channel', channel),
  stop: () => ipcRenderer.invoke('ops:stop'),
  onLine: subscribe('ops:line'),
  onDone: subscribe('ops:done'),
  status: (force?: boolean) => ipcRenderer.invoke('backend:status', force === true),
  pulse: () => ipcRenderer.invoke('ops:pulse'),
  reconnect: () => ipcRenderer.invoke('backend:reconnect'),
  update: (options: { closeDesktop: boolean; target: string; rollback: boolean; runDoctor?: boolean; stopWork?: boolean }) => ipcRenderer.invoke('update:start', options),
  updateWork: () => ipcRenderer.invoke('update:work'),
  updateGate: () => ipcRenderer.invoke('update:gate'),
  updateCancel: () => ipcRenderer.invoke('update:cancel'),
  onUpdateGate: subscribe('update:gate-changed'),
  onUpdateEnded: subscribe('update:ended'),
  postUpdate: () => ipcRenderer.invoke('ops:post-update'),
  cronRun: (jobId: string) => ipcRenderer.invoke('cron:run', jobId),
  cronRunning: () => ipcRenderer.invoke('cron:running'),
  cronCancel: (jobId: string) => ipcRenderer.invoke('cron:cancel', jobId),
  cronLive: () => ipcRenderer.invoke('cron:live'),
  cronJob: (jobId: string) => ipcRenderer.invoke('cron:job', jobId),
  cronUpdate: (jobId: string, updates: Record<string, unknown>) => ipcRenderer.invoke('cron:update', jobId, updates),
  cronCreate: (job: Record<string, unknown>) => ipcRenderer.invoke('cron:create', job),
  cronRuns: (jobId: string) => ipcRenderer.invoke('cron:runs', jobId),
  cronUndo: (jobId: string, sessionId: string) => ipcRenderer.invoke('cron:undo', jobId, sessionId),
  cronTargets: () => ipcRenderer.invoke('cron:targets'),
  onCronDone: subscribe('cron:done'),
  updateCheck: (force?: boolean) => ipcRenderer.invoke('ops:update-check', force === true),
  workstationUpdateCheck: () => ipcRenderer.invoke('ops:workstation-update-check'),
  gatewayRestart: () => ipcRenderer.invoke('ops:gateway-restart'),
  gatewayStart: () => ipcRenderer.invoke('ops:gateway-start'),
  gatewayStop: () => ipcRenderer.invoke('ops:gateway-stop'),
  analyticsUsage: (days?: number) => ipcRenderer.invoke('ops:analytics-usage', days),
  analyticsModels: (days?: number) => ipcRenderer.invoke('ops:analytics-models', days),
  profilesList: () => ipcRenderer.invoke('ops:profiles-list'),
  profileActivate: (name: string) => ipcRenderer.invoke('ops:profile-activate', name),
  checkpointsList: () => ipcRenderer.invoke('ops:checkpoints-list'),
  checkpointsPrune: () => ipcRenderer.invoke('ops:checkpoints-prune'),
  snapshotBackup: () => ipcRenderer.invoke('ops:snapshot-backup'),
  backupDownload: (archive: string) => ipcRenderer.invoke('ops:backup-download', archive),
  systemResources: () => ipcRenderer.invoke('sys:resources'),
  profilesCreate: (body: Record<string, unknown>) => ipcRenderer.invoke('ops:profile-create', body),
  profilesRename: (name: string, newName: string) => ipcRenderer.invoke('ops:profile-rename', name, newName),
  profilesDelete: (name: string) => ipcRenderer.invoke('ops:profile-delete', name),
  messagingPlatforms: () => ipcRenderer.invoke('ops:messaging-platforms'),
  messagingPlatformSave: (platformId: string, body: Record<string, unknown>) => ipcRenderer.invoke('ops:messaging-platform-save', platformId, body),
  messagingPlatformTest: (platformId: string) => ipcRenderer.invoke('ops:messaging-platform-test', platformId),
  messagingInstall: (name: string) => ipcRenderer.invoke('ops:messaging-install', name),
  pairingList: () => ipcRenderer.invoke('ops:pairing-list'),
  pairingApprove: (platform: string, requestId: string) => ipcRenderer.invoke('ops:pairing-approve', platform, requestId),
  pairingRevoke: (platform: string, userId: string) => ipcRenderer.invoke('ops:pairing-revoke', platform, userId),
  webhooksList: () => ipcRenderer.invoke('ops:webhooks-list'),
  webhooksEnable: () => ipcRenderer.invoke('ops:webhooks-enable'),
  webhooksCreate: (body: Record<string, unknown>) => ipcRenderer.invoke('ops:webhooks-create', body),
  webhooksToggle: (name: string, enabled: boolean) => ipcRenderer.invoke('ops:webhooks-toggle', name, enabled),
  webhooksDelete: (name: string) => ipcRenderer.invoke('ops:webhooks-delete', name),
  cronBlueprints: () => ipcRenderer.invoke('cron:blueprints'),
  cronBlueprintCreate: (input: { blueprint: string; values: Record<string, string> }) => ipcRenderer.invoke('cron:blueprint-create', input)
})

// Dictation, streaming PCM TTS and narration: main talks to Hermes's local audio routes (tickets stay in main).
contextBridge.exposeInMainWorld('voice', {
  warm: (force?: boolean) => ipcRenderer.invoke('voice:warm', force === true),
  releaseLease: () => ipcRenderer.invoke('voice:release-lease'),
  transcribe: (audio: ArrayBuffer, mime: string) => ipcRenderer.invoke('voice:transcribe', audio, mime),
  speak: (text: string) => ipcRenderer.invoke('voice:speak', text),
  speakCached: (text: string) => ipcRenderer.invoke('voice:speak-cached', text),
  quickAnswer: (input: import('../shared/types').VoiceQuickAnswerRequest) => ipcRenderer.invoke('voice:quick-answer', input),
  resolveIntent: (input: import('../shared/voiceControl').VoiceIntentRequest) => ipcRenderer.invoke('voice:resolve-intent', input),
  streamStart: () => ipcRenderer.invoke('voice:stream-start'),
  streamSend: (streamId: string, frame: { text?: string; done?: boolean }) => ipcRenderer.invoke('voice:stream-send', streamId, frame),
  streamStop: (streamId: string) => ipcRenderer.invoke('voice:stream-stop', streamId),
  onStreamEvent: subscribe('voice:stream-event'),
  narrate: (input: import('../shared/types').VoiceNarrateRequest) => ipcRenderer.invoke('voice:narrate', input),
  listenStart: (purpose: 'dictation' | 'conversation', sampleRate: number) => ipcRenderer.invoke('voice:listen-start', purpose, sampleRate),
  listenAudio: (listenId: string, chunk: ArrayBuffer) => ipcRenderer.invoke('voice:listen-audio', listenId, chunk),
  listenStop: (listenId: string) => ipcRenderer.invoke('voice:listen-stop', listenId),
  listenCancel: (listenId: string) => ipcRenderer.invoke('voice:listen-cancel', listenId),
  onListenEvent: subscribe('voice:listen-event')
})

// Fast Left Alt Voice Control: Win32 native controls, global Left Alt forwarding, and unfocused HUD.
contextBridge.exposeInMainWorld('voiceControl', {
  setOptions: (opts: { globalAlt: boolean; ticketIdleMs: number }) => ipcRenderer.invoke('voice-control:options', opts),
  onPttKey: subscribe('voice-control:ptt'),
  windowsAct: (req: import('../shared/types').WindowsActionRequest) => ipcRenderer.invoke('voice-control:windows-act', req),
  hudUpdate: (payload: { visible: boolean; mode?: 'listening' | 'result' | 'clarify' | 'quick'; title?: string; subtitle?: string; badge?: string }) => ipcRenderer.invoke('voice-control:hud', payload),
  trace: (entry: import('../shared/voiceControl').VoiceTimingTrace | { clear: true }) => ipcRenderer.invoke('voice-control:trace', entry)
})

// The Project tab: a folder listing and the git working tree, done by main with fixed arguments.
contextBridge.exposeInMainWorld('project', {
  list: (dir: string) => ipcRenderer.invoke('project:list', dir),
  status: (root: string, scope: string, base?: string) => ipcRenderer.invoke('project:status', root, scope, base),
  head: (root: string) => ipcRenderer.invoke('project:head', root),
  untrackedDiff: (root: string, path: string) => ipcRenderer.invoke('project:untracked-diff', root, path),
  stage: (root: string, path: string | null) => ipcRenderer.invoke('project:stage', root, path),
  unstage: (root: string, path: string | null) => ipcRenderer.invoke('project:unstage', root, path),
  discard: (root: string, path: string) => ipcRenderer.invoke('project:discard', root, path),
  discardAll: (root: string, group: string, shown: string[]) => ipcRenderer.invoke('project:discard-all', root, group, shown),
  rename: (root: string, path: string, newName: string) => ipcRenderer.invoke('project:rename', root, path, newName),
  move: (root: string, path: string, toDir: string) => ipcRenderer.invoke('project:move', root, path, toDir),
  trash: (root: string, path: string) => ipcRenderer.invoke('project:trash', root, path),
  message: (root: string, previous: string, sessionId: string | null) => ipcRenderer.invoke('project:message', root, previous, sessionId),
  commit: (root: string, message: string) => ipcRenderer.invoke('project:commit', root, message),
  push: (root: string) => ipcRenderer.invoke('project:push', root),
  pr: (root: string, create: boolean) => ipcRenderer.invoke('project:pr', root, create)
})

// The right-click menu of a browser tab's page: main sends what it recorded, the window answers with an action id (never an address).
contextBridge.exposeInMainWorld('pageMenu', {
  onMenu: subscribe('page:menu'),
  act: (contentsId: number, actionId: string) => ipcRenderer.invoke('page:menu-action', contentsId, actionId),
  dismiss: () => ipcRenderer.send('page-menu-popup:dismiss'),
  onPopupShow: subscribe('page-menu-popup:show'),
  onPopupHide: subscribe('page-menu-popup:hide'),
  popupPick: (token: number, actionId: string) => ipcRenderer.invoke('page-menu-popup:pick', token, actionId),
  popupSize: (token: number, height: number) => ipcRenderer.send('page-menu-popup:size', token, height),
  popupReady: () => ipcRenderer.send('page-menu-popup:ready')
})

// Popups in windows of their own (src/main/floats.ts): the page opens and draws them, main shows, moves and closes them.
contextBridge.exposeInMainWorld('floats', {
  act: (name: string, verb: string) => ipcRenderer.send('float:act', name, verb),
  onEvent: subscribe('float:event'),
  onShortcut: subscribe('float:shortcut')
})

contextBridge.exposeInMainWorld('viewportKeys', {
  onShortcut: subscribe('viewport:shortcut')
})

// Workflow recording: main attaches in-process CDP to one canvas <webview> tab and writes masked v1 JSON under userData.
contextBridge.exposeInMainWorld('workflowRecord', {
  start: (contentsId: number) => ipcRenderer.invoke('record:start', contentsId),
  stop: () => ipcRenderer.invoke('record:stop'),
  status: () => ipcRenderer.invoke('record:status'),
  onStep: subscribe('record:step'),
  onEnded: subscribe('record:ended')
})

// Stream Deck bridge: main owns the loopback WebSocket to the local Stream Deck bridge; the window sends metadata and runs the four deck keys.
contextBridge.exposeInMainWorld('streamdeck', {
  sendState: (state: unknown) => ipcRenderer.send('sd:state', state),
  status: () => ipcRenderer.invoke('sd:status'),
  onStatus: subscribe('sd:status'),
  onCommand: (handler: (cmd: string) => Promise<{ ok: boolean; reason?: string }>) => {
    const listener = async (_event: unknown, req: { id: string; cmd: string }) => {
      let ack: { ok: boolean; reason?: string }
      try { ack = await handler(req.cmd) } catch (error) { ack = { ok: false, reason: String((error as Error)?.message ?? error) } }
      ipcRenderer.send('sd:ack', req.id, ack)
    }
    ipcRenderer.on('sd:command', listener)
    return () => { ipcRenderer.removeListener('sd:command', listener) }
  }
})

// Kanban workbench: authenticated local REST + live WS events over /api/plugins/kanban/*.
contextBridge.exposeInMainWorld('kanban', {
  board: (board?: string, includeArchived?: boolean) => ipcRenderer.invoke('kanban:board', board, includeArchived),
  task: (taskId: string, board?: string) => ipcRenderer.invoke('kanban:task', taskId, board),
  createTask: (input: unknown, board?: string) => ipcRenderer.invoke('kanban:task-create', input, board),
  patchTask: (taskId: string, patch: unknown, board?: string) => ipcRenderer.invoke('kanban:task-patch', taskId, patch, board),
  deleteTask: (taskId: string, board?: string) => ipcRenderer.invoke('kanban:task-delete', taskId, board),
  addComment: (taskId: string, body: string, board?: string) => ipcRenderer.invoke('kanban:comment-add', taskId, body, board),
  addLink: (parentId: string, childId: string, board?: string) => ipcRenderer.invoke('kanban:link-add', parentId, childId, board),
  deleteLink: (parentId: string, childId: string, board?: string) => ipcRenderer.invoke('kanban:link-delete', parentId, childId, board),
  reclaimTask: (taskId: string, reason?: string, board?: string) => ipcRenderer.invoke('kanban:task-reclaim', taskId, reason, board),
  reassignTask: (taskId: string, assignee: string | null, opts?: unknown, board?: string) => ipcRenderer.invoke('kanban:task-reassign', taskId, assignee, opts, board),
  specifyTask: (taskId: string, board?: string) => ipcRenderer.invoke('kanban:task-specify', taskId, board),
  decomposeTask: (taskId: string, board?: string) => ipcRenderer.invoke('kanban:task-decompose', taskId, board),
  estimateNew: (input: unknown) => ipcRenderer.invoke('kanban:estimate-new', input),
  estimateTask: (taskId: string, board?: string) => ipcRenderer.invoke('kanban:task-estimate', taskId, board),
  taskLog: (taskId: string, tail?: number, board?: string) => ipcRenderer.invoke('kanban:task-log', taskId, tail, board),
  dispatch: (opts?: unknown, board?: string) => ipcRenderer.invoke('kanban:dispatch', opts, board),
  diagnostics: (board?: string) => ipcRenderer.invoke('kanban:diagnostics', board),
  activeWorkers: (board?: string) => ipcRenderer.invoke('kanban:workers-active', board),
  inspectRun: (runId: number | string, board?: string) => ipcRenderer.invoke('kanban:run-inspect', runId, board),
  terminateRun: (runId: number | string, reason?: string, board?: string) => ipcRenderer.invoke('kanban:run-terminate', runId, reason, board),
  boards: () => ipcRenderer.invoke('kanban:boards'),
  createBoard: (input: unknown) => ipcRenderer.invoke('kanban:board-create', input),
  updateBoard: (slug: string, patch: unknown) => ipcRenderer.invoke('kanban:board-update', slug, patch),
  deleteBoard: (slug: string) => ipcRenderer.invoke('kanban:board-delete', slug),
  exportBoard: (slug: string, suggestedName?: string) => ipcRenderer.invoke('kanban:board-export', slug, suggestedName),
  importBoard: () => ipcRenderer.invoke('kanban:board-import'),
  profiles: () => ipcRenderer.invoke('kanban:profiles'),
  describeProfile: (profileName: string, description: string) => ipcRenderer.invoke('kanban:profile-describe', profileName, description),
  autoDescribeProfile: (profileName: string, overwrite?: boolean) => ipcRenderer.invoke('kanban:profile-describe-auto', profileName, overwrite),
  projects: () => ipcRenderer.invoke('kanban:projects'),
  getOrchestration: () => ipcRenderer.invoke('kanban:orchestration-get'),
  setOrchestration: (settings: unknown) => ipcRenderer.invoke('kanban:orchestration-set', settings),
  homeChannels: (taskId?: string, board?: string) => ipcRenderer.invoke('kanban:home-channels', taskId, board),
  setHomeSubscribe: (taskId: string, platform: string, subscribe: boolean, board?: string) => ipcRenderer.invoke('kanban:home-subscribe', taskId, platform, subscribe, board),
  uploadAttachment: (taskId: string, board?: string) => ipcRenderer.invoke('kanban:attachment-upload', taskId, board),
  deleteAttachment: (attachmentId: number | string, board?: string) => ipcRenderer.invoke('kanban:attachment-delete', attachmentId, board),
  saveAttachment: (attachmentId: number | string, suggestedName: string, board?: string) => ipcRenderer.invoke('kanban:attachment-save', attachmentId, suggestedName, board),
  streamStart: (board?: string, since?: number) => ipcRenderer.invoke('kanban:stream-start', board, since),
  onEvent: subscribe('kanban:event'),
})
