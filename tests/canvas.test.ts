import { beforeEach, describe, expect, it } from 'vitest'
import { stripWorkstationTag, workstationTag } from '../src/renderer/chat/transcriptLogic'
import { activate, openFile, useTabs } from '../src/renderer/viewport/useTabs'
import { deliveredFiles, fileUrl, isFilePath, isRunnable, showsAtOnce, viewerFor, withoutDeliveries } from '../src/shared/canvasFiles'

beforeEach(() => useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph', dirty: {}, fresh: {}, rev: {} }))

describe('which viewer a file gets', () => {
  it.each([
    ['C:\\out\\chart.PNG', 'image'], ['C:/out/logo.svg', 'image'], ['C:\\out\\photo.jfif', 'image'],
    ['C:\\out\\report.pdf', 'pdf'], ['C:\\out\\deck.html', 'page'],
    ['C:\\out\\clip.mp4', 'media'], ['C:\\out\\clip.mov', 'media'], ['C:\\out\\clip.mkv', 'media'],
    ['C:\\out\\voice.mp3', 'media'], ['C:\\out\\lossless.flac', 'media'], ['C:\\out\\note.opus', 'media'],
    ['C:\\out\\deck.pptx', 'slides'], ['C:\\out\\model.xlsx', 'sheet'], ['C:\\out\\metrics.csv', 'sheet'], ['C:\\out\\grid.tsv', 'sheet'],
    ['C:\\out\\brief.docx', 'docx'], ['C:\\out\\bundle.zip', 'archive'],
    ['C:\\out\\notes.md', 'text'], ['C:\\out\\data.json', 'text'], ['C:\\out\\.env', 'text'], ['C:\\out\\README', 'text'],
    ['C:\\out\\legacy.doc', 'other'], ['C:\\out\\disk.iso', 'other']
  ])('%s is shown as %s', (path, viewer) => expect(viewerFor(path)).toBe(viewer))

  it('never offers to open a program or a script with its default app', () => {
    for (const name of ['a.exe', 'a.bat', 'a.ps1', 'a.lnk', 'a.py', 'a.js']) expect(isRunnable(`C:\\x\\${name}`)).toBe(true)
    for (const name of ['a.png', 'a.pdf', 'a.docx', 'a.html', 'a.md']) expect(isRunnable(`C:\\x\\${name}`)).toBe(false)
  })

  it('turns a path into a file address that survives spaces and # in names', () => {
    expect(fileUrl('C:\\Users\\user\\My Files\\chart #2.png')).toBe('file:///C:/Users/user/My%20Files/chart%20%232.png')
    expect(fileUrl('D:/a/b.pdf')).toBe('file:///D:/a/b.pdf')
  })
})

describe('what a reply delivers', () => {
  it('finds MEDIA lines, with or without quotes, with spaces, in Git Bash form, each file once', () => {
    const reply = [
      'Here is the chart.', 'MEDIA:C:\\Users\\user\\Documents\\Workspace_Output\\q3 chart.png', '',
      'And the report: MEDIA:`C:/out/report.pdf`, as asked.', 'MEDIA: "/c/Users/user/out/deck.html"', 'MEDIA:C:/out/report.pdf'
    ].join('\n')
    expect(deliveredFiles(reply)).toEqual(['C:\\Users\\user\\Documents\\Workspace_Output\\q3 chart.png', 'C:/out/report.pdf', 'C:/Users/user/out/deck.html'])
  })

  it('finds an inline widget', () => {
    expect(deliveredFiles('Chart below.\n\n::preview{file="C:\\out\\widget.html"}\n')).toEqual(['C:\\out\\widget.html'])
  })

  it('finds nothing in ordinary prose, a relative path or an unknown kind', () => {
    expect(deliveredFiles('The MEDIA: prefix delivers files. See docs/readme.md and MEDIA:notes.md')).toEqual([])
    expect(deliveredFiles('MEDIA:C:\\out\\thing.unknownkind')).toEqual([])
  })

  it('takes the delivery lines out of the text that is shown', () => {
    expect(withoutDeliveries('Done.\n\nMEDIA:C:\\out\\a.png\n\n::preview{file="C:\\out\\w.html"}\n\nBoth are in Workspace_Output.')).toBe('Done.\n\nBoth are in Workspace_Output.')
  })

  it('knows inline code that is just a file path', () => {
    expect(isFilePath('C:\\Users\\user\\out\\a b.png')).toBe(true)
    expect(isFilePath('/c/Users/user/out/a.pdf')).toBe(true)
    for (const no of ['npm run build', 'src/main/index.ts', 'C:\\Users\\user\\out', 'C:\\out\\a.png and more']) expect(isFilePath(no)).toBe(false)
  })
})

describe('a delivered file and the canvas', () => {
  it('takes the canvas over the graph or another file, and waits behind a page, a mailbox or a terminal', () => {
    for (const kind of ['graph', 'file']) expect(showsAtOnce(kind)).toBe(true)
    for (const kind of ['web', 'mail', 'terminal', 'settings', undefined]) expect(showsAtOnce(kind)).toBe(false)
  })

  it('opened quietly it does not take the canvas and is marked new until looked at', () => {
    openFile('C:\\out\\a.png', true)
    const [, tab] = useTabs.getState().tabs
    expect(useTabs.getState().active).toBe('graph')
    expect(useTabs.getState().fresh[tab.id]).toBe(true)
    activate(tab.id)
    expect(useTabs.getState().fresh[tab.id]).toBeFalsy()
  })

  it('brought up by opening it again (its chip in the reply), it is no longer marked new', () => {
    openFile('C:\\out\\a.png', true)
    openFile('c:/out/a.png')
    const [, tab] = useTabs.getState().tabs
    expect(useTabs.getState().active).toBe(tab.id)
    expect(useTabs.getState().fresh[tab.id]).toBeFalsy()
  })

  it('opened again it is the same tab, told to read the file again', () => {
    openFile('C:\\out\\a.png')
    const [, tab] = useTabs.getState().tabs
    expect(useTabs.getState().rev[tab.id] ?? 0).toBe(0)
    openFile('c:/out/a.png')
    expect(useTabs.getState().tabs).toHaveLength(2)
    expect(useTabs.getState().rev[tab.id]).toBe(1)
  })
})

describe('the tag on every prompt from the Workstation', () => {
  const pt = (n: number, kind: string, extra: object = {}) => ({ id: kind === 'graph' || kind === 'settings' ? kind : `t${n}`, n, kind, title: '', active: false, ...extra })
  const tabs = (active: string) => [pt(1, 'graph'), pt(2, 'settings'), pt(3, 'file', { path: 'C:\\out\\a.png' })].map(t => ({ ...t, active: t.kind === active }))

  it('is there with the graph showing, so Hermes always knows it is in Workstation with a canvas', () => {
    const tag = workstationTag(tabs('graph'), [])
    expect(tag).toContain('[workstation-ui: surface=hermes-workstation (NOT native Hermes Desktop).')
    expect(tag).toContain('Visible or signed-in work: use `canvas`; load workstation-canvas')
    expect(tag).toContain('Bulk research: web tools.')
    expect(tag).toContain('In view: tab 1.')
    expect(tag).toContain('\n1 graph (in view)\n3 file C:\\out\\a.png]')
  })

  it('never names the settings tab, even when it is the one showing', () => {
    const tag = workstationTag(tabs('settings'), [])
    expect(tag).toContain('In view: a private tab.')
    expect(tag).not.toContain('settings')
  })

  it('is taken out of what the bubble shows', () => {
    expect(stripWorkstationTag(`Make a chart${workstationTag(tabs('graph'), ['github.com'])}`)).toBe('Make a chart')
  })
})
