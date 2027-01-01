// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  appendRefsBeforeTag,
  cleanUserPrompt,
  hasWorkstationTag,
  stripAttachedContext,
  stripWorkstationTag,
  workstationTag,
  type PilotTab
} from '../src/shared/canvasPilot'
import { EMPTY_TURN, noticeText, reduceTurn } from '../src/renderer/chat/reduceTurn'
import { toMarkdown, untagged } from '../src/renderer/sessions/exportSession'

const SAMPLE_TABS: PilotTab[] = [
  { id: 'graph', n: 1, kind: 'graph', title: '', active: false },
  { id: 't2', n: 2, kind: 'web', title: 'mail.google.com', url: 'https://mail.google.com/mail/u/0/', active: false },
  { id: 't3', n: 3, kind: 'web', title: 'teams.microsoft.com', url: 'https://teams.microsoft.com/v2/', active: true }
]

describe('rev 79: hidden workstation prompt tag & attached-context stripping', () => {
  it('strips [workstation-ui: ...] even when followed by @file: refs and gateway --- Attached Context ---', () => {
    const tag = workstationTag(SAMPLE_TABS, ['mail.google.com', 'teams.microsoft.com'])
    const stored =
      'Please polish the scope proposal and generate a PDF.' +
      tag +
      '\n\n@file:Downloads/Proposal-dc.docx\n\n' +
      '--- Attached Context ---\n\n' +
      '📎 @file:Downloads/Proposal-dc.docx (application/vnd.openxmlformats-officedocument.wordprocessingml.document, 2.3 MB) — binary file, not inlined as text.'

    expect(hasWorkstationTag(stored)).toBe(true)
    const afterTag = stripWorkstationTag(stored)
    expect(afterTag).not.toContain('[workstation-ui:')
    expect(afterTag).toContain('@file:Downloads/Proposal-dc.docx')

    const clean = cleanUserPrompt(stored)
    expect(clean).toBe('Please polish the scope proposal and generate a PDF.\n\n@file:Downloads/Proposal-dc.docx')
    expect(clean).not.toContain('[workstation-ui:')
    expect(clean).not.toContain('--- Attached Context ---')
    expect(clean).not.toContain('binary file, not inlined')
  })

  it('strips [workstation-ui: ...] when followed by server-appended remember/system turn notes', () => {
    const tag = workstationTag(SAMPLE_TABS, [])
    const stored =
      'Check this page' +
      tag +
      '\n\n[Standing Remember Instructions apply — read before acting: Remember.md]\n\n[System: The skills available changed.]'
    const stripped = stripWorkstationTag(stored)
    expect(stripped).not.toContain('[workstation-ui:')
    expect(stripped).toContain('Check this page')
  })

  it('places @file: refs before the trailing [workstation-ui: ...] tag when submitting', () => {
    const tag = workstationTag(SAMPLE_TABS, ['github.com'])
    const submitted = appendRefsBeforeTag(`Review this doc${tag}`, ['@file:Downloads/spec.docx'])
    const refIdx = submitted.indexOf('@file:Downloads/spec.docx')
    const tagIdx = submitted.indexOf('[workstation-ui:')
    expect(refIdx).toBeGreaterThan(0)
    expect(tagIdx).toBeGreaterThan(refIdx)
    expect(stripWorkstationTag(submitted)).toBe('Review this doc\n\n@file:Downloads/spec.docx')
  })

  it('preserves ordinary user prose containing square brackets (positive control)', () => {
    const prose = 'Update [Section 3] pricing and check [WIP] draft notes.'
    expect(hasWorkstationTag(prose)).toBe(false)
    expect(stripWorkstationTag(prose)).toBe(prose)
    expect(cleanUserPrompt(prose)).toBe(prose)
  })

  it('strips --- Context Warnings --- and hoists missing refs from --- Attached Context ---', () => {
    const stored =
      'Summarize this\n\n--- Context Warnings ---\n- @file:docs/big.log: file not found\n\n--- Attached Context ---\n\n📄 @file:docs/plan.md (120 tokens)\n```\nhello\n```'
    expect(stripAttachedContext(stored)).toBe('Summarize this\n\n@file:docs/plan.md')
  })

  it('strips both workstation tag and attached context in session exports', () => {
    const tag = workstationTag(SAMPLE_TABS, [])
    const rows = [
      { role: 'user' as const, text: `Export me${tag}\n\n@file:a.pdf\n\n--- Attached Context ---\n\n📎 @file:a.pdf (application/pdf, 1 KB) — binary file, not inlined as text.` },
      { role: 'assistant' as const, text: 'Done.' }
    ]
    expect(toMarkdown(rows)).not.toContain('[workstation-ui:')
    expect(toMarkdown(rows)).not.toContain('--- Attached Context ---')
    expect(untagged(rows)[0].text).toBe('Export me\n\n@file:a.pdf')
  })
})

describe('rev 79: fallback reason surfaced in noticeText and preserved across usage ticks', () => {
  it('captures fallback notice text on route and preserves it through session.usage ticks until primary restores', () => {
    const reason = 'Fallback activated: google/gemini-4-neon -> anthropic/claude-opus-5.5 (provider server error: Network connection lost.)'
    const fbEv = { type: 'status.update', payload: { kind: 'fallback', text: reason } }
    expect(noticeText(fbEv)).toBe(reason)

    const s1 = reduceTurn(EMPTY_TURN, { type: 'session.info', payload: { model: 'google/gemini-4-neon' } }, 10)
    const s2 = reduceTurn(s1, fbEv, 20)
    expect(s2.route).toMatchObject({ kind: 'fallback', model: 'anthropic/claude-opus-5.5', reason })

    // Subsequent usage tick while still on fallback must preserve the reason string.
    const s3 = reduceTurn(s2, { type: 'session.usage', payload: { fallback_model: 'anthropic/claude-opus-5.5', usage: { calls: 4 } } }, 30)
    expect(s3.route).toMatchObject({ kind: 'fallback', model: 'anthropic/claude-opus-5.5', reason })

    // Primary restored event surfaces as notice and clears fallback route.
    const restoreEv = { type: 'status.update', payload: { kind: 'lifecycle', text: 'Primary model restored: google/gemini-4-neon via openrouter' } }
    expect(noticeText(restoreEv)).toContain('Primary model restored')
    const s4 = reduceTurn(s3, restoreEv, 40)
    expect(s4.route).toMatchObject({ kind: 'main', returnedFrom: 'Fallback' })
    expect(s4.route.reason).toBeUndefined()
  })
})
