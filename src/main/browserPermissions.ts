import { desktopCapturer, shell, webContents, type IpcMain, type IpcMainInvokeEvent, type Session, type WebContents, type WebFrameMain } from 'electron'
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { BrowserProfile } from '../shared/browserProfiles'
import type { BrowserDeviceItem, BrowserDeviceKind, BrowserDevicePrompt, BrowserPermissionDecision, BrowserPermissionPrompt } from '../shared/types'

/**
 * Edge-class permission prompts & hardware device pickers for `persist:hw-browser` (revision 73).
 *
 * - `hw-file-pages` stays locked down to `clipboard-sanitized-write` only (no prompts, no devices).
 * - Sensitive permissions (`media`, `notifications`, `clipboard-read`, `geolocation`, `fileSystem`,
 *   `midi`, `midiSysex`, `speaker-selection`, `local-fonts`, `openExternal`) stay denied by default
 *   in `setPermissionCheckHandler` until the user explicitly approves them in the owning app window
 *   (Workstation or Popout).
 * - Hardware device APIs (`hid`, `usb`, `serial`, `bluetooth`) and screen sharing (`display-capture`)
 *   always require an explicit device pick in the owning app window. Approved HID/USB/Serial devices
 *   are remembered per origin so sites like hardware configurators (e.g. VIA/QMK) reconnect
 *   cleanly across reloads just like Edge.
 */

export const AUTO_BROWSER_GRANTS = new Set([
  'clipboard-sanitized-write',
  'fullscreen',
  'pointerLock',
  'screen-wake-lock',
  'storage-access',
  'top-level-storage-access'
])

/** Device APIs that always open a user picker before any device is exposed; check returns true so `requestDevice()` / `requestPort()` reaches the picker instead of throwing SecurityError. */
export const PICKER_GATED_PERMISSIONS = new Set(['hid', 'usb', 'serial'])

/** Permissions that ask the user in the owning app window rather than silently denying. */
export const PROMPTABLE_PERMISSIONS: Record<string, string> = {
  media: 'use your microphone or camera',
  notifications: 'show notifications',
  'clipboard-read': 'read text and images from your clipboard',
  geolocation: 'access your location',
  fileSystem: 'access local files you select',
  midi: 'access MIDI devices',
  midiSysex: 'access MIDI devices with SysEx',
  'speaker-selection': 'select audio output devices',
  'local-fonts': 'access installed fonts',
  openExternal: 'open an external application'
}

/** External app URL schemes a browser tab may offer to open via `shell.openExternal` after confirmation. Never file:, javascript:, data:, vbscript:, ms-msdt:, search-ms:. */
export const SAFE_EXTERNAL_SCHEMES = new Set([
  'mailto:',
  'tel:',
  'zoommtg:',
  'zoomus:',
  'msteams:',
  'ms-teams:',
  'slack:',
  'obsidian:',
  'vscode:',
  'cursor:',
  'discord:',
  'spotify:'
])

export function isSafeExternalUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim())
    return SAFE_EXTERNAL_SCHEMES.has(u.protocol.toLowerCase())
  } catch {
    return false
  }
}

export function originOf(rawUrl: string | undefined | null): string {
  if (!rawUrl) return ''
  try {
    const u = new URL(rawUrl)
    return u.origin && u.origin !== 'null' ? u.origin : ''
  } catch {
    return ''
  }
}

interface StoredGrants {
  sites: Record<string, Record<string, 'allow' | 'deny'>>
  devices: Record<string, string[]>
}

const emptyStore = (): StoredGrants => ({ sites: {}, devices: {} })

function loadStore(filePath: string | null): StoredGrants {
  if (!filePath) return emptyStore()
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<StoredGrants>
    return {
      sites: raw?.sites && typeof raw.sites === 'object' ? raw.sites : {},
      devices: raw?.devices && typeof raw.devices === 'object' ? raw.devices : {}
    }
  } catch {
    return emptyStore()
  }
}

function saveStore(filePath: string | null, data: StoredGrants): void {
  if (!filePath) return
  const tmp = `${filePath}.${randomBytes(4).toString('hex')}.tmp`
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
    renameSync(tmp, filePath)
  } catch {
    try { unlinkSync(tmp) } catch { /* ignore cleanup failure */ }
    /* losing persisted browser grants never breaks browsing */
  }
}

const hexId = (n: number | undefined): string => (typeof n === 'number' && Number.isFinite(n) ? n.toString(16).padStart(4, '0').toUpperCase() : '')

/** Stable key identifying a physical HID/USB/Serial device across reloads. */
export function deviceGrantKey(kind: 'hid' | 'usb' | 'serial', raw: Record<string, any> | undefined): string {
  if (!raw) return ''
  const vid = raw.vendorId !== undefined ? String(raw.vendorId) : ''
  const pid = raw.productId !== undefined ? String(raw.productId) : ''
  const serial = typeof raw.serialNumber === 'string' && raw.serialNumber.trim() ? raw.serialNumber.trim() : ''
  if (vid || pid) return `${kind}:${vid}:${pid}:${serial}`
  if (typeof raw.portName === 'string' && raw.portName) return `${kind}:port:${raw.portName}`
  if (typeof raw.deviceId === 'string' && raw.deviceId) return `${kind}:id:${raw.deviceId}`
  if (typeof raw.portId === 'string' && raw.portId) return `${kind}:id:${raw.portId}`
  return ''
}

function formatHidDevice(d: Electron.HIDDevice): BrowserDeviceItem {
  const name = d.name?.trim() || `HID device (${hexId(d.vendorId) || '????'}:${hexId(d.productId) || '????'})`
  const parts = [
    d.vendorId !== undefined && d.productId !== undefined ? `VID ${hexId(d.vendorId)} · PID ${hexId(d.productId)}` : '',
    d.serialNumber ? `SN ${d.serialNumber}` : ''
  ].filter(Boolean)
  return { id: d.deviceId, name, ...(parts.length ? { detail: parts.join(' · ') } : {}) }
}

function formatUsbDevice(d: Electron.USBDevice): BrowserDeviceItem {
  const name = d.productName?.trim() || d.manufacturerName?.trim() || `USB device (${hexId(d.vendorId) || '????'}:${hexId(d.productId) || '????'})`
  const parts = [
    d.manufacturerName?.trim() && d.manufacturerName.trim() !== name ? d.manufacturerName.trim() : '',
    d.vendorId !== undefined && d.productId !== undefined ? `VID ${hexId(d.vendorId)} · PID ${hexId(d.productId)}` : ''
  ].filter(Boolean)
  return { id: d.deviceId, name, ...(parts.length ? { detail: parts.join(' · ') } : {}) }
}

function formatSerialPort(p: Electron.SerialPort): BrowserDeviceItem {
  const name = p.displayName?.trim() || p.portName || `Serial port ${p.portId}`
  const parts = [
    p.portName && p.portName !== name ? p.portName : '',
    p.vendorId && p.productId ? `VID ${p.vendorId} · PID ${p.productId}` : ''
  ].filter(Boolean)
  return { id: p.portId, name, ...(parts.length ? { detail: parts.join(' · ') } : {}) }
}

function formatBluetoothDevice(d: Electron.BluetoothDevice): BrowserDeviceItem {
  const name = d.deviceName?.trim() || `Bluetooth device (${d.deviceId})`
  return { id: d.deviceId, name, detail: d.deviceId }
}

interface PendingDevicePrompt {
  id: string
  host: WebContents
  guest: WebContents | null
  session: Session | null
  kind: BrowserDeviceKind
  origin: string
  items: Map<string, { item: BrowserDeviceItem; raw?: Record<string, any> }>
  finish: (selectedId: string | null) => void
  cleanup: () => void
}

interface PendingPermissionPrompt {
  id: string
  host: WebContents
  origin: string
  permission: string
  finish: (decision: BrowserPermissionDecision) => void
  cleanup: () => void
}

export interface BrowserPermissionsController {
  attachSession(ses: Session, isFilePartition: boolean, profile?: BrowserProfile): void
  attachWebContents(contents: WebContents): void
  promptExternal(host: WebContents | null, origin: string, url: string, profile?: BrowserProfile): Promise<boolean>
  registerIpc(ipcMain: Pick<IpcMain, 'handle'>): void
  clearAll(): void
}

export function createBrowserPermissions(opts: {
  storePath?: string | null
  resolveHost: (wc: WebContents | null | undefined) => WebContents | null
  openExternal?: (url: string) => Promise<void>
  getSources?: typeof desktopCapturer.getSources
} ): BrowserPermissionsController {
  const storePath = opts.storePath ?? null
  const grants = loadStore(storePath)
  const openExternalFn = opts.openExternal ?? (url => shell.openExternal(url))
  const getSourcesFn = opts.getSources ?? (options => desktopCapturer.getSources(options))

  const pendingDevices = new Map<string, PendingDevicePrompt>()
  const pendingPerms = new Map<string, PendingPermissionPrompt>()
  // One active device picker per (session, kind) so hot-plug events (`hid-device-added` / `removed`) update the live list.
  const activeDeviceByKind = new Map<BrowserDeviceKind, PendingDevicePrompt>()

  // Work grants use bare origins (preserving existing stored grants); Personal grants are scoped separately so approvals never cross profiles.
  const scopeOrigin = (origin: string, profile: BrowserProfile = 'work'): string =>
    !origin ? '' : profile === 'personal' ? `personal|${origin}` : origin

  const getSiteGrant = (origin: string, permission: string, profile: BrowserProfile = 'work'): 'allow' | 'deny' | undefined => {
    const key = scopeOrigin(origin, profile)
    return key ? grants.sites[key]?.[permission] : undefined
  }

  const setSiteGrant = (origin: string, permission: string, value: 'allow' | 'deny', profile: BrowserProfile = 'work') => {
    const key = scopeOrigin(origin, profile)
    if (!key) return
    grants.sites[key] ??= {}
    grants.sites[key][permission] = value
    saveStore(storePath, grants)
  }

  const hasDeviceGrant = (origin: string, key: string, profile: BrowserProfile = 'work'): boolean => {
    const scoped = scopeOrigin(origin, profile)
    if (!scoped || !key) return false
    return Boolean(grants.devices[scoped]?.includes(key))
  }

  const addDeviceGrant = (origin: string, key: string, profile: BrowserProfile = 'work') => {
    const scoped = scopeOrigin(origin, profile)
    if (!scoped || !key) return
    grants.devices[scoped] ??= []
    if (!grants.devices[scoped].includes(key)) {
      grants.devices[scoped].push(key)
      saveStore(storePath, grants)
    }
  }

  function sendDeviceState(prompt: PendingDevicePrompt, channel: 'browser:device-prompt' | 'browser:device-update'): void {
    if (prompt.host.isDestroyed()) return
    const payload: BrowserDevicePrompt = {
      id: prompt.id,
      kind: prompt.kind,
      origin: prompt.origin,
      devices: [...prompt.items.values()].map(v => v.item)
    }
    prompt.host.send(channel, payload)
  }

  const isInteractiveHost = (host: WebContents | null | undefined): host is WebContents =>
    Boolean(host && typeof host.isDestroyed === 'function' && !host.isDestroyed() && typeof host.send === 'function' && typeof host.once === 'function')

  function openDevicePicker(
    host: WebContents | null,
    guest: WebContents | null | undefined,
    kind: BrowserDeviceKind,
    origin: string,
    initial: Array<{ item: BrowserDeviceItem; raw?: Record<string, any> }>,
    onDone: (selectedId: string | null, raw?: Record<string, any>) => void,
    ses: Session | null = null
  ): PendingDevicePrompt | null {
    if (!isInteractiveHost(host)) {
      onDone(null)
      return null
    }
    // Supersede any stale picker of the same kind so callbacks never pile up.
    const existing = activeDeviceByKind.get(kind)
    if (existing) existing.finish(null)

    const id = randomBytes(8).toString('hex')
    const items = new Map<string, { item: BrowserDeviceItem; raw?: Record<string, any> }>()
    for (const entry of initial) items.set(entry.item.id, entry)

    let settled = false
    const onGone = () => finish(null)
    const timer = setTimeout(() => finish(null), 120_000)

    const cleanup = () => {
      clearTimeout(timer)
      try { host.removeListener('destroyed', onGone) } catch { /* gone */ }
      try { guest?.removeListener('destroyed', onGone) } catch { /* gone */ }
      if (activeDeviceByKind.get(kind) === prompt) activeDeviceByKind.delete(kind)
      pendingDevices.delete(id)
    }

    const finish = (selectedId: string | null) => {
      if (settled) return
      settled = true
      const chosen = selectedId ? items.get(selectedId) : undefined
      cleanup()
      if (!host.isDestroyed()) host.send('browser:device-closed', { id })
      onDone(chosen ? chosen.item.id : null, chosen?.raw)
    }

    const prompt: PendingDevicePrompt = { id, host, guest: guest ?? null, session: ses, kind, origin, items, finish, cleanup }
    pendingDevices.set(id, prompt)
    activeDeviceByKind.set(kind, prompt)
    host.once('destroyed', onGone)
    guest?.once('destroyed', onGone)
    sendDeviceState(prompt, 'browser:device-prompt')
    return prompt
  }

  function askSitePermission(
    host: WebContents | null,
    guest: WebContents | null | undefined,
    origin: string,
    permission: string,
    detail?: string
  ): Promise<BrowserPermissionDecision> {
    if (!isInteractiveHost(host)) return Promise.resolve('deny')
    const label = PROMPTABLE_PERMISSIONS[permission] ?? permission
    const id = randomBytes(8).toString('hex')
    return new Promise(resolve => {
      let settled = false
      const onGone = () => finish('dismiss')
      const timer = setTimeout(() => finish('dismiss'), 60_000)
      const cleanup = () => {
        clearTimeout(timer)
        try { host.removeListener('destroyed', onGone) } catch { /* gone */ }
        try { guest?.removeListener('destroyed', onGone) } catch { /* gone */ }
        pendingPerms.delete(id)
      }
      const finish = (decision: BrowserPermissionDecision) => {
        if (settled) return
        settled = true
        cleanup()
        if (!host.isDestroyed()) host.send('browser:permission-closed', { id })
        resolve(decision)
      }
      pendingPerms.set(id, { id, host, origin, permission, finish, cleanup })
      host.once('destroyed', onGone)
      guest?.once('destroyed', onGone)
      const payload: BrowserPermissionPrompt = { id, origin: origin || 'This site', permission, label, ...(detail ? { detail } : {}) }
      host.send('browser:permission-prompt', payload)
    })
  }

  const wcFromFrame = (frame: WebFrameMain | null | undefined): WebContents | null => {
    if (!frame) return null
    try { return typeof webContents?.fromFrame === 'function' ? webContents.fromFrame(frame) ?? null : null } catch { return null }
  }

  const wcUrl = (wc: WebContents | null | undefined): string => {
    if (!wc) return ''
    try {
      if (typeof wc.isDestroyed === 'function' && wc.isDestroyed()) return ''
      return typeof wc.getURL === 'function' ? wc.getURL() : ''
    } catch { return '' }
  }

  function attachSession(ses: Session, isFilePartition: boolean, profile: BrowserProfile = 'work'): void {
    if (isFilePartition) {
      const fileGrants = new Set(['clipboard-sanitized-write'])
      ses.setPermissionRequestHandler((_wc, perm, cb) => cb(fileGrants.has(perm)))
      ses.setPermissionCheckHandler((_wc, perm) => fileGrants.has(perm))
      return
    }

    ses.setPermissionCheckHandler((wc, perm, requestingOrigin) => {
      if (AUTO_BROWSER_GRANTS.has(perm)) return true
      if (PICKER_GATED_PERMISSIONS.has(perm)) return true
      const origin = originOf(requestingOrigin) || originOf(wcUrl(wc))
      return getSiteGrant(origin, perm, profile) === 'allow'
    })

    ses.setPermissionRequestHandler((wc, perm, cb, details) => {
      if (AUTO_BROWSER_GRANTS.has(perm)) { cb(true); return }
      const origin = originOf((details as { requestingUrl?: string })?.requestingUrl) || originOf(wcUrl(wc))
      const saved = getSiteGrant(origin, perm, profile)
      if (saved === 'allow') { cb(true); return }
      if (saved === 'deny') { cb(false); return }
      if (!Object.hasOwn(PROMPTABLE_PERMISSIONS, perm)) { cb(false); return }

      const host = opts.resolveHost(wc)
      if (!isInteractiveHost(host)) { cb(false); return }
      const mediaTypes = (details as { mediaTypes?: string[] })?.mediaTypes
      const detail = perm === 'media' && Array.isArray(mediaTypes) && mediaTypes.length
        ? mediaTypes.map(m => (m === 'audio' ? 'Microphone' : m === 'video' ? 'Camera' : m)).join(' & ')
        : perm === 'openExternal' && typeof (details as { externalURL?: string })?.externalURL === 'string'
          ? (details as { externalURL?: string }).externalURL
          : undefined

      void askSitePermission(host, wc, origin, perm, detail).then(decision => {
        if (decision === 'allow') { setSiteGrant(origin, perm, 'allow', profile); cb(true) }
        else if (decision === 'allow-once') cb(true)
        else if (decision === 'deny') { setSiteGrant(origin, perm, 'deny', profile); cb(false) }
        else cb(false)
      })
    })

    if (typeof ses.setDevicePermissionHandler === 'function') {
      ses.setDevicePermissionHandler(details => {
        const origin = originOf(details.origin)
        const kind = details.deviceType
        if (kind !== 'hid' && kind !== 'usb' && kind !== 'serial') return false
        const key = deviceGrantKey(kind, details.device as unknown as Record<string, any>)
        return hasDeviceGrant(origin, key, profile)
      })
    }

    // WebHID (VIA, QMK, Wooting, keyboard and hardware configurators).
    ses.on('select-hid-device', (event, details, callback) => {
      event.preventDefault()
      const wc = wcFromFrame(details.frame)
      const origin = originOf(details.frame?.origin || details.frame?.url) || 'This site'
      const host = opts.resolveHost(wc)
      const initial = (details.deviceList ?? []).map(d => ({ item: formatHidDevice(d), raw: d as unknown as Record<string, any> }))
      openDevicePicker(host, wc, 'hid', origin, initial, (selectedId, raw) => {
        if (selectedId && raw) addDeviceGrant(origin, deviceGrantKey('hid', raw), profile)
        callback(selectedId ?? undefined)
      }, ses)
    })
    ses.on('hid-device-added', (_event, details) => {
      const active = activeDeviceByKind.get('hid')
      if (!active || active.session !== ses || !details.device) return
      active.items.set(details.device.deviceId, { item: formatHidDevice(details.device), raw: details.device as unknown as Record<string, any> })
      sendDeviceState(active, 'browser:device-update')
    })
    ses.on('hid-device-removed', (_event, details) => {
      const active = activeDeviceByKind.get('hid')
      if (!active || active.session !== ses || !details.device) return
      if (active.items.delete(details.device.deviceId)) sendDeviceState(active, 'browser:device-update')
    })

    // WebUSB (web flashers, Android WebADB, hardware configurators).
    ses.on('select-usb-device', (event, details, callback) => {
      event.preventDefault()
      const wc = wcFromFrame(details.frame)
      const origin = originOf(details.frame?.origin || details.frame?.url) || 'This site'
      const host = opts.resolveHost(wc)
      const initial = (details.deviceList ?? []).map(d => ({ item: formatUsbDevice(d), raw: d as unknown as Record<string, any> }))
      openDevicePicker(host, wc, 'usb', origin, initial, (selectedId, raw) => {
        if (selectedId && raw) addDeviceGrant(origin, deviceGrantKey('usb', raw), profile)
        callback(selectedId ?? undefined)
      }, ses)
    })
    ses.on('usb-device-added', (_event, device) => {
      const active = activeDeviceByKind.get('usb')
      if (!active || active.session !== ses || !device) return
      active.items.set(device.deviceId, { item: formatUsbDevice(device), raw: device as unknown as Record<string, any> })
      sendDeviceState(active, 'browser:device-update')
    })
    ses.on('usb-device-removed', (_event, device) => {
      const active = activeDeviceByKind.get('usb')
      if (!active || active.session !== ses || !device) return
      if (active.items.delete(device.deviceId)) sendDeviceState(active, 'browser:device-update')
    })

    // WebSerial (ESP Web Tools, serial microcontrollers).
    ses.on('select-serial-port', (event, portList, wc, callback) => {
      event.preventDefault()
      const origin = originOf(wc && !wc.isDestroyed() ? wc.getURL() : '') || 'This site'
      const host = opts.resolveHost(wc)
      const initial = (portList ?? []).map(p => ({ item: formatSerialPort(p), raw: p as unknown as Record<string, any> }))
      openDevicePicker(host, wc, 'serial', origin, initial, (selectedId, raw) => {
        if (selectedId && raw) addDeviceGrant(origin, deviceGrantKey('serial', raw), profile)
        callback(selectedId ?? '')
      }, ses)
    })
    ses.on('serial-port-added', (_event, port) => {
      const active = activeDeviceByKind.get('serial')
      if (!active || active.session !== ses || !port) return
      active.items.set(port.portId, { item: formatSerialPort(port), raw: port as unknown as Record<string, any> })
      sendDeviceState(active, 'browser:device-update')
    })
    ses.on('serial-port-removed', (_event, port) => {
      const active = activeDeviceByKind.get('serial')
      if (!active || active.session !== ses || !port) return
      if (active.items.delete(port.portId)) sendDeviceState(active, 'browser:device-update')
    })

    // Screen sharing (`navigator.mediaDevices.getDisplayMedia`).
    if (typeof ses.setDisplayMediaRequestHandler === 'function') {
      ses.setDisplayMediaRequestHandler((request, callback) => {
        const wc = wcFromFrame(request.frame)
        const origin = originOf(request.securityOrigin || request.frame?.origin || request.frame?.url) || 'This site'
        const host = opts.resolveHost(wc)
        if (!host) { callback(null); return }
        void getSourcesFn({ types: ['screen', 'window'] }).then(sources => {
          const byId = new Map(sources.map(s => [s.id, s]))
          const initial = sources.map(s => ({
            item: { id: s.id, name: s.name || s.id, detail: s.id.startsWith('screen:') ? 'Entire screen' : 'Window' }
          }))
          openDevicePicker(host, wc, 'display', origin, initial, selectedId => {
            const picked = selectedId ? byId.get(selectedId) : undefined
            callback(picked ? { video: picked } : null)
          })
        }).catch(() => callback(null))
      })
    }
  }

  function attachWebContents(contents: WebContents): void {
    // Web Bluetooth fires repeatedly on the guest WebContents while scanning until callback(deviceId | '') is called.
    contents.on('select-bluetooth-device', (event, devices, callback) => {
      event.preventDefault()
      const existing = activeDeviceByKind.get('bluetooth')
      if (existing && existing.guest === contents) {
        for (const d of devices) existing.items.set(d.deviceId, { item: formatBluetoothDevice(d) })
        sendDeviceState(existing, 'browser:device-update')
        return
      }
      const origin = originOf(!contents.isDestroyed() ? contents.getURL() : '') || 'This site'
      const host = opts.resolveHost(contents)
      const initial = devices.map(d => ({ item: formatBluetoothDevice(d) }))
      openDevicePicker(host, contents, 'bluetooth', origin, initial, selectedId => {
        callback(selectedId ?? '')
      })
    })
  }

  async function promptExternal(host: WebContents | null, origin: string, url: string, profile: BrowserProfile = 'work'): Promise<boolean> {
    if (!isSafeExternalUrl(url)) return false
    const scheme = new URL(url).protocol.replace(/:$/, '')
    const permKey = `openExternal:${scheme}`
    const saved = getSiteGrant(origin, permKey, profile)
    if (saved === 'allow') { await openExternalFn(url).catch(() => {}); return true }
    if (saved === 'deny') return false
    const decision = await askSitePermission(host, null, origin, 'openExternal', url.slice(0, 200))
    if (decision === 'allow') setSiteGrant(origin, permKey, 'allow', profile)
    else if (decision === 'deny') setSiteGrant(origin, permKey, 'deny', profile)
    if (decision === 'allow' || decision === 'allow-once') {
      await openExternalFn(url).catch(() => {})
      return true
    }
    return false
  }

  function registerIpc(ipcMain: Pick<IpcMain, 'handle'>): void {
    ipcMain.handle('browser:device-respond', (event: IpcMainInvokeEvent, id: unknown, deviceId: unknown) => {
      const prompt = pendingDevices.get(String(id ?? ''))
      if (!prompt || prompt.host !== event.sender) return false
      prompt.finish(typeof deviceId === 'string' && deviceId ? deviceId : null)
      return true
    })
    ipcMain.handle('browser:permission-respond', (event: IpcMainInvokeEvent, id: unknown, decision: unknown) => {
      const prompt = pendingPerms.get(String(id ?? ''))
      if (!prompt || prompt.host !== event.sender) return false
      const valid: BrowserPermissionDecision = decision === 'allow' || decision === 'allow-once' || decision === 'deny' ? decision : 'dismiss'
      prompt.finish(valid)
      return true
    })
  }

  function clearAll(): void {
    for (const p of [...pendingDevices.values()]) p.finish(null)
    for (const p of [...pendingPerms.values()]) p.finish('dismiss')
  }

  return { attachSession, attachWebContents, promptExternal, registerIpc, clearAll }
}
