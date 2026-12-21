// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_TURN, reduceTurn, seedTurn } from '../src/renderer/chat/reduceTurn'
import { goalEdit } from '../src/renderer/chat/standing'
import { StandingWork } from '../src/renderer/chat/StandingWork'
import { useChat } from '../src/renderer/chat/useChat'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useChat.setState({ standing: null, standingBusy: null })
})

describe('rev104 upstream sync 5ed9f859d0 cohesive merges', () => {
  it('extracts approval safety disclosures (runs_on, boundary, why, effect) in both live events and snapshot restore', () => {
    const boundary = {
      host: 'device' as const,
      availability: 'unavailable' as const,
      mounts: { scope: 'listed' as const, source: 'verified' as const, paths: ['/workspace'], host_access: true },
      network: { policy: 'on' as const, source: 'configured' as const }
    }
    const effect = {
      action: 'send' as const,
      recipients: ['alice@example.com'],
      account: 'user@example.com',
      reversible: false,
      unreadable: ['bcc']
    }
    const live = reduceTurn(EMPTY_TURN, {
      type: 'approval.request',
      payload: {
        prompt_id: 'ap-1',
        command: 'rm -rf /tmp/x',
        description: 'Delete temp folder',
        choices: ['Approve once', 'Deny'],
        runs_on: 'user_device',
        why: 'Matched policy `destructive_rm` in profile.',
        boundary,
        effect
      }
    })
    expect(live.prompt).toMatchObject({
      kind: 'approval',
      promptId: 'ap-1',
      runsOn: 'user_device',
      why: 'Matched policy `destructive_rm` in profile.',
      boundary,
      effect
    })

    const restored = seedTurn({
      running: true,
      prompts: [{
        kind: 'approval',
        prompt_id: 'ap-2',
        command: 'send_mail',
        description: 'Send email',
        choices: ['Allow', 'Deny'],
        runs_on: 'docker',
        why: 'External connector requires confirmation.',
        boundary,
        effect
      }]
    })
    expect(restored.prompt).toMatchObject({ kind: 'approval', runsOn: 'docker', boundary, effect })

    // Positive control: malformed boundary/effect payloads are ignored rather than crashing the card.
    const bad = reduceTurn(EMPTY_TURN, {
      type: 'approval.request',
      payload: {
        prompt_id: 'ap-3',
        command: 'ls',
        choices: ['Allow'],
        boundary: { broken: true },
        effect: { action: 'bogus' }
      }
    })
    expect(bad.prompt?.boundary).toBeUndefined()
    expect(bad.prompt?.effect).toBeUndefined()
  })

  it('validates and dispatches in-place goal objective edits (goal.edit) in StandingWork', async () => {
    expect(goalEdit('   ', 'Ship v2')).toEqual({ refusal: 'Type the goal objective first.' })
    expect(goalEdit('  ship   v2 ', 'Ship v2')).toEqual({ refusal: 'The goal objective is unchanged.' })
    expect(goalEdit('Ship v2.1 cleanly', 'Ship v2')).toEqual({
      action: 'goal.edit',
      args: { text: 'Ship v2.1 cleanly', expected_title: 'Ship v2' }
    })

    const controlSpy = vi.spyOn(useChat.getState(), 'control').mockImplementation(async (_action, args) => {
      if (args?.text) {
        useChat.setState(s => ({
          standing: s.standing?.goal ? { ...s.standing, goal: { ...s.standing.goal, title: args.text! } } : s.standing
        }))
      }
      return ''
    })

    useChat.setState({
      standing: {
        goal: {
          title: 'Ship v2',
          status: 'active',
          turns_used: 1,
          max_turns: 10,
          subgoals: [],
          contract: {},
          gates: [],
          waiting: false
        },
        loop: null,
        heartbeat: null
      }
    })

    render(<StandingWork />)
    fireEvent.click(screen.getByRole('button', { name: /Ship v2/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit goal objective' }))

    const input = screen.getByLabelText('Edit goal objective') as HTMLInputElement
    expect(input.value).toBe('Ship v2')

    // Unchanged save shows refusal instead of calling gateway.
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByRole('alert').textContent).toContain('unchanged')
    expect(controlSpy).not.toHaveBeenCalled()

    // Valid edit dispatches goal.edit with expected_title and keeps details unfolded on the new title.
    fireEvent.change(input, { target: { value: 'Ship v2.1 cleanly' } })
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
    expect(controlSpy).toHaveBeenCalledWith('goal.edit', { text: 'Ship v2.1 cleanly', expected_title: 'Ship v2' })
    expect(screen.getByRole('button', { name: 'Edit goal objective' })).toBeTruthy()

    // Finished goals cannot be edited.
    act(() => {
      useChat.setState(s => ({
        standing: s.standing?.goal ? { ...s.standing, goal: { ...s.standing.goal, status: 'done' } } : s.standing
      }))
    })
    expect(screen.queryByRole('button', { name: 'Edit goal objective' })).toBeNull()
  })
})
