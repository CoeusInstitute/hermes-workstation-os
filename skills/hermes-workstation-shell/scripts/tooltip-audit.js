// Body for the repo's scripts/cdp-run.mjs: stands in for dom-audit.js during a sweep, to judge what every visible control's
// tooltip says (the window draws its own tooltips from `title`, or from `aria-label` on an icon-only control).
// Usage (development copy running):
//   node scripts/cdp-run.mjs <skill>/scripts/tooltip-audit.js
//   sed 's/\.slice(0, 4)/.slice(0, 80)/' <skill>/scripts/dom-sweep.js > sweep-all.js     (keep every sample, not four)
//   node scripts/cdp-run.mjs sweep-all.js > tips.out        then group the samples per kind over all pages
// The kinds reuse the sweep's names so its page-by-page report carries them:
//   unnamed      = a control that shows an icon only and has neither a title nor an aria-label: no tooltip at all
//   under11      = an icon-only control whose tooltip is its aria-label alone, of one or two words
//   lowContrast  = a control's title of one or two words that the layer shows (it does not repeat a readable label)
//   eleven       = a title longer than 240 characters (data such as a card's description: not a fault by itself)
//   tiny         = wording the rules exclude: "Click to", "(two clicks)", "Click twice", an em dash, a full stop after a single sentence
//   widows       = every key hint at the end of a tooltip, to check each against its handler in the code
// Paths, addresses and descriptions shown in full on hover are data and will be listed: read the samples, do not count them.
// It sees only what is on screen at rest: menus, strips and cards that need a state are checked by reading the source.
window.__audit = scopeSel => {
  const scope = typeof scopeSel === 'string' ? document.querySelector(scopeSel) : (scopeSel || document.body)
  if (!scope) return { error: 'no scope ' + scopeSel }
  const clean = t => (t ?? '').replace(/\s+/g, ' ').trim()
  const words = t => clean(t).split(' ').filter(Boolean).length
  const seen = el => el.offsetParent !== null && el.getBoundingClientRect().width > 0 && !el.closest('details:not([open])')
  const where = el => (el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : '')).slice(0, 28)
  const out = { unnamed: [], under11: [], lowContrast: [], eleven: [], tiny: [], widows: [] }
  const KEYS = /\(((?:Ctrl|Alt|Shift|Esc|Enter|Space|Tab|Del|Delete|Backspace|Home|End|Up|Down|Left|Right|F\d{1,2})(?:\+[^\s()+]+|\+\+)*)\)\s*\.?\s*$/
  for (const el of scope.querySelectorAll('button, [role=button], a[href], [role=tab], [role=switch], summary, [title]')) {
    if (!seen(el)) continue
    const title = clean(el.getAttribute('title')), label = clean(el.getAttribute('aria-label')), text = clean(el.innerText)
    const control = el.matches('button, [role=button], a[href], [role=tab], [role=switch], summary')
    if (control && !title && !text && !label) out.unnamed.push(where(el))
    if (control && !title && !text && label && words(label) <= 2) out.under11.push(label + ' @' + where(el))
    if (!title) continue
    if (words(title) <= 2 && title.toLowerCase() !== text.toLowerCase() && !/^[\d\W]/.test(title) && control) out.lowContrast.push(title + ' @' + where(el))
    if (title.length > 240) out.eleven.push(title.slice(0, 60) + '… (' + title.length + ')')
    if (/\bClick to\b|\(two clicks\)|Click twice|—/.test(title) || (/^[^.!?]+\.$/.test(title) && !KEYS.test(title))) out.tiny.push(title.slice(0, 90))
    const k = KEYS.exec(title); if (k) out.widows.push('(' + k[1] + ') ' + title.slice(0, 44))
  }
  const pack = list => ({ n: list.length, s: [...new Set(list)] })
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, pack(v)]))
}
return 'tooltip audit ready'
