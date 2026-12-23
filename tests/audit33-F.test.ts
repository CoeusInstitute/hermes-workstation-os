import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Renderer modules touch `document` at import time, so each fix is pinned on the source text.
const src = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

describe('audit 33, lane F', () => {
  it('F1: a resting orb mounts no animation loop when hidden/offscreen/reduced/failed, it draws a still disc', () => {
    const orb = src('src/renderer/context/Orb.tsx')
    // Rev 73: Canvas 2D orbs stay drawn while visible on screen even if another app has OS focus, pausing on !pageVisible (minimized/hidden), !visible, reduced, or failed.
    expect(orb).toMatch(/!pageVisible \|\| !visible \|\| reduced \|\| failed\) return <span ref=\{setBox\} className="orb orb-still"/)
    expect(orb).not.toMatch(/speed=\{focused && !reduced/)
    expect(src('src/renderer/styles/base.css')).toMatch(/\.orb-still::after/)
  })

  it('F2: Refresh reads without the diff, shows progress and shows a failure', () => {
    const tab = src('src/renderer/graph/GraphTab.tsx')
    expect(tab).toMatch(/fetchAll\(true, false\)/)
    expect(tab).not.toMatch(/onClick=\{\(\) => void fetchAll\(true\)\}/)
    expect(tab).toMatch(/setLookup\(data\.nodes, data\.edges, diff\)/)
    expect(tab).toMatch(/refresh\.failure/)
  })

  it('F3: the breakdown is asked only for an attached session, and again when a turn starts/ends or compacts', () => {
    const cb = src('src/renderer/context/ContextBreakdown.tsx')
    expect(cb).toMatch(/!open \|\| !sessionId \|\| !attached/)
    expect(cb).toMatch(/\[open, sessionId, attached, busy, compressions\]/)
    expect(cb).toMatch(/once a message is sent in this session/)
  })

  it('F4: every floating surface sits in its own ErrorBoundary that leaves nothing behind', () => {
    const app = src('src/renderer/App.tsx')
    for (const tag of ['Palette', 'CronPanel', 'Maintenance', 'SubAgentWindow', 'Toast', 'SpellMenu']) expect(app).toMatch(new RegExp(`<ErrorBoundary [^>]*quiet><${tag} /></ErrorBoundary>`))
    expect(src('src/renderer/ui/ErrorBoundary.tsx')).toMatch(/if \(this\.props\.quiet\) return null/)
  })

  it('F5: a keyboard open focuses the first item, a mouse open does not, and closing returns focus to the trigger', () => {
    const menu = src('src/renderer/ui/Menu.tsx')
    expect(menu).toMatch(/byKey\.current = event\.detail === 0/)
    expect(menu).toMatch(/open && byKey\.current\) panel\.current\?\.querySelector<HTMLElement>\('\[role=menuitem\]:not\(:disabled\)'\)\?\.focus\(\)/)
    expect(menu).toMatch(/panel\.current\?\.contains\(host\.document\.activeElement\)\) button\.current\?\.focus\(\)/)
  })

  it('F6: the knowledge cards switch to three columns by the canvas width, not the window width', () => {
    expect(src('src/renderer/graph/KnowledgePanel.tsx')).not.toMatch(/lg:grid-cols-3/)
    expect(src('src/renderer/styles/base.css')).toMatch(/\.know-panel \{ container-type: inline-size; \}[\s\S]*@container \(min-width: 840px\) \{ \.know-grid \{ grid-template-columns: repeat\(3/)
  })

  it('F7: a failed Honcho answer is cached for 60 s only, and a scan waits at most 2.5 s for Honcho', () => {
    const honcho = src('src/main/graph/honcho.ts')
    expect(honcho).toMatch(/FAIL_MS = 60_000/)
    expect(honcho).toMatch(/if \(!reply\.ok\) \{ failed = true; break \}/)
    expect(honcho).toMatch(/ttl: failed \? FAIL_MS : CACHE_MS/)
    expect(src('src/main/graph/ipc.ts')).toMatch(/HONCHO_WAIT_MS = 2500[\s\S]*Promise\.race\(\[fetchHonchoNodes\(\)/)
  })

  it('F9: a recessed area inside glass is a plate, never a ladder step', () => {
    expect(src('src/renderer/context/SubAgentWindow.tsx')).not.toMatch(/bg-sunk/)
    expect(src('src/renderer/ui/HoverPreview.tsx')).not.toMatch(/bg-sunk/)
  })

  it('F11: a blocked localStorage does not stop the appearance subscribers', () => {
    expect(src('src/renderer/ui/appearance.ts')).toMatch(/try \{ localStorage\.setItem\(KEY[^\n]*\} catch/)
  })

  it('F12: the context trigger names its value and the turn key has a role', () => {
    expect(src('src/renderer/context/ContextBreakdown.tsx')).toMatch(/aria-label=\{`Context window \$\{percent === null/)
    expect(src('src/renderer/graph/GlobeOverlay.tsx')).toMatch(/role="group"[^\n]*aria-label="What this turn touched"|aria-label="What this turn touched"[^\n]*role="group"/)
  })

  it('F10: the design check knows oklch, hsl and CSS font sizes, and the token files may hold colours', () => {
    const check = src('scripts/design/check-design.mjs')
    expect(check).toMatch(/oklch\|hsla\?/)
    expect(check).toMatch(/shell-tokens\.css/)
    expect(check).toMatch(/tiny-css-text[^\n]*skip: \/\\\.\(\?:tool-line\|sb-label\|sb-meta\)\//)
  })

  it('E1: looping CSS motion pauses while the window is not focused, from one listener', () => {
    expect(src('src/renderer/styles/base.css')).toMatch(/:root\[data-focus='false'\] \.alert-ring::before[^}]*animation-play-state: paused/)
    expect(src('src/renderer/main.tsx')).toMatch(/subscribeWindowFocus\(syncFocus\)/)
  })

  it('E3: a vault folder that was not found is named in the knowledge header', () => {
    expect(src('src/renderer/graph/GraphTab.tsx')).toMatch(/stats\.missingRoots\.map/)
  })
})
