import type { FxMenuItem } from '../shared/explorer'

/**
 * Windows' own right-click menu for files (Extract All, 7-Zip, Open with Code, File Locksmith and whatever else is installed),
 * read and carried out in a process of its own. The programs that add rows to it run inside whoever asks for it, so a slow or
 * broken one must not take the app, or the folder listings of `fxHelper.ts`, with it.
 *
 * The window never names a command: it gets the rows with numbers, and sends back the number of one of them.
 */
const koffi = require('koffi') as typeof import('koffi')
const user = koffi.load('user32.dll')
const shell = koffi.load('shell32.dll')
const ole = koffi.load('ole32.dll')
ole.func('int OleInitialize(void *)')(null)

export interface FxMenuAsk { id: string; op: 'menu' | 'run' | 'verb'; paths?: string[]; token?: string; item?: number; verb?: string }

const Parse = shell.func('int SHParseDisplayName(const char16_t *, void *, _Out_ void **, uint32_t, void *)')
const ArrayOf = shell.func('int SHCreateShellItemArrayFromIDLists(uint32_t, void **, _Out_ void **)')
const FreeId = shell.func('void ILFree(void *)')
const Bind = koffi.proto('int FxmBind(void *, void *, const void *, const void *, _Out_ void **)')
const Ask = koffi.proto('int FxmAsk(void *, const void *, _Out_ void **)')
const Release = koffi.proto('uint32_t FxmRelease(void *)')
const Query = koffi.proto('int FxmQuery(void *, void *, uint32_t, uint32_t, uint32_t, uint32_t)')
const Handle = koffi.proto('int FxmHandle(void *, uint32_t, uintptr_t, intptr_t)')
const Verb = koffi.proto('int FxmVerb(void *, uintptr_t, uint32_t, void *, void *, uint32_t)')
const Invoke = koffi.proto('int FxmInvoke(void *, void *)')
const CreatePopupMenu = user.func('void *CreatePopupMenu()')
const DestroyMenu = user.func('int DestroyMenu(void *)')
const Count = user.func('int GetMenuItemCount(void *)')
const Info = user.func('int GetMenuItemInfoW(void *, uint32_t, int, void *)')
const Peek = user.func('int PeekMessageW(void *, void *, uint32_t, uint32_t, uint32_t)')
const Translate = user.func('int TranslateMessage(void *)')
const Dispatch = user.func('intptr_t DispatchMessageW(void *)')
const NextWindow = user.func('void *FindWindowExW(void *, void *, const char16_t *, const char16_t *)')
const OwnerOf = user.func('uint32_t GetWindowThreadProcessId(void *, void *)')
const Visible = user.func('int IsWindowVisible(void *)')
const Place = user.func('int SetWindowPos(void *, intptr_t, int, int, int, int, uint32_t)')
const Front = user.func('int SetForegroundWindow(void *)')

const guid = (text: string) => { const b = Buffer.from(text.replace(/-/g, ''), 'hex'); b.subarray(0, 4).reverse(); b.subarray(4, 6).reverse(); b.subarray(6, 8).reverse(); return b }
const UI_OBJECT = guid('3981e225-f559-11d3-8e3a-00c04f6837d5'), CONTEXT_MENU = guid('000214e4-0000-0000-c000-000000000046'), CONTEXT_MENU_2 = guid('000214f4-0000-0000-c000-000000000046')
const slot = (object: unknown, i: number) => koffi.decode(koffi.decode(object, 'void *'), i * 8, 'void *')
const release = (object: unknown) => { if (object) koffi.call(slot(object, 2), Release, object) }
const LAST = 0x7fff
/** What the explorer does itself, with undo and the Recycle Bin, is not offered a second time without them. */
const OURS = new Set(['open', 'openas', 'cut', 'copy', 'paste', 'delete', 'rename', 'copyaspath', 'properties'])

interface Held { token: string; menu: unknown; context: unknown; context2: unknown; verbs: Map<number, string> }
let held: Held | null = null
function drop(): void {
  if (!held) return
  DestroyMenu(held.menu); release(held.context2); release(held.context)
  held = null
}

function build(token: string, paths: string[]): FxMenuItem[] {
  drop()
  const ids: unknown[] = [], list: unknown[] = [null], context: unknown[] = [null], context2: unknown[] = [null]
  try {
    for (const path of paths) { const one: unknown[] = [null]; if (Parse(path, null, one, 0, null)) throw new Error('Windows could not find it.'); ids.push(one[0]) }
    if (ArrayOf(ids.length, ids, list)) throw new Error('Windows has no menu for these.')
    if (koffi.call(slot(list[0], 3), Bind, list[0], null, UI_OBJECT, CONTEXT_MENU, context)) throw new Error('Windows has no menu for these.')
  } finally { release(list[0]); for (const one of ids) FreeId(one) }
  koffi.call(slot(context[0], 0), Ask, context[0], CONTEXT_MENU_2, context2)
  const menu = CreatePopupMenu(), verbs = new Map<number, string>()
  held = { token, menu, context: context[0], context2: context2[0], verbs }
  koffi.call(slot(context[0], 3), Query, context[0], menu, 0, 1, LAST, 0)
  return read(menu, 0)
}
function read(menu: unknown, depth: number): FxMenuItem[] {
  const { context, context2, verbs } = held!, out: FxMenuItem[] = []
  for (let i = 0; i < Math.min(200, Count(menu) as number); i += 1) {
    const text = Buffer.alloc(1024), info = Buffer.alloc(80)
    info.writeUInt32LE(80, 0); info.writeUInt32LE(0x1 | 0x2 | 0x4 | 0x40 | 0x100, 4); info.writeBigUInt64LE(koffi.address(text), 56); info.writeUInt32LE(500, 64)
    if (!Info(menu, i, 1, info)) continue
    if (info.readUInt32LE(8) & 0x800) { if (out.length && !out.at(-1)!.line) out.push({ id: 0, label: '', line: true }); continue }
    const id = info.readUInt32LE(16), off = Boolean(info.readUInt32LE(12) & 3)
    const label = text.toString('utf16le').split('\0')[0].split('\t')[0].replace(/&(.)/g, '$1').trim()
    if (!label) continue // drawn by its own program: there is nothing to show here
    if (info.readBigUInt64LE(24)) {
      if (depth > 2) continue
      const sub = koffi.decode(info, 24, 'void *')
      if (context2) koffi.call(slot(context2, 6), Handle, context2, 0x117, koffi.address(sub), i) // as if it was opened: many fill theirs only then
      const items = read(sub, depth + 1)
      if (items.some(x => !x.line)) out.push({ id: 0, label, sub: items })
      continue
    }
    if (id < 1 || id >= LAST) continue
    const name = Buffer.alloc(520)
    let verb = ''
    try { if (koffi.call(slot(context, 5), Verb, context, id - 1, 4, null, name, 255) === 0) verb = name.toString('utf16le').split('\0')[0] } catch { /* a row without a name */ }
    verbs.set(id, verb) // some programs add the same row twice: it is shown once
    if (!OURS.has(verb.toLowerCase()) && !out.some(x => !x.sub && x.label === label)) out.push({ id, label, ...(off ? { off } : {}) })
  }
  while (out.at(-1)?.line) out.pop()
  return out
}

function run(id: number): void {
  if (!held?.verbs.has(id)) throw new Error('This menu is not open any more. Open it again.')
  const info = Buffer.alloc(104) // CMINVOKECOMMANDINFOEX, the row by its number
  info.writeUInt32LE(104, 0); info.writeUInt32LE(0x4000 | 0x100, 4)
  info.writeBigUInt64LE(BigInt(id - 1), 16); info.writeBigUInt64LE(BigInt(id - 1), 64); info.writeInt32LE(1, 40)
  before = new Set(windows().map(w => String(koffi.address(w))))
  pump()
  const code = koffi.call(slot(held.context, 4), Invoke, held.context, info) as number
  if (code && code >>> 0 !== 0x800704c7) throw new Error(`Windows could not do that (error ${(code >>> 0).toString(16)}).`) // that code: the user cancelled it
}

// ---- the windows these commands open (Properties, Extract) live in this process and need its messages passed on ----

const message = Buffer.alloc(48)
let before = new Set<string>(), beat: ReturnType<typeof setInterval> | undefined, quiet = 0
function windows(): unknown[] {
  const out: unknown[] = [], pid = Buffer.alloc(4)
  let at: unknown = null
  for (let i = 0; i < 5000 && (at = NextWindow(null, at, null, null)); i += 1) { OwnerOf(at, pid); if (pid.readUInt32LE() === process.pid && Visible(at)) out.push(at) }
  return out
}
function pump(): void {
  quiet = Date.now()
  if (beat) return
  let looked = 0
  beat = setInterval(() => {
    while (Peek(message, null, 0, 0, 1)) { Translate(message); Dispatch(message) }
    if (Date.now() - looked < 250) return
    looked = Date.now()
    const open = windows()
    for (const w of open) {
      const key = String(koffi.address(w))
      if (before.has(key)) continue
      before.add(key)
      Place(w, -1, 0, 0, 0, 0, 0x13); Place(w, -2, 0, 0, 0, 0, 0x13) // to the top of the others: Windows opens it behind the app that has the keyboard
      Front(w)
    }
    if (open.length) quiet = looked
    else if (looked - quiet > 20_000) { clearInterval(beat); beat = undefined }
  }, 15)
}

const port = (process as unknown as { parentPort: { postMessage(value: unknown): void; on(event: 'message', listener: (e: { data: FxMenuAsk }) => void): void } }).parentPort
port.on('message', ({ data: ask }) => {
  try {
    let result: unknown
    if (ask.op === 'menu') result = build(ask.token!, ask.paths!)
    else if (ask.op === 'run') { if (held?.token !== ask.token) throw new Error('This menu is not open any more. Open it again.'); run(ask.item!) }
    else {
      build(ask.id, ask.paths!)
      const hit = [...held!.verbs].find(([, verb]) => verb.toLowerCase() === ask.verb)
      if (!hit) throw new Error('Windows does not offer that for these.')
      run(hit[0])
    }
    port.postMessage({ id: ask.id, result })
  } catch (error) { port.postMessage({ id: ask.id, error: (error as Error).message }) }
})
