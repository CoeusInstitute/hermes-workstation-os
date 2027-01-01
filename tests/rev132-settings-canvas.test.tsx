// @vitest-environment jsdom
// Commit drafts per folder, Artifacts labels and spaced links, and the model menu opening at the current model.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModelPicker, useModelCatalog } from '../src/renderer/chat/ModelMenus'
import { useSessions } from '../src/renderer/sessions/useSessions'
import { ProjectTab } from '../src/renderer/viewport/ProjectTab'
import { artifactLabel, collectArtifactsForSession } from '../src/shared/artifacts'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('rev 132: the commit message', () => {
  const box = () => screen.getByLabelText('Commit message') as HTMLTextAreaElement
  const type = (text: string) => fireEvent.change(box(), { target: { value: text } })
  const show = (folder: string) => act(async () => { useSessions.setState({ selected: folder }) })

  it('survives a change of folder, and a commit clears only the text it committed', async () => {
    let finish: (v: string) => void = () => {}
    let written: (v: string) => void = () => {}
    ;(window as any).project = {
      status: vi.fn(async (root: string) => ({ repo: true, root, branch: 'main', detached: false, upstream: null, ahead: 0, behind: 0, head: 'abc', entries: [{ path: 'a.txt', x: 'M', y: '.' }], more: 0, staged: '', changes: '', cut: false, note: '', locked: false })),
      commit: vi.fn(() => new Promise<string>(r => { finish = r })),
      message: vi.fn(() => new Promise<string>(r => { written = r }))
    }
    localStorage.setItem('hermes-workstation:v1:project-view', 'changes')
    useSessions.setState({ rows: [{ session_id: 'D:\\one', cwd: 'D:\\one' }, { session_id: 'D:\\two', cwd: 'D:\\two' }] as never, selected: 'D:\\one' })
    render(<ProjectTab active />)
    await waitFor(() => expect(box()).toBeTruthy())

    type('first repo message')
    await show('D:\\two')
    await waitFor(() => expect(box().value).toBe(''))
    await show('D:\\one')
    await waitFor(() => expect(box().value).toBe('first repo message'))

    // Typed while the commit ran: kept.
    fireEvent.click(screen.getByRole('button', { name: 'Commit' }))
    type('the next one')
    await act(async () => finish('ok'))
    expect(box().value).toBe('the next one')
    // Untouched: cleared, also when the view was remounted meanwhile.
    fireEvent.click(screen.getByRole('button', { name: 'Commit' }))
    await show('D:\\two')
    await show('D:\\one')
    await waitFor(() => expect(box()).toBeTruthy())
    await act(async () => finish('ok'))
    expect(box().value).toBe('')

    // A message Hermes is still writing never replaces what was typed after coming back.
    fireEvent.click(screen.getByRole('button', { name: 'Write message' }))
    await show('D:\\two')
    await show('D:\\one')
    await waitFor(() => expect(box()).toBeTruthy())
    type('mine')
    await act(async () => written('generated'))
    expect(box().value).toBe('mine')
  })
})

describe('rev 132: Artifacts', () => {
  it('labels a Windows path by its file name', () => {
    expect(artifactLabel('C:\\Users\\user\\out\\report.pdf')).toBe('report.pdf')
    expect(artifactLabel('C:/Users/user/out/chart.png')).toBe('chart.png')
    expect(artifactLabel('https://example.org/a/b%20c.png')).toBe('b c.png')
  })

  it('finds <path with spaces> destinations, with or without a title', () => {
    const content = '![x](<C:/Users/user/My Pictures/a.png>) and [r](<~/My Docs/r.pdf> "Report") and [w](https://example.org/w "Site")'
    const found = collectArtifactsForSession({ id: 's' }, [{ role: 'assistant', content }])
    expect(found.map(a => a.value).sort()).toEqual(['C:/Users/user/My Pictures/a.png', 'https://example.org/w', '~/My Docs/r.pdf'])
    expect(found.find(a => a.kind === 'image')?.label).toBe('a.png')
  })
})

describe('rev 132: the model menu', () => {
  it('opens scrolled to the current model, and a search does not move it again', async () => {
    const models = Array.from({ length: 30 }, (_, i) => `vendor/model-${i}`)
    useModelCatalog.setState({ options: { model: models[20], provider: 'nous', providers: [{ slug: 'nous', name: 'Nous', models, authenticated: true }] }, catalog: { models: [], policy: [] } as never, favourites: [], priced: true, ensure: () => {}, ensurePrices: () => {} })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return { top: this.getAttribute('aria-current') === 'true' ? 700 : 100 } as DOMRect
    })
    render(<ModelPicker value={models[20]} providerSlug="nous" onSelect={() => {}} title="Model" />)
    fireEvent.click(screen.getByRole('button', { name: 'Model' }))
    const list = document.querySelector<HTMLElement>('[data-model-list]')!
    expect(list.scrollTop).toBe(600)

    list.scrollTop = 0
    const search = screen.getByLabelText('Search models')
    fireEvent.change(search, { target: { value: 'model-3' } }) // the current row goes
    fireEvent.change(search, { target: { value: '' } }) // and is mounted again
    expect(list.scrollTop).toBe(0)
  })
})
