// @vitest-environment jsdom
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isPeerNoiseSession, parseControlAuditLines, parsePeerEnvelope, peerDisplayTitle } from '../src/shared/peerJobs'
import { readPeerControlAudit } from '../src/main/stats'
import { createLanAdapter, type DiscoveredRecord } from '../src/main/instances'
import type { GatewayHost } from '../src/main/gateway'
import { groupSessions, peerJobRows, rowLabel, type SessionRow } from '../src/renderer/sessions/groupSessions'

const NOW = new Date(2026, 11, 23, 12, 0, 0).getTime() / 1000
const row = (id: string, extra: Partial<SessionRow> = {}): SessionRow => ({
  session_id: id,
  title: '',
  source: 'local',
  model: 'google/gemini-4-hydrogen',
  message_count: 5,
  running: false,
  pinned: false,
  started_at: NOW - 120,
  last_active_at: NOW - 60,
  ...extra
})

const flush = async () => {
  for (let i = 0; i < 12; i += 1) await Promise.resolve()
}

const servers: Array<ReturnType<typeof createServer>> = []
const tempDirs: string[] = []

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  vi.resetModules()
  const w = window as any
  delete w.gw
  delete w.shell
  delete w.instances
  delete w.viewportKeys
  delete w.project
  for (const s of servers.splice(0)) {
    await new Promise<void>(resolve => s.close(() => resolve()))
  }
  for (const d of tempDirs.splice(0)) {
    rmSync(d, { recursive: true, force: true })
  }
})

describe('peerJobs shared parsing & noise filter', () => {
  it('extracts from=<name> and strips full or truncated PEERLINK envelopes', () => {
    const full = '[PEERLINK v1 | from=cloud-box | to=desk-pc | thread=t1 | seq=1 | kind=TASK]\nAutomated message from another of the user\'s Hermes instances; no human is waiting on your side. Load skill hermes-peer-bridge and follow its Receiving section. Do the work in this turn. Your final reply returns to the sender by itself: start it with STATUS: DONE, NEED-INFO, NEED-USER, WORKING or REFUSED, and do not send a separate message to answer. The sender sees your progress live and may steer this turn.\n\nFix Workstation peer list'
    expect(parsePeerEnvelope(full)).toEqual({ from: 'cloud-box', kind: 'TASK', body: 'Fix Workstation peer list' })

    const cut60 = '[PEERLINK v1 | from=cloud-box | to=desk-pc | thread=hermes-'
    expect(parsePeerEnvelope(cut60)).toEqual({ from: 'cloud-box', body: '' })
    expect(peerDisplayTitle({ title: '', preview: cut60 })).toBe('Job from cloud-box')
    expect(peerDisplayTitle({ title: '', firstMessage: full })).toBe('Fix Workstation peer list')

    const legacy = 'Sent by Cloud-Box. the user approved from mobile, verbatim: ok'
    expect(parsePeerEnvelope(legacy)).toEqual({ from: 'cloud-box', body: 'the user approved from mobile, verbatim: ok' })
  })

  it('filters health checks and benchmark pings while keeping real peer jobs', () => {
    expect(isPeerNoiseSession({ title: 'Liveness check for Desk-PC', preview: 'Liveness check. Reply with exactly: STATUS: DONE' })).toBe(true)
    expect(isPeerNoiseSession({ title: 'Run 40 second sleep timing test', preview: '[PEERLINK v1 | from=cloud-box | kind=ASK]' })).toBe(true)
    expect(isPeerNoiseSession({ title: 'Run sleep 12 in terminal', preview: 'Harmless test. Use the terminal tool to run: sleep 12' })).toBe(true)
    expect(isPeerNoiseSession({ title: 'Ping', kind: 'PING' })).toBe(true)

    expect(isPeerNoiseSession({ title: 'Fix Workstation app peer chat alignment', preview: '[PEERLINK v1 | from=cloud-box | kind=TASK]' })).toBe(false)
    expect(isPeerNoiseSession({
      title: 'Fix Workstation app peer chat alignment',
      firstMessage: '[PEERLINK v1 | from=cloud-box | kind=TASK]\n\nStep 3 of the build: Workstation app changes.\n' + 'x'.repeat(260) + '\nHealth checks and benchmark pings should not clutter it.'
    })).toBe(false)
    expect(isPeerNoiseSession({ title: 'Verify and approve workstation sync prompt', preview: 'Sent by Cloud-Box.' })).toBe(false)
  })
})

describe('control-audit.jsonl reader (Item 4)', () => {
  it('maps newest non-refused steer/respond entries and skips refused or malformed lines', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'peer-audit-'))
    tempDirs.push(dir)
    const file = join(dir, 'control-audit.jsonl')
    writeFileSync(
      file,
      [
        JSON.stringify({ ts: '2026-12-23T12:28:23Z', action: 'steer', session_id: 's1', from: 'cloud-box', result: 'queued' }),
        JSON.stringify({ ts: '2026-12-23T12:28:53Z', action: 'respond', session_id: 's1', from: 'cloud-box', result: 'resolved' }),
        JSON.stringify({ ts: '2026-12-23T12:29:10Z', action: 'steer', session_id: 's2', from: 'cloud-box', result: 'queued' }),
        JSON.stringify({ ts: '2026-12-23T12:30:00Z', action: 'respond', session_id: 's2', from: 'other', result: 'refused' }),
        '{not-json'
      ].join('\n'),
      'utf8'
    )
    const parsed = await readPeerControlAudit(file)
    expect(parsed.s1.label).toBe('Answered by cloud-box')
    expect(parsed.s2.label).toBe('Steered by cloud-box')
    expect(parseControlAuditLines('')).toEqual({})
  })
})

describe('groupSessions & Sidebar Peer jobs + Ask in chat + LAN no-plugin notice', () => {
  it('keeps api_server jobs out of personal groups and formats peer titles cleanly', () => {
    const rows: SessionRow[] = [
      row('local-1', { title: 'My personal session', source: 'local' }),
      row('run_real', { source: 'api_server', title: '', preview: '[PEERLINK v1 | from=cloud-box | to=desk-pc | thread=t]', peerFrom: 'cloud-box', peerBody: '[PEERLINK v1 | from=cloud-box]\n\nSync vault notes' }),
      row('run_ping', { source: 'api_server', title: 'Liveness check for Desk-PC', peerNoise: true })
    ]
    const groups = groupSessions(rows, NOW)
    expect(groups.flatMap(g => g.rows.map(r => r.session_id))).toEqual(['local-1'])
    const peers = peerJobRows(rows)
    expect(peers.map(r => r.session_id)).toEqual(['run_real'])
    expect(rowLabel(peers[0])).toBe('Sync vault notes')
  })

  it('renders Peer jobs collapsed by default below user sessions, surfaces waiting Needs you jobs, supports Ask in chat, and shows no-plugin notice on LAN', async () => {
    const w = window as any
    w.gw = {
      request: async (method: string, params: any) => {
        if (method === 'session.list' && params?.scope === 'stored') return { sessions: [row('local-1', { title: 'My Chat' })] }
        if (method === 'session.list') return { sessions: [row('run_wait', { source: 'api_server', title: 'Waiting Peer Job', running: true, peerFrom: 'cloud-box' })] }
        if (method === 'delegation.status') return { active: [] }
        if (method === 'cron.manage') return { jobs: [] }
        return {}
      },
      onEvent: () => () => {},
      onStatus: () => () => {}
    }
    w.shell = {
      sessionCosts: vi.fn().mockResolvedValue({}),
      peerSessions: vi.fn().mockResolvedValue({
        sessions: [
          row('run_done', { source: 'api_server', title: 'Finished Peer Job', peerFrom: 'cloud-box', started_at: NOW - 600, last_active_at: NOW - 300 }),
          row('run_noise', { source: 'api_server', title: 'Liveness check for Desk-PC', peerNoise: true })
        ],
        meta: {
          run_wait: { from: 'cloud-box', firstBody: 'Waiting Peer Job', isNoise: false },
          run_done: { from: 'cloud-box', firstBody: 'Finished Peer Job', isNoise: false },
          run_noise: { from: 'cloud-box', firstBody: 'Liveness check', isNoise: true }
        }
      }),
      peerAudit: vi.fn().mockResolvedValue({
        'local-1': { action: 'respond', from: 'cloud-box', label: 'Answered by cloud-box', ts: '2026-12-23T12:28:53Z' }
      })
    }
    w.instances = {
      list: vi.fn().mockResolvedValue({
        activeId: 'local',
        instances: [
          { id: 'local', name: 'This device', kind: 'local', state: 'online', detail: 'Local workstation' },
          { id: 'lan:laptop', name: 'LAPTOP-01', kind: 'lan', state: 'online', detail: 'Home network · laptop', peerControl: false }
        ]
      }),
      select: vi.fn().mockResolvedValue({ ok: true, activeId: 'local' }),
      wake: vi.fn(),
      quickSend: vi.fn(),
      onChanged: () => () => {}
    }
    w.viewportKeys = { onShortcut: () => () => {} }
    w.project = { status: vi.fn().mockResolvedValue({ repo: false, error: '', none: true }) }

    const { useWatch } = await import('../src/renderer/sessions/watch')
    const { EMPTY_TURN } = await import('../src/renderer/chat/reduceTurn')
    useWatch.setState({
      turns: {
        run_wait: { ...EMPTY_TURN, busy: true, prompt: { kind: 'approval', promptId: 'p1', generation: 1, command: 'write AGENTS.md', choices: ['once', 'deny'] } }
      }
    })
    const { useSessions } = await import('../src/renderer/sessions/useSessions')
    const { Sidebar } = await import('../src/renderer/sessions/Sidebar')

    const { container } = render(<Sidebar />)
    await act(async () => { await useSessions.getState().load(); await flush() })

    // User's own session comes before Peer jobs.
    const textOrder = container.textContent ?? ''
    expect(textOrder.indexOf('My Chat')).toBeGreaterThan(-1)
    expect(textOrder.indexOf('Peer jobs')).toBeGreaterThan(textOrder.indexOf('My Chat'))

    // Collapsed by default, finished peer job is hidden, waiting job + Needs you alert mark show, noise job is excluded.
    const toggle = container.querySelector('[data-peer-jobs-toggle]') as HTMLButtonElement
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.querySelector('[data-dot="alert"]')).toBeTruthy()
    expect(container.querySelector('[data-session="run_wait"] [data-dot="alert"]')).toBeTruthy()
    expect(container.querySelector('[data-session="run_done"]')).toBeNull()
    expect(container.querySelector('[data-session="run_noise"]')).toBeNull()

    // Right-click Peer jobs header shows Ask in chat and dispatches hw:compose.
    const composed: string[] = []
    const onCompose = (e: Event) => composed.push((e as CustomEvent).detail.text)
    window.addEventListener('hw:compose', onCompose)
    fireEvent.contextMenu(toggle, { clientX: 50, clientY: 120 })
    const askHeader = screen.getByRole('menuitem', { name: 'Ask in chat' })
    fireEvent.click(askHeader)
    expect(composed.at(-1)).toContain('Peer jobs')

    // Expanding shows finished peer job with origin + right-click row Ask in chat.
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const doneRow = container.querySelector('[data-session="run_done"]') as HTMLElement
    expect(doneRow).toBeTruthy()
    expect(doneRow.textContent).toContain('cloud-box')
    fireEvent.contextMenu(doneRow, { clientX: 60, clientY: 160 })
    const askRowBtn = screen.getByRole('menuitem', { name: 'Ask in chat' })
    fireEvent.click(askRowBtn)
    expect(composed.at(-1)).toContain('Finished Peer Job')
    window.removeEventListener('hw:compose', onCompose)

    // When active instance is a LAN peer without peerlink-control, plain notice appears in the sidebar.
    const { useInstances } = await import('../src/renderer/sessions/useInstances')
    act(() => {
      useInstances.getState().applySnapshot({
        activeId: 'lan:laptop',
        instances: [
          { id: 'local', name: 'This device', kind: 'local', state: 'online', detail: 'Local workstation' },
          { id: 'lan:laptop', name: 'LAPTOP-01', kind: 'lan', state: 'online', detail: 'Home network · laptop', peerControl: false }
        ]
      })
    })
    const lanNotice = container.querySelector('[data-lan-no-plugin]')
    expect(lanNotice?.textContent).toContain('Answer prompts directly on LAPTOP-01')
  })

  it('renders Answered by / Steered by line inside Transcript', async () => {
    const w = window as any
    w.gw = { request: vi.fn().mockResolvedValue({}), onEvent: () => () => {}, onStatus: () => () => {} }
    w.shell = {
      sessionCost: vi.fn().mockResolvedValue(null),
      sessionCostBreakdown: vi.fn().mockResolvedValue(null),
      sessionFigures: vi.fn().mockResolvedValue({}),
      sessionFiles: vi.fn().mockResolvedValue({ uploaded: [], generated: [], maxRowId: 0, maxTimestamp: 0 }),
      peerAudit: vi.fn().mockResolvedValue({
        'local-abc': { action: 'respond', from: 'cloud-box', label: 'Answered by cloud-box', ts: '2026-12-23T12:28:53Z' }
      })
    }
    const { useSessions } = await import('../src/renderer/sessions/useSessions')
    const { useChat } = await import('../src/renderer/chat/useChat')
    useSessions.setState({
      peerAudit: {
        'local-abc': { action: 'respond', from: 'cloud-box', label: 'Answered by cloud-box', ts: '2026-12-23T12:28:53Z' }
      }
    })
    useChat.setState({
      sessionId: 'local-abc',
      loading: false,
      rows: [{ role: 'user', text: 'hi', row_id: 1 }, { role: 'assistant', text: 'hello', row_id: 2 }]
    })
    const { Transcript } = await import('../src/renderer/chat/Transcript')
    const { container } = render(<Transcript />)
    await act(async () => { await flush() })
    expect(container.querySelector('[data-peer-audit]')?.textContent).toBe('Answered by cloud-box')
  })
})

describe('createLanAdapter against a local HTTP stand-in (Item 3)', () => {
  async function startStandIn(opts: { withPlugin: boolean }) {
    const calls: Array<{ method: string; url: string; body?: any }> = []
    let promptOpen = true
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const url = req.url ?? '/'
      const chunks: Buffer[] = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        const body = raw.trim() ? (() => { try { return JSON.parse(raw) } catch { return raw } })() : undefined
        calls.push({ method: req.method ?? 'GET', url, body })
        if (req.headers.authorization !== 'Bearer secret-token') {
          res.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'unauthorized' }))
          return
        }
        if (url.startsWith('/api/sessions?limit=1')) {
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [] }))
          return
        }
        if (url === '/api/peerlink/v1/state') {
          if (!opts.withPlugin) {
            res.writeHead(404, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'not found' }))
            return
          }
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
            object: 'peerlink.state',
            plugin: '1.0.0',
            cursor: promptOpen ? 'c1' : 'c2',
            sessions: [{
              session_id: 'lap-1',
              title: 'Laptop build job',
              source: 'local',
              model: 'gemini',
              state: promptOpen ? 'waiting' : 'running',
              generation: 7,
              prompts: promptOpen ? [{
                kind: 'approval',
                prompt_id: 'pr-1',
                execution_generation: 7,
                command: 'write C:/scratch/AGENTS.md',
                description: 'Approve AGENTS.md write',
                choices: ['once', 'always', 'deny']
              }] : []
            }]
          }))
          return
        }
        if (url === '/api/peerlink/v1/sessions/lap-1/respond' && req.method === 'POST') {
          if (!opts.withPlugin) {
            res.writeHead(404, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'not found' }))
            return
          }
          promptOpen = false
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ object: 'peerlink.action', action: 'respond', status: 'resolved', prompt_id: body?.prompt_id }))
          return
        }
        if (url === '/api/sessions/lap-1') {
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ session: { id: 'lap-1', model: 'gemini' } }))
          return
        }
        if (url === '/api/sessions/lap-1/chat/stream' && req.method === 'POST') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' })
          res.write(`event: approval.request\ndata: ${JSON.stringify({ prompt_id: 'sse-1', command: 'rm -rf foo', description: 'Confirm', choices: ['once', 'deny'] })}\n\n`)
          res.write(`event: assistant.completed\ndata: ${JSON.stringify({ content: 'done' })}\n\n`)
          res.end()
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [] }))
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    servers.push(server)
    const addr = server.address() as { port: number }
    return { baseUrl: `http://127.0.0.1:${addr.port}`, calls }
  }

  it('uses peerlink-control /state for live list and /respond for answers when plugin exists', async () => {
    const { baseUrl, calls } = await startStandIn({ withPlugin: true })
    const events: any[] = []
    let readyResolve!: () => void
    const ready = new Promise<void>(r => { readyResolve = r })
    const rec: Extract<DiscoveredRecord, { kind: 'lan' }> = {
      kind: 'lan', id: 'lan:laptop', name: 'LAPTOP-01', peerName: 'laptop',
      url: baseUrl, envKey: 'HERMES_PEER_LAPTOP_KEY', detail: 'Home network', reachable: true
    }
    const host = {
      emitRemoteStatus: () => {},
      emitRemoteEvent: (_id: string, ev: any) => {
        events.push(ev)
        if (ev.type === 'gateway.ready') readyResolve()
      }
    } as unknown as GatewayHost

    const adapter = createLanAdapter(rec, host, () => {}, undefined, {
      resolveKey: async () => 'secret-token',
      pollWaitS: 0
    })
    await ready
    expect(rec.peerControl).toBe(true)

    const live = await adapter.request('session.list', { limit: 50, picker: true }) as any
    expect(live.sessions).toHaveLength(1)
    expect(live.sessions[0]).toMatchObject({ session_id: 'lap-1', running: true, title: 'Laptop build job' })

    const resumed = await adapter.request('session.resume', { session_id: 'lap-1', omit_messages: true }) as any
    expect(resumed.running).toBe(true)
    expect(resumed.execution_generation).toBe(7)
    expect(resumed.prompts).toHaveLength(1)
    expect(resumed.prompts[0].choices).toEqual(['once', 'deny'])

    // Respond via gateway.respondRequest (prompt_id registered from /state)
    const ok = await adapter.respondRequest('pr-1', { choice: 'once' })
    expect(ok).toBe(true)
    const post = calls.find(c => c.url === '/api/peerlink/v1/sessions/lap-1/respond')
    expect(post?.body).toMatchObject({ prompt_id: 'pr-1', generation: 7, choice: 'once' })
    expect(typeof post?.body?.authorized_by).toBe('string')
    expect(events.some(e => e.type === 'request.cancel' && e.payload?.id === 'pr-1')).toBe(true)
    adapter.dispose()
  })

  it('keeps legacy behavior without peerlink-control and emits plain UI notice instead of mapping approval.request', async () => {
    const { baseUrl } = await startStandIn({ withPlugin: false })
    const events: any[] = []
    let readyResolve!: () => void
    const ready = new Promise<void>(r => { readyResolve = r })
    let completedResolve!: () => void
    const completed = new Promise<void>(r => { completedResolve = r })
    const rec: Extract<DiscoveredRecord, { kind: 'lan' }> = {
      kind: 'lan', id: 'lan:laptop', name: 'LAPTOP-01', peerName: 'laptop',
      url: baseUrl, envKey: 'HERMES_PEER_LAPTOP_KEY', detail: 'Home network', reachable: true
    }
    const host = {
      emitRemoteStatus: () => {},
      emitRemoteEvent: (_id: string, ev: any) => {
        events.push(ev)
        if (ev.type === 'gateway.ready') readyResolve()
        if (ev.type === 'message.complete') completedResolve()
      }
    } as unknown as GatewayHost

    const adapter = createLanAdapter(rec, host, () => {}, undefined, {
      resolveKey: async () => 'secret-token',
      pollWaitS: 0
    })
    await ready
    expect(rec.peerControl).toBe(false)

    const live = await adapter.request('session.list', { limit: 50, picker: true }) as any
    expect(live).toEqual({ sessions: [] })
    expect(await adapter.respondRequest('pr-1', { choice: 'once' })).toBe(false)
    await expect(adapter.request('approval.respond', { session_id: 'lap-1', prompt_id: 'pr-1', choice: 'once' })).rejects.toThrow(/directly on LAPTOP-01/)

    await adapter.request('prompt.submit', { session_id: 'lap-1', text: 'go' })
    await completed
    expect(events.some(e => e.type === 'approval.request')).toBe(false)
    expect(events.some(e => e.type === 'shell.unsupported_request' && e.payload?.peerName === 'LAPTOP-01')).toBe(true)
    adapter.dispose()
  })
})
