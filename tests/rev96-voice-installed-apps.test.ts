import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseStartCatalog, resolveLocalFolder } from '../src/main/windowsControl'
import {
  buildIntentRequest,
  DEFAULT_VOICE_CONTROL_PREFS,
  fixedAppOf,
  intentPrompt,
  matchInstalledApp,
  parseIntentReply,
  routeVoiceUtterance,
  type VoiceRouteContext
} from '../src/shared/voiceControl'

// Names as Windows lists them in the Start menu.
const APPS = ['Unsloth', 'Google Chrome', 'Blender 5.3', 'OBS Studio', 'Docker Desktop', 'GitHub Desktop', 'Notepad', 'Notepad++', 'Microsoft Teams', 'Visual Studio Code', 'Visual Studio Installer', 'Settings', 'Terminal', 'Paint', 'Calendar', 'Mail', 'Phone Link', 'Sticky Notes', 'Outlook (classic)', 'VLC media player']

const ctx = (overrides: Partial<VoiceRouteContext> = {}): VoiceRouteContext => ({
  source: 'main',
  activeTab: { index: 3, id: 't3', kind: 'web', title: 'CoeusInstitute/hermes-workstation-os', url: 'https://github.com/CoeusInstitute/hermes-workstation-os', profile: 'work', active: true },
  tabs: [
    { index: 1, id: 'graph', kind: 'graph', title: 'Graph', url: '' },
    { index: 3, id: 't3', kind: 'web', title: 'CoeusInstitute/hermes-workstation-os', url: 'https://github.com/CoeusInstitute/hermes-workstation-os', profile: 'work', active: true },
    { index: 4, id: 't4', kind: 'web', title: 'Supabase', url: 'https://supabase.com/dashboard/project/abc', profile: 'work' }
  ],
  bookmarks: [],
  loadouts: [],
  recipes: [],
  approvedApps: DEFAULT_VOICE_CONTROL_PREFS.approvedApps,
  hasDraft: false,
  hasAttachments: false,
  numbersActive: false,
  lastReceipt: null,
  now: 1_000_000,
  unprefixedHarness: 'smart',
  installedApps: APPS,
  pinnedFolders: ['screenshots', 'Reports', 'Design Assets Main Dir'],
  ...overrides
})
const docsTab = { index: 9, id: 't9', kind: 'web' as const, title: 'Unsloth Documentation', url: 'https://docs.unsloth.ai/', profile: 'work' as const }
const withDocs = (overrides: Partial<VoiceRouteContext> = {}) => ctx({ tabs: [...ctx().tabs, docsTab], ...overrides })

const direct = (said: string, c = ctx()) => {
  const d = routeVoiceUtterance(said, c)
  return d.lane === 'direct' ? d.actions : d.lane
}

describe('Rev 96 voice: any app of the Start menu opens and closes by name, without a model or Hermes', () => {
  it('opens the app he named, which Windows lists and the fixed list never held', () => {
    // His words of 2026-12-18, sent to Hermes then; and the control: without the list they still go to the model.
    expect(direct('Open the Unsloth app.')).toEqual([{ kind: 'win-open-app', app: 'Unsloth' }])
    expect(direct('Open the Unsloth app.', ctx({ installedApps: undefined }))).toBe('resolve')
    expect(direct('Launch unsloth')).toEqual([{ kind: 'win-open-app', app: 'Unsloth' }])
    expect(direct('Start OBS Studio')).toEqual([{ kind: 'win-open-app', app: 'OBS Studio' }])
    // Part of a name, when one app alone holds it.
    expect(direct('Open Chrome')).toEqual([{ kind: 'win-open-app', app: 'Google Chrome' }])
    expect(direct('Open Docker')).toEqual([{ kind: 'win-open-app', app: 'Docker Desktop' }])
    // A fixed app keeps its fixed name; Notepad is never Notepad++.
    expect(direct('Open Notepad')).toEqual([{ kind: 'win-open-app', app: 'notepad' }])
    expect(direct('Open Blender')).toEqual([{ kind: 'win-open-app', app: 'blender' }])
    // Whisper's run-together form of a short command; a sentence that merely begins with such a word is left alone.
    expect(direct('OpenPaint')).toEqual([{ kind: 'win-open-app', app: 'Paint' }])
    expect(direct('ClosePaint.')).toEqual([{ kind: 'win-close-app', target: 'paint' }])
    expect(direct('OpenScreenshots')).toEqual([{ kind: 'win-open-folder', query: 'screenshots' }])
    expect(direct('OpenAI shipped a model')).toBe('resolve')
    expect(direct('FocusWriter')).toBe('resolve')
    // A word from the end of a name is not the app: a link on the page is not Phone Link, his notes are not Sticky Notes.
    for (const said of ['Open the link', 'Open notes', 'Open code', 'Open studio', 'Open Google', 'Open Microsoft']) expect(direct(said), said).toBe('resolve')
    expect(direct('Open VLC')).toEqual([{ kind: 'win-open-app', app: 'VLC media player' }])
    // Two apps hold the words, or none does: the model's to read.
    for (const said of ['Open Visual Studio', 'Open studio', 'Open Spotify', 'Open the pod bay doors', 'Open the file from yesterday', 'Open it', 'Open the app']) {
      expect(direct(said), said).toBe('resolve')
    }
  })

  it('closes, minimizes and switches to it by the same name', () => {
    expect(direct('Close Unsloth')).toEqual([{ kind: 'win-close-app', target: 'unsloth' }])
    expect(direct('Quit Chrome')).toEqual([{ kind: 'win-close-app', target: 'chrome' }])
    expect(direct('Minimize Unsloth')).toEqual([{ kind: 'win-state', state: 'minimize', target: 'unsloth' }])
    expect(direct('Switch to Unsloth')).toEqual([{ kind: 'win-focus-window', target: 'unsloth' }])
    expect(direct('Pull up OBS Studio')).toEqual([{ kind: 'win-focus-window', target: 'obs studio' }])
    for (const said of ['Close the deal', 'Close everything', 'Close Spotify', 'Close the link', 'Maximize profits']) expect(direct(said), said).toBe('resolve')
  })

  it('keeps the Workstation its own words, and a nav verb off the Start menu', () => {
    expect(direct('Open Settings')).toEqual([{ kind: 'shell', action: 'open-settings' }])
    expect(direct('Open Terminal')).toEqual([{ kind: 'shell', action: 'open-terminal' }])
    expect(direct('Open the settings app')).toEqual([{ kind: 'win-open-app', app: 'Settings' }])
    expect(direct('Go to settings')).toBe('resolve')
    // "Settings" and "terminal" are the Workstation's own panels for every verb; the Windows ones take the word "app".
    for (const said of ['Close settings', 'Minimize settings', 'Switch to terminal', 'Pull up settings']) expect(direct(said), said).toBe('resolve')
    expect(direct('Close the settings app')).toEqual([{ kind: 'win-close-app', target: 'settings' }])
    expect(direct('Switch to the terminal app')).toEqual([{ kind: 'win-focus-window', target: 'terminal' }])
    expect(parseIntentReply('{"do":[{"kind":"win-open-app","app":"Settings"}]}', 'get me windows settings', ctx())).toMatchObject({ actions: [{ kind: 'win-open-app', app: 'Settings' }] })
    expect(direct('Show me the calendar')).toBe('resolve')
    expect(direct('Show me the calendar app')).toEqual([{ kind: 'win-focus-window', target: 'calendar' }])
  })

  it('asks Windows or Workstation once when a whole app name is also an open tab, for open and for close', () => {
    const asked = routeVoiceUtterance('Open Unsloth', withDocs())
    expect(asked.lane).toBe('clarify')
    if (asked.lane !== 'clarify') return
    expect(asked.prompt).toBe('Do you mean unsloth in Windows, or the tab in Workstation?')
    expect(asked.options.map(o => o.remember)).toEqual([{ target: 'Unsloth', surface: 'windows' }, { target: 'Unsloth', surface: 'workstation' }])
    expect(direct('Open Unsloth', withDocs({ surfaceChoice: { Unsloth: 'windows' } }))).toEqual([{ kind: 'win-open-app', app: 'Unsloth' }])
    expect(direct('Open Unsloth', withDocs({ surfaceChoice: { Unsloth: 'workstation' } }))).toEqual([{ kind: 'tab-show', index: 9, id: 't9', title: 'Unsloth Documentation', slot: undefined }])
    expect(direct('Open the Unsloth app', withDocs())).toEqual([{ kind: 'win-open-app', app: 'Unsloth' }])
    // Part of an app's name is the tab, without a question.
    expect(direct('Open GitHub')).toEqual([{ kind: 'tab-show', index: 3, id: 't3', title: 'CoeusInstitute/hermes-workstation-os', slot: undefined }])

    const closeTab = [{ kind: 'tab-show', index: 9, id: 't9', title: 'Unsloth Documentation', slot: undefined }, { kind: 'tab-nav', action: 'close' }]
    const closing = routeVoiceUtterance('Close Unsloth', withDocs())
    expect(closing.lane).toBe('clarify')
    if (closing.lane !== 'clarify') return
    expect(closing.options.map(o => (o.decision.lane === 'direct' ? o.decision.actions : null))).toEqual([[{ kind: 'win-close-app', target: 'unsloth' }], closeTab])
    expect(direct('Close Unsloth', withDocs({ surfaceChoice: { Unsloth: 'windows' } }))).toEqual([{ kind: 'win-close-app', target: 'unsloth' }])
    expect(direct('Close Unsloth', withDocs({ surfaceChoice: { Unsloth: 'workstation' } }))).toEqual(closeTab)
    expect(direct('Close the Unsloth tab', withDocs())).toEqual(closeTab)
    expect(direct('Close the Unsloth app', withDocs())).toEqual([{ kind: 'win-close-app', target: 'unsloth' }])
    expect(direct('Close GitHub')).toEqual([{ kind: 'tab-show', index: 3, id: 't3', title: 'CoeusInstitute/hermes-workstation-os', slot: undefined }, { kind: 'tab-nav', action: 'close' }])
    expect(direct('Close Supabase')).toEqual([{ kind: 'tab-show', index: 4, id: 't4', title: 'Supabase', slot: undefined }, { kind: 'tab-nav', action: 'close' }])

    // "my mail" is his mail in the tab, never the app called Mail; "mail" alone, with both there, is asked about once.
    const gmail = { index: 2, id: 't2', kind: 'web' as const, title: 'Inbox - Gmail', url: 'https://mail.google.com/mail/u/0/', profile: 'personal' as const }
    const withMail = ctx({ tabs: [...ctx().tabs, gmail] })
    const showMail = [{ kind: 'tab-show', index: 2, id: 't2', title: 'Inbox - Gmail', slot: undefined }]
    expect(direct('Open my mail', withMail)).toEqual(showMail)
    expect(direct('Open my mail', ctx())).toBe('resolve')
    expect(routeVoiceUtterance('Open mail', withMail).lane).toBe('clarify')
    expect(direct('Open the mail app', withMail)).toEqual([{ kind: 'win-open-app', app: 'Mail' }])
  })

  it('never opens a fixed app he switched off, under any name the Start menu has for it', () => {
    const without = (...keys: string[]) => ctx({ approvedApps: DEFAULT_VOICE_CONTROL_PREFS.approvedApps.filter(a => !keys.includes(a)) })
    const off = without('teams', 'blender', 'outlook', 'vscode')
    for (const said of ['Open Teams', 'Open Microsoft Teams', 'Launch Blender', 'Open Blender 5.3', 'Open Outlook classic', 'Start Visual Studio Code', 'Open the Visual Studio Code app']) {
      expect(direct(said, off), said).toBe('resolve')
    }
    for (const app of ['Microsoft Teams', 'Blender 5.3', 'blender', 'Outlook (classic)', 'Visual Studio Code']) {
      expect(parseIntentReply(JSON.stringify({ do: [{ kind: 'win-open-app', app }] }), 'get it going', off), app).toBeNull()
    }
    // Switched on, every one of those names is the fixed app, with its fixed path and its switch.
    expect(direct('Open Teams')).toEqual([{ kind: 'win-open-app', app: 'teams' }])
    expect(direct('Open Blender 5.3')).toEqual([{ kind: 'win-open-app', app: 'blender' }])
    expect(direct('Open Outlook classic')).toEqual([{ kind: 'win-open-app', app: 'outlook' }])
    expect(direct('Start Visual Studio Code')).toEqual([{ kind: 'win-open-app', app: 'vscode' }])
    expect(parseIntentReply('{"do":[{"kind":"win-open-app","app":"Blender 5.3"}]}', 'x', ctx())).toMatchObject({ actions: [{ kind: 'win-open-app', app: 'blender' }] })
    expect(['Blender 5.3', 'Outlook (classic)', 'Outlook', 'Microsoft Teams', 'Visual Studio Code', 'Word', 'File Explorer'].map(fixedAppOf)).toEqual(['blender', 'outlook', 'outlook', 'teams', 'vscode', 'word', 'explorer'])
    expect(['Notepad++', 'Visual Studio Installer', 'Unsloth', 'WordPad', 'Excel Viewer Pro'].map(fixedAppOf)).toEqual([undefined, undefined, undefined, undefined, undefined])
  })

  it('matches a spoken name to one app or to none', () => {
    expect(matchInstalledApp(APPS, 'Unsloth')).toEqual({ name: 'Unsloth', exact: true })
    expect(matchInstalledApp(APPS, 'obs-studio')).toEqual({ name: 'OBS Studio', exact: true })
    expect(matchInstalledApp(APPS, 'obsstudio')).toEqual({ name: 'OBS Studio', exact: true })
    expect(matchInstalledApp(APPS, 'notepad')).toEqual({ name: 'Notepad', exact: true })
    expect(matchInstalledApp(APPS, 'notepad++')).toEqual({ name: 'Notepad++', exact: true })
    expect(matchInstalledApp(APPS, 'chrome')).toEqual({ name: 'Google Chrome', exact: false })
    expect(matchInstalledApp(APPS, 'blender')).toEqual({ name: 'Blender 5.3', exact: false })
    expect(matchInstalledApp(APPS, 'docker')).toEqual({ name: 'Docker Desktop', exact: false })
    expect(matchInstalledApp(APPS, 'vlc')).toEqual({ name: 'VLC media player', exact: false })
    // Never a word from the end of a name, a vendor's name, part of a word, or a name two apps begin with.
    for (const none of ['visual studio', 'studio', 'desktop', 'link', 'notes', 'code', 'player', 'google', 'microsoft', 'sloth', 'un', 'it', 'the', '', 'photoshop']) expect(matchInstalledApp(APPS, none), none).toBeNull()
    // Accents fold, other scripts and two-letter names are whole names, and two names that come to the same thing are no match.
    expect(matchInstalledApp(['Café Manager', 'Über'], 'cafe manager')).toEqual({ name: 'Café Manager', exact: true })
    expect(matchInstalledApp(['Café Manager', 'Über'], 'uber')).toEqual({ name: 'Über', exact: true })
    expect(matchInstalledApp(['中文应用'], '中文应用')).toEqual({ name: '中文应用', exact: true })
    expect(matchInstalledApp(['C#', 'Go'], 'go')).toEqual({ name: 'Go', exact: true })
    expect(matchInstalledApp(['Note Pad', 'Notepad'], 'notepad')).toEqual({ name: 'Notepad', exact: true })
    expect(matchInstalledApp(['Note Pad', 'Note-Pad'], 'notepad')).toBeNull()
  })

  it('names to the model only the apps his words resemble, never the whole list nor his folders, and takes only a whole name back', () => {
    const c = ctx()
    const fixed = DEFAULT_VOICE_CONTROL_PREFS.approvedApps
    const like = (said: string) => buildIntentRequest(said, c).apps.filter(a => !fixed.includes(a))
    expect(like('fire up on sloth')).toEqual(['Unsloth'])
    expect(like('open ob studio')).toEqual(expect.arrayContaining(['OBS Studio']))
    expect(like('open ob studio')).not.toContain('Unsloth')
    expect(like('launch the docker thing')).toEqual(['Docker Desktop'])
    expect(like('what is the weather')).toEqual([])
    const prompt = intentPrompt(buildIntentRequest('fire up on sloth', c))
    expect(prompt?.input).toContain('Unsloth')
    expect(prompt?.input).not.toMatch(/Docker|Paint|Reports|screenshots/)
    expect(parseIntentReply('{"do":[{"kind":"win-open-app","app":"Unsloth"}]}', 'fire up on sloth', c)).toMatchObject({ lane: 'direct', actions: [{ kind: 'win-open-app', app: 'Unsloth' }] })
    expect(parseIntentReply('{"do":[{"kind":"win-open-app","app":"docker desktop"}]}', 'x', c)).toMatchObject({ actions: [{ kind: 'win-open-app', app: 'Docker Desktop' }] })
    // Not in the list, or only part of a name: refused.
    expect(parseIntentReply('{"do":[{"kind":"win-open-app","app":"Photoshop"}]}', 'x', c)).toBeNull()
    expect(parseIntentReply('{"do":[{"kind":"win-open-app","app":"Chrome"}]}', 'x', c)).toBeNull()
  })

  it('opens a folder pinned to Quick access by its own name, ahead of a same-named folder elsewhere', () => {
    expect(direct('Open screenshots')).toEqual([{ kind: 'win-open-folder', query: 'screenshots' }])
    expect(direct('Open Reports')).toEqual([{ kind: 'win-open-folder', query: 'Reports' }])
    expect(direct('Open the Design Assets main dir')).toEqual([{ kind: 'win-open-folder', query: 'Design Assets Main Dir' }])
    const root = mkdtempSync(join(tmpdir(), 'hw-pins-'))
    try {
      for (const dir of ['scan/Reports', 'pins/a/Reports', 'pins/b/Reports', 'pins/c/Screenshots']) mkdirSync(join(root, dir), { recursive: true })
      const scan = [join(root, 'scan')]
      const leaf = (p?: string) => p?.slice(root.length + 1).replace(/\\/g, '/')
      expect(leaf(resolveLocalFolder('reports', scan).path)).toBe('scan/Reports')
      expect(leaf(resolveLocalFolder('reports', scan, [join(root, 'pins/a/Reports')]).path)).toBe('pins/a/Reports')
      expect(resolveLocalFolder('reports', scan, [join(root, 'pins/a/Reports'), join(root, 'pins/b/Reports')]).ambiguous).toHaveLength(2)
      // A pin that is gone, or of another name, changes nothing.
      expect(leaf(resolveLocalFolder('reports', scan, [join(root, 'pins/gone/Reports'), join(root, 'pins/c/Screenshots')]).path)).toBe('scan/Reports')
      expect(leaf(resolveLocalFolder('the screenshots folder', scan, [join(root, 'pins/c/Screenshots')]).path)).toBe('pins/c/Screenshots')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('reads the list Windows gives, without documents, links, scripts or Hermes itself', () => {
    const json = JSON.stringify({
      apps: [
        { Name: 'Unsloth', AppID: 'ai.unsloth.studio' },
        { Name: 'Calculator', AppID: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App' },
        { Name: 'Calculator', AppID: 'duplicate' },
        { Name: 'OBS Studio', AppID: '{6D809377-6AF0-444B-8957-A3773F02200E}\\OBS Studio\\obs64.exe' },
        { Name: 'Uninstall OBS Studio', AppID: '{6D809377}\\OBS Studio\\unins000.exe' },
        { Name: '7-Zip Help', AppID: '{6D809377}\\7-Zip\\7-zip.chm' },
        { Name: 'Git Release Notes', AppID: '{6D809377}\\Git\\ReleaseNotes.html' },
        { Name: 'Vendor Site', AppID: 'https://example.com/' },
        { Name: 'Run Script', AppID: '{6D809377}\\tool\\run.bat' },
        { Name: 'Hermes', AppID: 'com.nous.hermes' },
        { Name: 'IObit Uninstaller', AppID: '{6D809377}\\IObit\\IObitUninstaler.exe' },
        { Name: 'Get Help', AppID: 'Microsoft.GetHelp_8wekyb3d8bbwe!App' },
        { Name: 'Uninstall', AppID: '{6D809377}\\HandBrake\\uninst.exe' },
        { Name: 'Setup', AppID: '{6D809377}\\tool\\setup.msi' },
        { Name: 'Hermes Workstation', AppID: 'institute.coeus.hermes-workstation-os' },
        { Name: '', AppID: 'x' },
        { Name: 'No Id' }
      ],
      folders: ['::{20D04FE0-3AEA-1069-A2D8-08002B30309D}', 'C:\\Users\\example\\Downloads', 'C:\\Users\\example\\Downloads', 'C:\\Work\\Reports', '']
    })
    const cat = parseStartCatalog(json)
    expect(cat.apps.map(a => a.name)).toEqual(['Unsloth', 'Calculator', 'OBS Studio', 'IObit Uninstaller', 'Get Help'])
    expect(cat.apps[0].id).toBe('ai.unsloth.studio')
    expect(cat.folders).toEqual(['C:\\Users\\example\\Downloads', 'C:\\Work\\Reports'])
    // One app is an object, not a list, in PowerShell's JSON; a broken reply is an empty list.
    expect(parseStartCatalog('{"apps":{"Name":"Paint","AppID":"Microsoft.Paint_8wekyb3d8bbwe!App"},"folders":"C:\\\\Pins"}')).toEqual({ apps: [{ name: 'Paint', id: 'Microsoft.Paint_8wekyb3d8bbwe!App' }], folders: ['C:\\Pins'] })
    expect(parseStartCatalog('not json')).toEqual({ apps: [], folders: [] })
    expect(parseStartCatalog('null')).toEqual({ apps: [], folders: [] })
  })
})
