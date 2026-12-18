// Read-only sweep of the development copy: every canvas tab, the four Capabilities sections, every Settings section and
// subpage, the sidebar and the context column. It clicks navigation only (tabs, sections, subpages), never a switch,
// Save, Install or Delete. Run AFTER scripts/dom-audit.js has defined window.__audit in the same page session:
//   node scripts/cdp-run.mjs <skill>/scripts/dom-audit.js
//   node scripts/cdp-run.mjs <skill>/scripts/dom-sweep.js > sweep.out      (repo scripts/cdp-run.mjs; about 90 s)
// The output is a JSON array (one row per page, only the non-zero finding kinds, four samples each) followed by the
// console line cdp-run prints. Parse up to the last "\nCONSOLE". A row { error: 'ROOT EMPTY' } is a render crash: the
// sweep stops there, and that click path is reproduced once in a freshly started copy before it is reported.
const pages = []
const brief = (name, a) => {
  const row = { page: name }
  for (const k of ['under11', 'eleven', 'lowContrast', 'hardClipped', 'ellipsisNoTitle', 'widows', 'unnamed', 'tiny', 'unlabeled', 'hscroll']) if (a[k]?.n) row[k] = { n: a[k].n, s: a[k].s.slice(0, 4) }
  if (a.junk?.length) row.junk = a.junk
  if (a.brokenImg?.length) row.brokenImg = a.brokenImg.slice(0, 4)
  if (a.dupIds?.length) row.dupIds = a.dupIds
  row.root = document.querySelector('#root')?.childElementCount
  row.controls = a.controls
  pages.push(row)
}
const panel = () => [...document.querySelectorAll('main [role=tabpanel]')].find(p => p.getBoundingClientRect().width > 0)
const canvasTabs = () => [...document.querySelectorAll('main [role=tab]')].filter(t => !t.closest('[role=tabpanel]'))
const names = canvasTabs().map(t => t.innerText.trim().split('\n')[0])
for (const name of names) {
  const tab = canvasTabs().find(t => t.innerText.trim().startsWith(name)); if (!tab) continue
  if (/PowerShell|New tab/.test(name)) continue
  tab.click(); await sleep(900)
  const p = panel(); if (!p) { pages.push({ page: name, error: 'no panel' }); continue }
  if (name === 'Capabilities') {
    for (const sub of ['Skills', 'Plugins', 'Connectors', 'Toolsets']) {
      [...p.querySelectorAll('[role=tab]')].find(t => t.innerText.trim().startsWith(sub))?.click(); await sleep(900)
      brief(`Capabilities/${sub}`, window.__audit(p))
    }
  } else if (name === 'Settings') {
    const root = p.querySelector('[data-settings-tab]') ?? p
    for (const nav of [...root.querySelectorAll('[data-settings-nav]')]) {
      nav.click(); await sleep(500)
      const subs = [...root.querySelectorAll('[role=tablist] [role=tab]')]
      if (!subs.length) { brief(`Settings/${nav.dataset.settingsNav}`, window.__audit(root)); continue }
      for (let i = 0; i < subs.length; i++) {
        const s = [...root.querySelectorAll('[role=tablist] [role=tab]')][i]; if (!s) break
        const label = s.innerText.trim().split('\n')[0]
        s.click(); await sleep(450)
        if (document.querySelector('#root')?.childElementCount === 0) { pages.push({ page: `Settings/${nav.dataset.settingsNav}/${label}`, error: 'ROOT EMPTY' }); return pages }
        brief(`Settings/${nav.dataset.settingsNav}/${label}`, window.__audit(root))
      }
    }
  } else brief(name, window.__audit(p))
}
brief('Sidebar', window.__audit('aside[aria-label=Sessions]'))
brief('Context', window.__audit('section[aria-label=Context]'))
return pages
