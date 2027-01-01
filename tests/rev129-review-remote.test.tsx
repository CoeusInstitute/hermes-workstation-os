// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Composer } from '../src/renderer/chat/Composer'
import { useElsewhere } from '../src/renderer/chat/remoteFile'
import { clearSessionTabCache, useChat } from '../src/renderer/chat/useChat'
import { resetInstancesStore, useInstances } from '../src/renderer/sessions/useInstances'
import { useTabs } from '../src/renderer/viewport/useTabs'

// Another machine's chat: its paths are not this computer's, and its side conversations do not survive the switch.
const files = () => useTabs.getState().tabs.filter(t => t.kind === 'file')
beforeEach(() => {
  Element.prototype.scrollIntoView ??= () => {}
  ;(window as any).gw = { request: vi.fn(async () => ({ sessions: [] })), status: async () => ({ state: 'ready' }), onStatus: () => () => {}, onEvent: () => () => {} }
  ;(window as any).shell = { pathForFile: () => '', attachPaths: async () => [], pickAttachments: async () => [], sessionCost: async () => 0, sessionFigures: async () => ({}), modelCatalog: async () => ({ models: [], policy: [] }) }
  ;(window as any).voice = { warm: async () => {}, transcribe: async () => ({ text: '' }) }
  ;(window as any).viewportKeys = { onShortcut: () => () => {} }
  ;(window as any).instances = { select: async (id: string) => ({ ok: true, activeId: id }) }
  clearSessionTabCache()
  resetInstancesStore()
  useElsewhere.setState({ name: '' })
  useChat.setState({ sessionId: null, attachments: [{ name: 'shot.png', path: 'C:/Users/user/shot.png', size: 10, image: true }] as never })
})
afterEach(() => { cleanup(); useElsewhere.setState({ name: '' }); vi.restoreAllMocks() })

describe('an attachment in another machine\'s chat', () => {
  it('is not opened or previewed from this computer', () => {
    useElsewhere.setState({ name: 'laptop' })
    const view = render(<Composer />)
    const before = files().length
    fireEvent.click(view.getByText('shot.png').closest('button')!)
    expect(files()).toHaveLength(before)
    expect(view.container.querySelector('img[src^="hw-file"]')).toBeNull()
  })
  it('still opens on this computer', () => {
    const view = render(<Composer />)
    const before = files().length
    fireEvent.click(view.getByText('shot.png').closest('button')!)
    expect(files()).toHaveLength(before + 1)
  })
})

describe('switching machines', () => {
  it('closes the side conversations of the one left', async () => {
    useTabs.setState(s => ({ tabs: [...s.tabs, { id: 'side', kind: 'chat', sessionId: 'x' } as never] }))
    await useInstances.getState().select('cloud:m-1')
    expect(useTabs.getState().tabs.some(t => t.kind === 'chat')).toBe(false)
  })
})
