import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildFields, cannotReset, envPage, filterWritableImport, keyHint, resetPatch, safeSegment, storedKey } from '../src/shared/settings'

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8')

const schema = {
  model: { type: 'string' }, model_context_length: { type: 'number' },
  'approvals.mode': { type: 'select', options: ['off', 'smart'] }, command_allowlist: { type: 'list' }, toolsets: { type: 'list' },
  'agent.max_turns': { type: 'number' }, 'display.show_reasoning': { type: 'boolean' }, 'tts.openai.api_key': { type: 'string' }
}
const defaults = {
  model: '', approvals: { mode: 'smart' }, command_allowlist: [], toolsets: ['hermes-cli'],
  agent: { max_turns: 90 }, display: { show_reasoning: false }, tts: { openai: { api_key: '' } }, _config_version: 30
}
const config = { model: { default: 'a/b', provider: 'openrouter', context_length: 200000 }, approvals: { mode: 'off' }, command_allowlist: ['ls'] }
const fields = buildFields(schema, defaults, config)

describe('audit 33 lane D: settings', () => {
  it('D2: reset-all writes only described, non-protected settings of the right type', () => {
    const patch = resetPatch(defaults, fields)
    expect(patch).toEqual({ agent: { max_turns: 90 }, display: { show_reasoning: false } })
    for (const kept of ['approvals', 'command_allowlist', 'toolsets', 'model', 'tts', '_config_version']) expect(patch).not.toHaveProperty(kept)
  })

  it('D1: a model row or a section holding sub-keys cannot be reset', () => {
    expect(cannotReset('model', fields)).toBe(true)
    expect(cannotReset('model', [])).toBe(true)
    expect(cannotReset('agent.max_turns', fields)).toBe(false)
    expect(cannotReset('approvals', fields)).toBe(true)
  })

  it('D6: the context length row reads model.context_length, lists it once, and unsets it there', () => {
    expect(fields.find(f => f.key === 'model_context_length')).toMatchObject({ value: 200000, changed: true })
    expect(fields.some(f => f.key === 'model.context_length')).toBe(false)
    expect(storedKey('model_context_length')).toBe('model.context_length')
    expect(storedKey('agent.max_turns')).toBe('agent.max_turns')
    expect(cannotReset('model_context_length', fields)).toBe(false)
  })

  it('D5: a key preview is cut to its last four characters, or to nothing', () => {
    expect(keyHint('«redacted:sk-p...7890»')).toBe('…7890')
    expect(keyHint('sk-p...7890')).toBe('…7890')
    expect(keyHint('«redacted:***»')).toBeNull()
    expect(keyHint('***')).toBeNull()
    expect(keyHint(null)).toBeNull()
    expect(keyHint('${OPENAI_API_KEY}')).toBe('${OPENAI_API_KEY}')
    expect(String(keyHint('«redacted:sk-p...7890»'))).not.toContain('sk-p')
  })

  it('D15: an import skips a value of the wrong type and counts it', () => {
    const { safe, skipped } = filterWritableImport({ agent: { max_turns: 'ten' }, display: { show_reasoning: true }, approvals: { mode: 'smart' } }, fields)
    expect(safe).toEqual({ display: { show_reasoning: true }, approvals: { mode: 'smart' } })
    expect(skipped).toBe(1)
  })

  it('D16: an id that walks the path is refused', () => {
    for (const bad of ['', '.', '..', 'a/b', 'a\\b']) expect(() => safeSegment(bad), bad).toThrow()
    expect(safeSegment('custom:my endpoint')).toBe('custom%3Amy%20endpoint')
  })

  it('D10: search offers Edit only for keys a page lists', () => {
    expect(envPage({ category: 'provider' })).toEqual({ page: 'providers', subpage: 'keys' })
    expect(envPage({ category: 'tool' })).toEqual({ page: 'keys', subpage: 'tools' })
    expect(envPage({ category: 'setting' })).toEqual({ page: 'keys', subpage: 'settings' })
    expect(envPage({ category: 'tool', channel_managed: true })).toBeNull()
    expect(envPage({ category: 'other' })).toBeNull()
  })

  it('main pins: D8 note not failure, D9 memory route, D16 sender check, D1 refusal, D5 masks', () => {
    const main = read('src/main/settings.ts')
    expect(main).toMatch(/syncAuxPinNote/)
    expect(main).not.toMatch(/if \(auxMatch\) await syncAuxPinAfterModelChange/)
    expect(main).toMatch(/key === 'memory\.provider'[^\n]*\/api\/memory\/provider/)
    expect(main).toMatch(/ipcMain\.handle\('about:info', event => \{\s*fromWindow\(event\)/)
    expect(main).toMatch(/cannotReset\(key, fields\)/)
    expect(main).toMatch(/unsetArgv\(storedKey\(key\)\)/)
    expect(main).toMatch(/redacted_value = keyHint/)
    expect(main).toMatch(/api_key_preview = keyHint/)
    expect(main).not.toMatch(/encodeURIComponent\(String\(/)
  })

  it('window pins: D4 is_current, D11 curator errors, D13 sessions, D14 total, D10 refresh, lint cats', () => {
    const extra = read('src/renderer/settings/DesktopExtraPages.tsx')
    expect(extra).toMatch(/Boolean\(ep\.is_current\)/)
    expect(extra).not.toMatch(/ep\.active/)
    expect(extra).toMatch(/setProblem\(ipcMessage\(err\)\)/)
    expect(extra).toMatch(/showing \$\{archived\.length\} of \$\{archivedTotal\}/)
    const toolsKeys = extra.slice(extra.indexOf('export function ToolsKeysSubpage'), extra.indexOf('export function VaultSubpage'))
    expect(toolsKeys.indexOf('const cats')).toBeGreaterThan(toolsKeys.indexOf('useMemo('))
    const tab = read('src/renderer/settings/SettingsTab.tsx')
    expect(tab).toMatch(/activeNav\.id === 'sessions' && activeSubpage === 'default-directory'/)
    expect(tab).toMatch(/\[gateway,.*searching\]/)
    expect(tab).toMatch(/envPage\(info\) &&/)
    expect(tab).toMatch(/Kept as they are: models and routing/)
    const row = read('src/renderer/settings/SettingRow.tsx')
    expect(row).toMatch(/!cannotReset\(field\.key, fields\)/)
    expect(row).not.toMatch(/change it in config\.yaml/i)
  })
})
