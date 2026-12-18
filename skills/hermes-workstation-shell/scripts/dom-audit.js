// Defines window.__audit(scope): a read-only sweep of what is on screen. Returns compact counts and samples.
// Usage: evaluate this file once per page session as the body of an async function (repo scripts/cdp-run.mjs does that:
// `node scripts/cdp-run.mjs <this file>`), then call window.__audit(elementOrSelector) after each navigation.
// It changes nothing in the page. Recipe and caveats: references/audit-sweep.md.
const cv = document.createElement('canvas'); cv.width = cv.height = 1
const cx = cv.getContext('2d', { willReadFrequently: true })
// Any CSS colour (oklch, oklab, color-mix results) to sRGB bytes plus alpha, by painting one pixel.
const rgba = c => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = 'rgba(0,0,0,0)'; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255] }
const over = (top, under) => { const a = top[3]; return [top[0] * a + under[0] * (1 - a), top[1] * a + under[1] * (1 - a), top[2] * a + under[2] * (1 - a), 1] }
const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]) }
const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05) }
// Effective background: translucent layers composited down to the nearest opaque ancestor. Approximate on glass.
const bgOf = el => { const stack = []; for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > 0) { stack.push(c); if (c[3] >= 0.999) break } } let base = [20, 18, 16, 1]; for (let i = stack.length - 1; i >= 0; i--) base = over(stack[i], base); return base }
// Visible means laid out and not inside a closed fold; content below the fold of a scroll area counts.
const vis = el => { const b = el.getBoundingClientRect(); if (b.width < 1 || b.height < 1) return false; if (el.closest('details:not([open])')) return false; const s = getComputedStyle(el); if (s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) === 0) return false; return true }
const rect = el => { const b = el.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)] }
const where = el => { const parts = []; for (let e = el, i = 0; e && e.nodeType === 1 && i < 3; e = e.parentElement, i++) parts.unshift(e.tagName.toLowerCase() + (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\s+/).slice(0, 3).join('.') : '')); return parts.join(' > ').slice(0, 150) }
// SVG elements have no innerText: always read text through this.
const T = e => (e.innerText || '').trim()
window.__audit = (scopeSel) => {
  const scope = typeof scopeSel === 'string' ? document.querySelector(scopeSel) : (scopeSel || document.body)
  if (!scope) return { error: 'no scope ' + scopeSel }
  const out = { scope: typeof scopeSel === 'string' ? scopeSel : 'element' }
  const all = [...scope.querySelectorAll('*')].filter(vis)
  // Elements that carry text of their own (a direct, non-empty text node), outside canvases, icons, terminals and editors.
  const texts = all.filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim().length > 1) && !e.closest('canvas,svg,.xterm,.cm-editor'))
  const small = [], eleven = [], lowc = [], clipped = [], noTitle = [], widows = []
  for (const e of texts) {
    const s = getComputedStyle(e); const fs = parseFloat(s.fontSize); const t = T(e).replace(/\s+/g, ' ').slice(0, 60)
    if (fs < 11) small.push([fs, t, where(e)])
    else if (fs < 11.5 && !e.closest('.tool-line')) eleven.push([t, where(e)])
    const fg = rgba(s.color); const bg = bgOf(e); const eff = over(fg, bg); const cr = ratio(eff, bg)
    const big = fs >= 18.66 || (fs >= 14 && Number(s.fontWeight) >= 700)
    if (cr < (big ? 3 : 4.5)) lowc.push([Math.round(cr * 100) / 100, fs, t, where(e)])
    if (e.scrollWidth > e.clientWidth + 1 && ['hidden', 'clip'].includes(s.overflowX)) { if (s.textOverflow === 'ellipsis') { if (!e.title && !e.closest('[title]')) noTitle.push([t, rect(e)]) } else clipped.push([t, rect(e), where(e)]) }
    // Widow: a block of 2 to 4 lines whose last line is under 22% of the block's width (a few words on their own row).
    if (!e.children.length || e.tagName.match(/^(P|H[1-6]|LABEL|SPAN|DIV|LI|BUTTON)$/)) {
      const range = document.createRange(); range.selectNodeContents(e); const lines = []
      for (const r of range.getClientRects()) { if (r.width < 1) continue; const l = lines.find(x => Math.abs(x.top - r.top) < 4); if (l) { l.left = Math.min(l.left, r.left); l.right = Math.max(l.right, r.right) } else lines.push({ top: r.top, left: r.left, right: r.right }) }
      if (lines.length >= 2 && lines.length <= 4) { lines.sort((a, b) => a.top - b.top); const last = lines[lines.length - 1]; const w = e.getBoundingClientRect().width; if (w > 120 && (last.right - last.left) < w * 0.22) widows.push([t, lines.length + ' lines', Math.round(last.right - last.left) + '/' + Math.round(w), where(e)]) }
    }
  }
  const lim = (a, n = 8) => ({ n: a.length, s: a.slice(0, n) })
  lowc.sort((a, b) => a[0] - b[0])
  out.under11 = lim(small); out.eleven = lim(eleven); out.lowContrast = lim(lowc, 14); out.hardClipped = lim(clipped); out.ellipsisNoTitle = lim(noTitle); out.widows = lim(widows, 12)
  const ctl = all.filter(e => e.matches('button,[role=button],a[href],[role=tab],[role=menuitem],[role=switch],[role=checkbox]'))
  out.controls = ctl.length
  out.unnamed = lim(ctl.filter(b => !(T(b) || b.getAttribute('aria-label') || b.getAttribute('title'))).map(b => [b.outerHTML.slice(0, 140), rect(b)]))
  out.tiny = lim(ctl.filter(b => { const r = b.getBoundingClientRect(); return r.width < 18 || r.height < 18 }).map(b => [(b.getAttribute('aria-label') || b.title || T(b)).slice(0, 40), rect(b)]))
  const inputs = all.filter(e => e.matches('input:not([type=hidden]),textarea,select'))
  out.inputs = inputs.length
  out.unlabeled = lim(inputs.filter(i => !(i.getAttribute('aria-label') || i.getAttribute('aria-labelledby') || i.title || (i.id && document.querySelector('label[for="' + CSS.escape(i.id) + '"]')) || i.closest('label'))).map(i => [i.type || i.tagName, i.placeholder || '', rect(i)]))
  out.hscroll = lim(all.filter(e => { const s = getComputedStyle(e); return e.scrollWidth > e.clientWidth + 2 && ['auto', 'scroll'].includes(s.overflowX) && !e.closest('.xterm,.cm-editor') }).map(e => [where(e), e.scrollWidth + '>' + e.clientWidth]))
  const txt = scope.innerText || ''
  out.junk = [...new Set((txt.match(/\b(undefined|NaN|\[object Object\]|Invalid Date|TODO|coming soon|not implemented|lorem)\b/gi) || []))]
  // Content words match too (a skill described as "use when a fetch fails"): read the sample before reporting it.
  out.errorsShown = [...new Set((txt.match(/[^\n]*\b(failed|error|could not|cannot|unavailable|not found|timed out|refused|403|401|500)\b[^\n]*/gi) || []).map(s => s.trim().slice(0, 140)))].slice(0, 12)
  out.brokenImg = [...scope.querySelectorAll('img')].filter(i => vis(i) && i.complete && i.naturalWidth === 0).map(i => i.src.slice(0, 100))
  const ids = {}; for (const e of document.querySelectorAll('[id]')) ids[e.id] = (ids[e.id] || 0) + 1
  out.dupIds = Object.entries(ids).filter(([, n]) => n > 1).slice(0, 8)
  out.textLen = txt.length
  return out
}
return 'audit helper ready'
