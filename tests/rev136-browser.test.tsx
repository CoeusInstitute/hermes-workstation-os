// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView, keymap, runScopeHandlers } from '@codemirror/view'
import { defaultKeymap } from '@codemirror/commands'
import { isAllowedFaviconUrl, pickBestFavicon } from '../src/shared/favicon'
import { checkedFetch, clearFaviconCache, registerFaviconUrl } from '../src/main/favicons'
import { fileIndentation, indentUnitFor } from '../src/renderer/viewport/codeEditorIndentation'
import { useOneFlight } from '../src/renderer/viewport/fileViewers'
import { clickScript, fillScript, lookScript, snapScript } from '../src/renderer/viewport/pageScripts'
import { forgetAsked, useAsked } from '../src/renderer/explorer/asked'
import { MdAnchor } from '../src/renderer/ui/LinkContextMenu'

const readSrc = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n')
const settle = () => act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve() })

describe('rev 136 browser package: renderer and shared fixes', () => {
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); forgetAsked() })

  it('F1: a loopback icon address is allowed only when the page itself is on that origin', () => {
    expect(isAllowedFaviconUrl('http://127.0.0.1:11434/v1/models')).toBe(false)
    expect(isAllowedFaviconUrl('http://127.0.0.1:11434/v1/models', 'https://cloud.example/page')).toBe(false)
    expect(isAllowedFaviconUrl('http://127.0.0.1:3000/favicon.ico', 'http://127.0.0.1:3000/')).toBe(true)
    expect(isAllowedFaviconUrl('https://example.com/favicon.ico')).toBe(true)
    expect(pickBestFavicon(['http://127.0.0.1:11434/v1/models'])).toBeNull()
    clearFaviconCache()
    expect(registerFaviconUrl('http://127.0.0.1:11434/v1/models')).toBeNull()
    expect(registerFaviconUrl('http://127.0.0.1:3000/favicon.ico', 'http://127.0.0.1:3000/')).toMatch(/^hw-file:\/\/favicon\//)
  })

  it('an https address on this computer is refused as well, however it is written', () => {
    for (const host of ['localhost', 'localhost.', 'app.localhost', '127.0.0.1', '127.1', '0x7f.0.0.1', '0.0.0.0', '[::1]', '[::ffff:127.0.0.1]']) {
      expect(isAllowedFaviconUrl(`https://${host}:8443/icon.png`, 'https://cloud.example/'), host).toBe(false)
    }
    expect(isAllowedFaviconUrl('https://localhost:8443/icon.png', 'https://localhost:8443/')).toBe(true)
    for (const host of ['localhost.example.com', '127.0.0.1.example.com', '128.0.0.1']) expect(isAllowedFaviconUrl(`https://${host}/icon.png`), host).toBe(true)
  })

  it('a remote icon may redirect to another site, never to this computer', async () => {
    const run = async (hops: string[]) => {
      const followed: string[] = []
      const request = Object.assign(new EventEmitter(), { abort: vi.fn(), followRedirect: () => { followed.push(hops[followed.length]); step() }, end: () => step() })
      const step = () => queueMicrotask(() => {
        if (request.abort.mock.calls.length) return
        if (followed.length < hops.length) { request.emit('redirect', 302, 'GET', hops[followed.length]); return }
        const response = Object.assign(new EventEmitter(), { statusCode: 200, headers: { 'content-type': 'image/png' } })
        request.emit('response', response); response.emit('data', Buffer.from('icon')); response.emit('end')
      })
      const text = await checkedFetch(() => request as never)('https://a.example/icon', {}).then(r => r.text(), (e: Error) => e.message)
      return { text, followed: followed.length, aborted: request.abort.mock.calls.length > 0 }
    }
    expect(await run([])).toEqual({ text: 'icon', followed: 0, aborted: false })
    expect(await run(['https://cdn.example/icon'])).toEqual({ text: 'icon', followed: 1, aborted: false })
    for (const bad of ['http://127.0.0.1:11434/', 'https://localhost/', 'http://plain.example/icon', 'file:///c:/x']) {
      expect(await run(['https://cdn.example/icon', bad]), bad).toEqual({ text: 'redirect refused', followed: 1, aborted: true })
    }
    expect((await run(Array(9).fill('https://loop.example/'))).text).toBe('redirect refused')
  })

  it('H3: reads the file indentation, tabs in Makefiles, and indents Enter/Tab by it', () => {
    expect(indentUnitFor('Makefile', 'ifeq (a,a)\n  B = 1\nendif')).toBe('\t')
    expect(indentUnitFor('a.py', 'def a():\n\tx\ndef b():\n    y')).toBe('    ')
    expect(indentUnitFor('a.ts', 'if (a) {\n\tb()\n}\n')).toBe('\t')
    expect(indentUnitFor('a.yml', 'a:\n\tb: 1\n\tc: 1\n')).toBe('  ')
    expect(indentUnitFor('a.json', '')).toBe('  ')

    Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] })
    const press = (file: string, before: string, key: 'Tab' | 'Enter', shift = false) => {
      const at = before.indexOf('|')
      const doc = before.replace('|', '')
      const view = new EditorView({ state: EditorState.create({ doc, extensions: [keymap.of(defaultKeymap), fileIndentation(file, doc)] }), parent: document.body })
      view.focus()
      view.dispatch({ selection: { anchor: at >= 0 ? at : doc.length } })
      runScopeHandlers(view, new KeyboardEvent('keydown', { key, keyCode: key === 'Enter' ? 13 : 9, shiftKey: shift }), 'editor')
      const out = view.state.doc.toString()
      view.destroy()
      return out
    }
    expect(press('Makefile', 'all:\n|', 'Tab')).toBe('all:\n\t')
    expect(press('Makefile', 'ifeq (a,a)\n  B = 1|\nendif', 'Enter')).toBe('ifeq (a,a)\n  B = 1\n  \nendif')
    expect(press('a.py', 'def a():\n    z|', 'Enter')).toBe('def a():\n    z\n    ')
    expect(press('a.txt', 'x|', 'Tab')).toBe('  x')
    expect(readSrc('src/renderer/viewport/codeEditorIndentation.ts')).toContain("key: 'Escape', run: temporarilySetTabFocusMode")
  })

  it('H4: Save pressed during a running save writes the newest text afterwards', async () => {
    let call: ((force?: boolean) => Promise<boolean>) | null = null
    const written: string[] = []
    const resolvers: Array<() => void> = []
    let latest = 'first'
    const run = vi.fn(() => {
      written.push(latest)
      const text = latest
      return new Promise<boolean>(resolve => { resolvers.push(() => resolve(text === latest)) })
    })
    function Harness({ save }: { save: (force: boolean) => Promise<boolean> }) { call = useOneFlight(save); return null }
    render(<Harness save={run} />)
    const one = call!(false)
    latest = 'second'
    const two = call!(false)
    expect(two).toBe(one)
    resolvers.shift()!()
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(run).toHaveBeenCalledTimes(2)
    resolvers.shift()!()
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    await expect(one).resolves.toBe(true)
    expect(written).toEqual(['first', 'second'])
  })

  it('H8: page scripts report aria-pressed and skip a hidden selector match', () => {
    document.body.innerHTML = `
      <button id="bold" aria-pressed="true">Bold</button>
      <button class="pick" id="hidden-pick" style="display:none">Hidden pick</button>
      <button class="pick" id="shown-pick">Shown pick</button>
      <input class="fld" id="hidden-field" style="display:none" aria-label="Hidden field">
      <input class="fld" id="shown-field" aria-label="Shown field">`
    let picked = ''
    document.getElementById('hidden-pick')!.addEventListener('click', () => { picked = 'hidden' })
    document.getElementById('shown-pick')!.addEventListener('click', () => { picked = 'shown' })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const shown = (this as HTMLElement).style?.display !== 'none'
      return { width: shown ? 10 : 0, height: shown ? 10 : 0, top: 0, bottom: shown ? 10 : 0, left: 0, right: shown ? 10 : 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    })
    ;(Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = vi.fn()
    if (typeof PointerEvent === 'undefined') (globalThis as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent = MouseEvent
    const real = window.getComputedStyle.bind(window)
    globalThis.getComputedStyle = ((el: Element) => {
      const own = real(el)
      return { visibility: own.visibility || 'visible', display: (el as HTMLElement).style.display || own.display || 'block', webkitTextSecurity: 'none' }
    }) as unknown as typeof getComputedStyle

    const run = (script: string) => (0, eval)(script)
    const looked = run(lookScript(20))
    expect(looked.items.find((i: any) => i.name === 'Bold')?.state).toBe('pressed')
    const snapped = run(snapScript(20, 1000))
    expect(snapped.items.find((i: any) => i.name === 'Bold')?.state).toBe('pressed')

    const clicked = run(clickScript({ selector: '.pick' }))
    expect(clicked.done).toBe(true)
    expect(picked).toBe('shown')
    const filled = run(fillScript({ selector: '.fld' }, 'hello', false))
    expect(filled.done).toBe(true)
    expect((document.getElementById('shown-field') as HTMLInputElement).value).toBe('hello')
    expect((document.getElementById('hidden-field') as HTMLInputElement).value).toBe('')
  })

  it('G2-2: a failed explorer answer shows the fallback and is asked again later', async () => {
    vi.useFakeTimers()
    const ask = vi.fn().mockRejectedValueOnce(new Error('stopped')).mockResolvedValue('yes')
    function Ask({ k, ask }: { k: string; ask: () => Promise<string | null> }) {
      const a = useAsked(k, ask)
      return <i>{a === undefined ? 'waiting' : String(a)}</i>
    }
    const { container } = render(<Ask k="mini|a" ask={ask} />)
    await settle()
    expect(container.textContent).toBe('null')
    expect(ask).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime(5_000); for (let i = 0; i < 8; i += 1) await Promise.resolve() })
    expect(ask).toHaveBeenCalledTimes(2)
    expect(container.textContent).toBe('yes')
  })

  it('G2-4: a file link in card markdown is a button, a web link stays an anchor', () => {
    const file = render(<MdAnchor href="C:\\x\\y.md">y.md</MdAnchor>)
    expect(file.container.querySelector('a')).toBeNull()
    expect(file.container.querySelector('button')?.textContent).toBe('y.md')
    const web = render(<MdAnchor href="https://example.com/">site</MdAnchor>)
    expect(web.container.querySelector('a')?.getAttribute('href')).toBe('https://example.com/')
  })
})
