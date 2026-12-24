import { BrowserWindow, type IpcMain, type WebContents } from 'electron'
import { acceptFilters } from '../shared/picker'
import { atHand, pickOpen } from './picker'

/**
 * A website's upload field, answered by the Workstation's explorer. Chromium asks its debugger instead of opening Windows' window
 * (`Page.setInterceptFileChooserDialog`), and the files are handed to the field. Whatever cannot be done here (no debugger, the
 * Workstation window gone) leaves Windows' own window, as before.
 */

interface Watch { pick: AbortController | null; off: boolean }
const watched = new WeakMap<WebContents, Watch>()
/** The workflow recorder uses the same debugger connection: it must not attach a second one, nor detach this one. */
export const sharesDebugger = (guest: object): boolean => watched.has(guest as WebContents)

const intercept = (guest: WebContents, on: boolean, session?: string): Promise<unknown> =>
  guest.debugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled: on }, session || undefined)

const frames = new WeakMap<WebContents, Set<string>>() // the sessions of its frames from other sites
const all = (guest: WebContents, on: boolean) => Promise.all(['', ...(frames.get(guest) ?? [])].map(s => intercept(guest, on, s).catch(() => {})))

async function listen(guest: WebContents, session: string): Promise<void> {
  const send = (method: string, params?: object) => guest.debugger.sendCommand(method, params, session || undefined)
  await send('Page.enable')
  await intercept(guest, !watched.get(guest)?.off, session)
  // Frames from another site run in a process of their own and need the same.
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true })
}

interface Chooser { backendNodeId?: number; frameId?: string; mode: 'selectSingle' | 'selectMultiple' }
interface Tree { frame: { id: string; url: string; securityOrigin?: string }; childFrames?: Tree[] }

async function choose(guest: WebContents, watch: Watch, chooser: Chooser, session: string, note: (text: string) => void): Promise<void> {
  const send = <T>(method: string, params: object) => guest.debugger.sendCommand(method, params, session || undefined) as Promise<T>
  if (chooser.backendNodeId === undefined) {
    // A file window that is not an upload field: Chromium has already refused it. Step aside for this page, so the next click works.
    watch.off = true
    await all(guest, false)
    note("This page uses its own kind of file window. Click again and Windows' window opens.")
    return
  }
  watch.pick?.abort() // the user clicked again: the newer picker takes the older one's place
  const pick = watch.pick = new AbortController()
  const node = chooser.backendNodeId
  const { node: field } = await send<{ node: { attributes?: string[] } }>('DOM.describeNode', { backendNodeId: node })
  const at = field.attributes ?? []
  const attribute = (name: string): string | null => { for (let i = 0; i < at.length; i += 2) if (at[i] === name) return at[i + 1]; return null }
  const folder = attribute('webkitdirectory') !== null
  const multi = chooser.mode === 'selectMultiple' && !folder
  // The files go to the frame that asked, which may belong to another site than the page: the picker names that one.
  const hostOf = (url: string): string => { try { return new URL(url).host } catch { return '' } }
  const page = hostOf(guest.getURL())
  const { frameTree } = await send<{ frameTree: Tree }>('Page.getFrameTree', {}).catch(() => ({ frameTree: undefined as unknown as Tree }))
  const find = (t: Tree): Tree['frame'] | undefined => (t.frame.id === chooser.frameId ? t.frame : t.childFrames?.map(find).find(Boolean))
  const frame = frameTree ? find(frameTree) : undefined
  const asks = frame ? hostOf(frame.securityOrigin ?? '') || hostOf(frame.url) : page
  const site = asks && asks === page ? page : asks ? `${asks} (inside ${page || 'this page'})` : page ? `a frame inside ${page}` : 'this page'
  const filters = acceptFilters(attribute('accept') ?? '')
  const host = guest.hostWebContents
  const picked = await pickOpen(host && !host.isDestroyed() ? BrowserWindow.fromWebContents(host) : BrowserWindow.fromWebContents(guest), {
    title: `Upload to ${site}`,
    properties: folder ? ['openDirectory'] : multi ? ['openFile', 'multiSelections'] : ['openFile'],
    ...(filters.length ? { filters: [...filters, { name: 'All files', extensions: ['*'] }] } : {})
  }, { site, signal: pick.signal, quiet: !atHand(guest) })
  if (guest.isDestroyed() || pick.signal.aborted) return
  if (!picked.canceled && picked.filePaths.length) {
    await send('DOM.setFileInputFiles', { backendNodeId: node, files: picked.filePaths })
      .catch(() => note('The page changed before the files could be handed to it. Try the upload again.'))
  } else {
    // What Chromium tells a page when its own window is closed without a choice.
    const { object } = await send<{ object: { objectId: string } }>('DOM.resolveNode', { backendNodeId: node })
    await send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function () { this.dispatchEvent(new Event("cancel", { bubbles: true })) }' })
  }
}

export function watchUploads(guest: WebContents, note: (text: string) => void): void {
  const arm = () => {
    if (guest.isDestroyed() || guest.debugger.isAttached()) return
    try { guest.debugger.attach('1.3') } catch { return } // Windows' own window stays for this page
    const watch: Watch = watched.get(guest) ?? { pick: null, off: false }
    watched.set(guest, watch)
    frames.set(guest, new Set())
    void listen(guest, '').catch(() => {})
  }
  guest.debugger.on('message', (_event, method, params, session) => {
    const watch = watched.get(guest)
    if (!watch) return
    if (method === 'Target.attachedToTarget' && params.targetInfo?.type === 'iframe') {
      frames.get(guest)?.add(params.sessionId)
      void listen(guest, params.sessionId).catch(() => {})
    } else if (method === 'Target.detachedFromTarget') frames.get(guest)?.delete(params.sessionId)
    else if (method === 'Page.fileChooserOpened') void choose(guest, watch, params as Chooser, session ?? '', note).catch(() => note('The upload could not be handled. Try it again.'))
  })
  guest.debugger.on('detach', () => { watched.get(guest)?.pick?.abort(); watched.delete(guest) }) // listened to again at the next load
  // A page that leaves takes its open picker with it, and the next one is listened to again.
  guest.on('did-start-navigation', details => {
    if (!details.isMainFrame || details.isSameDocument) return
    const watch = watched.get(guest)
    watch?.pick?.abort()
    if (watch?.off) { watch.off = false; void all(guest, true) }
  })
  guest.on('destroyed', () => watched.get(guest)?.pick?.abort())
  guest.on('dom-ready', arm)
  guest.on('did-start-loading', arm)
}

/** The guest preload, before and after a page calls `showOpenFilePicker` and its sisters: those work only while nothing intercepts. */
export function registerUploadIpc(ipcMain: IpcMain): void {
  ipcMain.handle('upload:native-files', async (event, on: unknown) => {
    const watch = watched.get(event.sender)
    if (!watch || !event.sender.debugger.isAttached()) return
    watch.off = on === true
    await all(event.sender, !watch.off)
  })
}
