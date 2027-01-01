import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { twoClickStep, ARM_MS } from '../src/renderer/ui/twoClick'

const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n')

describe('audit after revision 36: nothing in the browser dock is deleted by one click', () => {
  const dock = read('src/renderer/viewport/BrowserDock.tsx')

  it('a bookmark, a folder with what it holds, and a saved login each take a second click', () => {
    // Before: three one-click deletes (the row's hover button, the menu's Delete, a saved login's Remove).
    expect(dock).not.toMatch(/onClick=\{e => \{ e\.stopPropagation\(\); onRemove\(node\.id\) \}\}/)
    expect(dock).not.toContain('onClick={() => { onRemove(menu.node!.id); setMenu(null) }}')
    expect(dock).not.toContain('onClick={() => onRemoveLogin(l.id)}')
    expect(dock).toContain('if (two.confirm(`rm:${node.id}`)) onRemove(node.id)')
    expect(dock).toContain('if (two.confirm(`rm:${menu.node!.id}`)) { onRemove(menu.node!.id); setMenu(null) }')
    expect(dock).toContain('if (two.confirm(`login:${l.id}`)) onRemoveLogin(l.id)')
    // The armed control says what the next click does, and stays in sight while armed.
    expect(dock).toContain("{two.armed === `rm:${node.id}` ? <span className=\"text-xs\">Delete?</span> : <Trash2 {...ICON} />}")
    expect(dock).toContain("${two.armed === `rm:${node.id}` ? 'flex' : 'hidden'}")
  })

  it('the corner with the window\'s buttons covers nothing: the canvas tab strip ends before it while the right column is collapsed', () => {
    // Seen live: collapsed, the strip's last control ended 7 px from the window's edge, under the three buttons (84 px).
    expect(read('src/renderer/shell/AppShell.tsx')).toContain("data-right-collapsed={rightCollapsed && corner ? '' : undefined}")
    expect(read('src/renderer/styles/base.css')).toContain("[data-right-collapsed] main[aria-label='Canvas'] .drag-region[role='tablist'] { padding-right: 84px; }")
    expect(read('src/renderer/viewport/Viewport.tsx')).toContain('<div className="drag-region relative z-10 flex h-9 shrink-0 items-center bg-sb" role="tablist" aria-label="Canvas tabs">')
  })

  it('a double click never fires: the second click counts only after the pause', () => {
    const first = twoClickStep(null, 'rm:1', 1000)
    expect(first.fire).toBe(false)
    expect(twoClickStep(first.armed, 'rm:1', 1000 + ARM_MS - 1).fire).toBe(false)
    expect(twoClickStep(first.armed, 'rm:1', 1000 + ARM_MS + 1).fire).toBe(true)
    expect(twoClickStep(first.armed, 'login:1', 1000 + ARM_MS + 1).fire).toBe(false) // another row's arm is not this one's
  })
})
