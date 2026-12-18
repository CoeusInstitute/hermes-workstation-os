// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Composer, parseClarifyChoice } from '../src/renderer/chat/Composer'
import { EMPTY_TURN } from '../src/renderer/chat/reduceTurn'
import { detectLoadedSlashes, removeLoadedSlash, resetSlashCatalog, type SlashCatalog, splitLeadingSlash, useSlashCatalog } from '../src/renderer/chat/slashCatalog'
import { extractUserImages, parseSettledClarify, Transcript } from '../src/renderer/chat/Transcript'
import { clearSessionTabCache, OWN_SLASH_NAMES, useChat } from '../src/renderer/chat/useChat'
import { useDrafts } from '../src/renderer/chat/drafts'
import { fileTypeMeta } from '../src/renderer/viewport/fileIcon'

const SAMPLE_CATALOG: SlashCatalog = {
  pairs: [
    ['/grill-me', 'Adversarial plan interview before implementation.'],
    ['/compact', 'Compact conversation context'],
    ['/ponytail', 'Trim scope and stay direct']
  ],
  skills: {
    '/grill-me': { usage: 5, origin: 'user' },
    '/ponytail': { usage: 2, origin: 'plugin' }
  },
  commands: {
    '/compact': { runnable: true }
  } as any
}

describe('Rev 76: Loaded slash visual feedback, clarify parity, and inline image/filetype thumbnails', () => {
  beforeEach(() => {
    clearSessionTabCache()
    resetSlashCatalog()
    useDrafts.setState({ drafts: {} })
    useSlashCatalog.setState({ catalog: SAMPLE_CATALOG, loadedAt: Date.now(), loading: false })
    useChat.setState({ sessionId: 's1', rows: [], turn: EMPTY_TURN, cost: 0, loading: false, error: null, attachments: [], queue: [] })
    ;(window as any).gw = {
      request: vi.fn(async () => ({})),
      respondClarify: vi.fn(async () => true),
      respondServerRequest: vi.fn(async () => true)
    }
    ;(window as any).shell = {
      copy: vi.fn(async () => true),
      openUrl: vi.fn(async () => {}),
      openNative: vi.fn(async () => ''),
      pickAttachments: vi.fn(async () => []),
      attachPaths: vi.fn(async () => []),
      pathForFile: () => ''
    }
    ;(window as any).voice = {
      status: vi.fn(async () => ({ available: false })),
      onEvent: () => () => {}
    }
  })

  afterEach(() => { cleanup(); resetSlashCatalog() })

  it('detects recognized skills and commands while ignoring typos and file paths', () => {
    const hits = detectLoadedSlashes('/grill-me okay so I have meeting, focus heavily', SAMPLE_CATALOG, OWN_SLASH_NAMES)
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ kind: 'skill', name: 'grill-me', command: '/grill-me', start: 0, end: 9 })

    // Positive control: unknown slash tokens and filesystem paths must NOT light up as loaded skills.
    expect(detectLoadedSlashes('/gril-me typo here', SAMPLE_CATALOG, OWN_SLASH_NAMES)).toEqual([])
    expect(detectLoadedSlashes('look at /c/Users/user/test.png and https://example.com/grill-me', SAMPLE_CATALOG, OWN_SLASH_NAMES)).toEqual([])

    // Removing the loaded pill preserves the rest of the user's prompt cleanly.
    expect(removeLoadedSlash('/grill-me okay so I have meeting', hits[0])).toBe('okay so I have meeting')
    expect(splitLeadingSlash('/grill-me focus on pricing')).toEqual({ command: '/grill-me', name: 'grill-me', rest: 'focus on pricing' })
    expect(splitLeadingSlash('/usr/local /bin')).toBeNull()
  })

  it('renders a distinct loaded skill pill in Composer and lets the user remove it cleanly', () => {
    useDrafts.setState({ drafts: { s1: '/grill-me okay so I have meeting' } })
    const { container, getByRole } = render(<Composer />)

    expect(container.querySelector('[data-slash-armed="skill"]')).not.toBeNull()
    const chip = container.querySelector('[data-loaded-slash-item="grill-me"]')
    expect(chip).not.toBeNull()
    expect(chip?.getAttribute('data-loaded-slash-kind')).toBe('skill')
    expect(chip?.textContent).toContain('Skill loaded')

    fireEvent.click(getByRole('button', { name: 'Remove /grill-me' }))
    expect(useDrafts.getState().drafts.s1).toBe('okay so I have meeting')
    expect(container.querySelector('[data-loaded-slash]')).toBeNull()
  })

  it('marks recommended options cleanly and strips explicit (Recommended) suffixes on clarify submit', () => {
    expect(parseClarifyChoice('$375,000 (Recommended)', 0, true, 3, true)).toEqual({
      label: '$375,000',
      value: '$375,000',
      recommended: true
    })
    expect(parseClarifyChoice('$375,000', 0, true, 3, false)).toEqual({
      label: '$375,000',
      value: '$375,000',
      recommended: true
    })
    expect(parseClarifyChoice('$400,000', 1, true, 3, false)).toEqual({
      label: '$400,000',
      value: '$400,000',
      recommended: false
    })

    const answerBatch = vi.fn(async () => {})
    useChat.setState({
      answerBatch,
      turn: {
        ...EMPTY_TURN,
        busy: true,
        prompt: {
          kind: 'clarify_batch',
          promptId: 'req-1',
          generation: 1,
          questions: [
            { qid: 'q1', question: 'Option B annual pricing?', choices: ['$375,000 (Recommended)', '$350,000', '$400,000'] },
            { qid: 'q2', question: 'Payment split?', choices: ['50/50 split', '100% upfront'] }
          ]
        }
      }
    })
    const { getByText, getAllByText } = render(<Composer />)
    expect(getAllByText('Recommended')).toHaveLength(2)

    // Clicking "Use recommended" fills unanswered questions with clean bare values.
    fireEvent.click(getByText('Use recommended'))
    fireEvent.click(getByText('Submit answers'))
    expect(answerBatch).toHaveBeenCalledWith('req-1', {
      answers: { q1: '$375,000', q2: '50/50 split' },
      outcome: 'submitted'
    })
  })

  it('renders inline image thumbnails, audio/video players, filetype badges, skill chips, user @image thumbs, and settled clarify cards in Transcript', () => {
    expect(extractUserImages('Check this screenshot\n@image:`C:\\Users\\user\\shot 1.png`')).toEqual({
      cleanText: 'Check this screenshot',
      images: ['C:\\Users\\user\\shot 1.png']
    })
    expect(fileTypeMeta('C:\\out\\proposal.pdf')).toMatchObject({ ext: 'pdf', label: 'PDF', tone: 'rk' })
    expect(fileTypeMeta('C:\\out\\model.xlsx')).toMatchObject({ ext: 'xlsx', label: 'XLSX', tone: 'ps' })
    expect(fileTypeMeta('C:\\out\\deck.pptx')).toMatchObject({ ext: 'pptx', label: 'PPTX', tone: 'ng' })
    expect(fileTypeMeta('C:\\out\\clip.mp3')).toMatchObject({ ext: 'mp3', isAudio: true, isVideo: false })
    expect(fileTypeMeta('C:\\out\\demo.mp4')).toMatchObject({ ext: 'mp4', isAudio: false, isVideo: true })

    const clarifyJson = JSON.stringify({
      outcome: 'submitted',
      responses: [{ question: 'Annual pricing?', status: 'answered', user_response: '$375,000' }]
    })
    expect(parseSettledClarify(clarifyJson)).toEqual([{ question: 'Annual pricing?', answer: '$375,000', status: 'answered' }])

    useChat.setState({
      sessionId: 's1',
      rows: [
        // Stored skill_invocation MUST render as the user's user message with a skill pill, not a generic marker.
        { role: 'user', display_kind: 'skill_invocation', text: '/grill-me focus on pricing\n@image:C:\\Users\\user\\snap.png', timestamp: 1700000001 },
        { role: 'tool', name: 'clarify', content: clarifyJson, timestamp: 1700000002 },
        {
          role: 'assistant',
          text: 'Here are the files:\n\nMEDIA:C:\\out\\chart.png\nMEDIA:C:\\out\\brief.pdf\nMEDIA:C:\\out\\summary.mp3\n\n![remote](https://example.com/banner.png)',
          timestamp: 1700000003
        }
      ]
    })

    const { container } = render(<Transcript />)

    // Skill chip & user image thumbnail in reloaded user bubble.
    const userSlash = container.querySelector('[data-user-slash="grill-me"]')
    expect(userSlash).not.toBeNull()
    expect(userSlash?.getAttribute('data-user-slash-kind')).toBe('skill')
    expect(container.textContent).toContain('focus on pricing')
    expect(container.querySelector('[data-user-image] img')?.getAttribute('src')).toContain('hw-file://local/C:/Users/user/snap.png')

    // Settled clarify Q&A card.
    const settled = container.querySelector('[data-clarify-settled]')
    expect(settled).not.toBeNull()
    expect(settled?.textContent).toContain('Annual pricing?')
    expect(settled?.textContent).toContain('$375,000')

    // Inline image thumbnail, PDF filetype badge card, inline audio player, and CSP-safe remote image chip.
    const imgCard = container.querySelector('[data-file-kind="image"]')
    expect(imgCard).not.toBeNull()
    expect(imgCard?.querySelector('img')?.getAttribute('src')).toContain('hw-file://local/C:/out/chart.png')

    const pdfCard = container.querySelector('[data-file-kind="file"][data-file-ext="pdf"]')
    expect(pdfCard).not.toBeNull()
    expect(pdfCard?.textContent).toContain('PDF')
    expect(pdfCard?.textContent).toContain('brief.pdf')

    const audioCard = container.querySelector('[data-file-kind="audio"]')
    expect(audioCard).not.toBeNull()
    expect(audioCard?.querySelector('audio')?.getAttribute('src')).toContain('hw-file://local/C:/out/summary.mp3')

    const remoteImg = container.querySelector('[data-remote-image]')
    expect(remoteImg).not.toBeNull()
    expect(remoteImg?.textContent).toContain('remote')
  })
})
