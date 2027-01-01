// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearFaviconCache, faviconResponse, registerFaviconUrl } from '../src/main/favicons'
import { isAllowedFaviconUrl, pickBestFavicon } from '../src/shared/favicon'

const readSrc = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n')

describe('rev 49: browser tab favicons, far-right tab closing, and guest webview SpellMenu', () => {
  afterEach(() => clearFaviconCache())

  it('validates and selects safe favicon URLs (rejects file:, javascript:, remote http, huge data URLs)', () => {
    expect(isAllowedFaviconUrl('https://github.githubassets.com/favicons/favicon.svg')).toBe(true)
    expect(isAllowedFaviconUrl('http://127.0.0.1:8080/favicon.ico')).toBe(false)
    expect(isAllowedFaviconUrl('http://127.0.0.1:8080/favicon.ico', 'http://127.0.0.1:8080/page')).toBe(true)
    expect(isAllowedFaviconUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true)
    expect(isAllowedFaviconUrl('http://insecure.example.com/favicon.ico')).toBe(false)
    expect(isAllowedFaviconUrl('file:///C:/Windows/win.ini')).toBe(false)
    expect(isAllowedFaviconUrl('javascript:alert(1)')).toBe(false)
    expect(isAllowedFaviconUrl('data:text/html,<script>alert(1)</script>')).toBe(false)

    expect(pickBestFavicon([
      'https://example.com/apple-touch-icon-512x512.png',
      'https://example.com/favicon-32x32.png'
    ])).toBe('https://example.com/favicon-32x32.png')
    expect(pickBestFavicon(['file:///C:/x.png', 'https://example.com/favicon.ico'])).toBe('https://example.com/favicon.ico')
    expect(pickBestFavicon([])).toBeNull()
  })

  it('serves registered favicons via hw-file://favicon/<key> with sandbox CSP, nosniff, caching, and 404 on unregistered keys', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(new Uint8Array([0, 0, 1, 0]), {
      status: 200,
      headers: { 'content-type': 'application/octet-stream' }
    }))

    // Unregistered key rejected (no SSRF).
    const miss = await faviconResponse('hw-file://favicon/0123456789abcdef', fetcher)
    expect(miss.status).toBe(404)
    expect(fetcher).not.toHaveBeenCalled()

    // Registered .ico URL fetched once, served with image/x-icon + sandbox CSP + nosniff, and cached on second request.
    const hwUrl = registerFaviconUrl('https://example.com/favicon.ico')
    expect(hwUrl).toMatch(/^hw-file:\/\/favicon\/[a-f0-9]{16}$/)
    const res1 = await faviconResponse(hwUrl!, fetcher)
    expect(res1.status).toBe(200)
    expect(res1.headers.get('content-type')).toBe('image/x-icon')
    expect(res1.headers.get('content-security-policy')).toBe('sandbox')
    expect(res1.headers.get('x-content-type-options')).toBe('nosniff')
    expect(fetcher).toHaveBeenCalledTimes(1)

    const res2 = await faviconResponse(hwUrl!, fetcher)
    expect(res2.status).toBe(200)
    expect(fetcher).toHaveBeenCalledTimes(1)

    // Non-image responses (e.g., HTML error page masquerading as 200) rejected cleanly.
    const htmlFetcher = vi.fn().mockResolvedValue(new Response('<html>nope</html>', {
      status: 200,
      headers: { 'content-type': 'text/html' }
    }))
    const badUrl = registerFaviconUrl('https://example.com/icon.png')!
    const badRes = await faviconResponse(badUrl, htmlFetcher)
    expect(badRes.status).toBe(404)

    // Inline data:image/svg+xml favicon served with sandbox CSP too.
    const svgUrl = registerFaviconUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')!
    const svgRes = await faviconResponse(svgUrl, fetcher)
    expect(svgRes.status).toBe(200)
    expect(svgRes.headers.get('content-type')).toBe('image/svg+xml')
    expect(svgRes.headers.get('content-security-policy')).toBe('sandbox')
  })

  it('wires tab favicons, flexible far-right tab close + overflow close buttons, and guest webview SpellMenu', () => {
    const vp = readSrc('src/renderer/viewport/Viewport.tsx')
    expect(vp).toContain('data-tab-favicon')
    expect(vp).toContain('min-w-[96px] max-w-[188px] flex-1 basis-[156px]')
    expect(vp).toContain('right > el.scrollLeft + el.clientWidth')
    expect(vp).toContain('from tab list')

    const tab = readSrc('src/renderer/viewport/BrowserTab.tsx')
    expect(tab).toContain("wv.addEventListener('page-favicon-updated', onFavicon)")

    const browser = readSrc('src/main/browser.ts')
    expect(browser).toContain("contents.on('context-menu'")
    expect(browser).toContain("host.send('spell:menu'") // to the app window the page is in (revision 51: the Workstation or a browser window)
    expect(browser).toContain('contentsId: contents.id')

    const mainIdx = readSrc('src/main/index.ts')
    expect(mainIdx).toContain("if (host === 'favicon')")
    expect(mainIdx).toContain('spellTarget(contentsId, event.sender).replaceMisspelling(word)') // in a page of the window that asked, or in that window's own field
    expect(mainIdx).toContain("for (const other of [session.defaultSession, session.fromPartition('persist:hw-browser')]) if (other !== target.session) other.addWordToSpellCheckerDictionary(word)")

    const spell = readSrc('src/renderer/ui/SpellMenu.tsx')
    expect(spell).toContain('subscribeWindowFocus')
    expect(spell).toContain('spellReplace(word, cid ?? inFloat)') // a page, a popup window of its own, or this window
    expect(spell).toContain('spellLearn(word, contentsId ?? inFloat)')
  })
})
