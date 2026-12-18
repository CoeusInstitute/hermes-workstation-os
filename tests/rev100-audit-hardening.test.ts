// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { resolveClarificationReply, type VoiceClarification } from '../src/shared/voiceControl'
import { EMPTY_TURN, reduceTurn } from '../src/renderer/chat/reduceTurn'
import { standingRows, type Standing } from '../src/renderer/chat/standing'
import { touches } from '../src/renderer/graph/touches'
import { buildFields } from '../src/shared/settings'
import { stripAttachedContext } from '../src/shared/canvasPilot'
import { useOps } from '../src/renderer/backend/ops'

const root = join(__dirname, '..')
const read = (rel: string) => readFileSync(join(root, rel), 'utf8')

describe('rev100 deep audit hardening', () => {
  it('L3-V01: resolveClarificationReply never accepts spoken confirmation for risky click options with empty spokenMatches', () => {
    const risky: VoiceClarification = {
      id: 'risk-1',
      transcript: 'click delete account',
      prompt: 'Click "Delete account"?',
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      options: [
        { id: 'confirm', label: 'Click "Delete account"', spokenMatches: [], decision: { lane: 'direct', action: { kind: 'web-click', ref: 7, label: 'Delete account' } } as never },
        { id: 'alt', label: 'Keep safe', spokenMatches: ['keep safe'], decision: { lane: 'draft', text: '' } as never }
      ]
    }
    // Positive control: saying the exact option label, ordinal ("first"), or "yes" MUST NOT trigger the risky option.
    expect(resolveClarificationReply('click delete account', risky)).toBeNull()
    expect(resolveClarificationReply('first', risky)).toBeNull()
    expect(resolveClarificationReply('yes', risky)).toBeNull()
    // Explicit cancel word still cancels, and an option with spokenMatches still matches.
    expect(resolveClarificationReply('cancel', risky)).toBe('cancel')
    expect(resolveClarificationReply('keep safe', risky)).toMatchObject({ id: 'alt' })
  })

  it('L3-V01: VoiceControlOverlay tells the user to click to confirm when no option accepts speech', () => {
    const src = read('src/renderer/chat/VoiceControlOverlay.tsx')
    expect(src).toContain('!clarification.options.some(o => o.spokenMatches.length > 0)')
    expect(src).toContain('Click button to confirm')
  })

  it('L3-C01 & L3-C03: reduceTurn preserves tool phase while sibling tools run, clears noticeOp on message.complete, and filters cancelled todos', () => {
    let s = EMPTY_TURN
    s = reduceTurn(s, { type: 'message.start', payload: { turn_id: 't1' } } as never)
    s = reduceTurn(s, { type: 'tool.start', payload: { tool_id: 'c1', name: 'read_file' } } as never)
    s = reduceTurn(s, { type: 'tool.start', payload: { tool_id: 'c2', name: 'search_files' } } as never)
    s = reduceTurn(s, { type: 'tool.complete', payload: { tool_id: 'c1', name: 'read_file' } } as never)
    expect(s.phase).toBe('tool')
    s = reduceTurn(s, { type: 'tool.complete', payload: { tool_id: 'c2', name: 'search_files' } } as never)
    expect(s.phase).toBe('thinking')

    s = reduceTurn(s, { type: 'todo.updated', payload: { todos: [
      { id: '1', content: 'done item', status: 'completed' },
      { id: '2', content: 'dropped item', status: 'cancelled' },
      { id: '3', content: 'active item', status: 'in_progress' }
    ] } } as never)
    expect(s.todos?.total).toBe(2)
    expect(s.todos?.done).toBe(1)

    s = { ...s, notice: 'Connecting', noticeOp: 'op-1' }
    s = reduceTurn(s, { type: 'message.complete', payload: { turn_id: 't1', status: 'complete' } } as never)
    expect(s.notice).toBeNull()
    expect(s.noticeOp).toBeNull()
  })

  it('L3-C07: standingRows formats unix-second wait targets cleanly without Invalid Date', () => {
    const standing: Standing = {
      goal: {
        title: 'Wait test',
        status: 'active',
        turns_used: 1,
        max_turns: 10,
        subgoals: [],
        contract: {},
        gates: [],
        waiting: true,
        wait: { type: 'until', target: 1797620000, reason: 'cooling down' }
      },
      loop: null,
      heartbeat: null
    }
    const rows = standingRows(standing, Date.now())
    const waitText = rows[0]?.details?.facts.find(f => f.kind === 'wait')?.text ?? ''
    expect(waitText).toContain('until ')
    expect(waitText).not.toContain('Invalid Date')
  })

  it('L4-05: buildFields normalizes YAML booleans on on/off select fields like voice.streaming_stt', () => {
    const described = {
      'voice.streaming_stt': {
        type: 'select',
        options: ['on', 'off'],
        default: 'off',
        description: 'Live STT'
      }
    }
    const fieldsTrue = buildFields(described as never, { voice: { streaming_stt: 'off' } }, { voice: { streaming_stt: true } })
    const fieldsFalse = buildFields(described as never, { voice: { streaming_stt: 'on' } }, { voice: { streaming_stt: false } })
    expect(fieldsTrue.find(f => f.key === 'voice.streaming_stt')?.value).toBe('on')
    expect(fieldsFalse.find(f => f.key === 'voice.streaming_stt')?.value).toBe('off')
  })

  it('L4-30: touches accepts finance, health, and custom vaults in vault_capture', () => {
    const a = touches('vault_capture', { action: 'append', vault: 'finance', note: '01 Accounts/Mercury.md' })
    const b = touches('vault_capture', { action: 'create', vault: 'health', folder: '02 Labs', title: 'Panel' })
    expect(a).toEqual([{ kind: 'write', target: { vault: 'finance', path: '01 Accounts/Mercury.md' } }])
    expect(b).toEqual([{ kind: 'write', target: { vault: 'health', path: '02 Labs/Panel.md' } }])
  })

  it('L4-32: useOps.checkUpdates clears stale updateMessage before a fresh check', async () => {
    const prev = window.ops
    try {
      useOps.setState({ updateMessage: { ok: false, text: 'Old stale message' }, updateCheckFailed: true })
      window.ops = {
        ...prev,
        updateCheck: vi.fn().mockResolvedValue({ update_available: false, behind: 0, installed: '1.0.3', latest: '1.0.3' })
      } as never
      await useOps.getState().checkUpdates()
      expect(useOps.getState().updateMessage).toBeNull()
      expect(useOps.getState().updateCheckFailed).toBe(false)
    } finally {
      window.ops = prev
    }
  })

  it('L1-01 & L2-05: main media/archive handlers, stagePaths, and canvas CLI reject UNC network paths', () => {
    expect(read('src/main/index.ts')).toContain('assertSafeLocalPath')
    expect(read('src/main/index.ts')).toContain('Only local files can be attached')
    expect(read('cli/canvas.mjs')).toContain('only local files can be opened in the canvas')
  })

  it('L1-11 & L2: stripAttachedContext ignores @file tokens quoted inside fenced code blocks while preserving real attached headers', () => {
    const sample = [
      'Review this',
      '',
      '--- Attached Context ---',
      '',
      '📄 @file:docs/plan.md (80 tokens)',
      '```md',
      '@file:fake/inside-code.md',
      '```'
    ].join('\n')
    const out = stripAttachedContext(sample)
    expect(out).toContain('@file:docs/plan.md')
    expect(out).not.toContain('fake/inside-code.md')
  })

  it('L4-01 & L4-02 & L4-31: destructive actions use two-click guards and palette strips leading slash for skills', () => {
    const fvc = read('src/renderer/settings/FastVoiceControlCard.tsx')
    expect(fvc).toContain('twoClick.confirm(`recipe:${r.id}`)')
    expect(fvc).toContain("twoClick.confirm('restore-vocab')")
    expect(fvc).toContain("twoClick.confirm('forget-surface')")
    const vv = read('src/renderer/settings/VoiceVisualizerSettings.tsx')
    expect(vv).toContain("twoClick.confirm('reset-vis')")
    const pal = read('src/renderer/palette/Palette.tsx')
    expect(pal).toContain('const rankQuery = slashMode ? query.trim().slice(1) : query')
  })
})
