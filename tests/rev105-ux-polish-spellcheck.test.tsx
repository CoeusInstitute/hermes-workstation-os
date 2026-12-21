// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { parseSpellcheckResponse, protectSpecialSpans, restoreSpecialSpans, spellCheckAllText } from '../src/main/spellcheck'
import { Composer } from '../src/renderer/chat/Composer'
import { useChat } from '../src/renderer/chat/useChat'
import { SessionTabs } from '../src/renderer/sessions/SessionTabs'
import { useOpenTabs } from '../src/renderer/sessions/openTabs'
import { useSessions } from '../src/renderer/sessions/useSessions'
import { BrowserDock, type DockSection } from '../src/renderer/viewport/BrowserDock'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useOpenTabs.getState().set([])
  useSessions.setState({ rows: [], selected: null, loading: false, error: null, truncated: false })
  useChat.setState({ sessionId: null, warm: null, rows: [], attachments: [], error: null })
})

describe('rev105 UX polish, discoverability, opaque context menus, and intelligent Spell check all', () => {
  it('1. renders SessionTabs and the + New session button even when only 1 session is open in the right column', () => {
    ;(window as any).viewportKeys = { onShortcut: () => () => {} }
    Element.prototype.scrollIntoView = () => {}
    useOpenTabs.getState().set(['s1'])
    useSessions.setState({
      rows: [{ session_id: 's1', title: 'Only Session', message_count: 2, running: false } as any],
      selected: 's1',
      loading: false,
      error: null
    })

    render(<SessionTabs />)
    expect(document.querySelector('[data-session-tab="s1"]')).not.toBeNull()
    const addBtn = screen.getByRole('button', { name: 'New session' }) as HTMLButtonElement
    expect(addBtn.disabled).toBe(false)
    fireEvent.click(addBtn)
    expect(useSessions.getState().selected).toBeNull()
  })

  it('2. renders the centered bottom slide-up cue and high-contrast link hover pill when the browser drawer is closed', () => {
    const onFold = vi.fn()
    const { container } = render(
      <BrowserDock
        page={{ title: 'MakerWorld', url: 'https://makerworld.com/' }}
        folded
        onFold={onFold}
        section={'bookmarks' as DockSection}
        onSection={vi.fn()}
        height={240}
        onHeight={vi.fn()}
        nodes={[]}
        onAddFolder={vi.fn(() => 'f')}
        onAddLink={vi.fn(() => true)}
        onRename={vi.fn()}
        onRemove={vi.fn()}
        onMove={vi.fn()}
        onToggleOpen={vi.fn()}
        onOpen={vi.fn()}
        logs={[]}
        onRun={vi.fn(async () => {})}
        onClear={vi.fn()}
        logins={[]}
        neverSave={[]}
        importing={false}
        lastImport={null}
        onClearImport={vi.fn()}
        onImportCsv={vi.fn(async () => {})}
        onFill={vi.fn(async () => {})}
        onSaveLogin={vi.fn(async () => {})}
        onRemoveLogin={vi.fn()}
        onRemoveNeverSave={vi.fn(async () => {})}
        history={[]}
        onRemoveHistory={vi.fn()}
        onClearHistory={vi.fn()}
        downloads={[]}
        onOpenFile={vi.fn()}
        onRevealFile={vi.fn()}
        onRemoveDownload={vi.fn()}
        onClearDownloads={vi.fn()}
        onInspect={vi.fn()}
        loginError={null}
        hoverUrl="https://makerworld.com/en/models/12345"
      />
    )
    const cue = container.querySelector('[data-dock-peek-cue]') as HTMLButtonElement
    expect(cue).not.toBeNull()
    expect(cue.className).toContain('left-1/2')
    const hover = container.querySelector('[data-hover-url]') as HTMLElement
    expect(hover).not.toBeNull()
    expect(hover.textContent).toContain('https://makerworld.com/en/models/12345')

    // Hovering the centered cue slides the drawer up and hides the cue cleanly.
    fireEvent.mouseEnter(cue)
    expect(container.querySelector('[data-browser-dock]')?.getAttribute('data-dock-state')).toBe('peek')
    expect(container.querySelector('[data-dock-peek-cue]')).toBeNull()

    // Clicking the cue opens the drawer directly.
    fireEvent.mouseLeave(container.querySelector('[data-browser-dock]')!)
    cleanup()
    const { container: c2 } = render(
      <BrowserDock
        page={{ title: 'MakerWorld', url: 'https://makerworld.com/' }}
        folded
        onFold={onFold}
        section={'bookmarks' as DockSection}
        onSection={vi.fn()}
        height={240}
        onHeight={vi.fn()}
        nodes={[]}
        onAddFolder={vi.fn(() => 'f')}
        onAddLink={vi.fn(() => true)}
        onRename={vi.fn()}
        onRemove={vi.fn()}
        onMove={vi.fn()}
        onToggleOpen={vi.fn()}
        onOpen={vi.fn()}
        logs={[]}
        onRun={vi.fn(async () => {})}
        onClear={vi.fn()}
        logins={[]}
        neverSave={[]}
        importing={false}
        lastImport={null}
        onClearImport={vi.fn()}
        onImportCsv={vi.fn(async () => {})}
        onFill={vi.fn(async () => {})}
        onSaveLogin={vi.fn(async () => {})}
        onRemoveLogin={vi.fn()}
        onRemoveNeverSave={vi.fn(async () => {})}
        history={[]}
        onRemoveHistory={vi.fn()}
        onClearHistory={vi.fn()}
        downloads={[]}
        onOpenFile={vi.fn()}
        onRevealFile={vi.fn()}
        onRemoveDownload={vi.fn()}
        onClearDownloads={vi.fn()}
        onInspect={vi.fn()}
        loginError={null}
      />
    )
    fireEvent.click(c2.querySelector('[data-dock-peek-cue]')!)
    expect(onFold).toHaveBeenCalledWith(false)
  })

  it('3. keeps right-click context menus near-opaque across dark/light tokens and both PageMenu and SpellMenu', () => {
    const tokens = readFileSync('src/renderer/styles/tokens.css', 'utf8')
    const base = readFileSync('src/renderer/styles/base.css', 'utf8')
    const pageMenu = readFileSync('src/renderer/ui/PageMenu.tsx', 'utf8')
    const spellMenu = readFileSync('src/renderer/ui/SpellMenu.tsx', 'utf8')
    expect(tokens).toContain('--glass-menu-a: 96%;')
    expect(tokens).toContain('--glass-menu-a: 97%;')
    expect(base).toContain('.context-menu-panel')
    expect(base).toContain('98%')
    expect(pageMenu.match(/context-menu-panel/g)?.length).toBeGreaterThanOrEqual(2)
    expect(spellMenu).toContain('context-menu-panel')
  })

  it('4a. masks URLs, code, file paths, slash commands, and @mentions during Spell check all and rejects mangled outputs', async () => {
    const raw = '/hermes-workstation-doctor please imporve https://example.com/docs/app/ and `imporve()` in C:\\Projects\\workstation\\README.md @docs/PLAN.md because it is neccessary'
    const { masked, tokens } = protectSpecialSpans(raw)
    expect(masked).not.toContain('https://example.com')
    expect(masked).not.toContain('`imporve()`')
    expect(masked).not.toContain('C:\\Projects')
    expect(masked).not.toContain('/hermes-workstation-doctor')
    expect(masked).not.toContain('@docs/PLAN.md')
    expect(restoreSpecialSpans(masked, tokens)).toBe(raw)

    // Positive control: dropping a placeholder is rejected so protected spans can never be lost.
    expect(() => parseSpellcheckResponse(
      JSON.stringify({ corrected: 'please improve and in because it is necessary', fixes: [] }),
      masked,
      tokens,
      raw
    )).toThrow(/protected link, path, or code span/)

    // Positive control: wild rewrite/expansion is rejected.
    expect(() => parseSpellcheckResponse(
      JSON.stringify({ corrected: `${masked} ${'extra '.repeat(30)}`, fixes: [] }),
      masked,
      tokens,
      raw
    )).toThrow(/diverged too far/)

    const gw = {
      request: vi.fn(async () => ({
        text: JSON.stringify({
          corrected: masked.replace('imporve', 'improve').replace('neccessary', 'necessary'),
          fixes: [{ from: 'imporve', to: 'improve' }, { from: 'neccessary', to: 'necessary' }]
        })
      }))
    }
    const result = await spellCheckAllText(raw, 'sess-1', gw)
    expect(result.changed).toBe(true)
    expect(result.count).toBe(2)
    expect(result.text).toBe('/hermes-workstation-doctor please improve https://example.com/docs/app/ and `imporve()` in C:\\Projects\\workstation\\README.md @docs/PLAN.md because it is necessary')
  })

  it('4b. places Spell check all immediately to the left of Prompt Library in Composer, replaces draft, and supports 1-click Undo', async () => {
    const toasts: any[] = []
    const onToast = (e: Event) => toasts.push((e as CustomEvent).detail)
    window.addEventListener('hw:toast', onToast)
    const spellCheckAll = vi.fn(async () => ({
      text: 'Please improve the necessary workflow',
      changed: true,
      count: 2,
      fixes: [{ from: 'imporve', to: 'improve' }, { from: 'neccessary', to: 'necessary' }]
    }))
    ;(window as any).shell = { spellCheckAll, copy: vi.fn(async () => true), pickFiles: vi.fn(async () => []) }
    ;(window as any).gw = { request: vi.fn(async () => ({})), onEvent: () => () => {} }
    ;(window as any).voice = { warm: vi.fn(async () => ({})), onStream: () => () => {}, onListen: () => () => {} }
    ;(window as any).workflowRecord = { state: vi.fn(async () => ({ recording: false })), onState: () => () => {} }
    ;(window as any).streamdeck = { onCommand: () => () => {}, notify: () => {} }

    try {
      render(<Composer />)
      const spellBtn = document.querySelector('[data-spellcheck-all]') as HTMLButtonElement
      const promptBtn = screen.getByRole('button', { name: 'Prompt Library' }) as HTMLButtonElement
      expect(spellBtn).not.toBeNull()
      expect(promptBtn).not.toBeNull()
      // Spell check all sits immediately before (to the left of) the Prompt Library button wrapper.
      expect(spellBtn.nextElementSibling?.contains(promptBtn)).toBe(true)
      expect(spellBtn.disabled).toBe(true)

      const textarea = screen.getByLabelText('Message') as HTMLTextAreaElement
      fireEvent.change(textarea, { target: { value: 'Please imporve the neccessary workflow' } })
      expect(spellBtn.disabled).toBe(false)

      await act(async () => { fireEvent.click(spellBtn) })
      expect(spellCheckAll).toHaveBeenCalledWith('Please imporve the neccessary workflow', null)
      expect(textarea.value).toBe('Please improve the necessary workflow')
      expect(toasts).toHaveLength(1)
      expect(toasts[0].text).toBe('Fixed 2 misspelled words')
      expect(toasts[0].actionLabel).toBe('Undo')

      // 1-click Undo restores the exact original draft.
      act(() => { toasts[0].onAction() })
      expect(textarea.value).toBe('Please imporve the neccessary workflow')
    } finally {
      window.removeEventListener('hw:toast', onToast)
    }
  })
})
