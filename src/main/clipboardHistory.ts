import { createHash, randomUUID } from 'node:crypto'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { MAX_CLIPBOARD_HISTORY, type ClipboardHistoryEntry } from '../shared/types'

export { MAX_CLIPBOARD_HISTORY }
export const MAX_TEXT_CHARS = 500_000
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024
export const MAX_THUMB_W = 240
export const MAX_THUMB_H = 160
export const PREVIEW_CHARS = 240
export const CLIPBOARD_POLL_MS = 1_000

const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/bmp'] as const
const osFormat = (name: string) => `electron application/osclipboard;format="${name}"`
// Microsoft Windows clipboard privacy formats honored by Win+V and password managers.
export const WINDOWS_EXCLUDE_MONITOR_MIME = osFormat('ExcludeClipboardContentFromMonitorProcessing')
export const WINDOWS_CAN_HISTORY_MIME = osFormat('CanIncludeInClipboardHistory')
export const WINDOWS_CAN_CLOUD_MIME = osFormat('CanUploadToCloudClipboard')

interface StoredText {
  id: string
  kind: 'text'
  sig: string
  copiedAt: number
  text: string
  preview: string
  charCount: number
  lineCount: number
}

interface StoredImage {
  id: string
  kind: 'image'
  sig: string
  copiedAt: number
  png: Buffer
  thumbDataUrl: string
  width: number
  height: number
  bytes: number
}

type StoredEntry = StoredText | StoredImage

export interface ClipboardHistoryDeps {
  has(mime: string): Promise<boolean>
  /** Reads the 4-byte little-endian DWORD of a Windows clipboard flag format, or null if absent/unreadable. */
  readFlagDword?(mime: string): Promise<number | null>
  readText(): Promise<string>
  readImagePng(): Promise<Buffer | null>
  inspectImage(png: Buffer): { width: number; height: number; thumbPng: Buffer } | null
  writeText(text: string): Promise<void>
  writeImagePng(png: Buffer): Promise<void>
  onChange?(entries: ClipboardHistoryEntry[]): void
  now?(): number
  makeId?(): string
}

export interface ClipboardHistoryController {
  sample(options?: { includeImages?: boolean }): Promise<void>
  recordText(text: string): void
  list(): ClipboardHistoryEntry[]
  recopy(id: string): Promise<boolean>
  readEntry(id: string): Promise<{ kind: 'text'; text: string } | { kind: 'image'; base64: string; bytes: number } | null>
  remove(id: string): boolean
  clear(): boolean
  start(intervalMs?: number): void
  stop(): void
}

const hashBuf = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex')

const textPreview = (text: string): { preview: string; charCount: number; lineCount: number } => {
  const normalized = text.replace(/\r\n/g, '\n')
  const compact = normalized.trim().replace(/[ \t]+/g, ' ')
  const preview = compact.length > PREVIEW_CHARS ? `${compact.slice(0, PREVIEW_CHARS)}…` : compact
  return { preview, charCount: text.length, lineCount: normalized.split('\n').length }
}

const toPublic = (entry: StoredEntry): ClipboardHistoryEntry =>
  entry.kind === 'text'
    ? { id: entry.id, kind: 'text', copiedAt: entry.copiedAt, preview: entry.preview, charCount: entry.charCount, lineCount: entry.lineCount }
    : { id: entry.id, kind: 'image', copiedAt: entry.copiedAt, preview: '', thumbDataUrl: entry.thumbDataUrl, width: entry.width, height: entry.height, bytes: entry.bytes }

/** RAM-only LRU ring of the last 10 text snippets and images seen on the OS clipboard (11th replaces oldest). Never writes to disk. */
export function createClipboardHistory(deps: ClipboardHistoryDeps): ClipboardHistoryController {
  const now = deps.now ?? (() => Date.now())
  const makeId = deps.makeId ?? (() => randomUUID())
  let items: StoredEntry[] = []
  let lastSig = ''
  let sampling = false
  let timer: ReturnType<typeof setInterval> | null = null

  const emit = () => deps.onChange?.(items.map(toPublic))

  // Honor all three Microsoft Windows clipboard privacy flags; fail closed when a privacy flag exists but cannot be decoded.
  const isSecret = async (): Promise<boolean> => {
    const [excludeMon, hasHist, hasCloud] = await Promise.all([
      deps.has(WINDOWS_EXCLUDE_MONITOR_MIME).catch(() => false),
      deps.has(WINDOWS_CAN_HISTORY_MIME).catch(() => false),
      deps.has(WINDOWS_CAN_CLOUD_MIME).catch(() => false)
    ])
    if (excludeMon) return true
    if (!hasHist && !hasCloud) return false
    if (!deps.readFlagDword) return true
    let historyAllowed: boolean | null = null
    if (hasHist) {
      const val = await deps.readFlagDword(WINDOWS_CAN_HISTORY_MIME).catch(() => null)
      if (val === null || val === 0) return true
      historyAllowed = true
    }
    if (hasCloud && historyAllowed !== true) {
      const val = await deps.readFlagDword(WINDOWS_CAN_CLOUD_MIME).catch(() => null)
      if (val === null || val === 0) return true
    }
    return false
  }

  const pushOrPromote = (sig: string, build: () => StoredEntry | null): boolean => {
    const idx = items.findIndex(item => item.sig === sig)
    if (idx >= 0) {
      const existing = { ...items[idx], copiedAt: now() }
      items = [existing, ...items.slice(0, idx), ...items.slice(idx + 1)]
      emit()
      return true
    }
    const created = build()
    if (!created) return false
    items = [created, ...items].slice(0, MAX_CLIPBOARD_HISTORY)
    emit()
    return true
  }

  const recordText = (raw: string) => {
    if (typeof raw !== 'string' || !raw.trim()) return
    const text = raw.length > MAX_TEXT_CHARS ? raw.slice(0, MAX_TEXT_CHARS) : raw
    const sig = `t:${hashBuf(text)}`
    if (sig === lastSig && items[0]?.sig === sig) return
    lastSig = sig
    pushOrPromote(sig, () => ({
      id: makeId(),
      kind: 'text',
      sig,
      copiedAt: now(),
      text,
      ...textPreview(text)
    }))
  }

  const sample = async (options: { includeImages?: boolean } = {}) => {
    if (sampling) return
    sampling = true
    const includeImages = options.includeImages ?? true
    try {
      if (await isSecret()) return

      const hasText = await deps.has('text/plain').catch(() => false)
      if (hasText) {
        const text = await deps.readText()
        // Re-check privacy markers after reading to close the async TOCTOU window with password managers.
        if (await isSecret()) return
        if (text && text.trim()) {
          const capped = text.length > MAX_TEXT_CHARS ? text.slice(0, MAX_TEXT_CHARS) : text
          const sig = `t:${hashBuf(capped)}`
          if (sig === lastSig) return
          lastSig = sig
          pushOrPromote(sig, () => ({
            id: makeId(),
            kind: 'text',
            sig,
            copiedAt: now(),
            text: capped,
            ...textPreview(capped)
          }))
          return
        }
      }

      if (!includeImages) return

      let hasImage = false
      for (const mime of IMAGE_MIMES) {
        if (await deps.has(mime).catch(() => false)) { hasImage = true; break }
      }
      if (!hasImage) return

      const png = await deps.readImagePng()
      if (await isSecret()) return
      if (!png || png.byteLength === 0) return
      const sig = `i:${hashBuf(png)}`
      if (sig === lastSig) return
      // Record lastSig before the size cap so an oversized image is skipped once instead of re-decoded on later checks.
      lastSig = sig
      if (png.byteLength > MAX_IMAGE_BYTES) return
      pushOrPromote(sig, () => {
        const info = deps.inspectImage(png)
        if (!info || info.width <= 0 || info.height <= 0) return null
        return {
          id: makeId(),
          kind: 'image',
          sig,
          copiedAt: now(),
          png,
          thumbDataUrl: `data:image/png;base64,${info.thumbPng.toString('base64')}`,
          width: info.width,
          height: info.height,
          bytes: png.byteLength
        }
      })
    } catch {
      /* transient Windows clipboard lock from another app — retry on next tick */
    } finally {
      sampling = false
    }
  }

  const recopy = async (id: string): Promise<boolean> => {
    const idx = items.findIndex(item => item.id === id)
    if (idx < 0) return false
    const item = items[idx]
    if (item.kind === 'text') await deps.writeText(item.text)
    else await deps.writeImagePng(item.png)
    lastSig = item.sig
    const promoted = { ...item, copiedAt: now() }
    items = [promoted, ...items.slice(0, idx), ...items.slice(idx + 1)]
    emit()
    return true
  }

  const readEntry = async (id: string): Promise<{ kind: 'text'; text: string } | { kind: 'image'; base64: string; bytes: number } | null> => {
    const item = items.find(entry => entry.id === id)
    if (!item) return null
    await recopy(id)
    if (item.kind === 'text') return { kind: 'text', text: item.text }
    return { kind: 'image', base64: item.png.toString('base64'), bytes: item.bytes }
  }

  const remove = (id: string): boolean => {
    const before = items.length
    items = items.filter(item => item.id !== id)
    if (items.length === before) return false
    emit()
    return true
  }

  const clear = (): boolean => {
    if (!items.length) return false
    items = []
    emit()
    return true
  }

  const start = (intervalMs = CLIPBOARD_POLL_MS) => {
    if (timer) return
    void sample({ includeImages: true })
    // Poll text only on the 1 s timer; images are sampled on window focus, popover open, and copy actions to avoid repeated MB reads.
    timer = setInterval(() => { void sample({ includeImages: false }) }, intervalMs)
    timer.unref?.()
  }

  const stop = () => {
    if (!timer) return
    clearInterval(timer)
    timer = null
  }

  return { sample, recordText, list: () => items.map(toPublic), recopy, readEntry, remove, clear, start, stop }
}

export interface Electron44ClipboardLike {
  has(mimetype: string): Promise<boolean>
  read(): Promise<Array<{ types: string[]; getType(type: string): Promise<Blob | unknown> }>>
  readText(): Promise<string>
  write(items: unknown[]): Promise<void>
  writeText(text: string): Promise<void>
}

export interface NativeImageLike {
  isEmpty(): boolean
  getSize(): { width: number; height: number }
  toPNG(): Buffer
  resize(options: { width?: number; height?: number }): { toPNG(): Buffer }
}

/** Wires main-window-only clipboard history IPC channels against Electron 44's async clipboard API. */
export function registerClipboardHistoryIpc(
  ipcMain: Pick<IpcMain, 'handle'>,
  fromMainWindow: (event: IpcMainInvokeEvent) => void,
  electronClipboard: Electron44ClipboardLike,
  makeClipboardItem: (items: Record<string, Blob>) => unknown,
  createImageFromBuffer: (buf: Buffer) => NativeImageLike,
  sendChanged: (entries: ClipboardHistoryEntry[]) => void
): ClipboardHistoryController {
  const controller = createClipboardHistory({
    has: mime => electronClipboard.has(mime),
    readFlagDword: async mime => {
      const entries = await electronClipboard.read()
      for (const entry of entries) {
        if (!entry.types.includes(mime)) continue
        const blob = await entry.getType(mime)
        if (!blob || typeof (blob as Blob).arrayBuffer !== 'function') return null
        const buf = Buffer.from(await (blob as Blob).arrayBuffer())
        return buf.byteLength >= 4 ? buf.readUInt32LE(0) : null
      }
      return null
    },
    readText: () => electronClipboard.readText(),
    readImagePng: async () => {
      const entries = await electronClipboard.read()
      for (const entry of entries) {
        const mime = IMAGE_MIMES.find(m => entry.types.includes(m))
        if (!mime) continue
        const blob = await entry.getType(mime)
        if (!blob || typeof (blob as Blob).arrayBuffer !== 'function') continue
        const raw = Buffer.from(await (blob as Blob).arrayBuffer())
        if (mime === 'image/png') return raw
        const decoded = createImageFromBuffer(raw)
        if (!decoded || decoded.isEmpty()) continue
        return decoded.toPNG()
      }
      return null
    },
    inspectImage: png => {
      const img = createImageFromBuffer(png)
      if (!img || img.isEmpty()) return null
      const { width, height } = img.getSize()
      // Bound both width and height so narrow, very tall screenshots never retain a multi-MB thumbnail.
      const scale = Math.min(1, MAX_THUMB_W / Math.max(1, width), MAX_THUMB_H / Math.max(1, height))
      const thumbPng = scale < 1
        ? img.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }).toPNG()
        : png
      return { width, height, thumbPng }
    },
    writeText: text => electronClipboard.writeText(text),
    writeImagePng: async png => {
      const blob = new Blob([new Uint8Array(png)], { type: 'image/png' })
      await electronClipboard.write([makeClipboardItem({ 'image/png': blob })])
    },
    onChange: sendChanged
  })

  ipcMain.handle('clipboard:history-list', async event => { fromMainWindow(event); await controller.sample({ includeImages: true }); return controller.list() })
  ipcMain.handle('clipboard:history-recopy', (event, id: unknown) => { fromMainWindow(event); return typeof id === 'string' ? controller.recopy(id) : Promise.resolve(false) })
  ipcMain.handle('clipboard:history-read', (event, id: unknown) => { fromMainWindow(event); return typeof id === 'string' ? controller.readEntry(id) : Promise.resolve(null) })
  ipcMain.handle('clipboard:history-remove', (event, id: unknown) => { fromMainWindow(event); return typeof id === 'string' ? controller.remove(id) : false })
  ipcMain.handle('clipboard:history-clear', event => { fromMainWindow(event); return controller.clear() })
  return controller
}
