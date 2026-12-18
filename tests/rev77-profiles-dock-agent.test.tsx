// @vitest-environment jsdom
import { execFileSync } from 'node:child_process'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BROWSER_PROFILES, FILE_PARTITION, isBrowserPartition, normalizeProfile, partitionForProfile, PERSONAL_PARTITION, profileOfPartition, WORK_PARTITION } from '../src/shared/browserProfiles'
import { tabLine } from '../src/shared/canvasPilot'
import { cleanPopoutTab, cleanRemoteTabs } from '../src/shared/popout'
import { partitionFor } from '../src/main/browser'
import { BrowserDock } from '../src/renderer/viewport/BrowserDock'
import { countDuplicateHistory, dedupeHistoryEntries, useBrowserHistory } from '../src/renderer/viewport/browserHistory'
import { MAIL } from '../src/renderer/viewport/mail'
import { lookScript, snapScript } from '../src/renderer/viewport/pageScripts'
import { tabProfile, useTabs } from '../src/renderer/viewport/useTabs'

const plan = (...args: string[]) => JSON.parse(execFileSync(process.execPath, ['cli/canvas.mjs', '--plan', ...args], { encoding: 'utf8' }))
const refused = (...args: string[]) => { try { execFileSync(process.execPath, ['cli/canvas.mjs', '--plan', ...args], { encoding: 'utf8', stdio: 'pipe' }); return '' } catch (error) { return String((error as { stderr?: string }).stderr) } }

function dockProps(overrides: Record<string, unknown> = {}) {
  return {
    page: { title: 'Example', url: 'https://example.com/app' },
    folded: false,
    onFold: vi.fn(),
    section: 'history' as const,
    onSection: vi.fn(),
    height: 240,
    onHeight: vi.fn(),
    nodes: [],
    onAddFolder: vi.fn(() => 'f1'),
    onAddLink: vi.fn(() => true),
    onRename: vi.fn(),
    onRemove: vi.fn(),
    onMove: vi.fn(),
    onToggleOpen: vi.fn(),
    onOpen: vi.fn(),
    onOpenBookmark: vi.fn(),
    bookmarksBarVisible: true,
    onToggleBookmarksBar: vi.fn(),
    logs: [],
    onRun: vi.fn(async () => {}),
    onClear: vi.fn(),
    logins: [],
    neverSave: [],
    importing: false,
    lastImport: null,
    onClearImport: vi.fn(),
    onImportCsv: vi.fn(async () => {}),
    onFill: vi.fn(async () => {}),
    onSaveLogin: vi.fn(async () => {}),
    onRemoveLogin: vi.fn(),
    onRemoveNeverSave: vi.fn(async () => {}),
    history: [],
    onRemoveHistory: vi.fn(),
    onRemoveDuplicateHistory: vi.fn(() => 0),
    onClearHistory: vi.fn(),
    downloads: [],
    onOpenFile: vi.fn(),
    onRevealFile: vi.fn(),
    onRemoveDownload: vi.fn(),
    onClearDownloads: vi.fn(),
    onInspect: vi.fn(),
    loginError: null,
    ...overrides
  }
}

describe('Rev 77: Multi-profile browser (Work/Personal), bottom-bar menus, hover URL, history dedupe & token-efficient agent driving', () => {
  beforeEach(() => {
    useTabs.setState({ tabs: [{ id: 'graph', kind: 'graph' }], active: 'graph', dirty: {}, fresh: {}, rev: {}, owner: {}, warm: {} })
    useBrowserHistory.setState({ history: [], downloads: [] })
  })

  afterEach(() => cleanup())

  it('isolates Work (persist:hw-browser) and Personal (persist:hw-browser-personal) while keeping file: pages locked in hw-file-pages', () => {
    expect(partitionForProfile('work')).toBe(WORK_PARTITION)
    expect(partitionForProfile('personal')).toBe(PERSONAL_PARTITION)
    expect(normalizeProfile('personal')).toBe('personal')
    expect(normalizeProfile('anything-else')).toBe('work')
    expect(isBrowserPartition(WORK_PARTITION)).toBe(true)
    expect(isBrowserPartition(PERSONAL_PARTITION)).toBe(true)
    expect(isBrowserPartition(FILE_PARTITION)).toBe(false)
    expect(profileOfPartition(PERSONAL_PARTITION)).toBe('personal')
    expect(profileOfPartition(WORK_PARTITION)).toBe('work')
    expect(profileOfPartition(FILE_PARTITION)).toBeNull()

    // Main partitionFor enforces file: -> hw-file-pages even if personal was requested (security positive control).
    expect(partitionFor('https://mail.google.com/', PERSONAL_PARTITION)).toBe(PERSONAL_PARTITION)
    expect(partitionFor('https://portal.azure.com/', WORK_PARTITION)).toBe(WORK_PARTITION)
    expect(partitionFor('https://example.com/', 'persist:arbitrary-untrusted')).toBe(WORK_PARTITION)
    expect(partitionFor('file:///C:/Users/user/report.html', PERSONAL_PARTITION)).toBe(FILE_PARTITION)

    // Mailboxes bind cleanly to their intended accounts and profiles.
    expect(MAIL.outlook).toMatchObject({ address: 'Work profile', profile: 'work' })
    expect(MAIL['gmail-work']).toMatchObject({ address: 'Work profile', profile: 'work' })
    expect(MAIL.gmail).toMatchObject({ address: 'Personal profile', profile: 'personal' })
    expect(BROWSER_PROFILES.work.partition).toBe(WORK_PARTITION)
    expect(BROWSER_PROFILES.personal.partition).toBe(PERSONAL_PARTITION)
  })

  it('allows opening the same URL simultaneously in Work and Personal tabs and preserves profile across popouts', () => {
    const store = useTabs.getState()
    const workCal = store.openWeb('https://calendar.google.com/', false, false, undefined, 'work')
    const personalCal = store.openWeb('https://calendar.google.com/', false, false, undefined, 'personal')
    expect(workCal).not.toBe(personalCal)

    const tabs = useTabs.getState().tabs
    const wTab = tabs.find(t => t.id === workCal)!
    const pTab = tabs.find(t => t.id === personalCal)!
    expect(wTab.kind === 'web' && tabProfile(wTab)).toBe('work')
    expect(pTab.kind === 'web' && tabProfile(pTab)).toBe('personal')

    // Mail accounts stay separate: Work Gmail and Personal Gmail coexist cleanly.
    const gWork = store.openMail('gmail-work')
    const gPers = store.openMail('gmail')
    expect(gWork).not.toBe(gPers)
    const gwTab = useTabs.getState().tabs.find(t => t.id === gWork)!
    const gpTab = useTabs.getState().tabs.find(t => t.id === gPers)!
    expect(gwTab.kind === 'mail' && tabProfile(gwTab)).toBe('work')
    expect(gpTab.kind === 'mail' && tabProfile(gpTab)).toBe('personal')

    // Popout & remote tab serialization keeps profile intact.
    const cleaned = cleanPopoutTab({ kind: 'web', url: 'https://calendar.google.com/', id: '11111111-2222-3333-4444-555555555555', profile: 'personal' })
    expect(cleaned).toMatchObject({ kind: 'web', profile: 'personal' })
    expect(cleanRemoteTabs([{ kind: 'mail', account: 'gmail-work', id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', active: true }])[0]).toMatchObject({ kind: 'mail', account: 'gmail-work' })
  })

  it('deduplicates browsing history by normalized URL keeping the newest visit', () => {
    const entries = [
      { id: '1', url: 'https://portal.azure.com/', title: 'Azure Newest', at: 5000 },
      { id: '2', url: 'https://github.com/example-org', title: 'GitHub', at: 4000 },
      { id: '3', url: 'https://portal.azure.com', title: 'Azure Old', at: 3000 },
      { id: '4', url: 'HTTPS://GITHUB.COM/example-org/', title: 'GitHub Old', at: 2000 },
      { id: '5', url: 'https://portal.azure.com/?tab=billing', title: 'Azure Billing', at: 1000 }
    ]
    expect(countDuplicateHistory(entries)).toBe(2)
    const { items, removed } = dedupeHistoryEntries(entries)
    expect(removed).toBe(2)
    expect(items.map(i => i.id)).toEqual(['1', '2', '5'])

    useBrowserHistory.setState({ history: entries })
    expect(useBrowserHistory.getState().removeDuplicates()).toBe(2)
    expect(useBrowserHistory.getState().history.map(i => i.id)).toEqual(['1', '2', '5'])
    // Idempotent second run.
    expect(useBrowserHistory.getState().removeDuplicates()).toBe(0)
  })

  it('renders hover URL on the bottom bar, History Remove Duplicates button, and right-click bottom-bar menus', () => {
    const onRemoveDuplicateHistory = vi.fn(() => 2)
    const onSwitchProfile = vi.fn()
    const history = [
      { id: '1', url: 'https://example.com/', title: 'Example', at: 2000 },
      { id: '2', url: 'https://example.com', title: 'Example', at: 1000 }
    ]
    const { container, getByText, queryByRole } = render(
      <BrowserDock
        {...dockProps({
          history,
          onRemoveDuplicateHistory,
          hoverUrl: 'https://portal.azure.com/#home',
          profile: 'work',
          onSwitchProfile
        })}
      />
    )

    // Hover URL appears cleanly on the bottom bar.
    const hover = container.querySelector('[data-hover-url]')
    expect(hover?.textContent).toBe('https://portal.azure.com/#home')

    // History toolbar Remove duplicates button displays count and runs handler.
    const dedupeBtn = getByText(/Remove duplicates \(1\)/)
    fireEvent.click(dedupeBtn)
    expect(onRemoveDuplicateHistory).toHaveBeenCalledTimes(1)

    // Right-clicking History on the bottom bar opens a History-specific context menu with Remove duplicates.
    fireEvent.contextMenu(getByText('History').closest('button')!)
    const histMenu = document.querySelector('[data-dock-bar-menu="history"]')
    expect(histMenu).not.toBeNull()
    expect(histMenu?.textContent).toContain('Remove duplicates')
    expect(histMenu?.textContent).toContain('Clear history')

    // Right-clicking DevTools / bar opens profile switch + copy hovered URL options.
    fireEvent.contextMenu(getByText('DevTools').closest('button')!)
    const devMenu = document.querySelector('[data-dock-bar-menu="devtools"]')
    expect(devMenu).not.toBeNull()
    expect(devMenu?.textContent).toContain('Switch tab to Personal')
    expect(devMenu?.textContent).toContain('Copy hovered link URL')
    fireEvent.click(getByText('Switch tab to Personal'))
    expect(onSwitchProfile).toHaveBeenCalledWith('personal')
    expect(queryByRole('menu')).toBeNull()
  })

  it('exposes multi-profile and token-efficient snap/look flags in canvas CLI and pageScripts', () => {
    expect(plan('open', 'calendar.google.com', '--profile', 'personal')).toEqual({
      action: 'open',
      body: { kind: 'web', url: 'https://calendar.google.com', profile: 'personal' }
    })
    expect(plan('open', 'gmail-work')).toEqual({
      action: 'open',
      body: { kind: 'mail', account: 'gmail-work' }
    })
    expect(refused('open', 'example.com', '--profile', 'bogus')).toMatch(/--profile must be work or personal/)

    expect(plan('snap', '-t', '3', '--max', '25', '--text', '1500')).toEqual({
      action: 'act',
      body: { tab: '3', action: 'snap', max: 25, textLimit: 1500 }
    })
    expect(plan('look', '-t', '3', '--filter', 'compose', '--view', '--max', '20')).toEqual({
      action: 'act',
      body: { tab: '3', action: 'look', max: 20, filter: 'compose', inViewOnly: true }
    })

    // Personal tabs show `(personal)` in tabLine; default Work tabs stay compact and unchanged.
    expect(tabLine({ id: 'a', n: 3, kind: 'web', url: 'https://calendar.google.com/', title: 'Calendar', active: false, profile: 'personal' }))
      .toBe('3 web calendar.google.com "Calendar" (personal)')
    expect(tabLine({ id: 'b', n: 4, kind: 'web', url: 'https://calendar.google.com/', title: 'Calendar', active: false, profile: 'work' }))
      .toBe('4 web calendar.google.com "Calendar"')

    // Generated scripts compile cleanly and embed filter/inViewOnly/snap parameters.
    const lookJs = lookScript(20, { filter: 'compose', inViewOnly: true })
    expect(lookJs).toContain('"compose"')
    expect(lookJs).toContain('inViewOnly = true')
    expect(() => new Function(lookJs)).not.toThrow()

    const snapJs = snapScript(30, 1500)
    expect(snapJs).toContain('main, [role="main"], article')
    expect(() => new Function(snapJs)).not.toThrow()
  })
})
