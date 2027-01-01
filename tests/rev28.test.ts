import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { collectArtifactsForSession } from '../src/shared/artifacts'
import { extension, isRunnable } from '../src/shared/canvasFiles'
import { loginMatches } from '../src/shared/loginFill'
import { nativeProviderForModel, resolveAuxPinOnly, serialize } from '../src/shared/settings'
import { safePluginKeyPath } from '../src/main/hermesApi'
import { spoken } from '../src/renderer/sessions/exportSession'

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8')

describe('Rev 28 audit remediation pins', () => {
  it('A1: VaultSubpage calls hooks unconditionally before any early return', () => {
    const src = read('src/renderer/settings/DesktopExtraPages.tsx')
    const start = src.indexOf('export function VaultSubpage')
    const end = src.indexOf('export function MemoryProviderConfigCard', start)
    const body = src.slice(start, end)
    const memoIdx = body.indexOf('useMemo(')
    const firstReturn = body.indexOf('if (subpage === \'sources\')')
    expect(memoIdx).toBeGreaterThan(0)
    expect(firstReturn).toBeGreaterThan(memoIdx)
  })

  it('A2: bridgeHost excludes settings tabs from numbered() and state()', () => {
    const src = read('src/renderer/viewport/bridgeHost.ts')
    expect(src).toMatch(/visibleInTag\(tab\.kind\)/)
    expect(src).toMatch(/\.filter\(tab => tab\.kind !== 'settings'\)/)
  })

  it('A3/A4/A5/A7: main process hardens gateway URL, dirty-close prompt, PTY leak cleanup, and upload bounds', () => {
    const http = read('src/main/hermesHttp.ts')
    expect(http).toMatch(/loopback\s*=\s*\(origin:/)
    expect(http).toMatch(/\/api\/env\/reveal/)

    const idx = read('src/main/index.ts')
    expect(idx).toMatch(/dirtyTabCount/)
    expect(idx).toMatch(/Unsaved file edits/)
    expect(idx).toMatch(/tabs:dirty-count/)
    expect(idx).toMatch(/render-process-gone/)

    const term = read('src/main/terminal.ts')
    expect(term).toMatch(/killAllTerminals/)
    expect(term).toMatch(/MAX_TERMINALS/)

    const voice = read('src/main/voice.ts')
    expect(voice).toMatch(/MAX_AUDIO\s*=\s*20\s*\*\s*1024\s*\*\s*1024/)
    expect(voice).toMatch(/audio\\\/\(webm\|ogg\|wav\|mp4\|mpeg\)/)
  })

  it('A6/A8/A10/A15/A16: IPC & renderer lifecycle guards hold', () => {
    const main = read('src/main/settings.ts')
    expect(main).toMatch(/redactConfigTree/)
    expect(main).toMatch(/filterWritableImport/)
    expect(read('src/shared/settings.ts')).toMatch(/PROTECTED_RESET_SECTIONS/)
    expect(main).toMatch(/resetPatch/)
    expect(main).not.toMatch(/ipcMain\.handle\('settings:[^']+',\s*(?:\(_event|\(\)\s*=>)/)

    const ops = read('src/main/ops.ts')
    expect(ops).toMatch(/if \(saving \|\| updating \|\| current\?\.running\)/)
    expect(ops).toMatch(/timeout:\s*15_000/)
    expect(ops).toMatch(/readUpdateCheck\(lines: string\[\], code\?: number \| null\)/)

    const logins = read('src/main/logins.ts')
    expect(logins).toMatch(/renameSync/)

    const chat = read('src/renderer/chat/useChat.ts')
    expect(chat).toMatch(/tagBuilder/)
    expect(chat).toMatch(/unknown command\|unrecognized command/)
    expect(chat).toMatch(/WITHOUT clobbering the session now on screen/)

    const prompt = read('src/renderer/chat/Composer.tsx')
    expect(prompt).toMatch(/setSending\(false\)/)
  })

  it('A11/A12: setting serialization validates booleans, numbers and strings cleanly', () => {
    expect(serialize('boolean', true)).toBe('true')
    expect(serialize('boolean', false)).toBe('false')
    expect(serialize('number', 42)).toBe('42')
    expect(() => serialize('number', Number.NaN)).toThrow()
    expect(serialize('string', 'openai')).toBe('openai')
  })

  it('B1–B14: exact Hermes HTTP & RPC wire contracts match upstream', () => {
    const cap = read('src/renderer/plugins/CapabilitiesTab.tsx')
    expect(cap).toMatch(/pluginToggle\(key,\s*next\)/)
    expect(cap).toMatch(/pluginsAutoUpdateSet\(\{\s*enabled:\s*next\s*\}\)/)
    expect(cap).toMatch(/consent_required|needs_review|blocked/)
    expect(cap).toMatch(/s\.provenance === 'hub'/)
    const api = read('src/main/hermesApi.ts')
    expect(api).toMatch(/\/api\/dashboard\/agent-plugins\/\$\{safeKey\}\/\$\{action\}/)
    expect(api).toMatch(/pluginToggleQueue = serialQueue\(\)/)

    const extra = read('src/renderer/settings/DesktopExtraPages.tsx')
    expect(extra).toMatch(/checkpointsPrune\(\)/)
    expect(extra).toMatch(/oauthStart\(/)
    expect(extra).toMatch(/pollAction\('backup'/)
    expect(read('src/renderer/settings/ProfilesSubpage.tsx')).toMatch(/profileActivate\(name\)/)

    const mem = read('src/renderer/plugins/MemoryTab.tsx')
    expect(mem).toMatch(/query:\s*q/)
    expect(mem).not.toMatch(/new URLSearchParams\(\{\s*q,/)

    const cron = read('src/renderer/cron/CronPanel.tsx')
    expect(cron).toMatch(/res\.error \|\| res\.ok === false/)

    const backendOps = read('src/renderer/backend/ops.ts')
    // Revision 33: the in-place update path is gone; Hermes is updated from Maintenance only (docs/areas/backend-maintenance.md).
    expect(backendOps).not.toMatch(/actionStatus\('hermes-update'\)/)

    const modelPages = read('src/renderer/settings/DesktopModelPages.tsx')
    expect(modelPages).toMatch(/extra_body\.provider\.only/)
    expect(modelPages).toMatch(/Pin mismatch/)
    expect(modelPages).toMatch(/nativeProviderForModel/)

    const mainSettings = read('src/main/settings.ts')
    expect(mainSettings).toMatch(/syncAuxPinAfterModelChange/)
  })

  it('safePluginKeyPath accepts canonical keys and rejects traversal/injection', () => {
    expect(safePluginKeyPath('ponytail')).toBe('ponytail')
    expect(safePluginKeyPath('platforms/sms')).toBe('platforms/sms')
    expect(safePluginKeyPath('video_gen/openai-codex')).toBe('video_gen/openai-codex')
    expect(safePluginKeyPath('/web/brave_free/')).toBe('web/brave_free')
    for (const bad of ['', '   ', '../secret', 'platforms/../sms', 'a\\b', 'a/b?x=1', 'a%2fb', 'a//b']) {
      expect(() => safePluginKeyPath(bad), bad).toThrow()
    }
  })

  it('auto-sync helper maps OpenRouter auxiliary models to exact native first-party pins', () => {
    expect(nativeProviderForModel('openai/gpt-6-luna-pro')).toBe('openai')
    expect(nativeProviderForModel('anthropic/claude-sonnet-5.5')).toBe('anthropic')
    expect(nativeProviderForModel('google/gemini-4-neon')).toBe('google-vertex')
    expect(nativeProviderForModel('qwen/qwen3.8-flash')).toBe('alibaba')
    expect(nativeProviderForModel('x-ai/grok-4.7')).toBe('xai')
    expect(nativeProviderForModel('local-model')).toBeNull()
    expect(resolveAuxPinOnly('openai/gpt-6-luna-pro', { 'openai/gpt-6-luna-pro': { only: ['openai'] } })).toEqual(['openai'])
    expect(resolveAuxPinOnly('anthropic/claude-sonnet-5.5')).toEqual(['anthropic'])
    expect(resolveAuxPinOnly('')).toBeNull()
  })

  it('D7: runnable extension guard strips trailing dots/spaces and blocks Office macro & shortcut files', () => {
    expect(extension('payload.exe.')).toBe('exe')
    expect(extension('payload.exe   ')).toBe('exe')
    for (const f of ['a.exe', 'a.exe.', 'b.url', 'c.msc', 'd.chm', 'e.docm', 'f.xlsm', 'g.pptm', 'h.hta', 'i.scr']) {
      expect(isRunnable(f)).toBe(true)
    }
    expect(isRunnable('report.pdf')).toBe(false)
    expect(isRunnable('notes.md')).toBe(false)
  })

  it('D8: artifact collector skips placeholder ellipsis URLs', () => {
    const items = collectArtifactsForSession(
      { id: 's1', title: 'Test' },
      [{ role: 'assistant', content: 'Use https://.../v1 and https://real.example.org/docs/guide.pdf' }]
    )
    expect(items.some(a => a.value.includes('...'))).toBe(false)
    expect(items.some(a => a.value === 'https://real.example.org/docs/guide.pdf')).toBe(true)
  })

  it('D10: loginMatches allows subdomains of normal domains but blocks multi-tenant hosting suffixes', () => {
    expect(loginMatches('example.com', 'https://mail.example.com/')).toBe(true)
    expect(loginMatches('vercel.app', 'https://evil.vercel.app/')).toBe(false)
    expect(loginMatches('github.io', 'https://attacker.github.io/')).toBe(false)
    expect(loginMatches('my-app.vercel.app', 'https://my-app.vercel.app/login')).toBe(true)
  })

  it('C17: spoken() excludes gateway-injected display_kind rows on user role too', () => {
    const rows = [
      { role: 'user', text: 'Real question' },
      { role: 'user', text: '[SUBAGENT COMPLETE]', display_kind: 'subagent_complete' },
      { role: 'assistant', text: 'Real reply' }
    ] as any
    expect(spoken(rows)).toHaveLength(2)
  })

  it('E1/E2/E3/E4: security hardening pins (file-size cap, Hermes home read-only, CSP font-src, external install confirm, token stripping)', () => {
    const files = read('src/main/files.ts')
    expect(files).toMatch(/MAX_BYTES\s*=\s*5\s*\*\s*1024\s*\*\s*1024/)
    expect(files).toMatch(/isInsideHermesHome/)
    expect(files).toMatch(/assertSafeLocalPath/)

    const html = read('src/renderer/index.html')
    expect(html).toMatch(/font-src 'self' data:/)

    const http = read('src/main/hermesHttp.ts')
    expect(http).toMatch(/sanitizeDetail/)

    const cap = read('src/renderer/plugins/CapabilitiesTab.tsx')
    expect(cap).toMatch(/twoClick\.confirm\(`ext:/)
    // Revision 34: the local-command question moved from the window to main's own dialog (tests/rev34-M.test.ts).
    expect(read('src/main/hermesApi.ts')).toMatch(/if \(line && !\(await confirmCommand\(line\)\)\) return/)
  })

  it('F1/F2/F9/F13/G1/G5: visual, accessibility, and performance hygiene pins', () => {
    const css = read('src/renderer/styles/base.css')
    expect(css).toMatch(/text-wrap:\s*pretty/)
    expect(css).toMatch(/prefers-reduced-motion:\s*reduce/)

    const tokens = read('src/renderer/styles/tokens.css')
    expect(tokens).toMatch(/--tx3-c:\s*0\.735/)
    expect(tokens).toMatch(/--n1-c:\s*0\.665/)

    const orb = read('src/renderer/context/Orb.tsx')
    expect(orb).toMatch(/document\.hidden/)
    expect(orb).toMatch(/visibilitychange/)

    const banner = read('src/renderer/shell/ConnectionBanner.tsx')
    expect(banner).toMatch(/useGatewayStatus/)

    const tabsUsingDirect = [
      'src/renderer/viewport/ArtifactsTab.tsx',
      'src/renderer/plugins/CapabilitiesTab.tsx',
      'src/renderer/plugins/MemoryTab.tsx',
      'src/renderer/plugins/MemoryWikiTab.tsx',
      'src/renderer/plugins/SecurityTab.tsx',
      'src/renderer/plugins/ObsidianTab.tsx',
      'src/renderer/settings/SettingsTab.tsx'
    ]
    for (const f of tabsUsingDirect) {
      expect(read(f)).not.toMatch(/window\.gw\.onStatus/)
    }
  })
})