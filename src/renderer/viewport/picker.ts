/**
 * Guest-page Shadow-DOM overlays for unified Inspect & Annotate (user) and persistent
 * canvas annotations (agent).
 *
 * Executed inside third-party `<webview>` pages, which do not load the app's CSS tokens,
 * so every value needed inside `annotateInPage` is self-contained (zero module references).
 *
 * Security & stability properties:
 * - Open Shadow DOM `<hermes-annotate>` host isolates overlay styles from guest CSS.
 * - Secret redaction runs on a detached clone inside the guest before any HTML/text leaves.
 * - Monotonic `__hermesAnnotateSession` fencing guarantees stale installs or cancellations
 *   cannot resurrect an overlay, and teardown never injects synthetic Escape keys into the page.
 * - Agent-side marks live in a separate `<hermes-agent-marks>` host so user and agent overlays
 *   never clobber each other.
 */

export interface AnnotatePageRect {
  x: number
  y: number
  width: number
  height: number
}

export interface AnnotatePageIdentity {
  tag: string
  selector: string
  text: string
  html: string
  css: Record<string, string>
}

export interface AnnotateIframeTarget {
  src: string
  name: string
  rect: AnnotatePageRect
}

export type AnnotatePageEvent =
  | { type: 'pick-element'; rect: AnnotatePageRect; identity: AnnotatePageIdentity }
  | { type: 'pick-area'; rect: AnnotatePageRect }
  | { type: 'pick-iframe'; x: number; y: number; iframe: AnnotateIframeTarget; fallbackRect: AnnotatePageRect }
  | { type: 'hover-iframe'; x: number; y: number; iframe: AnnotateIframeTarget }
  | { type: 'wheel-iframe'; x: number; y: number; deltaX: number; deltaY: number; iframe: AnnotateIframeTarget }
  | { type: 'reposition'; rect: AnnotatePageRect }
  | { type: 'end' }

export interface AnnotatePinChrome {
  kind: 'element' | 'area'
  number: number
  rect: AnnotatePageRect
  page?: AnnotatePageRect
  selector?: string
}

export interface AnnotateInPage {
  install: () => void
  isInstalled: () => boolean
  wait: () => Promise<AnnotatePageEvent>
  showHover: (rect: AnnotatePageRect, label: string) => void
  hideHover: () => void
  showDraft: (rect: AnnotatePageRect, number: number) => void
  hideDraft: () => void
  showPins: (pins: AnnotatePinChrome[]) => void
  beginCapture: () => Promise<boolean>
  endCapture: () => void
  relocate: () => void
  teardown: () => void
  getMarkerNumbers: () => number[]
}

export function annotateInPage(doc: Document): AnnotateInPage {
  const win = doc.defaultView
  // Real colours: runs inside the guest page without Workstation CSS tokens.
  const blue = '#2F80ED'
  const fill = 'rgba(47, 128, 237, 0.14)'
  const badgeBg = '#1E242E'
  const markerSize = 22
  const stroke = '2px'
  const htmlBudget = 600
  const cssKeys = [
    'color', 'background-color', 'font-size', 'font-family', 'font-weight',
    'line-height', 'letter-spacing', 'text-align', 'display', 'position',
    'width', 'height', 'max-width', 'padding', 'margin', 'border',
    'border-radius', 'box-shadow', 'opacity', 'overflow', 'z-index',
    'transform', 'flex-direction', 'gap', 'grid-template-columns',
    'justify-content', 'align-items'
  ]

  let host: HTMLElement | null = null
  let shadow: ShadowRoot | null = null
  let hoverBox: HTMLElement | null = null
  let hoverTag: HTMLElement | null = null
  let draftBox: HTMLElement | null = null
  let marquee: HTMLElement | null = null
  let pinsLayer: HTMLElement | null = null
  let waiting: ((event: AnnotatePageEvent) => void) | null = null
  const queued: AnnotatePageEvent[] = []
  let drag: { x: number; y: number } | null = null
  let areaForced = false
  let liveDraft: { el: Element | null; page: AnnotatePageRect } | null = null
  let livePins: Array<{ el: Element | null; number: number; page: AnnotatePageRect; wrap: HTMLElement }> = []
  let raf = 0
  let lastDraftKey = ''
  let lastIframeHoverAt = 0

  const style = (el: HTMLElement, props: Record<string, string>) => {
    for (const name of Object.keys(props)) el.style.setProperty(name, props[name])
  }

  const emit = (event: AnnotatePageEvent) => {
    if (event.type === 'hover-iframe' || event.type === 'pick-iframe' || event.type === 'pick-element' || event.type === 'pick-area' || event.type === 'end') {
      for (let i = queued.length - 1; i >= 0; i -= 1) {
        if (queued[i].type === 'hover-iframe') queued.splice(i, 1)
      }
    }
    if (waiting) {
      const resolve = waiting
      waiting = null
      resolve(event)
      return
    }
    queued.push(event)
  }

  const box = (el: Element, ox = 0, oy = 0): AnnotatePageRect => {
    const r = el.getBoundingClientRect()
    return { x: ox + r.left, y: oy + r.top, width: r.width, height: r.height }
  }

  const pageOffset = () => {
    const scrolling = doc.scrollingElement || doc.documentElement
    return { x: win?.scrollX ?? scrolling.scrollLeft ?? 0, y: win?.scrollY ?? scrolling.scrollTop ?? 0 }
  }

  const cssEscape = (value: string): string => {
    const cssApi = win && win.CSS
    if (cssApi && cssApi.escape) return cssApi.escape(value)
    return value.replace(/([^\w-])/g, '\\$1')
  }

  const toPage = (rect: AnnotatePageRect): AnnotatePageRect => {
    const o = pageOffset()
    return { x: rect.x + o.x, y: rect.y + o.y, width: rect.width, height: rect.height }
  }

  const toView = (pageRect: AnnotatePageRect): AnnotatePageRect => {
    const o = pageOffset()
    return { x: pageRect.x - o.x, y: pageRect.y - o.y, width: pageRect.width, height: pageRect.height }
  }

  const viewOf = (track: { el: Element | null; page: AnnotatePageRect }): AnnotatePageRect =>
    track.el && track.el.isConnected ? box(track.el) : toView(track.page)

  const cssPath = (el: Element): string => {
    const parts: string[] = []
    let node: Element | null = el
    while (node && node.nodeType === 1 && parts.length < 5) {
      const tag = node.tagName.toLowerCase()
      if (node.id) {
        parts.unshift(`#${cssEscape(node.id)}`)
        break
      }
      const cls = (node.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).map(n => `.${cssEscape(n)}`).join('')
      let sel = tag + cls
      const parent: Element | null = node.parentElement
      if (parent) {
        const same = Array.from(parent.children).filter(child => child.tagName === node!.tagName)
        if (same.length > 1) sel += `:nth-of-type(${same.indexOf(node) + 1})`
      }
      parts.unshift(sel)
      node = parent
      if (node && (node === doc.documentElement || tag === 'body')) break
    }
    return parts.join('>')
  }

  const hoverLabelOf = (el: Element, rect: AnnotatePageRect): string => {
    const tag = el.tagName.toLowerCase()
    const id = el.id ? `#${el.id.slice(0, 24)}` : ''
    const cls = !id ? (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).map(c => `.${c.slice(0, 20)}`).join('') : ''
    return `${tag}${id || cls} · ${Math.round(rect.width)}×${Math.round(rect.height)}`
  }

  const readCss = (el: Element): Record<string, string> => {
    const view = el.ownerDocument?.defaultView ?? win
    const computed = view?.getComputedStyle(el)
    const out: Record<string, string> = {}
    if (!computed) return out
    for (const key of cssKeys) {
      const value = computed.getPropertyValue(key).trim()
      if (!value || value === 'normal' || value === 'none' || value === 'auto' || value === '0px') continue
      out[key] = value.length > 80 ? `${value.slice(0, 79)}…` : value
    }
    return out
  }

  // Secret redaction on a detached clone inside the guest before any markup/text leaves the webview.
  const secretName = /key|token|secret|password|auth|session|credential|cvv|cvc|card.?num|cc-?(?:num|csc|exp)/
  const looksSecret = (value: string): boolean => secretName.test(value.toLowerCase())
  // A secret carried in an address (href, action, src): the value of a secret-named query parameter.
  const secretParam = new RegExp('([?&;][^=&#;]*(?:' + secretName.source + '|sig)[^=&#;]*=)[^&#;\\s]*', 'gi')

  const isSecretControl = (node: Element): boolean => {
    const tag = node.tagName.toLowerCase()
    const type = (node.getAttribute('type') || '').toLowerCase()
    if (tag === 'input' && (type === 'password' || type === 'hidden')) return true
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      return looksSecret(node.getAttribute('name') || '') || looksSecret(node.id || '') || looksSecret(node.getAttribute('autocomplete') || '')
    }
    return node.hasAttribute('data-secret')
  }

  const clearControlValue = (node: Element): void => {
    const tag = node.tagName.toLowerCase()
    if (tag === 'input' || tag === 'select') {
      ;(node as HTMLInputElement).value = '[redacted]'
      node.setAttribute('value', '[redacted]')
    }
    if (tag === 'textarea') {
      ;(node as HTMLTextAreaElement).value = '[redacted]'
      node.textContent = '[redacted]'
    }
    if (node.hasAttribute('data-secret') && tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
      node.textContent = '[redacted]'
    }
  }

  const redactClone = (el: Element): Element | null => {
    let clone: Element
    try { clone = el.cloneNode(true) as Element } catch { return null }
    const nodes: Element[] = [clone]
    const nested = clone.querySelectorAll('*')
    for (let i = 0; i < nested.length; i += 1) nodes.push(nested[i])
    for (const node of nodes) {
      for (const name of node.getAttributeNames()) {
        if (looksSecret(name)) { node.setAttribute(name, '[redacted]'); continue }
        const value = node.getAttribute(name) || ''
        const scrubbed = value.replace(secretParam, '$1[redacted]')
        if (scrubbed !== value) node.setAttribute(name, scrubbed)
      }
      if (isSecretControl(node)) clearControlValue(node)
    }
    return clone
  }

  const identityOf = (el: Element): AnnotatePageIdentity => {
    const clone = redactClone(el)
    const rawHtml = clone ? (clone.outerHTML || '') : ''
    const html = rawHtml.length <= htmlBudget ? rawHtml : `${rawHtml.slice(0, htmlBudget - 1)}…`
    const text = ((clone ?? el).textContent || '').replace(/\s+/g, ' ').trim()
    return {
      tag: el.tagName.toLowerCase(),
      selector: cssPath(el),
      text: text.length > 80 ? `${text.slice(0, 79)}…` : text,
      html,
      css: readCss(el)
    }
  }

  type HitResult =
    | { kind: 'element'; el: Element; ox: number; oy: number }
    | { kind: 'cross-iframe'; el: Element; iframe: AnnotateIframeTarget }

  const iframeContentBox = (ifr: Element, ox: number, oy: number): AnnotatePageRect => {
    const r = ifr.getBoundingClientRect()
    const view = ifr.ownerDocument?.defaultView ?? win
    const cs = view?.getComputedStyle(ifr)
    const bl = cs ? parseFloat(cs.borderLeftWidth) || 0 : 0
    const bt = cs ? parseFloat(cs.borderTopWidth) || 0 : 0
    const pl = cs ? parseFloat(cs.paddingLeft) || 0 : 0
    const pt = cs ? parseFloat(cs.paddingTop) || 0 : 0
    return { x: ox + r.left + bl + pl, y: oy + r.top + bt + pt, width: Math.max(0, r.width - bl - pl), height: Math.max(0, r.height - bt - pt) }
  }

  const underPoint = (x: number, y: number): HitResult | null => {
    const previous = host ? host.style.getPropertyValue('pointer-events') : ''
    if (host) host.style.setProperty('pointer-events', 'none')
    try {
      let curDoc: Document = doc
      let cx = x
      let cy = y
      let ox = 0
      let oy = 0
      for (let depth = 0; depth < 8; depth += 1) {
        let hit = curDoc.elementFromPoint(cx, cy)
        if (!hit || hit === host) return null
        while (hit && hit.shadowRoot && typeof hit.shadowRoot.elementFromPoint === 'function') {
          const inner = hit.shadowRoot.elementFromPoint(cx, cy)
          if (!inner || inner === hit) break
          hit = inner
        }
        if (hit && hit.tagName === 'IFRAME') {
          const rect = iframeContentBox(hit, ox, oy)
          let childDoc: Document | null = null
          try { childDoc = (hit as HTMLIFrameElement).contentDocument } catch { childDoc = null }
          if (childDoc && typeof childDoc.elementFromPoint === 'function') {
            cx -= rect.x - ox
            cy -= rect.y - oy
            ox = rect.x
            oy = rect.y
            curDoc = childDoc
            continue
          }
          return {
            kind: 'cross-iframe',
            el: hit,
            iframe: {
              src: hit.getAttribute('src') || (hit as HTMLIFrameElement).src || '',
              name: hit.getAttribute('name') || '',
              rect
            }
          }
        }
        if (hit === curDoc.documentElement || hit === curDoc.body) return null
        return { kind: 'element', el: hit, ox, oy }
      }
      return null
    } finally {
      if (host) host.style.setProperty('pointer-events', previous || 'auto')
    }
  }

  const place = (el: HTMLElement, rect: AnnotatePageRect) => {
    style(el, {
      left: `${rect.x}px`,
      top: `${rect.y}px`,
      width: `${Math.max(1, rect.width)}px`,
      height: `${Math.max(1, rect.height)}px`
    })
  }

  const relocate = () => {
    for (let i = 0; i < livePins.length; i += 1) {
      const pin = livePins[i]
      if (pin.el && pin.el.isConnected) pin.page = toPage(box(pin.el))
      place(pin.wrap, viewOf(pin))
    }
    if (liveDraft && draftBox && draftBox.style.getPropertyValue('display') !== 'none') {
      if (liveDraft.el && liveDraft.el.isConnected) liveDraft.page = toPage(box(liveDraft.el))
      const rect = viewOf(liveDraft)
      place(draftBox, rect)
      const key = `${Math.round(rect.x)},${Math.round(rect.y)},${Math.round(rect.width)},${Math.round(rect.height)}`
      if (key !== lastDraftKey) {
        lastDraftKey = key
        emit({ type: 'reposition', rect })
      }
    }
  }

  const loop = () => {
    if (!host || !host.isConnected) { raf = 0; return }
    relocate()
    if (win) raf = win.requestAnimationFrame(loop)
  }

  const ensureLoop = () => { if (win && !raf) raf = win.requestAnimationFrame(loop) }

  const paintOutline = (el: HTMLElement, heavy: boolean) => {
    style(el, {
      position: 'fixed',
      'pointer-events': 'none',
      'box-sizing': 'border-box',
      border: `${stroke} solid ${blue}`,
      'border-radius': '4px',
      background: heavy ? fill : 'transparent',
      'box-shadow': heavy ? `0 0 0 1px ${blue}, 0 8px 24px rgba(15, 23, 42, 0.18)` : `0 0 0 1px ${blue}`
    })
  }

  const makeMarker = (number: number): HTMLElement => {
    const mark = doc.createElement('div')
    mark.setAttribute('data-annotate-marker', String(number))
    mark.textContent = String(number)
    style(mark, {
      position: 'absolute',
      left: `${-markerSize / 2}px`,
      top: `${-markerSize / 2}px`,
      width: `${markerSize}px`,
      height: `${markerSize}px`,
      display: 'flex',
      'align-items': 'center',
      'justify-content': 'center',
      background: blue,
      color: '#ffffff',
      border: '2px solid #ffffff',
      'border-radius': '999px',
      'box-shadow': '0 2px 8px rgba(15, 23, 42, 0.28)',
      'font-family': "-apple-system, 'Segoe UI', sans-serif",
      'font-size': '12px',
      'font-weight': '600',
      'line-height': '1',
      'pointer-events': 'none',
      'z-index': '2'
    })
    return mark
  }

  const ensure = () => {
    if (host && shadow && hoverBox && hoverTag && draftBox && marquee && pinsLayer) return
    const stale = doc.querySelectorAll('hermes-annotate')
    for (let i = 0; i < stale.length; i += 1) stale[i].remove()

    host = doc.createElement('hermes-annotate')
    host.setAttribute('aria-hidden', 'true')
    host.setAttribute('data-annotate-host', 'true')
    style(host, {
      position: 'fixed',
      inset: '0',
      width: '100%',
      height: '100%',
      margin: '0',
      padding: '0',
      border: '0',
      background: 'transparent',
      display: 'block',
      overflow: 'visible',
      cursor: 'crosshair',
      'user-select': 'none',
      'pointer-events': 'auto',
      'z-index': '2147483647'
    })

    shadow = host.attachShadow({ mode: 'open' })

    hoverBox = doc.createElement('div')
    hoverBox.setAttribute('data-annotate-outline', 'hover')
    paintOutline(hoverBox, false)
    style(hoverBox, { display: 'none', opacity: '0.9' })

    hoverTag = doc.createElement('div')
    hoverTag.setAttribute('data-annotate-hover-tag', 'true')
    style(hoverTag, {
      position: 'fixed',
      display: 'none',
      padding: '2px 6px',
      'border-radius': '3px',
      background: badgeBg,
      color: '#f4f4f4',
      border: `1px solid ${blue}`,
      'font-family': "ui-monospace, 'Cascadia Mono', Consolas, monospace",
      'font-size': '12px',
      'line-height': '16px',
      'white-space': 'nowrap',
      'pointer-events': 'none',
      'box-shadow': '0 4px 12px rgba(0, 0, 0, 0.35)',
      'z-index': '3'
    })

    draftBox = doc.createElement('div')
    draftBox.setAttribute('data-annotate-outline', 'draft')
    paintOutline(draftBox, true)
    style(draftBox, { display: 'none' })
    draftBox.appendChild(makeMarker(1))

    marquee = doc.createElement('div')
    marquee.setAttribute('data-annotate-marquee', 'true')
    style(marquee, {
      position: 'fixed',
      display: 'none',
      background: fill,
      border: `1.5px dashed ${blue}`,
      'border-radius': '2px',
      'pointer-events': 'none'
    })

    pinsLayer = doc.createElement('div')
    style(pinsLayer, { position: 'fixed', inset: '0', 'pointer-events': 'none' })

    shadow.appendChild(hoverBox)
    shadow.appendChild(hoverTag)
    shadow.appendChild(draftBox)
    shadow.appendChild(marquee)
    shadow.appendChild(pinsLayer)
    doc.documentElement.appendChild(host)
  }

  const hideHover = () => {
    if (hoverBox) style(hoverBox, { display: 'none' })
    if (hoverTag) style(hoverTag, { display: 'none' })
  }

  const showHover = (rect: AnnotatePageRect, label: string) => {
    if (!hoverBox || !hoverTag) return
    style(hoverBox, { display: 'block' })
    place(hoverBox, rect)
    hoverTag.textContent = label
    const tagTop = rect.y >= 26 ? rect.y - 24 : rect.y + rect.height + 4
    const tagLeft = Math.max(4, Math.min(rect.x, (win?.innerWidth ?? 1200) - 220))
    style(hoverTag, { display: 'block', left: `${tagLeft}px`, top: `${Math.max(4, tagTop)}px` })
  }

  const onMove = (event: MouseEvent) => {
    if (!hoverBox || !hoverTag) return
    if (drag && marquee) {
      const x = Math.min(drag.x, event.clientX)
      const y = Math.min(drag.y, event.clientY)
      const width = Math.abs(event.clientX - drag.x)
      const height = Math.abs(event.clientY - drag.y)
      style(marquee, { display: 'block' })
      place(marquee, { x, y, width, height })
      hideHover()
      return
    }
    const hit = underPoint(event.clientX, event.clientY)
    if (!hit) { hideHover(); return }
    if (hit.kind === 'cross-iframe') {
      const now = Date.now()
      if (now - lastIframeHoverAt >= 45) {
        lastIframeHoverAt = now
        emit({ type: 'hover-iframe', x: event.clientX, y: event.clientY, iframe: hit.iframe })
      }
      return
    }
    const rect = box(hit.el, hit.ox, hit.oy)
    showHover(rect, hoverLabelOf(hit.el, rect))
  }

  const onDown = (event: MouseEvent) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    drag = { x: event.clientX, y: event.clientY }
    areaForced = event.shiftKey
  }

  const onUp = (event: MouseEvent) => {
    if (!drag) return
    event.preventDefault()
    event.stopPropagation()
    const start = drag
    drag = null
    const width = Math.abs(event.clientX - start.x)
    const height = Math.abs(event.clientY - start.y)
    const isArea = areaForced || width > 8 || height > 8
    areaForced = false
    if (marquee) style(marquee, { display: 'none' })

    if (isArea) {
      const rect: AnnotatePageRect = {
        x: Math.min(start.x, event.clientX),
        y: Math.min(start.y, event.clientY),
        width: Math.max(8, width),
        height: Math.max(8, height)
      }
      liveDraft = { el: null, page: toPage(rect) }
      lastDraftKey = ''
      emit({ type: 'pick-area', rect })
      return
    }

    const hit = underPoint(event.clientX, event.clientY)
    if (!hit) return
    if (hit.kind === 'cross-iframe') {
      liveDraft = null
      lastDraftKey = ''
      emit({ type: 'pick-iframe', x: event.clientX, y: event.clientY, iframe: hit.iframe, fallbackRect: box(hit.el) })
      return
    }
    const rect = box(hit.el, hit.ox, hit.oy)
    liveDraft = { el: hit.ox === 0 && hit.oy === 0 ? hit.el : null, page: toPage(rect) }
    lastDraftKey = ''
    emit({ type: 'pick-element', rect, identity: identityOf(hit.el) })
  }

  const onWheel = (event: WheelEvent) => {
    event.preventDefault()
    const hit = underPoint(event.clientX, event.clientY)
    if (hit && hit.kind === 'cross-iframe') {
      emit({ type: 'wheel-iframe', x: event.clientX, y: event.clientY, deltaX: event.deltaX, deltaY: event.deltaY, iframe: hit.iframe })
      return
    }
    let scroller: Element | null = hit ? hit.el : null
    while (scroller) {
      const view = scroller.ownerDocument?.defaultView ?? win
      const cs = view?.getComputedStyle(scroller)
      const canY = cs && (cs.overflowY === 'auto' || cs.overflowY === 'scroll' || cs.overflowY === 'overlay') && scroller.scrollHeight > scroller.clientHeight + 1
      const canX = cs && (cs.overflowX === 'auto' || cs.overflowX === 'scroll' || cs.overflowX === 'overlay') && scroller.scrollWidth > scroller.clientWidth + 1
      if (canY || canX) {
        const top = scroller.scrollTop
        const left = scroller.scrollLeft
        scroller.scrollTop += event.deltaY
        scroller.scrollLeft += event.deltaX
        // At its end it does not move: the wheel goes on to what is behind it, as it would without the overlay.
        if (scroller.scrollTop !== top || scroller.scrollLeft !== left) { relocate(); return }
      }
      const root = scroller.getRootNode && scroller.getRootNode()
      scroller = scroller.parentElement || (root && (root as ShadowRoot).host ? (root as ShadowRoot).host : null)
    }
    if (hit && hit.el.ownerDocument && hit.el.ownerDocument !== doc && hit.el.ownerDocument.defaultView) {
      const iw = hit.el.ownerDocument.defaultView
      const py = iw.scrollY
      const px = iw.scrollX
      iw.scrollBy(event.deltaX, event.deltaY)
      if (iw.scrollY !== py || iw.scrollX !== px) { relocate(); return }
    }
    if (win) win.scrollBy(event.deltaX, event.deltaY)
    else {
      const root = doc.scrollingElement || doc.documentElement
      root.scrollTop += event.deltaY
      root.scrollLeft += event.deltaX
    }
    relocate()
  }

  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      emit({ type: 'end' })
    }
  }

  // A pick must not reach the page as a press or a click: its own "clicked outside" handlers would close the very menu being annotated.
  const quiet = (event: Event) => { event.stopPropagation() }
  const quietTypes = ['pointerdown', 'pointerup', 'click', 'dblclick', 'auxclick', 'contextmenu']

  const bind = () => {
    if (!host) return
    for (const type of quietTypes) host.addEventListener(type, quiet)
    host.addEventListener('mousedown', onDown, true)
    host.addEventListener('mousemove', onMove, true)
    host.addEventListener('mouseup', onUp, true)
    host.addEventListener('wheel', onWheel, { passive: false })
    win?.addEventListener('keydown', onKey, true)
    win?.addEventListener('scroll', relocate, true)
    win?.addEventListener('resize', relocate)
    doc.addEventListener('scroll', relocate, true)
    win?.visualViewport?.addEventListener('scroll', relocate)
    win?.visualViewport?.addEventListener('resize', relocate)
  }

  const unbind = () => {
    for (const type of quietTypes) host?.removeEventListener(type, quiet)
    host?.removeEventListener('mousedown', onDown, true)
    host?.removeEventListener('mousemove', onMove, true)
    host?.removeEventListener('mouseup', onUp, true)
    host?.removeEventListener('wheel', onWheel)
    win?.removeEventListener('keydown', onKey, true)
    win?.removeEventListener('scroll', relocate, true)
    win?.removeEventListener('resize', relocate)
    doc.removeEventListener('scroll', relocate, true)
    win?.visualViewport?.removeEventListener('scroll', relocate)
    win?.visualViewport?.removeEventListener('resize', relocate)
    if (win && raf) { win.cancelAnimationFrame(raf); raf = 0 }
  }

  const showPins = (pins: AnnotatePinChrome[]) => {
    ensure()
    if (!pinsLayer) return
    const previous = livePins
    // Where each pin sits on the page, kept on the window so an area pin is found again when the mode is left and entered.
    const w = win as unknown as { __hermesAnnotatePages?: Record<number, AnnotatePageRect> } | null
    const kept: Record<number, AnnotatePageRect> = w ? (w.__hermesAnnotatePages = w.__hermesAnnotatePages || {}) : {}
    for (const key of Object.keys(kept)) if (!pins.some(pin => pin.number === Number(key))) delete kept[Number(key)]
    pinsLayer.replaceChildren()
    livePins = []
    for (const pin of pins) {
      let el: Element | null = null
      const old = previous.find(item => item.number === pin.number)
      // Only the pin just saved takes the draft's element and place: an older pin (an area, or one whose element left the page) keeps its own.
      const fresh = !old && liveDraft ? liveDraft : null
      if (old && old.el && old.el.isConnected) el = old.el
      else if (fresh && pin.kind === 'element' && fresh.el && fresh.el.isConnected) el = fresh.el
      if (!el && pin.selector) {
        try { el = doc.querySelector(pin.selector) } catch { el = null }
      }
      const page = el ? toPage(box(el)) : pin.page || old?.page || fresh?.page || kept[pin.number] || toPage(pin.rect)
      kept[pin.number] = page
      const wrap = doc.createElement('div')
      wrap.setAttribute('data-annotate-pin', String(pin.number))
      paintOutline(wrap, true)
      place(wrap, el ? box(el) : toView(page))
      wrap.appendChild(makeMarker(pin.number))
      pinsLayer.appendChild(wrap)
      livePins.push({ el, number: pin.number, page, wrap })
    }
    // The draft is ended by hideDraft, not here: removing a queued pin must not stop an open draft from following the page.
    ensureLoop()
  }

  const showDraft = (rect: AnnotatePageRect, number: number) => {
    ensure()
    if (!draftBox) return
    if (!liveDraft) liveDraft = { el: null, page: toPage(rect) }
    draftBox.replaceChildren(makeMarker(number))
    style(draftBox, { display: 'block' })
    place(draftBox, liveDraft.el && liveDraft.el.isConnected ? box(liveDraft.el) : viewOf(liveDraft))
    hideHover()
    ensureLoop()
  }

  const hideDraft = () => {
    liveDraft = null
    lastDraftKey = ''
    if (draftBox) style(draftBox, { display: 'none' })
  }

  const afterPaint = (): Promise<void> =>
    new Promise(resolve => {
      if (!win) { resolve(); return }
      win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve()))
    })

  const beginCapture = async (): Promise<boolean> => {
    if (!host || !host.isConnected) return false
    if (pinsLayer) style(pinsLayer, { display: 'none' })
    hideHover()
    await afterPaint()
    return true
  }

  const endCapture = () => {
    if (pinsLayer) style(pinsLayer, { display: 'block' })
  }

  const teardown = () => {
    unbind()
    emit({ type: 'end' })
    host?.remove()
    host = null
    shadow = null
    hoverBox = null
    hoverTag = null
    draftBox = null
    marquee = null
    pinsLayer = null
    drag = null
    liveDraft = null
    livePins = []
    waiting = null
    queued.length = 0
  }

  return {
    install: () => { ensure(); bind(); ensureLoop() },
    isInstalled: () => Boolean(host && host.isConnected),
    wait: () => (queued.length ? Promise.resolve(queued.shift() as AnnotatePageEvent) : new Promise(resolve => { waiting = resolve })),
    showHover,
    hideHover,
    showDraft,
    hideDraft,
    showPins,
    beginCapture,
    endCapture,
    relocate,
    teardown,
    getMarkerNumbers: () => {
      if (!shadow) return []
      return Array.from(shadow.querySelectorAll('[data-annotate-pin] [data-annotate-marker]')).map(n => Number(n.getAttribute('data-annotate-marker') || '0'))
    }
  }
}

/** Guest install script assembled by concatenation so `${...}` inside `annotateInPage` is never evaluated in host scope. */
export function overlayInstallScript(session: number): string {
  const source = '(' + annotateInPage.toString() + ')(document)'
  return (
    '(function(){' +
    'if((window.__hermesAnnotateSession||0)>=' + String(session) + ')return;' +
    'window.__hermesAnnotateSession=' + String(session) + ';' +
    'if(window.__hermesAnnotate)window.__hermesAnnotate.teardown();' +
    'var api=' + source + ';window.__hermesAnnotate=api;api.install();})()'
  )
}

export function overlayTeardownScript(session: number): string {
  return (
    '(function(){' +
    'if((window.__hermesAnnotateSession||0)>' + String(session) + ')return;' +
    'window.__hermesAnnotateSession=' + String(session) + ';' +
    'if(window.__hermesAnnotate&&window.__hermesAnnotate.teardown)window.__hermesAnnotate.teardown();' +
    'window.__hermesAnnotate=null;})()'
  )
}

export function overlayWaitScript(): string {
  return "window.__hermesAnnotate?window.__hermesAnnotate.wait():Promise.resolve({type:'end'})"
}

export function overlayShowHoverScript(rect: AnnotatePageRect, label: string): string {
  return 'window.__hermesAnnotate&&window.__hermesAnnotate.showHover(' + JSON.stringify(rect) + ',' + JSON.stringify(label) + ')'
}

export function overlayHideHoverScript(): string {
  return 'window.__hermesAnnotate&&window.__hermesAnnotate.hideHover()'
}

export function overlayShowDraftScript(rect: AnnotatePageRect, number: number): string {
  return 'window.__hermesAnnotate&&window.__hermesAnnotate.showDraft(' + JSON.stringify(rect) + ',' + String(number) + ')'
}

export function overlayHideDraftScript(): string {
  return 'window.__hermesAnnotate&&window.__hermesAnnotate.hideDraft()'
}

export function overlayShowPinsScript(pins: AnnotatePinChrome[]): string {
  return 'window.__hermesAnnotate&&window.__hermesAnnotate.showPins(' + JSON.stringify(pins) + ')'
}

export function overlayBeginCaptureScript(): string {
  return 'window.__hermesAnnotate?window.__hermesAnnotate.beginCapture():Promise.resolve(false)'
}

export function overlayEndCaptureScript(): string {
  return 'window.__hermesAnnotate&&window.__hermesAnnotate.endCapture()'
}

/**
 * Agent-facing persistent visual marks (`canvas annotate add|hold|remove|clear`).
 * Lives in `<hermes-agent-marks>` Shadow DOM so it never collides with user comment mode.
 */
export function agentAnnotateScript(
  action: 'add' | 'hold' | 'remove' | 'clear',
  target: { ref?: string; selector?: string; text?: string },
  label?: string
): string {
  const payload = JSON.stringify({ action, target, label: (label || '').trim().slice(0, 60) })
  return `(() => {
    const p = ${payload};
    const TAG = 'hermes-agent-marks';
    const ACCENT = '#C9A25B';
    const FILL = 'rgba(201, 162, 91, 0.14)';
    const BG = '#1E1D1B';
    const REF = 'data-hw-ref';
    const ensure = () => {
      if (window.__hermesAgentMarks && window.__hermesAgentMarks.host.isConnected) return window.__hermesAgentMarks;
      document.querySelectorAll(TAG).forEach(n => n.remove());
      const host = document.createElement(TAG);
      host.setAttribute('aria-hidden', 'true');
      host.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:2147482900;display:block;overflow:visible;';
      const shadow = host.attachShadow({ mode: 'open' });
      const layer = document.createElement('div');
      layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;';
      shadow.appendChild(layer);
      document.documentElement.appendChild(host);
      const state = { host, layer, marks: new Map(), raf: 0 };
      const tick = () => {
        if (!host.isConnected || state.marks.size === 0) { state.raf = 0; return; }
        for (const [k, m] of state.marks) {
          if (!m.el.isConnected) { m.box.remove(); state.marks.delete(k); continue; }
          const r = m.el.getBoundingClientRect();
          m.box.style.left = r.left + 'px';
          m.box.style.top = r.top + 'px';
          m.box.style.width = Math.max(1, r.width) + 'px';
          m.box.style.height = Math.max(1, r.height) + 'px';
        }
        state.raf = state.marks.size ? requestAnimationFrame(tick) : 0;
      };
      state.ensureTick = () => { if (!state.raf && state.marks.size) state.raf = requestAnimationFrame(tick); };
      window.__hermesAgentMarks = state;
      return state;
    };
    const find = t => {
      if (t.ref) return document.querySelector('[' + REF + '="' + String(t.ref).replace(/[^0-9]/g, '') + '"]');
      if (t.selector) { try { return document.querySelector(t.selector); } catch { return null; } }
      const wanted = String(t.text || '').trim().toLowerCase();
      if (!wanted) return null;
      const shown = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const pool = [...document.querySelectorAll('a[href],button,input:not([type=hidden]),textarea,select,[role=button],[role=link],h1,h2,h3,label')].filter(shown);
      return pool.find(el => (el.innerText || el.getAttribute('aria-label') || '').trim().toLowerCase() === wanted)
        || pool.find(el => (el.innerText || el.getAttribute('aria-label') || '').trim().toLowerCase().includes(wanted)) || null;
    };
    const paint = (state, key, el, caption) => {
      const old = state.marks.get(key);
      if (old) old.box.remove();
      const box = document.createElement('div');
      box.setAttribute('data-agent-mark', key);
      box.style.cssText = 'position:fixed;box-sizing:border-box;border:2px solid ' + ACCENT + ';background:' + FILL + ';border-radius:4px;pointer-events:none;box-shadow:0 0 0 1px ' + ACCENT + ';';
      if (caption) {
        const tag = document.createElement('div');
        tag.textContent = caption;
        tag.style.cssText = 'position:absolute;left:-2px;top:-25px;padding:1px 6px;border-radius:3px;background:' + BG + ';color:#f4f4f4;border:1px solid ' + ACCENT + ';font:600 12px/16px ui-monospace,Consolas,monospace;white-space:nowrap;';
        box.appendChild(tag);
      }
      const r = el.getBoundingClientRect();
      box.style.left = r.left + 'px';
      box.style.top = r.top + 'px';
      box.style.width = Math.max(1, r.width) + 'px';
      box.style.height = Math.max(1, r.height) + 'px';
      state.layer.appendChild(box);
      state.marks.set(key, { el, box });
      state.ensureTick();
    };
    if (p.action === 'clear') {
      const s = window.__hermesAgentMarks;
      if (s) {
        if (s.raf) cancelAnimationFrame(s.raf);
        s.marks.clear();
        s.host.remove();
        window.__hermesAgentMarks = null;
      }
      return { done: true, cleared: true, count: 0 };
    }
    const state = ensure();
    if (p.action === 'remove') {
      const el = find(p.target);
      let removed = 0;
      for (const [k, m] of [...state.marks]) {
        if ((el && m.el === el) || (p.target.ref && k === 'ref:' + p.target.ref) || (p.target.selector && k === 'sel:' + p.target.selector)) {
          m.box.remove(); state.marks.delete(k); removed += 1;
        }
      }
      if (!state.marks.size) { state.host.remove(); window.__hermesAgentMarks = null; }
      return { done: true, removed, count: state.marks.size };
    }
    if (p.action === 'hold') {
      const refs = [...document.querySelectorAll('[' + REF + ']')].filter(el => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight;
      });
      const list = refs.length ? refs : [...document.querySelectorAll('a[href],button,input:not([type=hidden]),textarea,select,[role=button]')].filter(el => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight;
      }).slice(0, 60);
      list.forEach((el, idx) => {
        const ref = el.getAttribute(REF) || String(idx + 1);
        const name = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || el.tagName.toLowerCase()).replace(/\\s+/g, ' ').trim().slice(0, 24);
        paint(state, 'ref:' + ref, el, '#' + ref + (name ? ' ' + name : ''));
      });
      return { done: true, held: list.length, count: state.marks.size };
    }
    const el = find(p.target);
    if (!el) return { done: false, why: 'nothing on the page matches; run canvas look first or pass --css' };
    // A text target gets a key from a counter: one built from the number of marks repeats after a remove and replaces a live mark.
    const key = p.target.ref ? 'ref:' + p.target.ref : p.target.selector ? 'sel:' + p.target.selector : 'el:' + (state.seq = (state.seq || 0) + 1);
    const caption = p.label || (p.target.ref ? '#' + p.target.ref : el.tagName.toLowerCase());
    paint(state, key, el, caption);
    return { done: true, annotated: caption, count: state.marks.size };
  })()`
}
