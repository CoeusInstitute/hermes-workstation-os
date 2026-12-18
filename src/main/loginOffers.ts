import type { App, BrowserWindow, IpcMain, IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { hostOf, isPublicMultiTenant, isSecureLoginUrl } from '../shared/loginFill'
import {
  addNeverSave,
  classifyLoginCandidate,
  importLoginsCsvDialog,
  isNeverSave,
  listNeverSave,
  removeNeverSave,
  saveLogin,
  type CsvImportSummary,
  type PublicLogin
} from './logins'

/**
 * Main-process login capture & save/update prompt coordinator.
 *
 * Security invariants:
 * - Guest preload sends `{ username, password }` straight to main (`guest:login-attempt`).
 * - Passwords live ONLY in short-lived RAM maps inside this module (60 s pending, 2 min offer),
 *   are purged immediately on accept/dismiss/never/tab-close/quit, and are NEVER sent to the
 *   Workstation renderer window, tab bridge, or logs.
 * - Prompts appear ONLY after sign-in succeeds (the page navigated or the password form disappeared
 *   without failing load) and ONLY when the credential is new or differs from what is stored.
 */

export interface PublicLoginOffer {
  offerId: string
  contentsId: number
  kind: 'save' | 'update'
  site: string
  username: string
}

interface PendingAttempt {
  contentsId: number
  site: string
  submitUrl: string
  username: string
  password: string
  at: number
  navigated: boolean
  timer: ReturnType<typeof setTimeout>
  verifyTimer?: ReturnType<typeof setTimeout>
}

interface ActiveOffer {
  offerId: string
  contentsId: number
  kind: 'save' | 'update'
  existingId?: string
  site: string
  username: string
  password: string
  timer: ReturnType<typeof setTimeout>
}

interface UsernameHint {
  site: string
  username: string
  at: number
}

export interface LoginOffersDeps {
  classify?: typeof classifyLoginCandidate
  save?: (input: { id?: string; site: string; username: string; password: string }) => PublicLogin
  isNever?: (site: string) => boolean
  addNever?: (site: string) => string[]
  removeNever?: (site: string) => string[]
  listNever?: () => string[]
  importCsv?: (win: BrowserWindow | null) => Promise<CsvImportSummary>
  /** Which pages are app windows (the Workstation window and its browser windows); without it, only the Workstation window. */
  isHost?: (contents: WebContents) => boolean
  /** Every app window's page: each is told about login prompts, and keeps only those of its own tabs (they are keyed by the tab's page id and hold no password). */
  hosts?: () => WebContents[]
  /** The window of the page that asked, for a dialog that belongs over it. */
  windowOf?: (contents: WebContents) => BrowserWindow | null
  minSettleMs?: number
  navVerifyDelayMs?: number
  pendingTtlMs?: number
  offerTtlMs?: number
}

export interface LoginOffersController {
  clearAll(): void
  /** Test/lifecycle hook: register webContents navigation listeners for a guest `<webview>`. */
  watchGuest(contents: Pick<WebContents, 'id' | 'getURL' | 'isDestroyed' | 'on' | 'once'>): void
}

const isErrorPage = (url: string): boolean => !url || /^(?:about:|chrome-error:|devtools:)/i.test(url)

export function registerLoginOffersIpc(
  ipcMain: IpcMain,
  app: Pick<App, 'on'>,
  getWindow: () => BrowserWindow | null,
  deps: LoginOffersDeps = {}
): LoginOffersController {
  const classify = deps.classify ?? classifyLoginCandidate
  const save = deps.save ?? (input => saveLogin(input))
  const checkNever = deps.isNever ?? isNeverSave
  const addNever = deps.addNever ?? addNeverSave
  const delNever = deps.removeNever ?? removeNeverSave
  const getNever = deps.listNever ?? listNeverSave
  const importCsv = deps.importCsv ?? importLoginsCsvDialog
  const minSettleMs = deps.minSettleMs ?? 250
  const navVerifyDelayMs = deps.navVerifyDelayMs ?? 900
  const pendingTtlMs = deps.pendingTtlMs ?? 60_000
  const offerTtlMs = deps.offerTtlMs ?? 120_000

  const pendingByTab = new Map<number, PendingAttempt>()
  const offersById = new Map<string, ActiveOffer>()
  const formStateByTab = new Map<number, boolean>()
  const hintsByTab = new Map<number, UsernameHint>()
  const watchedTabs = new Set<number>()

  const isHost = deps.isHost ?? ((contents: WebContents) => { const win = getWindow(); return Boolean(win && !win.isDestroyed() && contents === win.webContents) })
  const hosts = deps.hosts ?? (() => { const win = getWindow(); return win && !win.isDestroyed() ? [win.webContents] : [] })
  const fromMainWindow = (event: IpcMainInvokeEvent) => {
    if (!isHost(event.sender)) {
      throw new Error('login management is for the workstation window only')
    }
  }

  const isOwnedGuest = (sender: WebContents): boolean => Boolean(sender.getType() === 'webview' && sender.hostWebContents && isHost(sender.hostWebContents))

  const sendToWindow = (channel: string, payload: unknown) => {
    for (const host of hosts()) host.send(channel, payload)
  }

  function clearPending(contentsId: number): void {
    const p = pendingByTab.get(contentsId)
    if (!p) return
    clearTimeout(p.timer)
    if (p.verifyTimer) clearTimeout(p.verifyTimer)
    p.password = ''
    pendingByTab.delete(contentsId)
  }

  function clearOffer(offerId: string): void {
    const o = offersById.get(offerId)
    if (!o) return
    clearTimeout(o.timer)
    o.password = ''
    offersById.delete(offerId)
  }

  function clearTab(contentsId: number): void {
    clearPending(contentsId)
    formStateByTab.delete(contentsId)
    hintsByTab.delete(contentsId)
    watchedTabs.delete(contentsId)
    for (const [id, offer] of offersById) {
      if (offer.contentsId === contentsId) {
        clearOffer(id)
        sendToWindow('logins:offer-cleared', { offerId: id, contentsId })
      }
    }
  }

  function clearAll(): void {
    for (const id of [...pendingByTab.keys()]) clearPending(id)
    for (const id of [...offersById.keys()]) clearOffer(id)
    formStateByTab.clear()
    hintsByTab.clear()
  }

  function promoteIfSucceeded(contentsId: number, currentUrl: string): void {
    const p = pendingByTab.get(contentsId)
    if (!p) return
    // Must not still be sitting on a visible password form (failed login / wrong password).
    if (formStateByTab.get(contentsId) === true) return
    if (isErrorPage(currentUrl)) return
    if (Date.now() - p.at < minSettleMs && !p.navigated) return

    const { site, username, password } = p
    clearPending(contentsId)
    if (checkNever(site)) return

    const decision = classify(site, username, password)
    if (decision.kind === 'unchanged') return

    // Replace any stale offer on this same tab.
    for (const [id, existing] of offersById) {
      if (existing.contentsId === contentsId) clearOffer(id)
    }

    const offerId = randomUUID()
    const offer: ActiveOffer = {
      offerId,
      contentsId,
      kind: decision.kind,
      existingId: decision.kind === 'update' ? decision.id : undefined,
      site,
      username: decision.kind === 'update' ? (decision.username || username) : username,
      password,
      timer: setTimeout(() => {
        clearOffer(offerId)
        sendToWindow('logins:offer-cleared', { offerId, contentsId })
      }, offerTtlMs)
    }
    offersById.set(offerId, offer)
    const publicOffer: PublicLoginOffer = {
      offerId,
      contentsId,
      kind: offer.kind,
      site: offer.site,
      username: offer.username
    }
    sendToWindow('logins:offer', publicOffer)
  }

  function scheduleVerifyAfterNav(contentsId: number, getUrl: () => string): void {
    const p = pendingByTab.get(contentsId)
    if (!p) return
    p.navigated = true
    if (p.verifyTimer) clearTimeout(p.verifyTimer)
    // Wait briefly so the new page's guest preload can report `hasPasswordForm: true` if login failed and reloaded `/login`.
    p.verifyTimer = setTimeout(() => {
      const current = pendingByTab.get(contentsId)
      if (!current) return
      current.verifyTimer = undefined
      promoteIfSucceeded(contentsId, getUrl())
    }, navVerifyDelayMs)
  }

  function watchGuest(contents: Pick<WebContents, 'id' | 'getURL' | 'isDestroyed' | 'on' | 'once'>): void {
    if (watchedTabs.has(contents.id)) return
    watchedTabs.add(contents.id)
    const cid = contents.id
    const safeUrl = () => (contents.isDestroyed() ? '' : contents.getURL())
    contents.on('did-finish-load', () => {
      if (pendingByTab.has(cid)) scheduleVerifyAfterNav(cid, safeUrl)
    })
    contents.on('did-navigate-in-page', () => {
      if (pendingByTab.has(cid)) scheduleVerifyAfterNav(cid, safeUrl)
    })
    contents.on('did-fail-load', (_ev, code, _desc, _url, isMainFrame) => {
      // Ignore benign aborted navigations (-3); real load failures mean login did not succeed.
      if (isMainFrame && code !== -3) clearPending(cid)
    })
    contents.once('destroyed', () => clearTab(cid))
  }

  app.on('web-contents-created', (_e, contents) => {
    if (contents.getType() === 'webview') watchGuest(contents)
  })
  app.on('will-quit', () => clearAll())

  // Guest-to-main channels (never forwarded raw to the Workstation window).
  ipcMain.on('guest:form-state', (event: IpcMainEvent, payload: unknown) => {
    const sender = event.sender
    if (!isOwnedGuest(sender)) return
    watchGuest(sender)
    const hasPasswordForm = Boolean((payload as { hasPasswordForm?: unknown } | null)?.hasPasswordForm)
    const cid = sender.id
    const url = sender.getURL()
    const prev = formStateByTab.get(cid)
    formStateByTab.set(cid, hasPasswordForm)
    if (prev !== hasPasswordForm) {
      sendToWindow('browser:form-state', { contentsId: cid, hasPasswordForm, url })
    }
    // If a login was just submitted and the password form just disappeared, login succeeded!
    if (!hasPasswordForm && pendingByTab.has(cid)) {
      const p = pendingByTab.get(cid)!
      if (Date.now() - p.at >= minSettleMs || p.navigated) {
        promoteIfSucceeded(cid, url)
      } else {
        scheduleVerifyAfterNav(cid, () => (sender.isDestroyed() ? '' : sender.getURL()))
      }
    }
  })

  ipcMain.on('guest:username-hint', (event: IpcMainEvent, payload: unknown) => {
    const sender = event.sender
    if (!isOwnedGuest(sender)) return
    const url = sender.getURL()
    if (!isSecureLoginUrl(url)) return
    const site = hostOf(url)
    const username = String((payload as { username?: unknown } | null)?.username ?? '').trim().slice(0, 200)
    if (!site || !username) return
    hintsByTab.set(sender.id, { site, username, at: Date.now() })
  })

  ipcMain.on('guest:login-attempt', (event: IpcMainEvent, payload: unknown) => {
    const sender = event.sender
    if (!isOwnedGuest(sender)) return
    watchGuest(sender)
    const url = sender.getURL()
    if (!isSecureLoginUrl(url)) return
    const site = hostOf(url)
    if (!site || isPublicMultiTenant(site) || checkNever(site)) return
    const data = (payload ?? {}) as { username?: unknown; password?: unknown }
    const password = typeof data.password === 'string' ? data.password : ''
    if (!password || password.length > 2000) return

    let username = typeof data.username === 'string' ? data.username.trim().slice(0, 200) : ''
    if (!username) {
      const hint = hintsByTab.get(sender.id)
      if (hint && Date.now() - hint.at < 120_000 && (hint.site === site || hint.site.endsWith(`.${site}`) || site.endsWith(`.${hint.site}`))) {
        username = hint.username
      }
    }

    const cid = sender.id
    clearPending(cid)
    const attempt: PendingAttempt = {
      contentsId: cid,
      site,
      submitUrl: url,
      username,
      password,
      at: Date.now(),
      navigated: false,
      timer: setTimeout(() => clearPending(cid), pendingTtlMs)
    }
    pendingByTab.set(cid, attempt)
  })

  // Main-window IPC channels (password-free).
  ipcMain.handle('logins:import-csv', event => {
    fromMainWindow(event)
    return importCsv(deps.windowOf?.(event.sender) ?? getWindow()) // the file dialog belongs over the window that asked
  })

  ipcMain.handle('logins:respond-offer', (event, offerId: unknown, decision: unknown, editedUsername?: unknown) => {
    fromMainWindow(event)
    const id = String(offerId ?? '')
    const offer = offersById.get(id)
    if (!offer) return { ok: false, expired: true }
    const { site, existingId, password } = offer
    const finalUser = typeof editedUsername === 'string' && editedUsername.trim() ? editedUsername.trim().slice(0, 200) : offer.username
    // The offer (and the password it holds) is dropped only once its answer was carried out: a save the store refuses
    // leaves it to be tried again until it expires.
    if (decision === 'never') {
      addNever(site)
      clearOffer(id)
      return { ok: true, action: 'never', site }
    }
    if (decision !== 'accept') {
      clearOffer(id)
      return { ok: true, action: 'dismiss' }
    }
    if (!finalUser) throw new Error('enter a username before saving this login')
    const saved = save({ ...(existingId ? { id: existingId } : {}), site, username: finalUser, password })
    clearOffer(id)
    return { ok: true, action: offer.kind, login: saved }
  })

  ipcMain.handle('logins:never-list', event => {
    fromMainWindow(event)
    return getNever()
  })

  ipcMain.handle('logins:never-remove', (event, site: unknown) => {
    fromMainWindow(event)
    return delNever(String(site ?? ''))
  })

  return { clearAll, watchGuest }
}
