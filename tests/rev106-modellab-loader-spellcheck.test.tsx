// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseOpenRouterSseLine } from '../src/main/modelLab'
import { parseSpellcheckResponse, protectSpecialSpans, spellCheckAllText } from '../src/main/spellcheck'
import { Scorecard } from '../src/renderer/viewport/ModelLabCharts'
import { findMisspelledRange, replaceHostTextRange, SpellMenu } from '../src/renderer/ui/SpellMenu'
import { inferLoaderOrb, TerminalLoader, TerminalSpinner } from '../src/renderer/ui/TerminalLoader'

const readSrc = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n')

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('rev 106: Model Lab uncapped tokens, table bars, Thinking Orb system loader, and rock-solid spellcheck', () => {
  it('1. removes max_tokens capping from Model Lab Arena & Judge requests and raises stream timeout', () => {
    const modelLabMain = readSrc('src/main/modelLab.ts')
    const modelLabTab = readSrc('src/renderer/viewport/ModelLabTab.tsx')

    // Main process omits max_tokens when not explicitly supplied and never clamps to 16,384.
    expect(modelLabMain).not.toContain('Math.min(16_384')
    expect(modelLabMain).toContain('const STREAM_TIMEOUT_MS = 600_000')

    // Renderer never sets default maxTokens: 8192 / 6144 or renders the retired Raise & Retry cap button.
    expect(modelLabTab).not.toContain('maxTokens: 8192')
    expect(modelLabTab).not.toContain('maxTokens: 6144')
    expect(modelLabTab).not.toContain('retryLaneWithMaxTokens')
    expect(modelLabTab).not.toContain('Raise to ')

    // SSE parser captures finish_reason alongside usage.
    const doneChunk = parseOpenRouterSseLine('data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":42}}')
    expect(doneChunk).toMatchObject({ finishReason: 'stop', promptTokens: 10, completionTokens: 42 })
  })

  it('2. gives every model a row, marks the best of a column and says how far the others trail', () => {
    const { container } = render(<Scorecard lanes={[
      { key: 'a', name: 'Model A', color: 'var(--series-1)', totalMs: 10_000, costUsd: 0.00042, tokensPerSec: 50, provider: 'Google' },
      { key: 'b', name: 'Model B', color: 'var(--series-2)', totalMs: 25_000, costUsd: 0.0084, tokensPerSec: 100 }
    ]} />)
    expect(readSrc('src/renderer/styles/base.css')).toMatch(/\.ml-board \{[^}]*table-layout: fixed/)
    const heads = [...container.querySelectorAll('thead th')].map(h => h.textContent)
    const rows = [...container.querySelectorAll('tbody tr')]
    expect(rows.map(r => r.querySelector('th')?.textContent)).toEqual(['Model A', 'Model B'])
    const cell = (row: number, head: string) => rows[row].children[heads.indexOf(head)]
    expect(cell(0, 'Time').querySelector('.ml-best')?.textContent).toBe('10 s')
    expect(cell(1, 'Time').textContent).toBe('2.5×25 s')
    expect(cell(1, 'Tokens per second').querySelector('.ml-best')?.textContent).toBe('100')
    // A small amount keeps its figures: never $0.00.
    expect(cell(0, 'Cost').querySelector('.ml-best')?.textContent).toBe('$0.00042')
    expect(cell(1, 'Cost').textContent).toContain('20×')
    // Every measured figure has its bar, in proportion to the largest of the column.
    expect(container.querySelectorAll('[data-table-bar]')).toHaveLength(6)
    expect([0, 1].map(r => (cell(r, 'Time').querySelector('[data-table-bar] i') as HTMLElement).style.width)).toEqual(['40%', '100%'])
    // Without scores there is no judge column; a missing figure is a dash and never the best.
    expect(heads).not.toContain('Judge')
    expect(cell(0, 'First word').textContent).toBe('—')
    expect(cell(0, 'First word').querySelector('.ml-best')).toBeNull()
  })

  it('3. replaces legacy wave-bar and laser scan with Thinking Orb, rotating conic border, and harmonic constellation rail', () => {
    const baseCss = readSrc('src/renderer/styles/base.css')
    expect(baseCss).not.toContain('.term-eq')
    expect(baseCss).not.toContain('.term-scan-rail')
    expect(baseCss).toContain('.hw-loader::before')
    expect(baseCss).toContain('conic-gradient')
    expect(baseCss).toContain(':root[data-focus=\'false\'] .hw-loader::before')

    expect(inferLoaderOrb('Reasoning (691 chars)', 'accent')).toBe('converge')
    expect(inferLoaderOrb('Streaming gemini-4-neon', 'accent')).toBe('wave')
    expect(inferLoaderOrb('Mapping 3D vault graph', 'accent')).toBe('grid')
    expect(inferLoaderOrb('Purging session transcript', 'danger')).toBe('funnel')

    const { container } = render(
      <div>
        <TerminalLoader label="Reasoning (691 chars)" metric="5.01s" />
        <TerminalLoader label="Loading model telemetry" />
        <TerminalSpinner tone="info" />
      </div>
    )
    const loader = container.querySelector('[data-term-loader]')
    expect(loader).not.toBeNull()
    expect(loader?.querySelector('.orb')).not.toBeNull()
    expect(loader?.querySelector('.hw-loader-rail')).not.toBeNull()
    expect(loader?.querySelector('.hw-loader-nodes')).toBeNull()
    // One row, in order: orb, wave bar, pill. The pill holds the metric; with none it holds the label.
    expect([...loader!.children].map(c => c.classList[0])).toEqual(['hw-loader-orb', 'hw-loader-rail', 'sr-only', 'hw-loader-pill'])
    expect(loader?.querySelector('.hw-loader-pill')?.textContent).toBe('5.01s')
    expect(container.querySelectorAll('.hw-loader-pill')[1]?.textContent).toBe('Loading model telemetry')
    expect(loader?.textContent).toContain('Reasoning (691 chars)')
    expect(loader?.textContent).toContain('5.01s')
    expect(container.querySelector('[data-term-spinner] .orb')).not.toBeNull()
  })

  it('4a. resolves right-clicked misspelled word ranges accurately (including duplicates) and replaces in React-controlled textareas', () => {
    // Duplicate word: caret at second occurrence selects only the second occurrence.
    const text = 'teh quick fox and teh lazy dog'
    expect(findMisspelledRange(text, 'teh', 19, 19)).toEqual({ start: 18, end: 21 })
    expect(findMisspelledRange(text, 'teh', 1, 1)).toEqual({ start: 0, end: 3 })
    // Ambiguous duplicate far from caret returns null rather than corrupting the wrong word.
    expect(findMisspelledRange(text, 'teh', 10, 10)).toBeNull()
    // Unique word resolves cleanly even if right-clicked while caret was elsewhere (e.g. unfocused).
    expect(findMisspelledRange('please handel token use', 'handel', 0, 0)).toEqual({ start: 7, end: 13 })
    // Word-boundary negative control: never matches inside a longer word.
    expect(findMisspelledRange('there is another', 'the', 2, 2)).toBeNull()

    // End-to-end SpellMenu click on a controlled host textarea updates value and fires input event synchronously without relying on flaky replaceMisspelling IPC.
    let emitSpell!: (p: any) => void
    const spellReplace = vi.fn(async () => {})
    ;(window as any).shell = {
      onSpellMenu: (fn: typeof emitSpell) => { emitSpell = fn; return () => {} },
      spellReplace,
      spellLearn: vi.fn(async () => true),
      copy: vi.fn(async () => true)
    }

    const onInput = vi.fn()
    render(
      <div>
        <textarea data-composer-input defaultValue="let models handel token use" onInput={onInput} />
        <SpellMenu />
      </div>
    )
    const ta = document.querySelector('textarea') as HTMLTextAreaElement
    ta.focus()
    ta.setSelectionRange(13, 13)
    fireEvent.contextMenu(ta)
    act(() => emitSpell({ x: 40, y: 40, word: 'handel', suggestions: ['handle'], isEditable: true, selectionText: '', editFlags: {} }))
    fireEvent.click(screen.getByText('handle'))

    expect(ta.value).toBe('let models handle token use')
    expect(onInput).toHaveBeenCalledTimes(1)
    expect(spellReplace).not.toHaveBeenCalled()

    // Direct helper positive control + bounds negative control.
    expect(replaceHostTextRange(ta, 0, 3, 'Let')).toBe(true)
    expect(ta.value).toBe('Let models handle token use')
    expect(replaceHostTextRange(ta, -1, 5, 'bad')).toBe(false)
  })

  it('4b. routes Spell check all through fast voice_chat aux lane with generous token headroom and parses multi-line raw-newline JSON safely', async () => {
    const draft = '1. let models handel tokens\n2. add bares to tables\n3. check src/main/spellcheck.ts and max_tokens'
    const { masked, tokens } = protectSpecialSpans(draft)
    expect(masked).not.toContain('src/main/spellcheck.ts')
    expect(masked).not.toContain('max_tokens')

    // Model returns raw unescaped newlines inside `"corrected"` string plus leading prose — parser recovers cleanly.
    const messyReply = `Sure, here is the JSON:\n{"corrected":"${masked.replace('handel', 'handle').replace('bares', 'bars')}","fixes":[{"from":"handel","to":"handle"},{"from":"bares","to":"bars"}]}`
    const parsed = parseSpellcheckResponse(messyReply, masked, tokens, draft)
    expect(parsed.changed).toBe(true)
    expect(parsed.count).toBe(2)
    expect(parsed.text).toBe('1. let models handle tokens\n2. add bars to tables\n3. check src/main/spellcheck.ts and max_tokens')

    const gw = {
      request: vi.fn(async () => ({ text: messyReply }))
    }
    const res = await spellCheckAllText(draft, 'sess-42', gw)
    expect(res.text).toBe('1. let models handle tokens\n2. add bars to tables\n3. check src/main/spellcheck.ts and max_tokens')
    expect(gw.request).toHaveBeenCalledWith(
      'llm.oneshot',
      expect.objectContaining({
        task: 'voice_chat',
        session_id: 'sess-42',
        max_tokens: expect.any(Number)
      }),
      expect.any(Number)
    )
    const sentParams = (gw.request.mock.calls[0] as any)[1]
    expect(sentParams.max_tokens).toBeGreaterThanOrEqual(2048)
  })
})
