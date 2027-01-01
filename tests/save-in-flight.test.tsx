// @vitest-environment jsdom
// What is typed while a file is being written is not saved, and a second Save while one runs is the same save.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearPreviewCache } from '../src/renderer/ui/previewCache'
import { FileTab } from '../src/renderer/viewport/FileTab'
import { savers, useTabs } from '../src/renderer/viewport/useTabs'

vi.mock('../src/renderer/viewport/CodeEditor', () => ({
  default: ({ value, onChange }: { value: string; onChange(v: string): void }) => <textarea aria-label="editor" value={value} onChange={e => onChange(e.target.value)} />
}))

/** A write that stays in flight until the test lets it finish. */
function held() {
  const waiting: Array<() => void> = []
  let mtimeMs = 1000
  const write = vi.fn((..._args: unknown[]) => new Promise<{ mtimeMs: number }>(resolve => { waiting.push(() => resolve({ mtimeMs: (mtimeMs += 1000) })) }))
  return { write, finish: () => act(async () => { waiting.splice(0).forEach(done => done()) }) }
}

const open = (id: string, path: string, files: Record<string, unknown>) => {
  ;(window as any).files = { reveal: vi.fn(), saveCopy: vi.fn(), openExternal: vi.fn(), ...files }
  useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }, { id, kind: 'file', path }], active: id } as never)
  render(<FileTab tab={{ id, kind: 'file', path }} active />)
}
const save = (id: string) => { let p!: Promise<boolean>; act(() => { p = savers.get(id)!() }); return p }
const dirty = (id: string) => Boolean(useTabs.getState().dirty[id])

beforeEach(() => {
  clearPreviewCache()
  useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph', dirty: {}, rev: {} })
  ;(window as any).shell = { copy: vi.fn(async () => true) }
})
afterEach(() => cleanup())

const rows = [['Region', 'Revenue'], ['North', '120']]
const sheet = (kind: 'xlsx' | 'csv') => ({ kind, name: `b.${kind}`, ext: kind, size: 1, mtimeMs: 1000, rows, totalRows: 2, totalCols: 2, ...(kind === 'xlsx' ? { sheets: [{ name: 'S', rows, totalRows: 2, totalCols: 2 }] } : {}) })
const typeCell = (value: string) => fireEvent.change(screen.getByLabelText('Edit cell A2'), { target: { value } })

describe.each(['xlsx', 'csv'] as const)('%s save', kind => {
  const setup = async () => {
    const { write, finish } = held()
    open('s', `C:/out/b.${kind}`, { preview: vi.fn(async () => sheet(kind)), read: vi.fn(async () => ({ text: '', mtimeMs: 1000 })), write, writeXlsx: write })
    await waitFor(() => expect(screen.getByText('North')).toBeTruthy())
    fireEvent.click(screen.getByText('North'))
    typeCell('First')
    return { write, finish }
  }

  it('keeps a cell edited during the write unsaved', async () => {
    const { write, finish } = await setup()
    const one = save('s')
    await waitFor(() => expect(write).toHaveBeenCalled())
    typeCell('Second')
    await finish()

    expect(dirty('s')).toBe(true)
    expect(await one).toBe(false) // not everything on screen is on disk, so Save and close must not close
    expect(JSON.stringify(write.mock.calls[0])).toContain('First')

    const again = save('s')
    await finish()
    expect(await again).toBe(true)
    expect(JSON.stringify(write.mock.calls[1])).toContain('Second')
    expect(dirty('s')).toBe(false)
  })

  it('a second Save while one runs is the same save', async () => {
    const { write, finish } = await setup()
    const one = save('s')
    const two = save('s') // Ctrl+S twice, or Hermes saving at the same moment
    await waitFor(() => expect(write).toHaveBeenCalled())
    await finish()
    expect(write).toHaveBeenCalledTimes(1)
    expect(two).toBe(one)
    expect(await one).toBe(true)
  })
})

describe('Word save', () => {
  const doc = (text: string) => ({ kind: 'docx' as const, name: 'a.docx', ext: 'docx', size: 1, mtimeMs: 1000, blocks: [{ level: 0, text, bodyIndex: 0 }] })

  it('is read-only until the write and the re-read are done, and a second Save joins the running one', async () => {
    const { write, finish } = held()
    let onDisk = 'Draft'
    open('d', 'C:/out/a.docx', { preview: vi.fn(async () => doc(onDisk)), writeDocx: write })
    await waitFor(() => expect(screen.getByText('Draft')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const box = () => screen.getByLabelText('Edit paragraph') as HTMLTextAreaElement
    fireEvent.change(box(), { target: { value: 'Saved text' } })

    const one = save('d')
    const two = save('d')
    expect(box().readOnly).toBe(true)
    fireEvent.change(box(), { target: { value: 'Typed during the save' } })
    expect(box().value).toBe('Saved text')
    for (const name of ['Undo document edit', '+Heading', '+Para', 'Remove block']) expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true)

    onDisk = 'Saved text'
    await finish()
    expect(await one).toBe(true)
    expect(two).toBe(one)
    expect(write).toHaveBeenCalledTimes(1)
    expect(box().readOnly).toBe(false)
    expect(dirty('d')).toBe(false)
  })
})

describe('text save', () => {
  it('saves the newest text when Save is pressed while a write is running', async () => {
    const { write, finish } = held()
    open('t', 'C:/out/a.txt', { read: vi.fn(async () => ({ text: 'old', mtimeMs: 1000 })), write })
    const editor = await screen.findByLabelText('editor')
    fireEvent.change(editor, { target: { value: 'first' } })
    const one = save('t')
    fireEvent.change(editor, { target: { value: 'second' } })
    const two = save('t')
    await finish()
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2))
    await finish()
    expect(two).toBe(one)
    expect(await one).toBe(true)
    expect(dirty('t')).toBe(false)
    expect(write.mock.calls[1][1]).toBe('second')
  })
})
