// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { capturePreviewContents, mapViewportRectToImage, normalizeCaptureRect } from '../src/main/previewCapture'
import {
  addAnnotatePin,
  buildAnnotatePrompt,
  clearAnnotatePins,
  compactIdentity,
  emptyAnnotateStack,
  groupAnnotations,
  packageAnnotatePin,
  packageAnnotateStack,
  padRect,
  placeAnnotateCard,
  removeAnnotatePin
} from '../src/shared/annotate'
import { agentAnnotateScript, annotateInPage, overlayInstallScript, overlayTeardownScript } from '../src/renderer/viewport/picker'

describe('previewCapture (DPR-safe main bitmap cropping)', () => {
  it('maps CSS viewport rects onto 1.5x DPR bitmap coordinates accurately', () => {
    const mapped = mapViewportRectToImage(
      { x: 100, y: 50, width: 200, height: 80 },
      { width: 1000, height: 800 },
      { width: 1500, height: 1200 }
    )
    expect(mapped).toEqual({ x: 150, y: 75, width: 300, height: 120 })
  })

  it('captures full visible viewport and crops in bitmap space', async () => {
    const croppedCalls: Array<{ x: number; y: number; width: number; height: number }> = []
    const pngBuf = Buffer.from('cropped-png')
    const result = await capturePreviewContents(
      {
        isDestroyed: () => false,
        capturePage: async rect => {
          expect(rect).toBeUndefined()
          return {
            isEmpty: () => false,
            getSize: () => ({ width: 1600, height: 1000 }),
            toPNG: () => Buffer.from('full-png'),
            crop: r => {
              croppedCalls.push(r)
              return { isEmpty: () => false, toPNG: () => pngBuf }
            }
          }
        }
      },
      { x: 10, y: 20, width: 100, height: 50 },
      { width: 800, height: 500 }
    )
    expect(croppedCalls).toEqual([{ x: 20, y: 40, width: 200, height: 100 }])
    expect(result.dataUrl).toBe(`data:image/png;base64,${pngBuf.toString('base64')}`)
    expect(result.bytes).toBe(pngBuf.byteLength)
  })

  it('falls back to full visible viewport when crop rect lies off-bitmap', async () => {
    const fullBuf = Buffer.from('full-visible')
    const result = await capturePreviewContents(
      {
        isDestroyed: () => false,
        capturePage: async () => ({
          isEmpty: () => false,
          getSize: () => ({ width: 800, height: 600 }),
          toPNG: () => fullBuf,
          crop: () => ({ isEmpty: () => true, toPNG: () => Buffer.alloc(0) })
        })
      },
      { x: 2000, y: 2000, width: 100, height: 100 },
      { width: 800, height: 600 }
    )
    expect(result.bytes).toBe(fullBuf.byteLength)
  })

  it('fails closed on destroyed guest or empty bitmap (positive control)', async () => {
    await expect(capturePreviewContents({ isDestroyed: () => true, capturePage: async () => ({ isEmpty: () => false, toPNG: () => Buffer.from('x') }) })).rejects.toThrow(/no longer open/)
    await expect(capturePreviewContents({ isDestroyed: () => false, capturePage: async () => ({ isEmpty: () => true, toPNG: () => Buffer.alloc(0) }) })).rejects.toThrow(/empty/)
    expect(normalizeCaptureRect({ x: Number.NaN, y: 0, width: 10, height: 10 })).toBeUndefined()
  })
})

describe('shared/annotate (pin stack, compaction, grouping, prompt packing)', () => {
  const mkPin = (selector: string, note = '', hasImg = true) => ({
    kind: 'element' as const,
    rect: { x: 20, y: 30, width: 120, height: 36 },
    pageUrl: 'https://app.example.com/billing?token=SECRET#frag',
    pageTitle: 'Billing',
    note,
    imageDataUrl: hasImg ? 'data:image/png;base64,AAAA' : '',
    imageBytes: hasImg ? 3 : 0,
    identity: compactIdentity({
      tag: 'button',
      selector,
      text: 'Save',
      html: '<button class="primary">Save</button>',
      css: { color: 'rgb(255, 255, 255)', display: 'inline-flex', margin: '0px', opacity: 'normal' }
    })
  })

  it('keeps pin numbers monotonic across deletes and flushes', () => {
    let stack = emptyAnnotateStack()
    stack = addAnnotatePin(stack, mkPin('main>section.a>button', 'first'))
    stack = addAnnotatePin(stack, mkPin('main>section.b>button', 'second'))
    stack = removeAnnotatePin(stack, stack.pins[0].id)
    stack = addAnnotatePin(stack, mkPin('main>section.c>button', 'third'))
    expect(stack.pins.map(p => p.number)).toEqual([2, 3])
    const flushed = clearAnnotatePins(stack)
    expect(flushed.pins).toEqual([])
    expect(flushed.nextNumber).toBe(4)
  })

  it('compacts CSS dropping defaults, strips URL query/fragment tokens, and omits image claim when uncaptured', () => {
    let stack = addAnnotatePin(emptyAnnotateStack(), mkPin('#save-btn', 'make brass', false))
    const packed = packageAnnotatePin(stack.pins[0])
    expect(packed.prompt).toContain('Target: button "Save"')
    expect(packed.prompt).toContain('Selector: #save-btn')
    expect(packed.prompt).toContain('Styles: color: rgb(255, 255, 255); display: inline-flex')
    expect(packed.prompt).not.toContain('margin:')
    expect(packed.prompt).not.toContain('Image 1 marks')

    const prompt = buildAnnotatePrompt([packed], 'https://app.example.com/billing?token=SECRET#hash')
    expect(prompt).toContain('on https://app.example.com/billing in the in-app browser')
    expect(prompt).not.toContain('SECRET')
    expect(prompt).not.toContain('#hash')
  })

  it('groups 4+ comments across disjoint DOM subtrees and collects area pins separately', () => {
    let stack = emptyAnnotateStack()
    stack = addAnnotatePin(stack, mkPin('body>header.nav>a.logo', 'logo spacing'))
    stack = addAnnotatePin(stack, mkPin('body>header.nav>button.cta', 'cta color'))
    stack = addAnnotatePin(stack, mkPin('body>main>section.hero>h1', 'hero wrap'))
    stack = addAnnotatePin(stack, mkPin('body>footer>div.links>a', 'broken link'))
    stack = addAnnotatePin(stack, {
      kind: 'area',
      rect: { x: 50, y: 80, width: 200, height: 100 },
      pageUrl: 'https://app.example.com',
      pageTitle: 'Home',
      note: 'misaligned card',
      imageDataUrl: 'data:image/png;base64,BBBB',
      imageBytes: 3
    })
    const packed = packageAnnotateStack(stack.pins)
    const groups = groupAnnotations(packed)
    expect(groups.length).toBeGreaterThanOrEqual(3)
    expect(groups[groups.length - 1].key).toBe('')
    const prompt = buildAnnotatePrompt(packed, 'https://app.example.com')
    expect(prompt).toContain('pre-grouped by where they sit in the page')
    expect(prompt).toContain('Unanchored (dragged areas)')
    expect(prompt).toContain('Image 5 marks the target in blue.')
  })

  it('does not claim a grouping when every comment is its own group', () => {
    let stack = emptyAnnotateStack()
    for (const selector of ['#login', '#primary-cta', '#lnk', 'body>div.tall']) stack = addAnnotatePin(stack, mkPin(selector, 'n'))
    const prompt = buildAnnotatePrompt(packageAnnotateStack(stack.pins), 'https://app.example.com')
    expect(prompt).toContain('I left 4 comments')
    expect(prompt).not.toContain('pre-grouped')
    expect(prompt).not.toContain('Group 1')
  })

  it('clamps floating card placement inside the browser pane and pads rects safely', () => {
    expect(padRect({ x: 4, y: 6, width: 50, height: 20 })).toEqual({ x: 0, y: 0, width: 74, height: 44 })
    const nearRight = placeAnnotateCard(500, 400, { x: 470, y: 20, width: 20, height: 20 })
    expect(nearRight.left).toBeGreaterThanOrEqual(12)
    expect(nearRight.left + 312).toBeLessThanOrEqual(500)
    expect(nearRight.top).toBeGreaterThanOrEqual(12)
  })
})

describe('picker.ts guest overlay (Shadow DOM, secret redaction, fencing, agent marks)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    document.querySelectorAll('hermes-annotate, hermes-agent-marks').forEach(n => n.remove())
    delete (window as any).__hermesAnnotate
    delete (window as any).__hermesAnnotateSession
    delete (window as any).__hermesAgentMarks
  })

  it('installs cleanly in Shadow DOM, redacts secrets on element pick, and tears down without synthetic Escape', async () => {
    const form = document.createElement('div')
    form.id = 'login-box'
    form.setAttribute('data-api-key', 'sk-live-SUPERSECRET')
    form.innerHTML = `
      <input type="password" value="Hunter2!" />
      <input type="hidden" name="csrf_token" value="tok_999" />
      <span data-secret>my-private-pin</span>
      <button id="submit-btn">Sign in</button>
    `
    document.body.appendChild(form)
    form.getBoundingClientRect = () => ({ left: 40, top: 60, width: 220, height: 90, right: 260, bottom: 150, x: 40, y: 60, toJSON: () => ({}) }) as DOMRect

    let pageSawEscape = false
    window.addEventListener('keydown', e => { if (e.key === 'Escape') pageSawEscape = true })

    // jsdom lacks elementFromPoint; stub it to return our secret-bearing container.
    ;(document as any).elementFromPoint = () => form

    const api = annotateInPage(document)
    api.install()
    expect(api.isInstalled()).toBe(true)
    const host = document.querySelector('hermes-annotate') as HTMLElement
    expect(host?.shadowRoot).toBeTruthy()

    const waitPromise = api.wait()
    host.dispatchEvent(new MouseEvent('mousedown', { clientX: 80, clientY: 80, button: 0, bubbles: true }))
    host.dispatchEvent(new MouseEvent('mouseup', { clientX: 82, clientY: 81, button: 0, bubbles: true }))
    const ev = await waitPromise
    expect(ev.type).toBe('pick-element')
    if (ev.type === 'pick-element') {
      expect(ev.identity.selector).toBe('#login-box')
      expect(ev.identity.html).not.toContain('sk-live-SUPERSECRET')
      expect(ev.identity.html).not.toContain('Hunter2!')
      expect(ev.identity.html).not.toContain('tok_999')
      expect(ev.identity.html).not.toContain('my-private-pin')
      expect(ev.identity.html).toContain('[redacted]')
      expect(ev.identity.text).not.toContain('my-private-pin')
    }

    // Drag > 8px yields pick-area
    const areaPromise = api.wait()
    host.dispatchEvent(new MouseEvent('mousedown', { clientX: 10, clientY: 10, button: 0, bubbles: true }))
    host.dispatchEvent(new MouseEvent('mouseup', { clientX: 120, clientY: 90, button: 0, bubbles: true }))
    const areaEv = await areaPromise
    expect(areaEv).toEqual({ type: 'pick-area', rect: { x: 10, y: 10, width: 110, height: 80 } })

    api.teardown()
    expect(api.isInstalled()).toBe(false)
    expect(document.querySelector('hermes-annotate')).toBeNull()
    expect(pageSawEscape).toBe(false)
  })

  it('fences overlay install/teardown scripts cleanly by monotonic session id (no Vite template interpolation bug)', () => {
    const install2 = overlayInstallScript(2)
    const staleInstall1 = overlayInstallScript(1)
    const teardown2 = overlayTeardownScript(2)
    new Function(install2)()
    expect((window as any).__hermesAnnotate?.isInstalled()).toBe(true)
    new Function(teardown2)()
    expect((window as any).__hermesAnnotate).toBeNull()
    // Stale install for session 1 must be ignored once session 2 tore down
    new Function(staleInstall1)()
    expect((window as any).__hermesAnnotate).toBeNull()
  })

  it('redacts secrets carried in addresses and card fields, and leaves ordinary values alone', async () => {
    const box = document.createElement('div')
    box.id = 'box'
    box.innerHTML = `
      <a href="/account?token=HREF_TOKEN_111&amp;page=2#top">Account</a>
      <form action="/login?session=ACTION_SESSION_222"><input name="cc-number" autocomplete="cc-number" value="4111111111111111"><input name="user" value="visible-user"></form>
    `
    document.body.appendChild(box)
    box.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 50, right: 100, bottom: 50, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    ;(document as any).elementFromPoint = () => box
    const api = annotateInPage(document)
    api.install()
    const host = document.querySelector('hermes-annotate') as HTMLElement
    const picked = api.wait()
    host.dispatchEvent(new MouseEvent('mousedown', { clientX: 5, clientY: 5, button: 0, bubbles: true }))
    host.dispatchEvent(new MouseEvent('mouseup', { clientX: 5, clientY: 5, button: 0, bubbles: true }))
    const ev = await picked
    if (ev.type !== 'pick-element') throw new Error('expected an element pick')
    for (const secret of ['HREF_TOKEN_111', 'ACTION_SESSION_222', '4111111111111111']) expect(ev.identity.html).not.toContain(secret)
    expect(ev.identity.html).toContain('page=2') // an ordinary parameter stays
    expect(ev.identity.html).toContain('visible-user') // positive control: an ordinary value is not scrubbed
    api.teardown()
  })

  it('keeps an area pin where it was drawn when a later element pin is saved', async () => {
    const target = document.createElement('button')
    target.id = 'later'
    document.body.appendChild(target)
    target.getBoundingClientRect = () => ({ left: 300, top: 400, width: 90, height: 30, right: 390, bottom: 430, x: 300, y: 400, toJSON: () => ({}) }) as DOMRect
    ;(document as any).elementFromPoint = () => target
    const api = annotateInPage(document)
    api.install()
    const host = document.querySelector('hermes-annotate') as HTMLElement
    const place = (n: number) => { const s = (host.shadowRoot!.querySelector(`[data-annotate-pin="${n}"]`) as HTMLElement).style; return [s.left, s.top, s.width, s.height].join(' ') }
    api.showPins([{ kind: 'area', number: 1, rect: { x: 10, y: 20, width: 200, height: 60 } }])
    expect(place(1)).toBe('10px 20px 200px 60px')
    // A pick never reaches the page as a press or a click (its "clicked outside" handlers would close what is being annotated).
    let pageSaw = 0
    const count = () => { pageSaw += 1 }
    for (const type of ['pointerdown', 'click']) document.addEventListener(type, count)
    for (const type of ['pointerdown', 'click']) host.dispatchEvent(new MouseEvent(type, { bubbles: true }))
    for (const type of ['pointerdown', 'click']) document.removeEventListener(type, count)
    expect(pageSaw).toBe(0)
    const picked = api.wait()
    host.dispatchEvent(new MouseEvent('mousedown', { clientX: 310, clientY: 410, button: 0, bubbles: true }))
    host.dispatchEvent(new MouseEvent('mouseup', { clientX: 310, clientY: 410, button: 0, bubbles: true }))
    await picked
    api.showPins([{ kind: 'area', number: 1, rect: { x: 10, y: 20, width: 200, height: 60 } }, { kind: 'element', number: 2, rect: { x: 300, y: 400, width: 90, height: 30 }, selector: '#later' }])
    expect(place(1)).toBe('10px 20px 200px 60px') // it used to jump onto pin 2's element
    expect(place(2)).toBe('300px 400px 90px 30px')
    api.teardown()
  })

  it('agentAnnotateScript adds, holds, removes, and clears persistent marks in separate Shadow DOM', () => {
    const btn = document.createElement('button')
    btn.setAttribute('data-hw-ref', '7')
    btn.textContent = 'Checkout'
    btn.getBoundingClientRect = () => ({ left: 10, top: 20, width: 100, height: 32, right: 110, bottom: 52, x: 10, y: 20, toJSON: () => ({}) }) as DOMRect
    document.body.appendChild(btn)

    const added = new Function('return ' + agentAnnotateScript('add', { ref: '7' }, 'cheapest'))()
    expect(added).toEqual({ done: true, annotated: 'cheapest', count: 1 })
    const host = document.querySelector('hermes-agent-marks') as HTMLElement
    expect(host?.shadowRoot?.querySelector('[data-agent-mark="ref:7"]')?.textContent).toBe('cheapest')

    const removed = new Function('return ' + agentAnnotateScript('remove', { ref: '7' }))()
    expect(removed).toEqual({ done: true, removed: 1, count: 0 })
    expect(document.querySelector('hermes-agent-marks')).toBeNull()

    const held = new Function('return ' + agentAnnotateScript('hold', {}))()
    expect(held.done).toBe(true)
    expect(held.held).toBe(1)

    const cleared = new Function('return ' + agentAnnotateScript('clear', {}))()
    expect(cleared).toEqual({ done: true, cleared: true, count: 0 })
    expect(document.querySelector('hermes-agent-marks')).toBeNull()

    // Positive control: missing element refuses cleanly
    const missed = new Function('return ' + agentAnnotateScript('add', { selector: '#does-not-exist' }, 'x'))()
    expect(missed.done).toBe(false)

    // Two marks by text, the first removed, a third added: the second must survive.
    const run = (...args: Parameters<typeof agentAnnotateScript>) => new Function('return ' + agentAnnotateScript(...args))()
    for (const name of ['Alpha', 'Beta', 'Gamma']) {
      const b = document.createElement('button')
      b.textContent = name
      ;(b as any).innerText = name // jsdom has no innerText
      b.getBoundingClientRect = btn.getBoundingClientRect
      document.body.appendChild(b)
    }
    run('add', { text: 'Alpha' }); run('add', { text: 'Beta' }); run('remove', { text: 'Alpha' })
    expect(run('add', { text: 'Gamma' }).count).toBe(2)
    run('clear', {})
  })
})
