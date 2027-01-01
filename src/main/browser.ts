import { BrowserWindow, session } from 'electron'
import { basename, join } from 'node:path'
import { BROWSER_PARTITIONS, FILE_PARTITION, isBrowserPartition, PERSONAL_PARTITION, WORK_PARTITION, type BrowserProfile } from '../shared/browserProfiles'
import { createBrowserPermissions, isSafeExternalUrl, originOf, type BrowserPermissionsController } from './browserPermissions'
import { siteName } from '../shared/voiceControl'
import { forgetPageMenu, hostMenuPayload, recordPageMenu } from './pageMenu'
import { watchLeaveQuestion } from './leaveQuestion'
import { holdDownload } from './picker'
import { watchUploads } from './uploads'
import { attachPttForwarder } from './windowsControl'
import type { VoicePttEvent } from '../shared/types'

const PARTITION = WORK_PARTITION
/** The browser session a <webview> runs in, decided by main from the address it starts at (and validated against the two allowed browser profiles). */
export const partitionFor = (src: string, requestedPartition?: string): string =>
  /^file:/i.test(src.trim()) ? FILE_PARTITION : requestedPartition === PERSONAL_PARTITION ? PERSONAL_PARTITION : PARTITION
// about:blank is allowed so a new browser tab can start empty.
const allowedSrc = (src: string) => src === 'about:blank' || ['http:', 'https:', 'file:'].includes(new URL(src).protocol)

/** The user agent of `persist:hw-browser`: Electron's own without the app's name. `Electron/x` stays: without it Cloudflare's check fails (Turnstile 600010, measured in revision 53). */
export const cleanBrowserUserAgent = (ua: string): string =>
  ua
    .replace(/\s+(?:hermes[- ]?workstation|Hermes%20Workstation)\/[\d.]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim()

/** Exact Google sign-in hosts only: post-auth surfaces (mail.google.com, myaccount.google.com, drive) keep the user agent every other site gets. */
const GOOGLE_AUTH_HOSTS = new Set(['accounts.google.com', 'accounts.youtube.com'])
/** Microsoft's sign-in hosts: their pages withhold the passkey option from a user agent that names Electron (`fIsFidoSupported`, measured in revision 53). */
const MICROSOFT_AUTH_HOSTS = new Set(['login.microsoftonline.com', 'login.live.com'])
/** Microsoft Teams Web hosts: servers redirect any `Electron/x` user agent to retired Classic Teams stub `/statics/evergreen-assets/tabs/` or `/error/eoa` (blank screen, measured rev 78). */
const MICROSOFT_TEAMS_HOSTS = new Set(['teams.microsoft.com', 'teams.cloud.microsoft', 'teams.live.com'])
/** Exact URL filter passed to `webRequest.onBeforeSendHeaders` so ordinary HTTPS traffic never hops through main-process JS IPC. */
export const UA_OVERRIDE_URLS = [...GOOGLE_AUTH_HOSTS, ...MICROSOFT_AUTH_HOSTS, ...MICROSOFT_TEAMS_HOSTS].map(host => `https://${host}/*`)

const hostIn = (hosts: Set<string>, rawUrl: string): boolean => {
  try {
    return hosts.has(new URL(rawUrl).hostname.toLowerCase())
  } catch {
    return false
  }
}

export const isGoogleAuthUrl = (rawUrl: string): boolean => hostIn(GOOGLE_AUTH_HOSTS, rawUrl)
export const isMicrosoftTeamsUrl = (rawUrl: string): boolean => hostIn(MICROSOFT_TEAMS_HOSTS, rawUrl)
const stripElectronToken = (ua: string): string => ua.replace(/\s+Electron\/[\d.]+/g, '')

/** Sites whose filter refuses a browser that names Electron (seen on some Akamai-filtered sites): they get the user agent without it.
 *  shortcut: learned at a refusal and kept until the app closes; store them if the extra load on a first visit ever bothers. */
const refusing = new Set<string>()
export const setRefusing = (site: string, on: boolean): void => { if (on) refusing.add(site); else refusing.delete(site) }
/** The site an address belongs to ('login.example.com' is 'example.com'); '' for a number address or none. */
export function refusalSite(rawUrl: string): string {
  try { const { domain } = siteName(new URL(rawUrl).hostname.toLowerCase()); return /\.[a-z][a-z0-9-]*$/.test(domain) ? domain : '' } catch { return '' }
}
/** The refusal page of Akamai's filter, and only that one: a site's own "Access Denied" and Cloudflare's checks (which need the name) are not it. */
export const isRefusalPage = (title: string, text: string): boolean =>
  title === 'Access Denied' && /^\s*Access Denied\s+You don.t have permission to access .*server\.\s+Reference #?[\da-f.]+/.test(text)

/** The user agent a request to one address carries: Google's sign-in hosts Electron's whole native one (revision 47), Microsoft sign-in & Teams hosts and sites that refuse Electron the clean one without `Electron/x`, everything else the clean one. */
export const userAgentFor = (url: string, nativeUa: string, cleanUa: string): string =>
  isGoogleAuthUrl(url) && nativeUa ? nativeUa : (hostIn(MICROSOFT_AUTH_HOSTS, url) || isMicrosoftTeamsUrl(url) || refusing.has(refusalSite(url))) ? stripElectronToken(cleanUa) : cleanUa

/** Overwrites any existing User-Agent header in place (preserving casing) instead of creating duplicate keys. */
export function setUserAgentHeader(headers: Record<string, string>, value: string): void {
  const existing = Object.keys(headers).find(key => key.toLowerCase() === 'user-agent')
  headers[existing ?? 'User-Agent'] = value
}

/** The window's own chords pressed inside a page: 't', 'w', 'f', 'l', 'r', 'p' for bare Ctrl+T/W/F/L/R/P (plus F5 -> 'r'),
 *  'shift+b' for Ctrl+Shift+B (bookmarks bar), 'tab' or 'shift+tab' for Ctrl+Tab, 'shift+pageup'/'shift+pagedown' to move tabs,
 *  'alt+left'/'alt+right' for Back/Forward, and 'zoom+'/'zoom-'/'zoom0' for Ctrl+= / Ctrl+- / Ctrl+0. Anything else is left to the page. */
export type BrowserShortcut =
  | 't' | 'w' | 'f' | 'l' | 'r' | 'p' | 'escape'
  | 'shift+b' | 'tab' | 'shift+tab' | 'shift+pageup' | 'shift+pagedown'
  | 'alt+left' | 'alt+right' | 'zoom+' | 'zoom-' | 'zoom0'

export const shortcutKey = (input: { type: string; control: boolean; alt: boolean; shift: boolean; key: string }): BrowserShortcut | null => {
  if (input.type !== 'keyDown') return null
  const key = input.key.toLowerCase()
  if (!input.control && !input.alt && !input.shift && key === 'escape') return 'escape'
  if (!input.control && !input.alt && !input.shift && key === 'f5') return 'r'
  if (input.alt && !input.control && !input.shift) {
    if (key === 'arrowleft') return 'alt+left'
    if (key === 'arrowright') return 'alt+right'
    return null
  }
  if (!input.control || input.alt) return null
  if (key === 'tab') return input.shift ? 'shift+tab' : 'tab'
  if (input.shift && (key === 'pageup' || key === 'pagedown')) return key === 'pageup' ? 'shift+pageup' : 'shift+pagedown'
  if (input.shift && key === 'b') return 'shift+b'
  if (key === '=' || key === '+') return 'zoom+'
  if (!input.shift && key === '-') return 'zoom-'
  if (!input.shift && key === '0') return 'zoom0'
  return !input.shift && (key === 't' || key === 'w' || key === 'f' || key === 'l' || key === 'r' || key === 'p') ? key : null
}

/**
 * Decides how a `<webview>` `window.open` / `target="_blank"` request is handled:
 * - Local `hw-file-pages` tabs never open popups (`deny`).
 * - Explicit sized popups (`disposition === 'new-window'` with `width=`/`height=` features, used by OAuth
 *   "Continue with Google/Microsoft/GitHub" flows that need `window.opener.postMessage`) open as a hardened child popup (`popup`).
 * - `blob:http(s)://...` links (generated PDFs, receipts, exports) open in a hardened child window sharing the opener's renderer process (`popup`) because a separate `<webview>` cannot resolve another process's blob URL.
 * - Safe external app protocols (`mailto:`, `zoommtg:`, `msteams:`, `slack:`, `obsidian:`, `vscode:`, etc.) prompt before opening externally (`external`).
 * - Normal `target="_blank"` links (like Gmail's `Sign in`, email links, docs links) open in a new Canvas browser tab (`tab`, D1).
 */
export function classifyWindowOpen(details: { url: string; disposition?: string; features?: string; isFilePartition?: boolean }): 'tab' | 'popup' | 'external' | 'deny' {
  if (details.isFilePartition) return 'deny'
  const url = String(details.url ?? '').trim()
  const http = /^https?:/i.test(url)
  const blobHttp = /^blob:https?:\/\//i.test(url)
  const sizedPopup = details.disposition === 'new-window' && /\b(?:width|height)\s*=\s*\d+/i.test(String(details.features ?? ''))
  if (blobHttp) return 'popup'
  if (sizedPopup && (http || url === 'about:blank' || url === '')) return 'popup'
  if (http) return 'tab'
  if (isSafeExternalUrl(url)) return 'external'
  return 'deny'
}

/** A page may ask for at most `max` new tabs in any `windowMs`; the rest are dropped (D2). One limiter per guest. */
export const makeTabLimiter = (max = 4, windowMs = 5000) => {
  const hits: number[] = []
  return (now = Date.now()): boolean => {
    while (hits.length && now - hits[0] >= windowMs) hits.shift()
    if (hits.length >= max) return false
    hits.push(now)
    return true
  }
}

/** `isHost`: which pages are app windows (the Workstation window and its browser windows, `popouts.ts`); without it, only the Workstation window. */
export function hardenWebviews(
  app: Electron.App,
  getWindow?: () => Electron.BrowserWindow | null,
  isHost?: (contents: Electron.WebContents) => boolean,
  permissions?: BrowserPermissionsController,
  onPtt?: (ev: VoicePttEvent) => void,
  slotOfHost?: (contents: Electron.WebContents | null | undefined) => string | null,
  onGuestMenuInteract?: (isEscape: boolean) => boolean,
  /** The popup window of the Workstation (`floats.ts`) this page is, by name: what a page in it asks for goes to the Workstation's page, which draws it. */
  floatOf?: (contents: Electron.WebContents | null | undefined) => string | null
): BrowserPermissionsController {
  const guestPreload = join(__dirname, '../preload/guest.js')
  const resolveHost = (wc: Electron.WebContents | null | undefined): Electron.WebContents | null => {
    const alive = (c: Electron.WebContents | null | undefined): c is Electron.WebContents =>
      Boolean(c && (typeof c.isDestroyed !== 'function' || !c.isDestroyed()))
    const host = alive(wc) ? wc.hostWebContents : null
    if (alive(host) && !floatOf?.(host) && (isHost ? isHost(host) : host === getWindow?.()?.webContents)) return host
    const win = getWindow?.()
    return win && !win.isDestroyed() ? win.webContents : null
  }
  const perms = permissions ?? createBrowserPermissions({
    storePath: typeof app.getPath === 'function' ? join(app.getPath('userData'), 'browser-permissions.json') : null,
    resolveHost
  })
  // Google and Cloudflare both fail a Chromium that hides what it is: a stock-Chrome-shaped user agent without `Electron/x`
  // and a spoofed Firefox one alike. Every site gets cleanUa, which leaves out the app's name and nothing else, except the
  // sign-in hosts `userAgentFor` names: Google's get the whole native one (in the page too), Microsoft's the one without
  // `Electron/x` (on the wire only: the header decides whether they offer a passkey).
  let nativeUa = ''
  let cleanUa = ''
  const profileForSession = (ses: Electron.Session | undefined): BrowserProfile | null => {
    if (!ses) return null
    if (ses === session.fromPartition(PERSONAL_PARTITION)) return 'personal'
    if (ses === session.fromPartition(WORK_PARTITION)) return 'work'
    return null
  }
  const partitionOfContents = (wc: Electron.WebContents): string =>
    profileForSession(wc.session) === 'personal' ? PERSONAL_PARTITION : WORK_PARTITION

  // The wire: scope header interception strictly to the 7 auth/Teams hosts and the sites that refuse Electron, so ordinary HTTPS subresources bypass main IPC.
  const hookUserAgent = () => {
    for (const partition of BROWSER_PARTITIONS) {
      session.fromPartition(partition).webRequest.onBeforeSendHeaders({ urls: [...UA_OVERRIDE_URLS, ...[...refusing].map(site => `*://*.${site}/*`)] }, (details, callback) => {
        const ua = userAgentFor(details.url, nativeUa, cleanUa)
        if (ua !== cleanUa) {
          const headers = { ...details.requestHeaders }
          setUserAgentHeader(headers, ua)
          callback({ requestHeaders: headers })
          return
        }
        callback({ requestHeaders: details.requestHeaders })
      })
    }
  }

  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-attach-webview', (event, webPreferences, params) => {
      delete webPreferences.preload
      webPreferences.nodeIntegration = false
      webPreferences.contextIsolation = true
      webPreferences.sandbox = true
      webPreferences.webSecurity = true // a `disablewebsecurity` attribute on the tag must not drop the same-origin policy for a page that holds saved logins
      webPreferences.allowRunningInsecureContent = false
      webPreferences.nodeIntegrationInSubFrames = false
      webPreferences.plugins = true // the built-in PDF viewer: a PDF in a file tab or behind a link is shown, not downloaded
      webPreferences.partition = partitionFor(String(params.src ?? ''), String(params.partition ?? ''))
      // Main attaches its own zero-global sandboxed preload ONLY to signed-in browser profile tabs (never local file pages).
      if (isBrowserPartition(webPreferences.partition)) webPreferences.preload = guestPreload
      try {
        if (!allowedSrc(params.src)) event.preventDefault()
      } catch {
        event.preventDefault()
      }
    })
    // The page's own `navigator.userAgent` follows Google's sign-in hosts (the native one there, cleanUa after), across `<webview>` tabs and
    // OAuth child popups in BOTH browser profiles, and only when a navigation to a new document starts. Never while a redirect is followed:
    // Electron dies at once when the user agent is set inside `did-redirect-navigation` (revision 54).
    const alignUserAgent = (details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => {
      if (details.isSameDocument || !details.isMainFrame || contents.isDestroyed()) return
      if (!profileForSession(contents.session)) return
      const base = cleanUa || cleanBrowserUserAgent(contents.session.getUserAgent())
      const wanted = isGoogleAuthUrl(details.url) && nativeUa ? nativeUa : isMicrosoftTeamsUrl(details.url) || refusing.has(refusalSite(details.url)) ? stripElectronToken(base) : base
      if (contents.getUserAgent() !== wanted) contents.setUserAgent(wanted)
    }
    contents.on('did-start-navigation', alignUserAgent)
    // Refused for its name: the same page again without it. Marriott's filter lets it in at the second try only; still refused after that,
    // the name was not the reason and the site gets it back.
    let tries = 0
    contents.on('did-finish-load', () => void (async () => {
      const url = contents.getURL(), site = refusalSite(url)
      if (!site || !profileForSession(contents.session)) return
      if (contents.getTitle() !== 'Access Denied') { tries = 0; return }
      const text = String(await contents.executeJavaScript("(document.body?.innerText ?? '').slice(0, 600)"))
      if (!isRefusalPage('Access Denied', text)) return
      if (tries === 1) await new Promise(done => setTimeout(done, 1500)) // Marriott's filter refuses a second try that comes at once (measured)
      if (contents.isDestroyed() || contents.getURL() !== url) return
      const again = tries < 2
      tries = again ? tries + 1 : 0
      setRefusing(site, again)
      hookUserAgent()
      if (again) await contents.loadURL(url)
    })().catch(() => { /* the user went on to another page meanwhile */ }))
    if (contents.getType() === 'webview') {
      // The app window this page is shown in (the Workstation window, or a browser window of its own): what it asks for goes there.
      const hostPage = (): Electron.WebContents | null => {
        const host = contents.hostWebContents
        if (!host || host.isDestroyed()) return null
        if (floatOf?.(host)) return getWindow?.()?.webContents ?? null
        return (isHost ? isHost(host) : host === getWindow?.()?.webContents) ? host : null
      }
      watchLeaveQuestion(contents, question => {
        const host = hostPage()
        if (host && !host.isDestroyed()) host.send('browser:leave-question', question)
      })
      // Forward bare Left Alt hold/release from inside `<webview>` guests so PTT works smoothly while browsing.
      if (onPtt) {
        attachPttForwarder(contents, { source: 'webview', contentsId: contents.id }, ev => {
          const host = hostPage()
          const slot = host ? slotOfHost?.(host) ?? null : null
          onPtt({ ...ev, source: slot ? 'popout' : 'webview', slot, contentsId: contents.id })
        })
      }
      // Upload fields of signed-in pages are answered by the Workstation's explorer (`uploads.ts`).
      if (profileForSession(contents.session)) watchUploads(contents, text => getWindow?.()?.webContents.send('pick:note', text))
      // Keys typed inside the guest page never reach the host window's keydown listener.
      contents.on('before-input-event', (event, input) => {
        if (input.type === 'keyDown' && onGuestMenuInteract) {
          const isEsc = input.key === 'Escape' && !input.control && !input.alt && !input.meta && !input.shift
          const isModOnly = input.key === 'Control' || input.key === 'Shift' || input.key === 'Alt' || input.key === 'Meta'
          if (!isModOnly && onGuestMenuInteract(isEsc) && isEsc) {
            event.preventDefault()
            return
          }
        }
        const key = shortcutKey(input)
        if (!key || !contents.hostWebContents) return
        // Leave Escape unblocked so the web page's own modals still receive it while host menus (PageMenu/SpellMenu) also close.
        if (key !== 'escape') event.preventDefault()
        if (key === 'p') {
          try { contents.print({ silent: false, printBackground: true }) } catch { /* page busy */ }
          return
        }
        if (floatOf?.(contents.hostWebContents)) hostPage()?.send('float:shortcut', key)
        else contents.hostWebContents.send('viewport:shortcut', key)
      })
      if (onGuestMenuInteract) {
        contents.on('input-event', (_event, inputEvent) => {
          if (inputEvent.type === 'mouseWheel') onGuestMenuInteract(false)
          else if (inputEvent.type === 'mouseDown' && (inputEvent as { button?: string }).button !== 'right') onGuestMenuInteract(false)
        })
      }
      // External app links clicked directly (`mailto:`, `zoommtg:`, `msteams:`, `obsidian:`, `vscode:`, etc.) prompt before opening.
      contents.on('will-navigate', (event, url) => {
        const prof = profileForSession(contents.session)
        if (!prof) return
        if (!isSafeExternalUrl(url)) return
        event.preventDefault()
        void perms.promptExternal(hostPage(), originOf(contents.getURL()), url, prof)
      })
      if (profileForSession(contents.session)) perms.attachWebContents(contents)
      // A right-click in a browser tab (not a file page) opens the window's own page menu (ui/PageMenu); main keeps what the click was on (`pageMenu.ts`).
      // In Electron, `<webview>` context-menu `params.x`/`params.y` are already host-window client coordinates (works for mouse and keyboard Menu key alike).
      contents.once('destroyed', () => forgetPageMenu(contents.id))
      contents.on('context-menu', (_event, params) => {
        const host = hostPage()
        if (!host) return
        const prof = profileForSession(contents.session)
        if (prof) { recordPageMenu({ webContents: host }, contents, params, prof); return }
        // A file page shows the host context menu for misspelled words, selected text, or editable fields.
        // Sent with nothing selected too: the window then asks the file's own viewer for a menu.
        host.send('spell:menu', { ...hostMenuPayload(params), contentsId: contents.id, float: floatOf?.(contents.hostWebContents) ?? undefined })
      })
      // D2: a page asks for tabs at a bounded rate; the popups it opens (D14) share that one budget.
      const allowTab = makeTabLimiter()
      const requestTab = (url: string, disposition?: string): boolean => {
        // A new tab opens in the window the page is in and keeps the opener's browser profile.
        const win = getWindow?.()
        const target = hostPage() ?? (win && !win.isDestroyed() ? win.webContents : null)
        if (!target) return false
        const prof = profileForSession(contents.session)
        if (allowTab()) target.send('browser:open-tab', { url, from: contents.id, background: disposition === 'background-tab', ...(prof === 'personal' ? { profile: prof } : {}) })
        return true
      }
      // D14: an OAuth popup's own window.open can ask for a tab and nothing else, and it closes with the tab that opened it.
      contents.on('did-create-window', child => {
        const closeWithOpener = () => { if (!child.isDestroyed()) child.close() }
        contents.once('destroyed', closeWithOpener)
        child.once('closed', () => contents.removeListener('destroyed', closeWithOpener))
        child.webContents.setWindowOpenHandler(({ url, disposition }) => {
          if (classifyWindowOpen({ url, disposition, features: '' }) === 'tab') requestTab(url, disposition)
          return { action: 'deny' }
        })
      })
      contents.setWindowOpenHandler(({ url, disposition, features }) => {
        const isFilePartition = contents.session === session.fromPartition(FILE_PARTITION)
        const action = classifyWindowOpen({ url, disposition, features, isFilePartition })
        const host = hostPage()
        const win = (host ? BrowserWindow.fromWebContents(host) : null) ?? getWindow?.()
        if (action === 'popup') {
          // OAuth popup windows (Google/Microsoft/GitHub SSO) need `window.opener` and share the opener tab's EXACT profile partition.
          return {
            action: 'allow',
            overrideBrowserWindowOptions: {
              ...(win && !win.isDestroyed() ? { parent: win } : {}),
              autoHideMenuBar: true,
              webPreferences: {
                nodeIntegration: false,
                contextIsolation: true,
                sandbox: true,
                partition: partitionOfContents(contents),
                preload: guestPreload
              }
            }
          }
        }
        if (action === 'tab') {
          // D1: open links targeting a new tab/window in a new Canvas browser tab so Outlook/Gmail are never replaced in-place.
          if (!requestTab(url, disposition)) void contents.loadURL(url).catch(() => {})
        }
        if (action === 'external') {
          void perms.promptExternal(host, originOf(contents.getURL()), url, profileForSession(contents.session) ?? 'work')
        }
        return { action: 'deny' }
      })
    }
  })
  void app.whenReady().then(() => {
    for (const partition of [...BROWSER_PARTITIONS, FILE_PARTITION]) {
      const ses = session.fromPartition(partition)
      if (isBrowserPartition(partition)) {
        if (!nativeUa) {
          nativeUa = ses.getUserAgent()
          cleanUa = cleanBrowserUserAgent(nativeUa)
        }
        ses.setUserAgent(cleanUa)
      }
      perms.attachSession(ses, partition === FILE_PARTITION, partition === PERSONAL_PARTITION ? 'personal' : 'work')
      ses.on('will-download', (_event, item, source) => {
        const saving = holdDownload(item, source) // where it goes is asked in the Workstation's explorer; null: Windows asks
        const name = item.getFilename()
        item.once('done', (_doneEvent, state) => {
          // Told to the app window whose page started it (a browser window of its own says so itself), otherwise to the Workstation window.
          const host = source && !source.isDestroyed() ? source.hostWebContents : null
          const tell = (path: string, failed: boolean) => {
            const win = getWindow?.()
            const target = host && !host.isDestroyed() && isHost?.(host) ? host : win && !win.isDestroyed() ? win.webContents : null
            target?.send('browser:download', { filename: path ? basename(path) : name, path, failed })
          }
          if (saving) void saving.then(saved => tell(saved.path, !saved.ok))
          else tell(item.getSavePath(), state !== 'completed')
        })
      })
    }
    hookUserAgent()
  })
  app.on('before-quit', () => {
    perms.clearAll()
    for (const partition of BROWSER_PARTITIONS) {
      try { void session.fromPartition(partition).cookies.flushStore().catch(() => {}) } catch { /* quitting early */ }
    }
  })
  return perms
}
