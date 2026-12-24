/**
 * Direct in-process Windows 11 native control, DPI-correct 4-monitor window placement, app launch (fixed paths, else the Start menu's own list),
 * unfocused-only Global Left Alt detection, and click-through transparent Global HUD.
 *
 * Win32 FFI input, foreground-process lookup, keyboard takeover checks, and fixed-path/UWP app launching
 * are adapted from Opensky (MIT License, Copyright (c) 2026 Saad Kamal and Opensky contributors).
 */
import { app, BrowserWindow, screen, type IpcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { appendFileSync, existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, win32 as winPath } from 'node:path'
import type { VoicePttEvent, WindowsActionRequest, WindowsActionResult } from '../shared/types'
import { fixedAppOf, matchInstalledApp } from '../shared/voiceControl'
import { showInExplorer } from './picker'
import { setTicketIdleMs, TICKET_IDLE_MS } from './hermesHttp'

export interface DisplayWorkArea {
  id: number
  primary: boolean
  workArea: { x: number; y: number; width: number; height: number }
}

/** Picks the target display work area relative to a window's center across multi-monitor setups (same coordinate space for both inputs). */
export function pickRelativeDisplay(
  displays: readonly DisplayWorkArea[],
  center: { x: number; y: number },
  direction: 'left' | 'right' | 'top' | 'bottom' | 'main'
): DisplayWorkArea | null {
  if (!displays.length) return null
  if (direction === 'main') return displays.find(d => d.primary) ?? displays[0]
  const midOf = (d: DisplayWorkArea) => ({
    x: d.workArea.x + d.workArea.width / 2,
    y: d.workArea.y + d.workArea.height / 2
  })
  const current = displays.find(
    d => center.x >= d.workArea.x && center.x <= d.workArea.x + d.workArea.width && center.y >= d.workArea.y && center.y <= d.workArea.y + d.workArea.height
  )
  const origin = current ? midOf(current) : center
  const others = displays.filter(d => d !== current)
  const candidates = others.filter(d => {
    const m = midOf(d)
    if (direction === 'left') return m.x < origin.x - 40
    if (direction === 'right') return m.x > origin.x + 40
    if (direction === 'top') return m.y < origin.y - 40
    return m.y > origin.y + 40
  })
  if (!candidates.length) return null
  return candidates.sort((a, b) => {
    const ma = midOf(a), mb = midOf(b)
    return Math.hypot(ma.x - origin.x, ma.y - origin.y) - Math.hypot(mb.x - origin.x, mb.y - origin.y)
  })[0]
}

/** Pure helper filtering `before-input-event` for bare Left Alt hold/release without colliding with Alt+Tab / Alt+Left / Alt+<key> or blur. */
export function createAltForwarder(
  info: { source: 'main' | 'webview' | 'popout'; slot?: string | null; contentsId?: number | null },
  emit: (ev: VoicePttEvent) => void
) {
  let held = false
  let cancelled = false
  const cancel = () => {
    if (held && !cancelled) emit({ type: 'cancel', ...info })
    held = false
    cancelled = false
  }
  const handle = (input: { type: string; code?: string; key?: string; control?: boolean; shift?: boolean; meta?: boolean; isAutoRepeat?: boolean }) => {
    if (input.type === 'keyDown') {
      if (input.code === 'AltLeft') {
        if (input.isAutoRepeat) return
        if (input.control || input.shift || input.meta) { cancel(); return }
        held = true
        cancelled = false
        emit({ type: 'down', ...info })
        return
      }
      if (held && !cancelled) {
        cancelled = true
        emit({ type: 'cancel', ...info })
      }
      return
    }
    if (input.type === 'keyUp' && input.code === 'AltLeft') {
      if (held && !cancelled) emit({ type: 'up', ...info })
      held = false
      cancelled = false
    }
  }
  return Object.assign(handle, { cancel })
}

/** Attaches Left Alt `before-input-event` forwarding plus `blur` cancellation to a BrowserWindow or `<webview>` WebContents. */
export function attachPttForwarder(
  contents: WebContents,
  info: { source: 'main' | 'webview' | 'popout'; slot?: string | null; contentsId?: number | null },
  emit: (ev: VoicePttEvent) => void,
  ownerWindow?: BrowserWindow
): () => void {
  const forwarder = createAltForwarder(info, emit)
  const onInput = (_event: Electron.Event, input: Electron.Input) => forwarder(input)
  const onBlur = () => forwarder.cancel()
  contents.on('before-input-event', onInput)
  contents.on('blur', onBlur)
  ownerWindow?.on('blur', onBlur)
  return () => {
    forwarder.cancel()
    if (!contents.isDestroyed()) {
      contents.removeListener('before-input-event', onInput)
      contents.removeListener('blur', onBlur)
    }
    if (ownerWindow && !ownerWindow.isDestroyed()) ownerWindow.removeListener('blur', onBlur)
  }
}

// --- Lazy Win32 koffi FFI binding (loaded once in-process, zero shell spawn on the hot path) ---
interface Win32Driver {
  active(): unknown
  focus(hwnd: unknown): number
  showWindow(hwnd: unknown, cmd: number): number
  setWindowPos(hwnd: unknown, after: unknown, x: number, y: number, cx: number, cy: number, flags: number): number
  getWindowRect(hwnd: unknown): { left: number; top: number; right: number; bottom: number } | null
  frontInfo(): { hwnd: unknown; processName: string; title: string } | null
  listVisibleWindows(includeMinimized?: boolean): Array<{ hwnd: unknown; processName: string; title: string; rect: { left: number; top: number; right: number; bottom: number } }>
  iconic(hwnd: unknown): boolean
  /** Asks the window to close as its own X button does (the app may still ask about unsaved work). */
  close(hwnd: unknown): void
  mediaKey(vk: number): void
  held(vk: number): number
  anyOtherKeyDown(): boolean
  scroll(dy: number): void
  type(value: string): void
  pressSafe(chord: 'ctrl+c' | 'ctrl+v' | 'ctrl+a' | 'alt+tab'): void
  packageRegistered(family: string): boolean
}

let cachedDriver: Win32Driver | null | undefined

const SAFE_CHORDS: Record<'ctrl+c' | 'ctrl+v' | 'ctrl+a' | 'alt+tab', readonly number[]> = {
  'ctrl+c': [17, 67],
  'ctrl+v': [17, 86],
  'ctrl+a': [17, 65],
  'alt+tab': [18, 9]
}
const EXTENDED_VK = new Set([33, 34, 35, 36, 37, 38, 39, 40, 46])

function getWin32(): Win32Driver | null {
  if (cachedDriver !== undefined) return cachedDriver
  if (process.platform !== 'win32') { cachedDriver = null; return null }
  try {
    const ffi = require('koffi') as typeof import('koffi')
    const user = ffi.load('user32.dll')
    const kernel = ffi.load('kernel32.dll')
    const GetForegroundWindow = user.func('void *GetForegroundWindow()')
    const SetForegroundWindow = user.func('int SetForegroundWindow(void *)')
    const ShowWindow = user.func('int ShowWindow(void *, int)')
    const SetWindowPos = user.func('int SetWindowPos(void *, void *, int, int, int, int, uint32_t)')
    const GetWindowRect = user.func('int GetWindowRect(void *, void *)')
    const IsWindowVisible = user.func('int IsWindowVisible(void *)')
    const IsIconic = user.func('int IsIconic(void *)')
    const GetWindowTextLengthW = user.func('int GetWindowTextLengthW(void *)')
    const GetWindowTextW = user.func('int GetWindowTextW(void *, void *, int)')
    const GetWindowThreadProcessId = user.func('uint32_t GetWindowThreadProcessId(void *, _Out_ uint32_t *)')
    const GetAsyncKeyState = user.func('int16_t GetAsyncKeyState(int)')
    const mouse_event = user.func('void mouse_event(uint32_t, uint32_t, uint32_t, uint32_t, uintptr_t)')
    const SendInput = user.func('uint32_t SendInput(uint32_t, const void *, int)')
    const PostMessageW = user.func('int PostMessageW(void *, uint32_t, uintptr_t, intptr_t)')
    const EnumWindowsProc = ffi.proto('int __stdcall EnumWindowsProc(void *, intptr_t)')
    const EnumWindows = user.func('int EnumWindows(EnumWindowsProc *, intptr_t)')
    const OpenProcess = kernel.func('void *OpenProcess(uint32_t, int, uint32_t)')
    const CloseHandle = kernel.func('int CloseHandle(void *)')
    const QueryFullProcessImageNameW = kernel.func('int QueryFullProcessImageNameW(void *, uint32_t, void *, _Inout_ uint32_t *)')
    const GetPackagesByPackageFamily = kernel.func('int GetPackagesByPackageFamily(const char16_t *, void *, void *, void *, void *)')

    // Optional DWM cloaked-window check so suspended Win11 UWP windows (e.g. background Settings) are skipped cleanly.
    let isCloaked: (hwnd: unknown) => boolean = () => false
    try {
      const dwm = ffi.load('dwmapi.dll')
      const DwmGetWindowAttribute = dwm.func('int32_t DwmGetWindowAttribute(void *, uint32_t, void *, uint32_t)')
      isCloaked = hwnd => {
        const buf = Buffer.alloc(4)
        return DwmGetWindowAttribute(hwnd, 14, buf, 4) === 0 && buf.readUInt32LE(0) !== 0
      }
    } catch { /* dwmapi unavailable */ }

    const titleOf = (hwnd: unknown): string => {
      const len = Number(GetWindowTextLengthW(hwnd)) || 0
      if (len <= 0 || len > 512) return ''
      const buf = Buffer.alloc((len + 1) * 2)
      const read = Number(GetWindowTextW(hwnd, buf, len + 1)) || 0
      return buf.toString('utf16le', 0, read * 2).trim()
    }
    const processOf = (hwnd: unknown): string => {
      const pid = [0]
      if (!hwnd || !GetWindowThreadProcessId(hwnd, pid) || !pid[0]) return ''
      const proc = OpenProcess(0x1000, 0, pid[0])
      if (!proc) return ''
      try {
        const buf = Buffer.alloc(2048)
        const size = [1024]
        if (!QueryFullProcessImageNameW(proc, 0, buf, size)) return ''
        const full = buf.toString('utf16le', 0, size[0] * 2)
        const exe = full.split('\\').at(-1) ?? ''
        return exe.replace(/\.exe$/i, '')
      } finally {
        CloseHandle(proc)
      }
    }
    const rectOf = (hwnd: unknown) => {
      const buf = Buffer.alloc(16)
      if (!GetWindowRect(hwnd, buf)) return null
      return { left: buf.readInt32LE(0), top: buf.readInt32LE(4), right: buf.readInt32LE(8), bottom: buf.readInt32LE(12) }
    }
    const sendKey = (code: number, down: boolean, unicode = false) => {
      const b = Buffer.alloc(40)
      b.writeUInt32LE(1, 0)
      b.writeUInt16LE(code, unicode ? 10 : 8)
      b.writeUInt32LE((unicode ? 4 : EXTENDED_VK.has(code) ? 1 : 0) | (down ? 0 : 2), 12)
      if (!SendInput(1, b, 40)) throw new Error('Windows blocked input to this window.')
    }
    const anyOtherKeyDown = () => {
      for (const btn of [1, 2, 4, 5, 6]) if (GetAsyncKeyState(btn) < 0) return true
      for (let vk = 8; vk < 223; vk++) {
        if (vk === 0x12 || vk === 0xa4) continue // VK_MENU / VK_LMENU (Left Alt itself)
        if (vk >= 0xc3 && vk <= 0xda) continue // Gamepad virtual keys
        if (GetAsyncKeyState(vk) < 0) return true
      }
      return false
    }

    cachedDriver = {
      active: () => GetForegroundWindow(),
      focus: hwnd => Number(SetForegroundWindow(hwnd)) || 0,
      showWindow: (hwnd, cmd) => Number(ShowWindow(hwnd, cmd)) || 0,
      setWindowPos: (hwnd, after, x, y, cx, cy, flags) => Number(SetWindowPos(hwnd, after, x, y, cx, cy, flags)) || 0,
      getWindowRect: rectOf,
      frontInfo() {
        const hwnd = GetForegroundWindow()
        if (!hwnd) return null
        return { hwnd, processName: processOf(hwnd), title: titleOf(hwnd) }
      },
      listVisibleWindows(includeMinimized = false) {
        const out: Array<{ hwnd: unknown; processName: string; title: string; rect: { left: number; top: number; right: number; bottom: number } }> = []
        const cb = ffi.register((hwnd: unknown) => {
          const minimized = Boolean(IsIconic(hwnd))
          if (!IsWindowVisible(hwnd) || (minimized && !includeMinimized) || isCloaked(hwnd)) return 1
          const title = titleOf(hwnd)
          if (!title || title === 'Program Manager') return 1
          const rect = rectOf(hwnd)
          if (!rect || (!minimized && (rect.right - rect.left < 60 || rect.bottom - rect.top < 40))) return 1
          out.push({ hwnd, processName: processOf(hwnd), title, rect })
          return 1
        }, ffi.pointer(EnumWindowsProc))
        try {
          EnumWindows(cb, 0)
        } finally {
          ffi.unregister(cb)
        }
        return out
      },
      iconic: hwnd => Boolean(IsIconic(hwnd)),
      close: hwnd => { PostMessageW(hwnd, 0x0010, 0, 0) }, // WM_CLOSE
      mediaKey: vk => { sendKey(vk, true); sendKey(vk, false) },
      held: vk => Number(GetAsyncKeyState(vk)) || 0,
      anyOtherKeyDown,
      scroll: dy => { mouse_event(2048, 0, 0, (-dy) >>> 0, 0) },
      type(value) {
        for (let i = 0; i < value.length; i++) {
          const code = value.charCodeAt(i)
          sendKey(code, true, true)
          sendKey(code, false, true)
        }
      },
      pressSafe(chord) {
        const codes = SAFE_CHORDS[chord]
        if (!codes) throw new Error(`Disallowed shortcut: ${String(chord)}`)
        const heldKeys: number[] = []
        try {
          for (const code of codes) {
            sendKey(code, true)
            heldKeys.unshift(code)
          }
        } finally {
          for (const code of heldKeys) {
            try { sendKey(code, false) } catch { /* ensure remaining modifier keys still release */ }
          }
        }
      },
      packageRegistered(family) {
        const count = Buffer.alloc(4)
        const result = Number(GetPackagesByPackageFamily(family, count, null, Buffer.alloc(4), null))
        return result === 122 && count.readUInt32LE(0) > 0
      }
    }
    return cachedDriver
  } catch {
    cachedDriver = null
    return null
  }
}

// --- Safe fixed-path & UWP Windows 11 app launcher (zero PATH search or shell injection) ---
interface AppSpec {
  label: string
  paths?: string[]
  userPaths?: string[]
  systemExe?: string
  folder?: () => string
  uwpId?: string
}

const OFFICE = (exe: string) => [`Microsoft Office/root/Office16/${exe}`, `Microsoft Office/Office16/${exe}`]

const APPROVED_APPS: Record<string, AppSpec> = {
  calculator: { label: 'Calculator', systemExe: 'System32/calc.exe' },
  notepad: { label: 'Notepad', systemExe: 'System32/notepad.exe' },
  explorer: { label: 'File Explorer', systemExe: 'explorer.exe' },
  downloads: { label: 'Downloads', folder: () => winPath.join(homedir(), 'Downloads') },
  documents: { label: 'Documents', folder: () => winPath.join(homedir(), 'Documents') },
  outlook: { label: 'Outlook', paths: OFFICE('OUTLOOK.EXE'), uwpId: 'Microsoft.OutlookForWindows_8wekyb3d8bbwe!Microsoft.OutlookforWindows' },
  edge: { label: 'Microsoft Edge', paths: ['Microsoft/Edge/Application/msedge.exe'] },
  word: { label: 'Word', paths: OFFICE('WINWORD.EXE') },
  excel: { label: 'Excel', paths: OFFICE('EXCEL.EXE') },
  vscode: { label: 'VS Code', paths: ['Microsoft VS Code/Code.exe'], userPaths: ['Programs/Microsoft VS Code/Code.exe'] },
  cursor: { label: 'Cursor', userPaths: ['Programs/cursor/Cursor.exe'] },
  teams: { label: 'Teams', uwpId: 'MSTeams_8wekyb3d8bbwe!MSTeams' },
  obsidian: { label: 'Obsidian', userPaths: ['Programs/obsidian/Obsidian.exe', 'Obsidian/Obsidian.exe'] },
  blender: { label: 'Blender', paths: ['Blender Foundation/Blender 4.5/blender.exe', 'Blender Foundation/Blender 4.4/blender.exe', 'Blender Foundation/Blender 4.3/blender.exe', 'Blender Foundation/Blender 4.2/blender.exe'] }
}

function isExactFile(file: string): boolean {
  try {
    return statSync(file).isFile() && realpathSync.native(file).toLowerCase() === file.toLowerCase()
  } catch {
    return false
  }
}

async function launchDetached(file: string, args: string[], label: string): Promise<WindowsActionResult> {
  try {
    const child = spawn(file, args, { detached: true, stdio: 'ignore', shell: false })
    await once(child, 'spawn')
    child.unref()
    return { ok: true, summary: `Opened ${label}` }
  } catch {
    return { ok: false, summary: `Could not open ${label}.`, error: 'spawn failed' }
  }
}

// --- What Windows itself lists: the apps of the Start menu and the folders pinned to Quick access ---

interface StartApp { name: string; id: string }
let catalog: { apps: StartApp[]; folders: string[]; at: number } = { apps: [], folders: [], at: 0 }
let catalogLoad: Promise<void> | null = null
let catalogTriedAt = 0
const CATALOG_STALE_MS = 10 * 60_000
const CATALOG_RETRY_MS = 30_000

const CATALOG_SCRIPT = [
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  '$apps = @(Get-StartApps | Select-Object Name, AppID)',
  '$folders = @()',
  "try { $folders = @((New-Object -ComObject Shell.Application).Namespace('shell:::{679f85cb-0220-4080-b29b-5540cc05aab6}').Items() | Where-Object { $_.IsFolder } | ForEach-Object { $_.Path }) } catch {}",
  '@{ apps = $apps; folders = $folders } | ConvertTo-Json -Compress -Depth 3'
].join('; ')

const NOT_AN_APP = /\b(?:uninstall|readme|release notes|documentation|user guide|web ?site|changelog)\b/i
const NOT_LAUNCHED = /^https?:|\.(?:url|chm|txt|html?|pdf|rtf|ini|bat|cmd|ps1|vbs|js|wsf|hta|reg|jar|msi|lnk)$/i

/** The apps and folders of the script's reply: no documents, links, uninstallers or scripts; one entry per name; drive paths only. */
export function parseStartCatalog(json: string): { apps: StartApp[]; folders: string[] } {
  let raw: { apps?: unknown; folders?: unknown } | null = null
  try { raw = JSON.parse(json) } catch { /* no list */ }
  const many = (v: unknown): unknown[] => (Array.isArray(v) ? v : v ? [v] : [])
  const seen = new Set<string>()
  const apps: StartApp[] = []
  for (const entry of many(raw?.apps)) {
    const e = (entry && typeof entry === 'object' ? entry : {}) as { Name?: unknown; AppID?: unknown }
    const name = String(e.Name ?? '').trim()
    const id = String(e.AppID ?? '').trim()
    // Hermes itself is left out: "open Hermes" said to Hermes is not a request to start the native app beside this one.
    if (!name || !id || name.length > 80 || /[\x00-\x1f]/.test(name) || /[\x00-\x1f]/.test(id) || /^hermes\b/i.test(name) || NOT_AN_APP.test(name) || NOT_LAUNCHED.test(id) || seen.has(name.toLowerCase())) continue
    seen.add(name.toLowerCase())
    apps.push({ name, id })
  }
  const folders = [...new Set(many(raw?.folders).map(f => String(f ?? '').trim()).filter(f => /^[a-zA-Z]:\\./.test(f)))]
  return { apps, folders }
}

/** Reads the list again (one hidden PowerShell, about a second). A failed read keeps the last list and its age. */
function loadCatalog(): Promise<void> {
  if (process.platform !== 'win32') return Promise.resolve()
  catalogLoad ??= new Promise<void>(resolve => {
    catalogTriedAt = Date.now()
    const done = (next: ReturnType<typeof parseStartCatalog> | null) => {
      if (next?.apps.length) catalog = { ...next, at: Date.now() }
      catalogLoad = null
      resolve()
    }
    try {
      const powershell = winPath.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      execFile(powershell, ['-NoProfile', '-NonInteractive', '-Command', CATALOG_SCRIPT], { windowsHide: true, timeout: 20_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => done(err ? null : parseStartCatalog(String(stdout))))
    } catch { done(null) }
  })
  return catalogLoad
}

/**
 * The list as last read. The first reading is waited for; one ten minutes old is read again in the background; a reading that
 * failed is tried again no sooner than thirty seconds later, so nothing a window asks can start PowerShell in a loop.
 */
async function currentCatalog(): Promise<typeof catalog> {
  if (catalogLoad) { await catalogLoad; return catalog }
  const now = Date.now()
  if (!catalog.at) { if (now - catalogTriedAt > CATALOG_RETRY_MS) await loadCatalog() }
  else if (now - catalog.at > CATALOG_STALE_MS && now - catalogTriedAt > CATALOG_RETRY_MS) void loadCatalog()
  return catalog
}

type PickStartApp = (apps: readonly StartApp[]) => StartApp | undefined
const startAppNamed = (name: string): PickStartApp => apps => {
  const hit = matchInstalledApp(apps.map(a => a.name), name)
  return hit ? apps.find(a => a.name === hit.name) : undefined
}
const startAppOfFixed = (key: string): PickStartApp => apps => apps.find(a => fixedAppOf(a.name) === key)

/**
 * Starts an app of the Start menu, as the Start menu does. The id is Windows's own, never the window's. An entry that is one
 * of the fixed apps obeys that app's switch, whatever name it was asked for by.
 */
async function openStartApp(pick: PickStartApp, allowedApps?: readonly string[]): Promise<WindowsActionResult | null> {
  let app = pick((await currentCatalog()).apps)
  if (!app && Date.now() - catalogTriedAt > CATALOG_RETRY_MS) { await loadCatalog(); app = pick(catalog.apps) } // installed since the list was read
  if (!app) return null
  const fixed = fixedAppOf(app.name)
  if (fixed && allowedApps && !allowedApps.includes(fixed)) return { ok: false, summary: `${app.name} is disabled in Voice Settings.`, error: 'app disabled' }
  return launchDetached(winPath.join(process.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe'), [`shell:AppsFolder\\${app.id}`], app.name)
}

async function openApprovedWindowsApp(name: string, allowedApps?: readonly string[]): Promise<WindowsActionResult> {
  const key = name.toLowerCase().trim()
  const spec = APPROVED_APPS[key]
  if (!spec) return (await openStartApp(startAppNamed(name), allowedApps)) ?? { ok: false, summary: `No app named "${name}" is in the Start menu.`, error: 'unknown app' }
  if (allowedApps && !allowedApps.includes(key)) {
    return { ok: false, summary: `${spec.label} is disabled in Voice Settings.`, error: 'app disabled' }
  }
  const env = process.env
  const sysRoot = env.SystemRoot ?? 'C:\\Windows'
  const explorer = winPath.join(sysRoot, 'explorer.exe')

  if (spec.folder) {
    const dir = spec.folder()
    if (!existsSync(dir)) return { ok: false, summary: `${spec.label} folder was not found.` }
    await showInExplorer(dir)
    return { ok: true, summary: `Opened ${spec.label}` }
  }

  const candidates: string[] = []
  if (spec.systemExe) candidates.push(winPath.join(sysRoot, spec.systemExe))
  for (const root of new Set([env.ProgramFiles, env.ProgramW6432, env['ProgramFiles(x86)']].filter((r): r is string => Boolean(r)))) {
    for (const rel of spec.paths ?? []) candidates.push(winPath.join(root, rel))
  }
  if (env.LOCALAPPDATA) {
    for (const rel of spec.userPaths ?? []) candidates.push(winPath.join(env.LOCALAPPDATA, rel))
  }
  const file = candidates.find(isExactFile)
  if (file) return launchDetached(file, [], spec.label)

  if (spec.uwpId) {
    const drv = getWin32()
    const family = spec.uwpId.split('!')[0]
    if (!drv || drv.packageRegistered(family)) {
      return launchDetached(explorer, [`shell:AppsFolder\\${spec.uwpId}`], spec.label)
    }
  }

  // Not at its fixed path (a newer version, another install folder): the Start menu knows where it is.
  return (await openStartApp(startAppOfFixed(key), allowedApps)) ?? { ok: false, summary: `${spec.label} was not found in a standard Windows install.` }
}

/** Converts Electron DIP display workAreas into Win32 physical screen pixels so mixed-DPI 4-monitor layouts align accurately. */
function physicalDisplays(): DisplayWorkArea[] {
  const primaryId = screen.getPrimaryDisplay().id
  return screen.getAllDisplays().map(d => {
    const physical = typeof screen.dipToScreenRect === 'function'
      ? screen.dipToScreenRect(null, d.workArea)
      : d.workArea
    return { id: d.id, primary: d.id === primaryId, workArea: physical }
  })
}

function isExistingDir(dir: string): string | null {
  try {
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return null
    const real = realpathSync.native(dir)
    if (/^[\\/]{2}/.test(real)) return null
    return real
  } catch {
    return null
  }
}

function normFolderName(raw: string): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/['"]/g, '')
    .replace(/^the\s+/, '')
    .replace(/^(?:folder|directory)\s+/, '')
    .replace(/\s+(?:folder|directory)$/, '')
    .replace(/[-_.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const compactName = (norm: string): string => norm.replace(/\s+/g, '')

/**
 * Resolves a spoken Windows folder request (e.g. "downloads", "documents", "my documents", "C:\\Projects")
 * to an exact existing local directory without guessing when multiple folders tie.
 */
export function resolveLocalFolder(
  query: string,
  extraRoots?: readonly string[],
  pinned?: readonly string[]
): { path?: string; ambiguous?: string[] } {
  const trimmed = String(query ?? '').trim().replace(/^['"]+|['"]+$/g, '')
  if (!trimmed) return {}

  // 1. Direct Windows drive path (e.g. "C:\\Projects")
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) {
    const exact = isExistingDir(trimmed)
    return exact ? { path: exact } : {}
  }

  const norm = normFolderName(trimmed)
  const compact = compactName(norm)
  if (!norm) return {}
  const home = homedir()

  // 2. Canonical shortcuts (checked by both normalized and space-stripped compact forms so "MyDocuments" === "My documents")
  const shortcutCandidates: Record<string, string[]> = {
    cdrive: ['C:\\'],
    drivec: ['C:\\'],
    localdiskc: ['C:\\'],
    ddrive: ['D:\\'],
    drived: ['D:\\'],
    localdiskd: ['D:\\'],
    home: [home],
    homefolder: [home],
    user: [home],
    userfolder: [home],
    desktop: [winPath.join(home, 'OneDrive', 'Desktop'), winPath.join(home, 'Desktop')],
    downloads: [winPath.join(home, 'Downloads')],
    documents: [winPath.join(home, 'OneDrive', 'Documents'), winPath.join(home, 'Documents')],
    mydocuments: [winPath.join(home, 'OneDrive', 'Documents'), winPath.join(home, 'Documents')],
    pictures: [winPath.join(home, 'OneDrive', 'Pictures'), winPath.join(home, 'Pictures')],
    mypictures: [winPath.join(home, 'OneDrive', 'Pictures'), winPath.join(home, 'Pictures')],
    videos: [winPath.join(home, 'Videos')],
    myvideos: [winPath.join(home, 'Videos')],
    music: [winPath.join(home, 'Music')],
    mymusic: [winPath.join(home, 'Music')],
    onedrive: [winPath.join(home, 'OneDrive')]
  }
  const directList = shortcutCandidates[compact]
  if (directList) {
    for (const c of directList) {
      const real = isExistingDir(c)
      if (real) return { path: real }
    }
  }

  // 2b. A folder pinned to Quick access, by its own name: a user pin beats a folder of the same name found by the scan.
  const pinnedHits = [...new Set((pinned ?? []).filter(p => {
    const name = normFolderName(winPath.basename(p))
    return name === norm || compactName(name) === compact
  }).map(isExistingDir).filter((p): p is string => Boolean(p)))]
  if (pinnedHits.length === 1) return { path: pinnedHits[0] }
  if (pinnedHits.length > 1) return { ambiguous: pinnedHits.slice(0, 3) }

  // 3. Fast 1-level scan across standard user roots (no slow recursive disk crawl)
  const roots = extraRoots ?? [
    home,
    winPath.join(home, 'OneDrive'),
    winPath.join(home, 'OneDrive', 'Documents'),
    winPath.join(home, 'Desktop'),
    winPath.join(home, 'Downloads'),
    winPath.join(home, 'Documents')
  ]
  const seen = new Set<string>()
  const exactHits: string[] = []
  const partialHits: string[] = []

  for (const root of roots) {
    const realRoot = isExistingDir(root)
    if (!realRoot) continue
    let entries
    try { entries = readdirSync(realRoot, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (entry.name.startsWith('.') || entry.name.startsWith('$') || entry.name === 'System Volume Information') continue
      const candidateNorm = normFolderName(entry.name)
      const candidateCompact = compactName(candidateNorm)
      if (!candidateNorm) continue
      const isExact = candidateNorm === norm || candidateCompact === compact
      const isPartial = !isExact && compact.length >= 4 && (candidateNorm.includes(norm) || candidateCompact.includes(compact))
      if (!isExact && !isPartial) continue
      const real = isExistingDir(winPath.join(realRoot, entry.name))
      if (!real) continue
      const key = real.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      if (isExact) exactHits.push(real)
      else partialHits.push(real)
    }
  }

  if (exactHits.length === 1) return { path: exactHits[0] }
  if (exactHits.length > 1) return { ambiguous: exactHits.slice(0, 3) }
  if (partialHits.length === 1) return { path: partialHits[0] }
  if (partialHits.length > 1) return { ambiguous: partialHits.slice(0, 3) }
  return {}
}

async function openFolderInExplorer(query: string, findOnly = false): Promise<WindowsActionResult> {
  const res = resolveLocalFolder(query, undefined, (await currentCatalog()).folders)
  if (res.ambiguous?.length) {
    return { ok: false, summary: `Multiple folders matched "${query}".`, ambiguous: res.ambiguous }
  }
  if (!res.path) {
    return { ok: false, summary: `No folder matched "${query}".` }
  }
  if (findOnly) return { ok: true, summary: res.path, path: res.path }
  const sysRoot = process.env.SystemRoot ?? 'C:\\Windows'
  const explorer = winPath.join(sysRoot, 'explorer.exe')
  return launchDetached(explorer, [res.path], res.path)
}

const MEDIA_KEYS: Record<string, { vk: number; presses: number; label: string }> = {
  'volume-up': { vk: 0xaf, presses: 5, label: 'Volume up' }, // one press is 2 %
  'volume-down': { vk: 0xae, presses: 5, label: 'Volume down' },
  mute: { vk: 0xad, presses: 1, label: 'Toggled mute' },
  'play-pause': { vk: 0xb3, presses: 1, label: 'Play or pause' },
  next: { vk: 0xb0, presses: 1, label: 'Next track' },
  prev: { vk: 0xb1, presses: 1, label: 'Previous track' }
}

type OpenWindow = ReturnType<Win32Driver['listVisibleWindows']>[number]

// The process behind each approved app's spoken name: "notepad" must never mean Notepad++, nor "word" every title with that word in it.
const APP_PROCESSES: Record<string, readonly string[]> = {
  teams: ['ms-teams', 'teams'],
  vscode: ['code'],
  outlook: ['outlook', 'olk'],
  edge: ['msedge'],
  word: ['winword'],
  excel: ['excel'],
  calculator: ['calculatorapp', 'calculator', 'calc'],
  notepad: ['notepad'],
  explorer: ['explorer'],
  cursor: ['cursor'],
  obsidian: ['obsidian'],
  blender: ['blender']
}

/** The app a window belongs to. A Store app's window is owned by ApplicationFrameHost and titled with the app's name (Calculator, Settings). */
const appOf = (w: { processName: string; title: string }): string => (w.processName.toLowerCase() === 'applicationframehost' ? w.title : w.processName) || w.title

/**
 * The open windows a spoken name means, never this app's own. A known app is its process and nothing else; another name is
 * a process of that name (whole, or one of its words, or with a trailing "app"), else a title that holds it.
 */
export function matchWindows(all: readonly OpenWindow[], rawQuery: string, ownApp: string): OpenWindow[] {
  const query = rawQuery.trim().toLowerCase()
  if (!query) return []
  const squeezed = query.replace(/[\s\-_.]+/g, '')
  const others = ownApp ? all.filter(w => w.processName.toLowerCase() !== ownApp.toLowerCase()) : [...all]
  const known = APP_PROCESSES[query]
  if (known) return others.filter(w => known.includes(appOf(w).toLowerCase()))
  const byProcess = others.filter(w => {
    const name = appOf(w).toLowerCase()
    const flat = name.replace(/[\s\-_.]+/g, '') // "obs studio" is obs-studio
    return name === query || flat === squeezed || flat.replace(/app$/, '') === squeezed || name.split(/[\s\-_.]+/).includes(query)
  })
  if (byProcess.length) return byProcess
  // "terminal" is WindowsTerminal: part of a process name, then a word in a title.
  const partial = squeezed.length >= 4 ? others.filter(w => appOf(w).toLowerCase().includes(squeezed)) : []
  return partial.length ? partial : others.filter(w => w.title.toLowerCase().includes(query))
}

const ambiguousLabels = (matches: readonly OpenWindow[]): string[] =>
  [...new Set(matches.map(m => `${m.processName}: ${m.title.slice(0, 36)}`))].slice(0, 3)

async function runWindowsAction(req: WindowsActionRequest): Promise<WindowsActionResult> {
  if (req.action === 'open-app') return openApprovedWindowsApp(String(req.app ?? ''), req.approvedApps)
  if (req.action === 'catalog') {
    const c = await currentCatalog()
    return { ok: true, summary: '', apps: c.apps.map(a => a.name), folders: c.folders.map(f => winPath.basename(f)).filter(Boolean) }
  }
  if (req.action === 'open-folder' || req.action === 'find-folder') return openFolderInExplorer(String(req.target ?? ''), req.action === 'find-folder')
  const drv = getWin32()
  if (!drv) return { ok: false, summary: 'Native Windows control is unavailable on this platform.', error: 'win32 unavailable' }

  if (req.action === 'focus-window') {
    const query = String(req.target ?? '').trim().toLowerCase()
    if (!query) return { ok: false, summary: 'No window name specified.' }
    const matches = matchWindows(drv.listVisibleWindows(true), query, '')
    if (matches.length === 0) {
      // Not open: a fixed app that is switched on, or any other app of the Start menu, is started instead.
      if (APPROVED_APPS[query]) {
        if (!req.approvedApps || req.approvedApps.includes(query)) return openApprovedWindowsApp(query, req.approvedApps)
      } else {
        const opened = await openStartApp(startAppNamed(query), req.approvedApps)
        if (opened?.ok) return opened
      }
      return { ok: false, summary: `No open window matched "${req.target}".` }
    }
    if (matches.length > 1) {
      const distinct = [...new Set(matches.map(m => `${m.processName}: ${m.title.slice(0, 36)}`))].slice(0, 3)
      if (distinct.length > 1) return { ok: false, summary: `Multiple windows matched "${req.target}".`, ambiguous: distinct }
    }
    const targetWin = matches[0]
    if (drv.iconic(targetWin.hwnd)) drv.showWindow(targetWin.hwnd, 9) // SW_RESTORE: a minimized window cannot take the foreground
    drv.focus(targetWin.hwnd)
    return { ok: true, summary: `Focused ${targetWin.processName || targetWin.title}` }
  }

  const ownApp = basename(process.execPath).replace(/\.exe$/i, '')
  if (req.action === 'close-window') {
    const query = String(req.target ?? '').trim()
    if (!query) return { ok: false, summary: 'No app or window named.' }
    if (query.toLowerCase() === 'this') {
      const front = drv.frontInfo()
      if (!front || front.processName.toLowerCase() === ownApp.toLowerCase()) return { ok: false, summary: 'Workstation is in front, and it is not closed by voice.' }
      // The desktop itself, or a window whose owner cannot be read (it may be this app's): not closed.
      if (!front.processName || front.title === 'Program Manager') return { ok: false, summary: 'No app window is in front.' }
      drv.close(front.hwnd)
      return { ok: true, summary: `Closed ${appOf(front)}` }
    }
    const matches = matchWindows(drv.listVisibleWindows(true), query, ownApp)
    if (matches.length === 0) return { ok: false, summary: `No open window matched "${query}".` }
    // An app known by name is closed whole, however many windows it has. Any other name that fits several windows is asked about.
    if (matches.length > 1 && !APP_PROCESSES[query.toLowerCase()]) return { ok: false, summary: `Several apps matched "${query}".`, ambiguous: ambiguousLabels(matches) }
    for (const m of matches) drv.close(m.hwnd)
    return { ok: true, summary: `Closed ${appOf(matches[0])}${matches.length > 1 ? ` (${matches.length} windows)` : ''}` }
  }
  if (req.action === 'media') {
    const key = MEDIA_KEYS[String(req.key ?? '')]
    if (!key) return { ok: false, summary: 'Unknown media key.', error: 'disallowed key' }
    for (let i = 0; i < key.presses; i++) drv.mediaKey(key.vk)
    return { ok: true, summary: key.label }
  }

  if (req.action === 'front') {
    const info = drv.frontInfo()
    return { ok: true, summary: info ? `${info.processName}: ${info.title}` : 'Unknown window', front: info ? { processName: info.processName, title: info.title } : null }
  }
  if (req.action === 'list') {
    const wins = drv.listVisibleWindows().slice(0, 40)
    return { ok: true, summary: `${wins.length} windows`, windows: wins.map(w => ({ title: w.title, processName: w.processName })) }
  }
  if (req.action === 'switch-apps') {
    drv.pressSafe('alt+tab')
    return { ok: true, summary: 'Switched apps' }
  }
  if (req.action === 'scroll') {
    const amount = Math.min(2000, Math.max(60, Number(req.amount) || 540))
    const dy = req.direction === 'up' ? -amount : amount
    drv.scroll(dy)
    return { ok: true, summary: `Scrolled ${req.direction === 'up' ? 'up' : 'down'}` }
  }
  if (req.action === 'press') {
    const chord = String(req.text ?? '').toLowerCase().trim()
    if (chord !== 'ctrl+c' && chord !== 'ctrl+v' && chord !== 'ctrl+a' && chord !== 'alt+tab') {
      return { ok: false, summary: `Shortcut "${req.text ?? ''}" is not allowed.`, error: 'disallowed chord' }
    }
    drv.pressSafe(chord)
    return { ok: true, summary: `Pressed ${chord}` }
  }
  if (req.action === 'type') {
    const text = String(req.text ?? '').slice(0, 2000)
    if (!text) return { ok: false, summary: 'Nothing to type.' }
    const target = drv.active()
    if (!target) return { ok: false, summary: 'No active Windows app to type into.' }
    for (const ch of text) {
      if (drv.anyOtherKeyDown() || drv.active() !== target) {
        return { ok: false, summary: 'Paused: you took control or the active window changed.' }
      }
      drv.type(ch)
      await new Promise(r => setTimeout(r, 8))
    }
    return { ok: true, summary: `Typed ${text.length} chars` }
  }
  if (req.action === 'window-state') {
    let hwnd = drv.active()
    let what = 'window'
    const named = String(req.target ?? '').trim()
    if (named) {
      const matches = matchWindows(drv.listVisibleWindows(true), named, '')
      if (matches.length === 0) return { ok: false, summary: `No open window matched "${named}".` }
      if (new Set(matches.map(m => appOf(m).toLowerCase())).size > 1) return { ok: false, summary: `Several apps matched "${named}": say the app's name.` }
      what = appOf(matches[0])
      if (req.state === 'minimize') {
        for (const m of matches) drv.showWindow(m.hwnd, 6)
        return { ok: true, summary: `Minimized ${what}` }
      }
      if (matches.length > 1) return { ok: false, summary: `${what} has ${matches.length} windows: bring one to the front and say it again.` }
      hwnd = matches[0].hwnd
    }
    if (!hwnd) return { ok: false, summary: 'No active window.' }
    if (req.state === 'maximize') { drv.showWindow(hwnd, 3); return { ok: true, summary: `Maximized ${what}` } }
    if (req.state === 'minimize') { drv.showWindow(hwnd, 6); return { ok: true, summary: `Minimized ${what}` } }
    const rect = drv.getWindowRect(hwnd)
    const center = rect ? { x: Math.round((rect.left + rect.right) / 2), y: Math.round((rect.top + rect.bottom) / 2) } : { x: 0, y: 0 }
    const displays = physicalDisplays()
    const current = displays.find(d => center.x >= d.workArea.x && center.x <= d.workArea.x + d.workArea.width && center.y >= d.workArea.y && center.y <= d.workArea.y + d.workArea.height)
      ?? displays.find(d => d.primary) ?? displays[0]
    if (!current) return { ok: false, summary: 'No monitor bounds available.' }
    const wa = current.workArea
    drv.showWindow(hwnd, 9) // SW_RESTORE
    const half = Math.floor(wa.width / 2)
    const x = req.state === 'snap-right' ? wa.x + half : wa.x
    drv.setWindowPos(hwnd, null, x, wa.y, half, wa.height, 0x0044)
    return { ok: true, summary: req.state === 'snap-right' ? 'Snapped window right' : 'Snapped window left' }
  }
  if (req.action === 'move-monitor') {
    const query = String(req.target ?? '').trim().toLowerCase()
    const dir = (req.direction ?? 'main') as 'left' | 'right' | 'top' | 'bottom' | 'main'
    const all = drv.listVisibleWindows()
    let targetWin = !query || query === 'this' || query === 'it' || query === 'current' || query === 'window'
      ? (() => {
          const f = drv.frontInfo()
          const r = f ? drv.getWindowRect(f.hwnd) : null
          return f && r ? { ...f, rect: r } : null
        })()
      : null
    if (!targetWin) {
      const matches = matchWindows(all, query, '')
      if (matches.length === 0) return { ok: false, summary: `No open window matched "${req.target}".` }
      if (matches.length > 1) {
        const distinct = [...new Set(matches.map(m => `${m.processName}: ${m.title.slice(0, 36)}`))].slice(0, 3)
        if (distinct.length > 1) return { ok: false, summary: `Multiple windows matched "${req.target}".`, ambiguous: distinct }
      }
      targetWin = matches[0]
    }
    const center = { x: Math.round((targetWin.rect.left + targetWin.rect.right) / 2), y: Math.round((targetWin.rect.top + targetWin.rect.bottom) / 2) }
    const displays = physicalDisplays()
    const dest = pickRelativeDisplay(displays, center, dir)
    if (!dest) return { ok: false, summary: `No monitor found to the ${dir} of ${targetWin.processName || targetWin.title}.` }
    const curW = Math.min(dest.workArea.width, Math.max(480, targetWin.rect.right - targetWin.rect.left))
    const curH = Math.min(dest.workArea.height, Math.max(360, targetWin.rect.bottom - targetWin.rect.top))
    const nextX = dest.workArea.x + Math.round((dest.workArea.width - curW) / 2)
    const nextY = dest.workArea.y + Math.round((dest.workArea.height - curH) / 2)
    drv.showWindow(targetWin.hwnd, 9) // SW_RESTORE
    drv.setWindowPos(targetWin.hwnd, null, nextX, nextY, curW, curH, 0x0044)
    drv.focus(targetWin.hwnd)
    const after = drv.getWindowRect(targetWin.hwnd)
    const verified = after && after.left >= dest.workArea.x - 40 && after.left <= dest.workArea.x + dest.workArea.width
    return {
      ok: Boolean(verified),
      summary: verified ? `Moved ${targetWin.processName || targetWin.title} to ${dir} monitor` : `Attempted to move ${targetWin.processName || targetWin.title}, but Windows kept its previous bounds.`
    }
  }
  return { ok: false, summary: `Unsupported Windows action: ${req.action}` }
}

// --- Click-through transparent Global/Popout HUD (created lazily only when Workstation main window is unfocused) ---
function hudHtml(p: { mode?: string; title?: string; subtitle?: string; badge?: string }): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const badge = esc(String(p.badge ?? 'Voice'))
  const title = esc(String(p.title ?? 'Listening…'))
  const subtitle = esc(String(p.subtitle ?? ''))
  // design-check-ignore: standalone transparent BrowserWindow HUD HTML matching Workstation dark-warm tokens
  const css = 'body{margin:0;background:transparent;font:13px/1.4 "Segoe UI Variable Text","Segoe UI",sans-serif;color:#f2efe8;overflow:hidden}.card{margin:8px;padding:10px 14px;border-radius:10px;background:rgba(28,27,25,0.94);border:1px solid rgba(210,168,104,0.45);box-shadow:0 8px 24px rgba(0,0,0,0.45)}.row{display:flex;align-items:center;gap:8px}.badge{font-size:12px;font-weight:600;color:#e7ba73}.title{font-size:13px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.sub{font-size:12px;color:#b8b3aa;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' // design-check-ignore
  return `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body><div class="card"><div class="row"><span class="badge">${badge}</span><span class="title">${title}</span></div>${subtitle ? `<div class="sub">${subtitle}</div>` : ''}</div></body></html>`
}

const TRACE_LOG_KEEP = 256 * 1024

export interface VoiceControlMainHandle {
  emitPtt(ev: VoicePttEvent): void
  cancelPtt(): void
  resetOnReload(): void
  stop(): void
}

/** Registers Voice Control main-process IPC: Windows 11 native actions, ticket idle tuning, unfocused-only Global Left Alt watcher, and Global/Popout HUD. */
export function registerVoiceControlIpc(
  ipcMain: IpcMain,
  getWindow: () => BrowserWindow | null,
  anyAppFocused: () => boolean
): VoiceControlMainHandle {
  let globalAltEnabled = false
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let globalHeld = false
  let globalCancelled = false
  let hudWin: BrowserWindow | null = null
  let hudSeq = 0
  let hudVisible = false

  const mainFocused = () => {
    const w = getWindow()
    return Boolean(w && !w.isDestroyed() && w.isFocused())
  }

  const fromMain = (event: IpcMainInvokeEvent) => {
    const w = getWindow()
    if (!w || w.isDestroyed() || event.sender !== w.webContents) throw new Error('voice control is for the workstation window only')
  }

  const emitPtt = (ev: VoicePttEvent) => {
    const w = getWindow()
    if (w && !w.isDestroyed()) w.webContents.send('voice-control:ptt', ev)
  }

  const cancelPtt = () => {
    // Keep globalHeld intact so the 25 ms poll does not re-fire `down` while Left Alt is still physically held (e.g. during Alt+wheel zoom).
    globalCancelled = true
    emitPtt({ type: 'cancel', source: 'main' })
  }

  const stopPoll = () => {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
    if (globalHeld && !globalCancelled) emitPtt({ type: 'cancel', source: 'global' })
    globalHeld = false
    globalCancelled = false
  }

  const syncPoll = () => {
    if (!globalAltEnabled || process.platform !== 'win32') { stopPoll(); return }
    if (pollTimer) return
    const drv = getWin32()
    if (!drv) return
    // Polls ONLY while Global Left Alt is armed; skips work whenever Workstation or a popout has focus.
    pollTimer = setInterval(() => {
      if (!globalAltEnabled || anyAppFocused()) {
        if (globalHeld && !globalCancelled) emitPtt({ type: 'cancel', source: 'global' })
        globalHeld = false
        globalCancelled = false
        return
      }
      const leftAltDown = drv.held(0xa4) < 0
      const otherDown = leftAltDown && drv.anyOtherKeyDown()
      if (leftAltDown && !globalHeld && !otherDown) {
        globalHeld = true
        globalCancelled = false
        const f = drv.frontInfo()
        emitPtt({ type: 'down', source: 'global', foreground: f ? { processName: f.processName, title: f.title } : null })
      } else if (globalHeld && leftAltDown && otherDown && !globalCancelled) {
        globalCancelled = true
        emitPtt({ type: 'cancel', source: 'global' })
      } else if (globalHeld && !leftAltDown) {
        if (!globalCancelled) emitPtt({ type: 'up', source: 'global' })
        globalHeld = false
        globalCancelled = false
      }
    }, 25)
    pollTimer.unref()
  }

  const hideHud = () => {
    hudSeq += 1
    hudVisible = false
    if (hudWin && !hudWin.isDestroyed()) hudWin.hide()
  }

  const updateHud = (payload: { visible: boolean; mode?: string; title?: string; subtitle?: string; badge?: string }) => {
    // Show native HUD whenever the Workstation main window itself is NOT focused (covers both Global Windows AND Popout browser windows!).
    if (!payload.visible || mainFocused()) { hideHud(); return }
    const seq = ++hudSeq
    hudVisible = true
    const cursor = screen.getCursorScreenPoint()
    const wa = screen.getDisplayNearestPoint(cursor).workArea
    const width = 420
    const height = 84
    const x = wa.x + Math.round((wa.width - width) / 2)
    const y = wa.y + 18
    if (!hudWin || hudWin.isDestroyed()) {
      hudWin = new BrowserWindow({
        width, height, x, y,
        frame: false,
        transparent: true,
        alwaysOnTop: true,
        focusable: false,
        skipTaskbar: true,
        resizable: false,
        hasShadow: false,
        show: false,
        webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false }
      })
      hudWin.setIgnoreMouseEvents(true)
      hudWin.webContents.on('render-process-gone', () => {
        if (hudWin && !hudWin.isDestroyed()) hudWin.destroy()
        hudWin = null
        hudVisible = false
      })
      hudWin.on('closed', () => { hudWin = null })
    } else {
      hudWin.setBounds({ x, y, width, height })
    }
    void hudWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(hudHtml(payload))}`).then(() => {
      if (hudSeq === seq && hudVisible && hudWin && !hudWin.isDestroyed() && !mainFocused()) hudWin.showInactive()
    }).catch(() => {})
  }

  ipcMain.handle('voice-control:options', (event, raw: unknown) => {
    fromMain(event)
    const opts = (raw && typeof raw === 'object' ? raw : {}) as { globalAlt?: unknown; ticketIdleMs?: unknown }
    globalAltEnabled = opts.globalAlt === true
    const idleMs = typeof opts.ticketIdleMs === 'number' && Number.isFinite(opts.ticketIdleMs) ? opts.ticketIdleMs : TICKET_IDLE_MS
    setTicketIdleMs(idleMs)
    syncPoll()
  })

  ipcMain.handle('voice-control:windows-act', (event, raw: unknown) => {
    fromMain(event)
    const req = (raw && typeof raw === 'object' ? raw : { action: 'front' }) as WindowsActionRequest
    return runWindowsAction(req)
  })

  ipcMain.handle('voice-control:hud', (event, raw: unknown) => {
    fromMain(event)
    const payload = (raw && typeof raw === 'object' ? raw : { visible: false }) as { visible: boolean; mode?: string; title?: string; subtitle?: string; badge?: string }
    updateHud(payload)
  })

  // Opt-in disk trace log (`HERMES_WORKSTATION_VOICE_TRACES=1`): off by default so spoken transcripts are never written to disk unless the user opts in.
  ipcMain.handle('voice-control:trace', (event, raw: unknown) => {
    fromMain(event)
    const t = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    if (t.clear === true) { try { writeFileSync(join(app.getPath('userData'), 'voice-traces.jsonl'), '') } catch { /* nothing to clear */ } return }
    if (process.env.HERMES_WORKSTATION_VOICE_TRACES !== '1') return
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : undefined)
    const line = JSON.stringify({
      at: new Date().toISOString(),
      transcript: String(t.transcript ?? '').slice(0, 400),
      lane: String(t.lane ?? '').slice(0, 40),
      summary: String(t.summary ?? '').slice(0, 200),
      observedOnly: t.observedOnly === true,
      micReadyMs: num(t.micReadyMs), recordMs: num(t.recordMs), transcribeMs: num(t.transcribeMs), routeMs: num(t.routeMs), executeMs: num(t.executeMs), totalMs: num(t.totalMs)
    })
    try {
      const file = join(app.getPath('userData'), 'voice-traces.jsonl')
      appendFileSync(file, `${line}\n`)
      if (statSync(file).size > TRACE_LOG_KEEP * 2) {
        const tail = readFileSync(file).subarray(-TRACE_LOG_KEEP)
        writeFileSync(file, tail.subarray(tail.indexOf(10) + 1)) // from the first whole line
      }
    } catch { /* a trace is never worth failing a command */ }
  })

  const resetOnReload = () => {
    globalAltEnabled = false
    stopPoll()
    hideHud()
    setTicketIdleMs(TICKET_IDLE_MS)
  }

  const stop = () => {
    stopPoll()
    if (hudWin && !hudWin.isDestroyed()) hudWin.destroy()
    hudWin = null
  }

  return { emitPtt, cancelPtt, resetOnReload, stop }
}
