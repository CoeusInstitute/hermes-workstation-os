// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildWorkstationUpdatePrompt,
  compareSemver,
  evaluateWorkstationUpdate,
  WORKSTATION_REPO_URL
} from '../src/shared/workstationUpdate'
import { NEW_SESSION_DRAFT_KEY, resetDrafts, useDrafts } from '../src/renderer/chat/drafts'
import { usePanelControl } from '../src/renderer/shell/panelControl'
import { useSessions } from '../src/renderer/sessions/useSessions'
import { useChat } from '../src/renderer/chat/useChat'
import { launchWorkstationUpdate, useWorkstationUpdate } from '../src/renderer/backend/workstationUpdate'

describe('Hermes-Workstation UI updater', () => {
  afterEach(() => {
    resetDrafts()
    useWorkstationUpdate.setState({ info: null, checking: false, error: null })
    vi.restoreAllMocks()
  })

  it('compares semver cleanly and detects version bumps and newer squashed commits without false positives', () => {
    expect(compareSemver('1.1.0', '1.0.0')).toBeGreaterThan(0)
    expect(compareSemver('1.1.0', '1.1.0')).toBe(0)
    expect(compareSemver('1.0.9', '1.1.0')).toBeLessThan(0)

    // Semver bump wins
    const bumped = evaluateWorkstationUpdate({ currentVersion: '1.0.0', latestVersion: '1.1.0', localBuildDate: '2026-12-15T12:00:00Z' })
    expect(bumped.updateAvailable).toBe(true)
    expect(bumped.reason).toBe('version')

    // Same version, commit >5 min newer than build date triggers update
    const patched = evaluateWorkstationUpdate({
      currentVersion: '1.1.0',
      latestVersion: '1.1.0',
      localBuildDate: '2026-12-18T12:00:00Z',
      latestCommitDate: '2026-12-18T13:00:00Z',
      latestCommitSha: 'abcdef123456'
    })
    expect(patched.updateAvailable).toBe(true)
    expect(patched.reason).toBe('commit')

    // Same version built right after push does not false-trigger
    const fresh = evaluateWorkstationUpdate({
      currentVersion: '1.1.0',
      latestVersion: '1.1.0',
      localBuildDate: '2026-12-18T13:02:00Z',
      latestCommitDate: '2026-12-18T13:00:00Z'
    })
    expect(fresh.updateAvailable).toBe(false)
    expect(fresh.reason).toBe('current')
  })

  it('builds a clear step-by-step update prompt with guardrails for smaller or older models', () => {
    const prompt = buildWorkstationUpdatePrompt(evaluateWorkstationUpdate({ currentVersion: '1.1.4', latestVersion: '1.1.5' }))
    expect(prompt).toContain(WORKSTATION_REPO_URL)
    expect(prompt).toContain('AGENT_INSTALL.md')
    expect(prompt).toContain('Updating an Existing Install')
    expect(prompt).toContain('v1.1.4')
    expect(prompt).toContain('v1.1.5')
    expect(prompt).toContain('native Hermes Desktop')
    expect(prompt).toContain('npm run verify')
    expect(prompt).toContain('scripts/setup.ps1 -Build')
    expect(prompt).toContain('RELEASED')
    expect(prompt).toContain('NEVER run `git reset --hard`')
    expect(prompt).toContain('rapid-response')
  })

  it('expands right panel, opens New Session, prefills composer without submitting, and protects an existing New Session draft', () => {
    const expandRight = vi.fn()
    const select = vi.fn()
    const open = vi.fn().mockResolvedValue(undefined)
    const send = vi.fn()

    usePanelControl.getState().bind(() => {}, () => {}, expandRight)
    vi.spyOn(useSessions, 'getState').mockReturnValue({ ...useSessions.getState(), select } as never)
    vi.spyOn(useChat, 'getState').mockReturnValue({ ...useChat.getState(), open, send } as never)

    // Clean state launches immediately and never submits
    expect(launchWorkstationUpdate()).toBe('launched')
    expect(expandRight).toHaveBeenCalledOnce()
    expect(select).toHaveBeenCalledWith(null)
    expect(open).toHaveBeenCalledWith(null)
    expect(send).not.toHaveBeenCalled()
    expect(useDrafts.getState().drafts[NEW_SESSION_DRAFT_KEY]).toContain(WORKSTATION_REPO_URL)

    // Existing non-empty draft is protected until force=true
    useDrafts.getState().setDraft(NEW_SESSION_DRAFT_KEY, 'My half-finished prompt')
    expect(launchWorkstationUpdate()).toBe('confirm-draft')
    expect(useDrafts.getState().drafts[NEW_SESSION_DRAFT_KEY]).toBe('My half-finished prompt')

    // Explicit confirm replaces draft without submitting
    expect(launchWorkstationUpdate({ force: true })).toBe('launched')
    expect(useDrafts.getState().drafts[NEW_SESSION_DRAFT_KEY]).toContain(WORKSTATION_REPO_URL)
    expect(send).not.toHaveBeenCalled()
  })
})
