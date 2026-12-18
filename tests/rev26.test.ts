import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { looksBinary, readForEdit, writeEdited } from '../src/main/files'
import { EMPTY_TURN, reduceTurn } from '../src/renderer/chat/reduceTurn'
import { toMarkdown } from '../src/renderer/sessions/exportSession'
import { groupSessions } from '../src/renderer/sessions/groupSessions'
import { mutation } from '../src/renderer/sessions/rowActions'
import { notificationsEnabled } from '../src/renderer/shell/notifications'
import { decodeMediaUrl, mediaUrl } from '../src/shared/canvasFiles'
import { buildFields, writableKey } from '../src/shared/settings'

describe('rev 26 audit fixes', () => {
  const dirs: string[] = []
  afterEach(async () => {
    for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true })
  })

  it('strips [workstation-ui: ...] tags when exporting/copying Markdown', () => {
    const md = toMarkdown([
      { role: 'user', text: 'Summarize this\n\n[workstation-ui: surface=hermes-workstation. In view: tab 1.\n  1 graph "Graph"]' },
      { role: 'assistant', text: 'Here is the summary.' }
    ])
    expect(md).toContain('Summarize this')
    expect(md).not.toContain('[workstation-ui:')
    expect(md).toContain('Here is the summary.')
  })

  it('respects the Settings -> Notifications toggle in localStorage', () => {
    const store = new Map<string, string>()
    const orig = (globalThis as any).localStorage
    ;(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null }
    try {
      expect(notificationsEnabled()).toBe(true)
      store.set('hermes-workstation:v1:notify', 'off')
      expect(notificationsEnabled()).toBe(false)
      store.set('hermes-workstation:v1:notify', 'on')
      expect(notificationsEnabled()).toBe(true)
    } finally {
      ;(globalThis as any).localStorage = orig
    }
  })

  it('matches untitled sessions by preview, model and session_id in sidebar search', () => {
    const now = 1_800_000_000
    const rows = [
      { session_id: 's-alpha-99', title: '', preview: 'Check staging deployment logs', source: 'gui', model: 'anthropic/claude-fable-5.2', message_count: 2, running: false, started_at: now - 60 }
    ]
    expect(groupSessions(rows, now, { query: 'staging' })[0]?.rows).toHaveLength(1)
    expect(groupSessions(rows, now, { query: 'fable' })[0]?.rows).toHaveLength(1)
    expect(groupSessions(rows, now, { query: 's-alpha-99' })[0]?.rows).toHaveLength(1)
    expect(groupSessions(rows, now, { query: 'unrelated' })).toHaveLength(0)
  })

  it('encodes and decodes hw-file:// local media URLs safely', () => {
    const raw = 'C:\\Users\\user\\My Files\\chart #2.png'
    const encoded = mediaUrl(raw)
    expect(encoded).toBe('hw-file://local/C:/Users/user/My%20Files/chart%20%232.png')
    expect(decodeMediaUrl(encoded)).toBe('C:/Users/user/My Files/chart #2.png')
    expect(decodeMediaUrl('hw-file://evil/C:/a.png')).toBeNull()
    expect(decodeMediaUrl('https://example.com/a.png')).toBeNull()
  })

  it('detects NUL-byte binaries and normalizes Windows slash variants in file editor', async () => {
    expect(looksBinary(Buffer.from('hello world', 'utf8'))).toBe(false)
    expect(looksBinary(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]))).toBe(true)
    const dir = await mkdtemp(join(tmpdir(), 'hw-files-'))
    dirs.push(dir)
    const binPath = join(dir, 'sample.custom')
    await writeFile(binPath, Buffer.from([1, 2, 0, 4]))
    await expect(readForEdit(binPath)).rejects.toThrow(/binary/i)

    const txtPath = join(dir, 'note.txt')
    await writeFile(txtPath, 'v1', 'utf8')
    await readForEdit(txtPath.replace(/\\/g, '/'))
    await expect(writeEdited(txtPath.replace(/\//g, '\\'), 'v2')).resolves.toHaveProperty('mtimeMs')
  })

  it('reduces clarify_batch requests and settlements cleanly', () => {
    const withPrompt = reduceTurn(EMPTY_TURN, {
      type: 'clarify_batch.request',
      payload: {
        request_id: 'req-42',
        questions: [
          { qid: 'q1', question: 'Target?', choices: ['dev', 'prod'], multi_select: false },
          { qid: 'q2', question: 'Flags?', choices: ['a', 'b'], multi_select: true }
        ]
      }
    })
    expect(withPrompt.prompt?.kind).toBe('clarify_batch')
    expect(withPrompt.prompt?.promptId).toBe('req-42')
    expect(withPrompt.prompt?.questions).toHaveLength(2)
    expect(withPrompt.prompt?.questions?.[1].multiSelect).toBe(true)

    const cleared = reduceTurn(withPrompt, { type: 'clarify_batch.settled' })
    expect(cleared.prompt).toBeNull()
  })

  it('exposes stt.provider enum and unarchive session mutation', () => {
    const fields = buildFields({}, {}, { stt: { provider: 'openai' } })
    const stt = fields.find(f => f.key === 'stt.provider')!
    expect(stt).toMatchObject({ known: true, type: 'select', value: 'openai' })
    expect(stt.options).toEqual(['local', 'groq', 'openai', 'nous', 'mistral', 'xai', 'elevenlabs', 'deepinfra', 'gemini'])
    expect(writableKey('stt.provider', fields)).toBe(true)
    expect(mutation('unarchive')).toEqual({ operation: 'archive', payload: { archived: false } })
  })
})
