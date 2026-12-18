// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { holdTitle, parseTip, placeTip, releaseTitle, tipTarget } from '../src/renderer/ui/tipLogic'

const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
const el = (html: string): HTMLElement => { const box = document.createElement('div'); box.innerHTML = html; document.body.append(box); return box.firstElementChild as HTMLElement }

describe('revision 38: what a tooltip says, in parts', () => {
  it('the keys in brackets at the end become caps, the first sentence leads and the rest follows', () => {
    expect(parseTip('New tab (Ctrl+T)')).toEqual({ lead: 'New tab', rest: '', keys: ['Ctrl', 'T'] })
    expect(parseTip('Stop reading aloud (Esc)')).toEqual({ lead: 'Stop reading aloud', rest: '', keys: ['Esc'] })
    expect(parseTip('Open beside the right column (Ctrl+\\)').keys).toEqual(['Ctrl', '\\'])
    expect(parseTip('Zoom in (Ctrl++)').keys).toEqual(['Ctrl', '+'])
    expect(parseTip('Throw away the changes in every file listed here. They cannot be brought back. Staged files stay.')).toEqual({ lead: 'Throw away the changes in every file listed here', rest: 'They cannot be brought back. Staged files stay.', keys: [] })
    expect(parseTip('Hide context (Ctrl+Alt+B).')).toEqual({ lead: 'Hide context', rest: '', keys: ['Ctrl', 'Alt', 'B'] })
    expect(parseTip('Open the scheduled jobs. 2 jobs failed on the last run')).toEqual({ lead: 'Open the scheduled jobs', rest: '2 jobs failed on the last run', keys: [] })
  })

  it('brackets that are not keys, an abbreviation and a text in one piece are left alone', () => {
    expect(parseTip('Delete (two clicks)')).toEqual({ lead: 'Delete (two clicks)', rest: '', keys: [] })
    expect(parseTip('Up to 5 files (Up to 20 MB)').keys).toEqual([])
    expect(parseTip('Attach a file, e.g. A screenshot or a PDF').rest).toBe('')
    expect(parseTip('  Copy path  ')).toEqual({ lead: 'Copy path', rest: '', keys: [] })
    expect(parseTip('What it does\nand the detail\nover two lines')).toEqual({ lead: 'What it does', rest: 'and the detail over two lines', keys: [] })
    const long = 'a card description that runs on and on without a full stop anywhere in it, '.repeat(4).trim()
    expect(parseTip(long)).toEqual({ lead: '', rest: long, keys: [] }) // not a headline: the body, which the layer cuts after ten rows
  })
})

describe('revision 38: where a tooltip goes', () => {
  const win = { width: 1000, height: 800 }
  const size = { width: 200, height: 30 }
  it('above its control and centred on it; below when the control sits in the top strip', () => {
    expect(placeTip({ left: 400, top: 300, right: 428, bottom: 328 }, size, win)).toEqual({ left: 314, top: 263, side: 'above' })
    expect(placeTip({ left: 400, top: 4, right: 428, bottom: 32 }, size, win)).toEqual({ left: 314, top: 39, side: 'below' })
  })
  it('kept inside the window at both edges, and on a wide row it follows the pointer', () => {
    expect(placeTip({ left: 2, top: 300, right: 30, bottom: 328 }, size, win).left).toBe(8)
    expect(placeTip({ left: 970, top: 300, right: 998, bottom: 328 }, size, win).left).toBe(792)
    expect(placeTip({ left: 0, top: 300, right: 600, bottom: 324 }, size, win, 500).left).toBe(400)
    expect(placeTip({ left: 0, top: 300, right: 600, bottom: 324 }, size, win).left).toBe(200)
  })
})

describe('revision 38: which control speaks, and what it says', () => {
  it('a title on the control or on what holds it; an icon-only control says its name; a readable label is not repeated', () => {
    const row = el('<div title="Open this conversation"><span id="inner">Review</span><button id="x" aria-label="Close this tab"><svg></svg></button><button id="t" title="Save">Save</button><button id="m" title="Save the file to disk (Ctrl+S)">Save</button></div>')
    expect(tipTarget(row.querySelector('#inner'))).toMatchObject({ el: row, text: 'Open this conversation' })
    expect(tipTarget(row.querySelector('#x svg'))).toMatchObject({ text: 'Close this tab' })
    expect(tipTarget(row.querySelector('#t'))).toBeNull() // "Save" on a button that reads Save: nothing to add
    expect(tipTarget(row.querySelector('#m'))).toMatchObject({ text: 'Save the file to disk (Ctrl+S)' })
    expect(tipTarget(el('<p>plain text</p>'))).toBeNull()
  })

  it('a name kept on a span for when it is cut does not silence the control around it (seen in the writers\' pass: such spans were being removed)', () => {
    const note = el('<button title="Open this note in the canvas"><span id="name" title="Meeting notes">Meeting notes</span></button>')
    expect(tipTarget(note.querySelector('#name'))).toMatchObject({ el: note, text: 'Open this note in the canvas' })
    // The control: a button that only repeats its own label still says nothing, whatever holds it.
    const row = el('<div title="Open this conversation"><button id="b" title="Archive">Archive</button></div>')
    expect(tipTarget(row.querySelector('#b'))).toBeNull()
  })
})

describe('revision 38: the title is held while its tooltip shows, and React still owns it', () => {
  it('held: no title in the page, so the system draws no tooltip of its own; given back unchanged afterwards', () => {
    const b = el('<button title="Copy the path">x</button>')
    const held = holdTitle(b, 'Copy the path', () => {})
    expect(b.hasAttribute('title')).toBe(false)
    expect(tipTarget(b)).toMatchObject({ el: b, text: 'Copy the path' }) // still the same control while the pointer moves on it
    releaseTitle(held)
    expect(b.getAttribute('title')).toBe('Copy the path')
    expect(b.hasAttribute('data-tip')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(b, 'removeAttribute')).toBe(false)
  })

  it('a new title written meanwhile is taken and shown; one removed meanwhile is not put back (it would be stale for good)', async () => {
    const b = el('<button title="Stop the reply">x</button>')
    const texts: string[] = []
    const held = holdTitle(b, 'Stop the reply', t => texts.push(t))
    b.setAttribute('title', 'Nothing is running') // as React writes a changed prop
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(texts).toEqual(['Nothing is running'])
    expect(b.hasAttribute('title')).toBe(false)
    releaseTitle(held)
    expect(b.getAttribute('title')).toBe('Nothing is running')

    const c = el('<button title="Not available: no folder is open">x</button>')
    const second = holdTitle(c, 'Not available: no folder is open', () => {})
    c.removeAttribute('title') // as React removes a prop that became undefined: a no-op on the page, seen only here
    releaseTitle(second)
    expect(c.hasAttribute('title')).toBe(false)
    expect(c.hasAttribute('data-tip')).toBe(false)
  })

  it('an icon-only control has no title to hold and is left as it is', () => {
    const b = el('<button aria-label="Close"><svg></svg></button>')
    const held = holdTitle(b, 'Close', () => {})
    releaseTitle(held)
    expect(b.outerHTML).toBe('<button aria-label="Close"><svg></svg></button>')
  })
})

describe('revision 38: one layer for the whole window', () => {
  it('is mounted once in App, is glass above every other float, and never takes the pointer', () => {
    expect(read('src/renderer/App.tsx')).toContain('<ErrorBoundary name="Tooltips" resetKey={selected} quiet><Tooltips /></ErrorBoundary>')
    const layer = read('src/renderer/ui/Tooltips.tsx')
    expect(layer).toContain('className="glass-menu tip-pop"')
    expect(layer).toContain('role="tooltip"')
    expect(layer).toContain("document.elementFromPoint(last.x, last.y)") // a disabled control gets no pointer events of its own: it is found by where the pointer is
    expect(read('src/renderer/styles/base.css')).toMatch(/\.tip-pop \{ position: fixed; z-index: 130; pointer-events: none;/)
  })
})
