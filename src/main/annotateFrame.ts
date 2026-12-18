import type { WebContents } from 'electron'

/**
 * Main-process cross-origin iframe probe for Inspect & Annotate (`webview:annotate-frame`).
 *
 * Uses Electron's `WebFrameMain` tree (`page.mainFrame.frames`) to inspect, pick, and scroll
 * elements inside cross-origin embedded apps (such as React apps wrapped in an iframe like
 * `example.com -> app.example.com`), recursively up to depth 4, while keeping secret redaction
 * strictly inside the target frame before any HTML/text leaves.
 */

export interface FrameRect {
  x: number
  y: number
  width: number
  height: number
}

export interface FrameProbeRequest {
  mode: 'hover' | 'pick' | 'wheel'
  x: number
  y: number
  iframeSrc: string
  iframeName?: string
  iframeRect: FrameRect
  deltaX?: number
  deltaY?: number
}

export interface FrameProbeIdentity {
  tag: string
  selector: string
  text: string
  html: string
  css: Record<string, string>
  frameUrl: string
}

export interface FrameProbeResult {
  rect?: FrameRect
  label?: string
  identity?: FrameProbeIdentity
  frameUrl?: string
  scrolled?: boolean
}

export interface FrameLike {
  url: string
  name: string
  frames: readonly FrameLike[]
  executeJavaScript(code: string): Promise<any>
}

const MAX_IFRAME_DEPTH = 4

function normalizeFrameUrl(raw: string): { origin: string; path: string } | null {
  try {
    const u = new URL(raw)
    return { origin: u.origin.toLowerCase(), path: u.pathname.replace(/\/+$/, '') || '/' }
  } catch {
    return null
  }
}

export function pickChildFrame(frames: readonly FrameLike[], iframeSrc: string, iframeName = ''): FrameLike | null {
  if (!frames.length) return null
  const src = String(iframeSrc ?? '').trim()
  if (src) {
    const exact = frames.find(f => f.url === src)
    if (exact) return exact
    const wanted = normalizeFrameUrl(src)
    if (wanted) {
      const samePath = frames.find(f => {
        const cur = normalizeFrameUrl(f.url)
        return cur && cur.origin === wanted.origin && cur.path === wanted.path
      })
      if (samePath) return samePath
      const sameOrigin = frames.find(f => normalizeFrameUrl(f.url)?.origin === wanted.origin)
      if (sameOrigin) return sameOrigin
    }
  }
  const cleanName = String(iframeName ?? '').trim()
  if (cleanName) {
    const byName = frames.find(f => f.name === cleanName)
    if (byName) return byName
  }
  return frames.length === 1 ? frames[0] : null
}

/**
 * Self-contained probe script executed inside an embedded child `WebFrameMain`.
 * Handles open Shadow DOM, same-origin nested iframes, secret redaction on a detached clone,
 * and nested cross-origin iframe handoff back to main.
 */
export function buildFrameProbeScript(mode: 'hover' | 'pick' | 'wheel', localX: number, localY: number, deltaX = 0, deltaY = 0): string {
  const args = JSON.stringify({ mode, x: localX, y: localY, deltaX, deltaY })
  return `(() => {
    const p = ${args};
    const cssKeys = [
      'color', 'background-color', 'font-size', 'font-family', 'font-weight',
      'line-height', 'letter-spacing', 'text-align', 'display', 'position',
      'width', 'height', 'max-width', 'padding', 'margin', 'border',
      'border-radius', 'box-shadow', 'opacity', 'overflow', 'z-index',
      'transform', 'flex-direction', 'gap', 'grid-template-columns',
      'justify-content', 'align-items'
    ];
    const secretName = /key|token|secret|password|auth|session|credential|cvv|cvc|card.?num|cc-?(?:num|csc|exp)/;
    const looksSecret = v => secretName.test(String(v || '').toLowerCase());
    const secretParam = new RegExp('([?&;][^=&#;]*(?:' + secretName.source + '|sig)[^=&#;]*=)[^&#;\\\\s]*', 'gi');
    const cssEscape = v => (window.CSS && window.CSS.escape ? window.CSS.escape(v) : String(v).replace(/([^\\w-])/g, '\\\\$1'));

    const contentOffset = ifr => {
      const r = ifr.getBoundingClientRect();
      const cs = ifr.ownerDocument.defaultView.getComputedStyle(ifr);
      const bl = parseFloat(cs.borderLeftWidth) || 0;
      const bt = parseFloat(cs.borderTopWidth) || 0;
      const pl = parseFloat(cs.paddingLeft) || 0;
      const pt = parseFloat(cs.paddingTop) || 0;
      return { x: r.left + bl + pl, y: r.top + bt + pt, width: Math.max(0, r.width - bl - pl), height: Math.max(0, r.height - bt - pt) };
    };

    const deepHit = (startDoc, x, y) => {
      let curDoc = startDoc;
      let cx = x, cy = y, ox = 0, oy = 0;
      for (let depth = 0; depth < 8; depth += 1) {
        let hit = curDoc.elementFromPoint(cx, cy);
        if (!hit) return null;
        while (hit && hit.shadowRoot && typeof hit.shadowRoot.elementFromPoint === 'function') {
          const inner = hit.shadowRoot.elementFromPoint(cx, cy);
          if (!inner || inner === hit) break;
          hit = inner;
        }
        if (hit && hit.tagName === 'IFRAME') {
          const off = contentOffset(hit);
          let childDoc = null;
          try { childDoc = hit.contentDocument; } catch { childDoc = null; }
          if (childDoc) {
            ox += off.x; oy += off.y;
            cx -= off.x; cy -= off.y;
            curDoc = childDoc;
            continue;
          }
          return {
            nestedIframe: {
              src: hit.getAttribute('src') || hit.src || '',
              name: hit.getAttribute('name') || '',
              rect: { x: ox + off.x, y: oy + off.y, width: off.width, height: off.height }
            }
          };
        }
        if (!hit || hit === curDoc.documentElement || hit === curDoc.body) return null;
        return { el: hit, doc: curDoc, ox, oy };
      }
      return null;
    };

    const res = deepHit(document, p.x, p.y);
    if (!res) return null;
    if (res.nestedIframe) return { nestedIframe: res.nestedIframe };

    const { el, doc, ox, oy } = res;
    const win = doc.defaultView || window;

    if (p.mode === 'wheel') {
      const canScroll = (node, axis) => {
        const cs = win.getComputedStyle(node);
        const ov = axis === 'y' ? cs.overflowY : cs.overflowX;
        if (ov !== 'auto' && ov !== 'scroll' && ov !== 'overlay') return false;
        return axis === 'y' ? node.scrollHeight > node.clientHeight + 1 : node.scrollWidth > node.clientWidth + 1;
      };
      let cur = el;
      while (cur) {
        if (canScroll(cur, 'y') || canScroll(cur, 'x')) {
          const top = cur.scrollTop, left = cur.scrollLeft;
          cur.scrollTop += p.deltaY;
          cur.scrollLeft += p.deltaX;
          if (cur.scrollTop !== top || cur.scrollLeft !== left) return { scrolled: true };
        }
        const root = cur.getRootNode && cur.getRootNode();
        cur = cur.parentElement || (root && root.host ? root.host : null);
      }
      const prevY = win.scrollY, prevX = win.scrollX;
      win.scrollBy(p.deltaX, p.deltaY);
      return { scrolled: win.scrollY !== prevY || win.scrollX !== prevX };
    }

    const r = el.getBoundingClientRect();
    const rect = { x: ox + r.left, y: oy + r.top, width: r.width, height: r.height };
    const tag = el.tagName.toLowerCase();
    const idStr = el.id ? '#' + el.id.slice(0, 24) : '';
    const clsStr = !idStr ? (el.getAttribute('class') || '').trim().split(/\\s+/).filter(Boolean).slice(0, 2).map(c => '.' + c.slice(0, 20)).join('') : '';
    const label = tag + (idStr || clsStr) + ' · ' + Math.round(rect.width) + '×' + Math.round(rect.height);

    if (p.mode === 'hover') return { rect, label };

    const cssPath = node => {
      const parts = [];
      let cur = node;
      while (cur && cur.nodeType === 1 && parts.length < 5) {
        const t = cur.tagName.toLowerCase();
        if (cur.id) { parts.unshift('#' + cssEscape(cur.id)); break; }
        const cls = (cur.getAttribute('class') || '').trim().split(/\\s+/).filter(Boolean).slice(0, 2).map(n => '.' + cssEscape(n)).join('');
        let sel = t + cls;
        const parent = cur.parentElement;
        if (parent) {
          const same = Array.from(parent.children).filter(c => c.tagName === cur.tagName);
          if (same.length > 1) sel += ':nth-of-type(' + (same.indexOf(cur) + 1) + ')';
        }
        parts.unshift(sel);
        cur = parent;
        if (cur && (cur === doc.documentElement || t === 'body')) break;
      }
      return parts.join('>');
    };

    const isSecretControl = node => {
      const t = node.tagName.toLowerCase();
      const type = (node.getAttribute('type') || '').toLowerCase();
      if (t === 'input' && (type === 'password' || type === 'hidden')) return true;
      if (t === 'input' || t === 'textarea' || t === 'select') {
        return looksSecret(node.getAttribute('name') || '') || looksSecret(node.id || '') || looksSecret(node.getAttribute('autocomplete') || '');
      }
      return node.hasAttribute('data-secret');
    };

    let clone = null;
    try {
      clone = el.cloneNode(true);
      const list = [clone, ...Array.from(clone.querySelectorAll('*'))];
      for (const n of list) {
        for (const name of n.getAttributeNames()) {
          if (looksSecret(name)) { n.setAttribute(name, '[redacted]'); continue; }
          const v = n.getAttribute(name) || '';
          const scrubbed = v.replace(secretParam, '$1[redacted]');
          if (scrubbed !== v) n.setAttribute(name, scrubbed);
        }
        if (isSecretControl(n)) {
          const t = n.tagName.toLowerCase();
          if (t === 'input' || t === 'select') { n.value = '[redacted]'; n.setAttribute('value', '[redacted]'); }
          else if (t === 'textarea') { n.value = '[redacted]'; n.textContent = '[redacted]'; }
          else if (n.hasAttribute('data-secret')) n.textContent = '[redacted]';
        }
      }
    } catch { clone = null; }

    const rawHtml = clone ? (clone.outerHTML || '') : '';
    const html = rawHtml.length <= 600 ? rawHtml : rawHtml.slice(0, 599) + '…';
    const rawText = ((clone || el).textContent || '').replace(/\\s+/g, ' ').trim();
    const text = rawText.length > 80 ? rawText.slice(0, 79) + '…' : rawText;
    const computed = win.getComputedStyle(el);
    const css = {};
    for (const k of cssKeys) {
      const val = computed.getPropertyValue(k).trim();
      if (!val || val === 'normal' || val === 'none' || val === 'auto' || val === '0px') continue;
      css[k] = val.length > 80 ? val.slice(0, 79) + '…' : val;
    }

    return {
      rect,
      label,
      identity: { tag, selector: cssPath(el), text, html, css }
    };
  })()`
}

export async function probeFrameTree(mainFrame: FrameLike, req: FrameProbeRequest): Promise<FrameProbeResult | null> {
  if (!req || !req.iframeRect || !Number.isFinite(req.x) || !Number.isFinite(req.y)) return null
  let parent: FrameLike = mainFrame
  let offsetX = req.iframeRect.x
  let offsetY = req.iframeRect.y
  let targetSrc = req.iframeSrc
  let targetName = req.iframeName ?? ''

  for (let depth = 0; depth < MAX_IFRAME_DEPTH; depth += 1) {
    const child = pickChildFrame(parent.frames, targetSrc, targetName)
    if (!child) return null
    const localX = req.x - offsetX
    const localY = req.y - offsetY
    let raw: any
    try {
      raw = await child.executeJavaScript(
        buildFrameProbeScript(req.mode, localX, localY, Number(req.deltaX) || 0, Number(req.deltaY) || 0)
      )
    } catch {
      return null
    }
    if (!raw) return null
    if (raw.nestedIframe) {
      offsetX += Number(raw.nestedIframe.rect?.x) || 0
      offsetY += Number(raw.nestedIframe.rect?.y) || 0
      targetSrc = String(raw.nestedIframe.src ?? '')
      targetName = String(raw.nestedIframe.name ?? '')
      parent = child
      continue
    }
    if (req.mode === 'wheel') return { scrolled: Boolean(raw.scrolled) }
    if (!raw.rect) return null
    const rect: FrameRect = {
      x: offsetX + Number(raw.rect.x || 0),
      y: offsetY + Number(raw.rect.y || 0),
      width: Math.max(1, Number(raw.rect.width || 1)),
      height: Math.max(1, Number(raw.rect.height || 1))
    }
    const cleanFrameUrl = (child.url || targetSrc || '').split(/[?#]/)[0]
    if (req.mode === 'hover') {
      return { rect, label: String(raw.label ?? ''), frameUrl: cleanFrameUrl }
    }
    if (!raw.identity) return null
    return {
      rect,
      label: String(raw.label ?? ''),
      frameUrl: cleanFrameUrl,
      identity: {
        tag: String(raw.identity.tag ?? 'div'),
        selector: String(raw.identity.selector ?? ''),
        text: String(raw.identity.text ?? ''),
        html: String(raw.identity.html ?? ''),
        css: (raw.identity.css && typeof raw.identity.css === 'object') ? raw.identity.css : {},
        frameUrl: cleanFrameUrl
      }
    }
  }
  return null
}

export async function probeAnnotateFrame(page: WebContents, req: FrameProbeRequest): Promise<FrameProbeResult | null> {
  if (!page || page.isDestroyed() || !page.mainFrame) return null
  return probeFrameTree(page.mainFrame as unknown as FrameLike, req)
}
