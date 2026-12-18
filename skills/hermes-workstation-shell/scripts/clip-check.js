// Body for the repo's scripts/cdp-run.mjs: every control of the page in view that is cut off by, or lies wholly outside,
// an ancestor with overflow hidden or clip. Such a control is clipped or cannot be reached. Ancestors that scroll are
// skipped (a row below the fold and a tab scrolled out of a strip are outside by design), and so is anything hidden on
// purpose (visibility hidden, aria-hidden, a closed details fold).
//   node scripts/cdp-run.mjs <skill>/scripts/clip-check.js
// Resize the window first over the Node inspector (w.setSize(1100, 720); the minimum is 1100 x 640) and put the bounds
// back afterwards. Returns the window size, the three column widths, the count and up to 25 rows of
// [name, control rectangle, clipping ancestor rectangle and class]. A control whose rectangle starts beyond the
// ancestor's right or bottom edge is unreachable; one that only overlaps the edge is cut.
const res = { size: [innerWidth, innerHeight], cols: [...document.querySelectorAll('aside[aria-label=Sessions], main, section[aria-label=Context]')].map(e => Math.round(e.getBoundingClientRect().width)), cut: [] }
const scrolls = e => { const s = getComputedStyle(e); return /(auto|scroll)/.test(s.overflowX + s.overflowY) }
for (const el of document.querySelectorAll('button, input, [role=tab], [role=menuitem], a[href], select, textarea')) {
  const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue
  if (getComputedStyle(el).visibility === 'hidden' || el.closest('[aria-hidden=true]') || el.closest('details:not([open])')) continue
  let a = el.parentElement, bad = null
  while (a && a !== document.body) {
    const s = getComputedStyle(a)
    if (scrolls(a)) { bad = null; break }
    if (/(hidden|clip)/.test(s.overflowX + s.overflowY)) {
      const ar = a.getBoundingClientRect()
      if (r.right > ar.right + 1 || r.left < ar.left - 1 || r.bottom > ar.bottom + 1 || r.top < ar.top - 1) { bad = [Math.round(ar.left), Math.round(ar.top), Math.round(ar.right), Math.round(ar.bottom), a.tagName + '.' + String(a.className).slice(0, 40)]; break }
    }
    a = a.parentElement
  }
  if (bad) res.cut.push([(el.getAttribute('aria-label') || el.innerText || el.placeholder || '').trim().slice(0, 36), [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)], bad])
}
res.n = res.cut.length
res.cut = res.cut.slice(0, 25)
return res
