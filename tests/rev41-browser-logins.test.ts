import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanBrowserUserAgent, shortcutKey } from '../src/main/browser'
import {
  addNeverSave,
  classifyLoginCandidate,
  importLoginsFromCsvText,
  isNeverSave,
  listLogins,
  listNeverSave,
  removeNeverSave,
  saveLogin,
  type SecretCodec
} from '../src/main/logins'
import { registerLoginOffersIpc } from '../src/main/loginOffers'
import { historyGroupLabel, isHistoryUrl } from '../src/renderer/viewport/browserHistory'
import { parseCsvRows, parseLoginCsv } from '../src/shared/loginCsv'
import { isPublicMultiTenant, isSecureLoginUrl } from '../src/shared/loginFill'

const readSrc = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n')

// Reversible test codec mimicking DPAPI without touching OS keystore in headless Node.
const fakeCodec: SecretCodec = {
  available: () => true,
  encrypt: plain => Buffer.from(`enc:${plain}`, 'utf8').toString('base64'),
  decrypt: blob => {
    const raw = Buffer.from(blob, 'base64').toString('utf8')
    if (!raw.startsWith('enc:')) throw new Error('bad blob')
    return raw.slice(4)
  }
}

describe('rev 41: browser CSV login parser', () => {
  it('parses RFC-4180 CSV with UTF-8 BOM, CRLF, quoted commas, escaped quotes and multiline notes', () => {
    const csv = '\uFEFFname,url,username,password,note\r\n'
      + '"GitHub, Inc.",https://github.com/login,alice@example.com,"p""a,ss!","line1\r\nline2"\r\n'
      + 'App,https://my-app.vercel.app/signin,bob,secret123,\r\n'
    const parsed = parseLoginCsv(csv)
    expect(parsed.format).toBe('Chrome / Edge')
    expect(parsed.skipped).toBe(0)
    expect(parsed.entries).toEqual([
      { site: 'github.com', username: 'alice@example.com', password: 'p"a,ss!' },
      { site: 'my-app.vercel.app', username: 'bob', password: 'secret123' }
    ])
  })

  it('supports Firefox, Safari and Bitwarden exports, skips invalid/multi-tenant rows and deduplicates', () => {
    const firefox = 'url,username,password,httpRealm,formActionOrigin,guid,timeCreated,timeLastUsed,timePasswordChanged\n'
      + 'https://www.openrouter.ai/login,alex@example.com,oldpw,,,,,,\n'
      + 'https://openrouter.ai/login,alex@example.com,newpw,,,,,,\n'
      + 'android://com.app.id,alice,pw,,,,,,\n'
      + 'https://vercel.app/login,bad,pw,,,,,,\n'
    const ff = parseLoginCsv(firefox)
    expect(ff.format).toBe('Firefox')
    expect(ff.entries).toEqual([{ site: 'openrouter.ai', username: 'alex@example.com', password: 'newpw' }])
    expect(ff.skipped).toBe(2)

    const bitwarden = 'folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password\n'
      + ',,note,WiFi,secret,,,,,\n'
      + ',,login,Portal,,,0,"chrome://settings\nhttps://portal.azure.com/",admin@example.com,azPass99\n'
    const bw = parseLoginCsv(bitwarden)
    expect(bw.format).toBe('Bitwarden')
    expect(bw.entries).toEqual([{ site: 'portal.azure.com', username: 'admin@example.com', password: 'azPass99' }])
    expect(bw.skipped).toBe(1)

    const safari = 'Title,URL,Username,Password,Notes,OTPAuth\nBank,https://bank.example.com,m,p9,,otpauth://...\n'
    expect(parseLoginCsv(safari).format).toBe('Safari')

    expect(() => parseLoginCsv('colA,colB\n1,2\n')).toThrow(/Could not find URL, username, and password/)
    expect(parseCsvRows('a,b\n1,2')).toHaveLength(2)
  })
})

describe('rev 41: main encrypted store, CSV upsert, classification and neverSave', () => {
  const dirs: string[] = []
  const storePath = () => {
    const d = mkdtempSync(join(tmpdir(), 'hw-logins-'))
    dirs.push(d)
    return join(d, 'logins.json')
  }
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('imports CSV atomically, encrypts every password, updates changed entries, and skips unchanged ones', () => {
    const file = storePath()
    saveLogin({ site: 'github.com', username: 'alice', password: 'v1' }, file, fakeCodec)
    saveLogin({ site: 'stripe.com', username: 'ceo', password: 'same-pw' }, file, fakeCodec)
    addNeverSave('linear.app', file)

    const csv = 'name,url,username,password\n'
      + 'GitHub,https://github.com/login,alice,v2\n'
      + 'Stripe,https://dashboard.stripe.com/login,ceo,same-pw\n'
      + 'StripeRoot,https://stripe.com/login,ceo,same-pw\n'
      + 'Linear,https://linear.app/login,alice,lin-pw\n'
      + 'Broken,chrome://settings,x,y\n'
    const stats = importLoginsFromCsvText(csv, file, fakeCodec)
    expect(stats).toMatchObject({ added: 2, updated: 1, unchanged: 1, skipped: 1 })
    expect(isNeverSave('linear.app', file)).toBe(false)

    // Plaintext secrets MUST NEVER appear on disk!
    const raw = readFileSync(file, 'utf8')
    expect(raw).not.toContain('lin-pw')
    expect(raw).not.toContain('same-pw')
    expect(raw).not.toContain('"v2"')

    expect(classifyLoginCandidate('github.com', 'alice', 'v2', file, fakeCodec)).toEqual({ kind: 'unchanged' })
    expect(classifyLoginCandidate('github.com', 'alice', 'v3', file, fakeCodec)).toMatchObject({ kind: 'update', username: 'alice' })
    expect(classifyLoginCandidate('github.com', 'other', 'v3', file, fakeCodec)).toEqual({ kind: 'save' })
    expect(listLogins(file).map(l => `${l.site}:${l.username}`).sort()).toEqual([
      'dashboard.stripe.com:ceo',
      'github.com:alice',
      'linear.app:alice',
      'stripe.com:ceo'
    ])
  })

  it('persists neverSave list cleanly', () => {
    const file = storePath()
    expect(addNeverSave('https://www.Example.com/login', file)).toEqual(['example.com'])
    expect(isNeverSave('example.com', file)).toBe(true)
    expect(listNeverSave(file)).toEqual(['example.com'])
    expect(removeNeverSave('example.com', file)).toEqual([])
    expect(isNeverSave('example.com', file)).toBe(false)
  })
})

describe('rev 41: verified sign-in offer state machine (zero passwords in renderer)', () => {
  const dirs: string[] = []
  const storePath = () => {
    const d = mkdtempSync(join(tmpdir(), 'hw-offers-'))
    dirs.push(d)
    return join(d, 'logins.json')
  }
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  function setup(file: string) {
    const onHandlers = new Map<string, (ev: any, ...args: any[]) => void>()
    const invokeHandlers = new Map<string, (ev: any, ...args: any[]) => any>()
    const ipcMain = {
      on: (ch: string, fn: any) => onHandlers.set(ch, fn),
      handle: (ch: string, fn: any) => invokeHandlers.set(ch, fn)
    } as any
    const appEmitter = new EventEmitter() as any
    const sentToWindow: Array<{ channel: string; payload: any }> = []
    const mainWc = { send: (channel: string, payload: any) => sentToWindow.push({ channel, payload }) }
    const win = { isDestroyed: () => false, webContents: mainWc } as any

    const controller = registerLoginOffersIpc(ipcMain, appEmitter, () => win, {
      classify: (s, u, p) => classifyLoginCandidate(s, u, p, file, fakeCodec),
      save: input => saveLogin(input, file, fakeCodec),
      isNever: s => isNeverSave(s, file),
      addNever: s => addNeverSave(s, file),
      removeNever: s => removeNeverSave(s, file),
      listNever: () => listNeverSave(file),
      minSettleMs: 0,
      navVerifyDelayMs: 20
    })

    let guestUrl = 'https://portal.example.com/login'
    let guestDestroyed = false
    const guest = Object.assign(new EventEmitter(), {
      id: 77,
      getType: () => 'webview',
      hostWebContents: mainWc,
      getURL: () => guestUrl,
      isDestroyed: () => guestDestroyed
    }) as any
    controller.watchGuest(guest)

    return {
      sentToWindow,
      guest,
      setUrl: (u: string) => { guestUrl = u },
      destroyGuest: () => { guestDestroyed = true; guest.emit('destroyed') },
      emitGuest: (ch: string, payload: unknown, sender = guest) => onHandlers.get(ch)?.({ sender }, payload),
      invoke: (ch: string, ...args: any[]) => invokeHandlers.get(ch)!({ sender: mainWc }, ...args),
      invokeAlien: (ch: string, ...args: any[]) => invokeHandlers.get(ch)!({ sender: {} }, ...args)
    }
  }

  it('never prompts on failed login, prompts to save on verified success without leaking password, and prompts to update on changed password', async () => {
    const file = storePath()
    const h = setup(file)

    // Non-main callers rejected.
    expect(() => h.invokeAlien('logins:never-list')).toThrow(/workstation window only/)

    // 1. Login form visible, user tries wrong password -> page reloads /login with password form still visible -> NO prompt!
    h.emitGuest('guest:form-state', { hasPasswordForm: true })
    h.emitGuest('guest:login-attempt', { username: 'notes', password: 'wrong-password' })
    h.guest.emit('did-finish-load')
    h.emitGuest('guest:form-state', { hasPasswordForm: true })
    await new Promise(r => setTimeout(r, 40))
    expect(h.sentToWindow.filter(m => m.channel === 'logins:offer')).toHaveLength(0)

    // 2. User types correct password -> navigates to /dashboard -> password form gone -> SAVE offer sent (NO password in payload!).
    h.emitGuest('guest:login-attempt', { username: 'notes', password: 'correct-password-1' })
    h.setUrl('https://portal.example.com/dashboard')
    h.guest.emit('did-finish-load')
    h.emitGuest('guest:form-state', { hasPasswordForm: false })

    const offers1 = h.sentToWindow.filter(m => m.channel === 'logins:offer')
    expect(offers1).toHaveLength(1)
    expect(offers1[0].payload).toMatchObject({ kind: 'save', site: 'portal.example.com', username: 'notes', contentsId: 77 })
    expect(JSON.stringify(offers1[0].payload)).not.toContain('correct-password-1')
    expect('password' in offers1[0].payload).toBe(false)

    // Accept save offer -> encrypted into logins.json.
    const res1 = await h.invoke('logins:respond-offer', offers1[0].payload.offerId, 'accept')
    expect(res1).toMatchObject({ ok: true, action: 'save' })
    expect(listLogins(file)).toHaveLength(1)

    // 3. Re-login with SAME password -> ZERO nag!
    h.setUrl('https://portal.example.com/login')
    h.emitGuest('guest:form-state', { hasPasswordForm: true })
    h.emitGuest('guest:login-attempt', { username: 'notes', password: 'correct-password-1' })
    h.setUrl('https://portal.example.com/dashboard')
    h.emitGuest('guest:form-state', { hasPasswordForm: false })
    expect(h.sentToWindow.filter(m => m.channel === 'logins:offer')).toHaveLength(1)

    // 4. Login with NEW password -> navigates in -> UPDATE offer sent!
    h.setUrl('https://portal.example.com/login')
    h.emitGuest('guest:form-state', { hasPasswordForm: true })
    h.emitGuest('guest:login-attempt', { username: 'notes', password: 'rotated-password-2' })
    h.setUrl('https://portal.example.com/dashboard')
    h.emitGuest('guest:form-state', { hasPasswordForm: false })
    const offers2 = h.sentToWindow.filter(m => m.channel === 'logins:offer')
    expect(offers2).toHaveLength(2)
    expect(offers2[1].payload).toMatchObject({ kind: 'update', site: 'portal.example.com', username: 'notes' })
    expect(JSON.stringify(offers2[1].payload)).not.toContain('rotated-password-2')

    const res2 = await h.invoke('logins:respond-offer', offers2[1].payload.offerId, 'accept')
    expect(res2).toMatchObject({ ok: true, action: 'update' })
    expect(classifyLoginCandidate('portal.example.com', 'notes', 'rotated-password-2', file, fakeCodec)).toEqual({ kind: 'unchanged' })
  })

  it('handles multi-step logins (username hint -> password step), Never for this site, and ignores insecure http', async () => {
    const file = storePath()
    const h = setup(file)

    // Insecure remote HTTP ignored completely.
    h.setUrl('http://insecure.example.com/login')
    h.emitGuest('guest:login-attempt', { username: 'a', password: 'b' })
    h.emitGuest('guest:form-state', { hasPasswordForm: false })
    expect(h.sentToWindow.filter(m => m.channel === 'logins:offer')).toHaveLength(0)

    // Multi-step HTTPS flow: Step 1 email hint, Step 2 password only -> pairs them!
    h.setUrl('https://accounts.example.com/step1')
    h.emitGuest('guest:username-hint', { username: 'alex@example.com' })
    h.setUrl('https://accounts.example.com/step2')
    h.emitGuest('guest:form-state', { hasPasswordForm: true })
    h.emitGuest('guest:login-attempt', { username: '', password: 'step2-password' })
    h.setUrl('https://accounts.example.com/home')
    h.emitGuest('guest:form-state', { hasPasswordForm: false })

    const offers = h.sentToWindow.filter(m => m.channel === 'logins:offer')
    expect(offers).toHaveLength(1)
    expect(offers[0].payload).toMatchObject({ kind: 'save', site: 'accounts.example.com', username: 'alex@example.com' })

    // Choose "Never" -> muted for future logins on that site.
    await h.invoke('logins:respond-offer', offers[0].payload.offerId, 'never')
    expect(isNeverSave('accounts.example.com', file)).toBe(true)

    h.setUrl('https://accounts.example.com/step2')
    h.emitGuest('guest:form-state', { hasPasswordForm: true })
    h.emitGuest('guest:login-attempt', { username: 'alex@example.com', password: 'another-password' })
    h.setUrl('https://accounts.example.com/home')
    h.emitGuest('guest:form-state', { hasPasswordForm: false })
    expect(h.sentToWindow.filter(m => m.channel === 'logins:offer')).toHaveLength(1)
  })
})

describe('rev 41: browser hardening, history helpers and security pins', () => {
  it('drops the app token and keeps Electron/ in the User-Agent, forwards Ctrl+F, and validates secure login origins', () => {
    const cleaned = cleanBrowserUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) hermes-workstation/0.1.0 Chrome/142.0.0.0 Electron/44.11.1 Safari/537.36')
    expect(cleaned).toContain('Electron/44.11.1') // revision 53: Cloudflare fails a browser that hides it (Turnstile 600010)
    expect(cleaned).not.toContain('hermes-workstation/')
    expect(cleaned).toContain('Chrome/142.0.0.0')

    expect(shortcutKey({ type: 'keyDown', control: true, alt: false, shift: false, key: 'f' })).toBe('f')
    expect(isSecureLoginUrl('https://github.com/login')).toBe(true)
    expect(isSecureLoginUrl('http://127.0.0.1:8080/login')).toBe(true)
    expect(isSecureLoginUrl('http://github.com/login')).toBe(false)
    expect(isPublicMultiTenant('vercel.app')).toBe(true)
    expect(isPublicMultiTenant('my-app.vercel.app')).toBe(false)

    const now = new Date(2026, 10, 28, 15, 0, 0).getTime()
    expect(historyGroupLabel(now - 1000, now)).toBe('Today')
    expect(historyGroupLabel(now - 86_400_000, now)).toBe('Yesterday')
    expect(historyGroupLabel(now - 3 * 86_400_000, now)).toBe('Earlier')
    expect(isHistoryUrl('https://example.com')).toBe(true)
    expect(isHistoryUrl('about:blank')).toBe(false)
    expect(isHistoryUrl('file:///C:/a.html')).toBe(false)
  })

  it('guest preload exposes zero globals to web pages and BrowserTab guards fills through guardLoginFill', () => {
    const guest = readSrc('src/preload/guest.ts')
    expect(guest).not.toContain('exposeInMainWorld')
    expect(guest).not.toMatch(/\bcontextBridge\b\s*\./)
    expect(guest).not.toMatch(/\bwindow\.[a-zA-Z0-9_$]+\s*=/)

    const browser = readSrc('src/main/browser.ts')
    expect(browser.indexOf('delete webPreferences.preload')).toBeLessThan(browser.indexOf('if (isBrowserPartition(webPreferences.partition)) webPreferences.preload = guestPreload'))
    expect(browser).toContain('cookies.flushStore()')

    const tab = readSrc('src/renderer/viewport/BrowserTab.tsx')
    expect(tab).toContain('guardLoginFill(id, wv,')
    expect(tab).toContain('data-login-offer={offer.kind}')
    expect(tab).toContain('data-login-autofill')
    expect(tab).toContain('data-find-bar')
  })
})
