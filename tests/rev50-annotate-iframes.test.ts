// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { buildFrameProbeScript, pickChildFrame, probeFrameTree, type FrameLike } from '../src/main/annotateFrame'
import { addAnnotatePin, emptyAnnotateStack, packageAnnotatePin } from '../src/shared/annotate'
import { annotateInPage } from '../src/renderer/viewport/picker'

describe('Rev 50: Annotate inside cross-origin & same-origin iframes and Shadow DOM', () => {
  it('pickChildFrame matches exact URL, normalized path, SPA origin, name, or sole child', () => {
    const f1: FrameLike = { url: 'https://demo-site.example.com/projects?tab=1#top', name: 'app', frames: [], executeJavaScript: async () => null }
    const f2: FrameLike = { url: 'https://widget.example.com/chat', name: 'chat-frame', frames: [], executeJavaScript: async () => null }

    expect(pickChildFrame([f1, f2], 'https://demo-site.example.com/projects?tab=1#top')).toBe(f1)
    expect(pickChildFrame([f1, f2], 'https://demo-site.example.com/projects')).toBe(f1)
    expect(pickChildFrame([f1, f2], 'https://demo-site.example.com/')).toBe(f1)
    expect(pickChildFrame([f1, f2], 'https://redirected.invalid/', 'chat-frame')).toBe(f2)
    // Single-child fallback handles cross-domain redirects seamlessly.
    expect(pickChildFrame([f1], 'https://redirected.invalid/')).toBe(f1)
    // Positive control: ambiguous multiple frames with unmatched URL & name return null.
    expect(pickChildFrame([f1, f2], 'https://other.invalid/', '')).toBeNull()
  })

  it('probeFrameTree traverses nested cross-origin iframes and translates coordinates to top viewport', async () => {
    const innerFrame: FrameLike = {
      url: 'https://chat.demo-site.example.com/widget?token=SECRET_TOK',
      name: '',
      frames: [],
      executeJavaScript: async code => {
        expect(code).toContain('"mode":"pick"')
        return {
          rect: { x: 10, y: 20, width: 88, height: 32 },
          label: 'button.send · 88×32',
          identity: {
            tag: 'button',
            selector: '#user-chat>form>button.send',
            text: 'Send',
            html: '<button class="send">Send</button>',
            css: { color: 'rgb(255, 255, 255)' }
          }
        }
      }
    }
    const outerFrame: FrameLike = {
      url: 'https://demo-site.example.com/',
      name: '',
      frames: [innerFrame],
      executeJavaScript: async () => ({
        nestedIframe: {
          src: 'https://chat.demo-site.example.com/widget',
          name: '',
          rect: { x: 100, y: 200, width: 380, height: 500 }
        }
      })
    }
    const mainFrame: FrameLike = {
      url: 'https://demo-site.example.com/',
      name: '',
      frames: [outerFrame],
      executeJavaScript: async () => null
    }

    const res = await probeFrameTree(mainFrame, {
      mode: 'pick',
      x: 160,
      y: 280,
      iframeSrc: 'https://demo-site.example.com/',
      iframeRect: { x: 20, y: 40, width: 1200, height: 900 }
    })

    expect(res).not.toBeNull()
    // 20 (outer iframe x) + 100 (inner iframe x) + 10 (button x) = 130
    // 40 (outer iframe y) + 200 (inner iframe y) + 20 (button y) = 260
    expect(res?.rect).toEqual({ x: 130, y: 260, width: 88, height: 32 })
    expect(res?.identity?.selector).toBe('#user-chat>form>button.send')
    // Query tokens must be stripped from frameUrl.
    expect(res?.identity?.frameUrl).toBe('https://chat.demo-site.example.com/widget')
  })

  it('buildFrameProbeScript redacts secrets inside the iframe DOM before returning HTML/text', () => {
    document.body.innerHTML = ''
    const wrap = document.createElement('div')
    wrap.id = 'auth-card'
    wrap.setAttribute('data-api-token', 'sk-live-DO-NOT-LEAK')
    wrap.innerHTML = `<input type="password" value="Hunter2!" /><a href="https://api.test/?token=SECRET99">Link</a><button>Go</button>`
    document.body.appendChild(wrap)
    wrap.getBoundingClientRect = () => ({ left: 15, top: 25, width: 200, height: 60, right: 215, bottom: 85, x: 15, y: 25, toJSON: () => ({}) }) as DOMRect
    ;(document as any).elementFromPoint = () => wrap

    const script = buildFrameProbeScript('pick', 30, 40)
    // eslint-disable-next-line no-eval
    const out = (0, eval)(script)
    expect(out?.rect).toEqual({ x: 15, y: 25, width: 200, height: 60 })
    expect(out?.identity?.html).not.toContain('sk-live-DO-NOT-LEAK')
    expect(out?.identity?.html).not.toContain('Hunter2!')
    expect(out?.identity?.html).not.toContain('SECRET99')
    expect(out?.identity?.html).toContain('[redacted]')
  })

  it('packageAnnotatePin includes a clean Frame line when element came from an embedded iframe', () => {
    const stack = addAnnotatePin(emptyAnnotateStack(), {
      kind: 'element',
      rect: { x: 10, y: 20, width: 100, height: 36 },
      pageUrl: 'https://demo-site.example.com/',
      pageTitle: 'Demo Site',
      note: 'Fix contrast on Send button',
      imageDataUrl: 'data:image/png;base64,AAAA',
      imageBytes: 3,
      identity: {
        tag: 'button',
        selector: '#user-chat>button',
        text: 'Send',
        html: '<button>Send</button>',
        css: { color: 'rgb(255, 255, 255)' },
        frameUrl: 'https://embed.example.com/'
      }
    })
    const packed = packageAnnotatePin(stack.pins[0])
    expect(packed.prompt).toContain('Target: button "Send"')
    expect(packed.prompt).toContain('Frame: https://embed.example.com/')
    expect(packed.prompt).toContain('Selector: #user-chat>button')
  })

  describe('picker.ts Shadow DOM, same-origin iframe, and cross-origin iframe events', () => {
    beforeEach(() => {
      document.body.innerHTML = ''
      document.querySelectorAll('hermes-annotate').forEach(n => n.remove())
    })

    it('drills into open Shadow DOM and emits pick-element for inner React/web component', async () => {
      const hostEl = document.createElement('div')
      const shadow = hostEl.attachShadow({ mode: 'open' })
      const innerBtn = document.createElement('button')
      innerBtn.id = 'shadow-cta'
      innerBtn.textContent = 'Ask Mich.AI'
      shadow.appendChild(innerBtn)
      document.body.appendChild(hostEl)
      innerBtn.getBoundingClientRect = () => ({ left: 50, top: 80, width: 110, height: 34, right: 160, bottom: 114, x: 50, y: 80, toJSON: () => ({}) }) as DOMRect
      ;(document as any).elementFromPoint = () => hostEl
      ;(shadow as any).elementFromPoint = () => innerBtn

      const api = annotateInPage(document)
      api.install()
      const overlay = document.querySelector('hermes-annotate') as HTMLElement
      expect(overlay.style.zIndex).toBe('2147483647')

      const waitPromise = api.wait()
      overlay.dispatchEvent(new MouseEvent('mousedown', { clientX: 60, clientY: 90, button: 0, bubbles: true }))
      overlay.dispatchEvent(new MouseEvent('mouseup', { clientX: 60, clientY: 90, button: 0, bubbles: true }))
      const ev = await waitPromise
      expect(ev.type).toBe('pick-element')
      if (ev.type === 'pick-element') {
        expect(ev.identity.tag).toBe('button')
        expect(ev.identity.text).toBe('Ask Mich.AI')
        expect(ev.rect).toEqual({ x: 50, y: 80, width: 110, height: 34 })
      }
      api.teardown()
    })

    it('emits pick-iframe and wheel-iframe when clicking or scrolling a cross-origin iframe', async () => {
      const ifr = document.createElement('iframe')
      ifr.setAttribute('src', 'https://demo-site.example.com/')
      document.body.appendChild(ifr)
      ifr.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1200, height: 900, right: 1200, bottom: 900, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
      // Simulate cross-origin iframe where contentDocument is inaccessible.
      Object.defineProperty(ifr, 'contentDocument', { get: () => null })
      ;(document as any).elementFromPoint = () => ifr

      const api = annotateInPage(document)
      api.install()
      const overlay = document.querySelector('hermes-annotate') as HTMLElement

      const waitPick = api.wait()
      overlay.dispatchEvent(new MouseEvent('mousedown', { clientX: 300, clientY: 400, button: 0, bubbles: true }))
      overlay.dispatchEvent(new MouseEvent('mouseup', { clientX: 300, clientY: 400, button: 0, bubbles: true }))
      const pickEv = await waitPick
      expect(pickEv.type).toBe('pick-iframe')
      if (pickEv.type === 'pick-iframe') {
        expect(pickEv.iframe.src).toBe('https://demo-site.example.com/')
        expect(pickEv.x).toBe(300)
        expect(pickEv.y).toBe(400)
      }

      const waitWheel = api.wait()
      overlay.dispatchEvent(new WheelEvent('wheel', { clientX: 300, clientY: 400, deltaY: 120, bubbles: true, cancelable: true }))
      const wheelEv = await waitWheel
      expect(wheelEv.type).toBe('wheel-iframe')
      if (wheelEv.type === 'wheel-iframe') {
        expect(wheelEv.deltaY).toBe(120)
      }
      api.teardown()
    })
  })
})
