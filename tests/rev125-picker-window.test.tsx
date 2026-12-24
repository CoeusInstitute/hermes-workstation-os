// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FilePickers } from '../src/renderer/explorer/FilePicker'
import { openPicker, useExplorer } from '../src/renderer/explorer/useExplorer'
import type { PickAsk } from '../src/shared/picker'

const DIR = 'C:\\d'
const done = vi.fn(async (_id: string, answer: any) => (answer?.paths?.[0]?.endsWith('report.pdf') && !answer.replace ? { replace: true } : { ok: true }))
const shown = vi.fn()
const ask = (more: Partial<PickAsk> = {}): PickAsk => ({ id: 'q1', mode: 'save', multi: false, title: 'Save', dir: DIR, fallback: DIR, name: 'report.pdf', filters: [], site: '', away: false, quiet: false, ...more })

beforeEach(() => {
  vi.useFakeTimers()
  ;(window as any).files = { pickDone: done, pickShown: shown, onPick: () => () => {}, onPickWithdrawn: () => () => {}, onPickNote: () => () => {} }
  ;(window as any).fx = { list: async () => ({ d: '', n: [], s: [], m: [], a: [] }), places: async () => ({ home: [], drives: [] }), stamp: async () => 1, onFound: () => () => {}, onProgress: () => () => {}, idle: () => {} }
  ;(window as any).ResizeObserver = class { observe() {} disconnect() {} }
  useExplorer.setState({ windows: [], live: {} })
  done.mockClear(); shown.mockClear()
})
afterEach(() => { cleanup(); vi.useRealTimers() })

const open = async (a: PickAsk) => { render(<FilePickers />); await act(async () => { openPicker(a); await vi.advanceTimersByTimeAsync(100) }) }
const button = () => document.querySelector<HTMLButtonElement>('[data-fx-choose]')!
const click = async () => { await act(async () => { fireEvent.click(button()); await vi.advanceTimersByTimeAsync(20) }) }

describe('rev 125: the picker chooses only what the user means', () => {
  it('ignores what arrives as it appears, and a double click never replaces a file', async () => {
    await open(ask())
    await click()
    expect(done).not.toHaveBeenCalled() // a key already on its way
    await act(() => vi.advanceTimersByTimeAsync(700))
    await click()
    expect(button().textContent).toBe('Replace')
    await click() // the second half of a double click
    expect(done.mock.calls.filter(c => c[1]?.replace)).toEqual([])
    await act(() => vi.advanceTimersByTimeAsync(700))
    await click()
    expect(done.mock.calls.filter(c => c[1]?.replace)).toEqual([['q1', { paths: ['C:\\d\\report.pdf'], replace: true }]])
    expect(document.querySelector('[data-fx-pick]')).toBeNull()
  })

  it('leaves the keyboard where it is when the page asking is not the one the user is at', async () => {
    const typing = document.body.appendChild(document.createElement('textarea'))
    typing.focus()
    await open(ask({ quiet: true }))
    expect(document.querySelector('[data-fx-pick]')).not.toBeNull()
    expect(document.activeElement).toBe(typing)
    fireEvent.keyDown(typing, { key: 'Tab' })
    expect(document.activeElement).toBe(typing)
    fireEvent.keyDown(typing, { key: 'Escape' })
    expect(done).not.toHaveBeenCalled()
    typing.remove()
  })

  it('takes the keyboard when the user asked for it himself (the control for the test above)', async () => {
    const typing = document.body.appendChild(document.createElement('textarea'))
    typing.focus()
    await open(ask())
    expect(document.activeElement).not.toBe(typing)
    typing.remove()
  })

  it('shows one at a time, the older one first', async () => {
    await open(ask({ id: 'q1', title: 'First' }))
    await act(async () => { openPicker(ask({ id: 'q2', title: 'Second' })); await vi.advanceTimersByTimeAsync(100) })
    expect([...document.querySelectorAll('[data-fx-pick] h2')].map(h => h.textContent)).toEqual(['First'])
    expect(shown).toHaveBeenCalledWith('q2') // held, so main does not fall back to Windows while it waits
    await act(async () => { fireEvent.click(document.querySelector('[aria-label="Close"]')!); await vi.advanceTimersByTimeAsync(100) })
    expect(document.querySelector('[data-fx-pick] h2')?.textContent).toBe('Second')
  })
})
