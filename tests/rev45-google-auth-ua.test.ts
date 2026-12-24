import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  cleanBrowserUserAgent,
  isGoogleAuthUrl,
  isRefusalPage,
  refusalSite,
  setRefusing,
  setUserAgentHeader,
  userAgentFor
} from '../src/main/browser'

const browserSrc = readFileSync(join(__dirname, '..', 'src/main/browser.ts'), 'utf8')

describe('rev 45/47: Google sign-in honest native UA on auth hosts and clean UA elsewhere', () => {
  it('matches Google sign-in hosts exactly and ignores post-auth surfaces and lookalikes', () => {
    expect(isGoogleAuthUrl('https://accounts.google.com/v3/signin/identifier')).toBe(true)
    expect(isGoogleAuthUrl('https://ACCOUNTS.GOOGLE.COM/AccountChooser/signinchooser')).toBe(true)
    expect(isGoogleAuthUrl('https://accounts.youtube.com/accounts/CheckConnection')).toBe(true)

    expect(isGoogleAuthUrl('https://mail.google.com/mail/u/0/')).toBe(false)
    expect(isGoogleAuthUrl('https://myaccount.google.com/')).toBe(false)
    expect(isGoogleAuthUrl('https://workspace.google.com/intl/en-US/gmail/')).toBe(false)
    expect(isGoogleAuthUrl('https://accounts.google.com.evil.test/')).toBe(false)
    expect(isGoogleAuthUrl('not a url')).toBe(false)
  })

  it('overwrites existing User-Agent headers in place without duplicating keys or stripping native client hints', () => {
    const headers: Record<string, string> = {
      'user-agent': 'Chrome/152',
      'sec-ch-ua': '"Chromium";v="152"',
      Accept: 'text/html'
    }
    setUserAgentHeader(headers, 'Mozilla/5.0 Chrome/152 Electron/44.11.1 Safari/537.36')
    expect(headers['user-agent']).toContain('Electron/44.11.1')
    expect(headers['sec-ch-ua']).toBe('"Chromium";v="152"')
    expect(Object.keys(headers).filter(k => k.toLowerCase() === 'user-agent')).toHaveLength(1)

    const fresh: Record<string, string> = {}
    setUserAgentHeader(fresh, 'test-ua')
    expect(fresh['User-Agent']).toBe('test-ua')
  })

  it('captures nativeUa before laundering to cleanUa and does not spoof Firefox on Chromium', () => {
    expect(browserSrc.indexOf('nativeUa = ses.getUserAgent()')).toBeGreaterThan(0)
    expect(browserSrc.indexOf('nativeUa = ses.getUserAgent()')).toBeLessThan(browserSrc.indexOf('ses.setUserAgent(cleanUa)'))
    expect(browserSrc).not.toContain('Firefox/')
  })

  it('strips packaged product name and dev app name tokens in cleanBrowserUserAgent and nothing else (Electron/ stays, revision 53)', () => {
    expect(cleanBrowserUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Hermes Workstation/0.1.0 Chrome/142.0.0.0 Electron/44.11.1 Safari/537.36'))
      .toBe('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Electron/44.11.1 Safari/537.36')
    expect(cleanBrowserUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Hermes%20Workstation/0.1.0 Chrome/142.0.0.0 Electron/44.11.1 Safari/537.36'))
      .toBe('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Electron/44.11.1 Safari/537.36')
  })

  it('revision 53: each sign-in host gets its own user agent, every other address the clean one that names Electron', () => {
    const native = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Hermes Workstation/0.1.0 Chrome/152.0.7977.169 Electron/44.11.1 Safari/537.36'
    const clean = cleanBrowserUserAgent(native)
    expect(clean).toContain('Electron/44.11.1') // Cloudflare's check fails without it (Turnstile 600010)
    expect(userAgentFor('https://accounts.google.com/v3/signin/identifier', native, clean)).toBe(native)
    // Microsoft's sign-in pages withhold the passkey option from a user agent that names Electron.
    for (const host of ['login.microsoftonline.com', 'login.live.com', 'LOGIN.LIVE.COM']) {
      expect(userAgentFor(`https://${host}/common/oauth2/v2.0/authorize`, native, clean))
        .toBe('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.169 Safari/537.36')
    }
    for (const url of ['https://dash.cloudflare.com/login', 'https://outlook.office.com/mail/', 'https://login.microsoftonline.com.evil.test/', 'https://mail.google.com/mail/u/0/', 'not a url']) {
      expect(userAgentFor(url, native, clean)).toBe(clean)
    }
    expect(userAgentFor('https://accounts.google.com/', '', clean)).toBe(clean) // before the native one is known
  })

  it('revision 127: a site that refused Electron gets no Electron, on all its hosts, until it is taken back', () => {
    const clean = 'Mozilla/5.0 Chrome/152.0.7977.169 Electron/44.11.1 Safari/537.36', plain = 'Mozilla/5.0 Chrome/152.0.7977.169 Safari/537.36'
    expect(refusalSite('https://login.example.com/login?x=1')).toBe('example.com')
    expect(refusalSite('https://shop.example.co.uk/')).toBe('example.co.uk')
    for (const none of ['http://192.168.1.1/', 'http://localhost:3000/', 'about:blank', 'nope']) expect(refusalSite(none)).toBe('')
    setRefusing('example.com', true)
    for (const url of ['https://example.com/', 'https://login.example.com/login']) expect(userAgentFor(url, clean, clean)).toBe(plain)
    for (const url of ['https://notexample.com/', 'https://example.com.evil.test/', 'https://dash.cloudflare.com/login']) expect(userAgentFor(url, clean, clean)).toBe(clean)
    setRefusing('example.com', false)
    expect(userAgentFor('https://example.com/', clean, clean)).toBe(clean)
  })

  it("revision 127: only the filter's own refusal page counts", () => {
    expect(isRefusalPage('Access Denied', 'Access Denied\nYou don\'t have permission to access "http://login.example.com/login" on this server.\n\nReference #18.0a0a0a0a.1700000000.0b0b0b0b\n\nhttps://errors.edgesuite.net/18.0a0a0a0a')).toBe(true)
    expect(isRefusalPage('Access Denied', "Access Denied\nYou don't have permission to access this server.\n\nReference 0.2b7fd117.1798134010.a8dd277f")).toBe(true)
    expect(isRefusalPage('Access Denied', "Access Denied\nYou don't have permission to access this folder. Ask its owner.")).toBe(false)
    expect(isRefusalPage('Just a moment...', 'Verify you are human')).toBe(false)
  })
})
