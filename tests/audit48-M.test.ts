// @vitest-environment jsdom
// Revision 48, the parent's own fixes after the reviewers read the fix round: ordinary field names are not secrets, code runs
// in a page whose policy forbids eval, a failed fire reads as text, the bridge does not read a file again to learn whose it is.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { evalRefused, evalScript, inlineEvalScript, lookScript, runPageCode } from '../src/renderer/viewport/pageScripts'
import { inlineConsoleScript } from '../src/renderer/viewport/pageConsole'
import { isSecretField } from '../src/shared/workflowRecord'
import { cronProblem, statusTone, type CronJob } from '../src/renderer/cron/cronLogic'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const run = (script: string) => (0, eval)(script)
const read = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8')

describe('secret field names are whole words (reviewers R1b-1, R3-1)', () => {
  beforeEach(() => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ width: 10, height: 10, top: 0, bottom: 10, left: 0, right: 10, x: 0, y: 0, toJSON: () => ({}) } as DOMRect)
    const real = window.getComputedStyle.bind(window)
    globalThis.getComputedStyle = ((el: Element) => { const own = real(el); return { visibility: own.visibility, display: own.display, webkitTextSecurity: 'none' } }) as unknown as typeof getComputedStyle
  })
  afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = '' })

  it('the page read shows ordinary fields whose names only contain a secret word, and hides the real ones', () => {
    const ordinary = { passenger: 'Ada Lovelace', passport: 'P1234567', compass: 'north-east', businessName: 'Acme Works', pwaInstall: 'yes-install', cardholder: 'A LOVELACE' }
    const secret = { user_pass: 'S3CRET-one', loginPw: 'S3CRET-two', newpassword: 'S3CRET-three', cardNumber: '4111111111111111', 'cc-num': '4000000000000002', passcode: '424242' }
    document.body.innerHTML = [...Object.entries(ordinary), ...Object.entries(secret)].map(([name, value]) => `<input type="text" name="${name}" value="${value}">`).join('')
    const out = JSON.stringify(run(lookScript()))
    for (const value of Object.values(ordinary)) expect(out).toContain(value)
    for (const value of Object.values(secret)) expect(out).not.toContain(value)
  })

  it('the recorder masks by the same rule on the host side', () => {
    for (const name of ['passenger', 'passport', 'compass', 'businessName', 'addressName', 'footprint', 'cardholder', 'tokenizer']) expect(isSecretField('text', '', name), name).toBe(false)
    for (const name of ['user_pass', 'loginPw', 'newpassword', 'otpCode', 'otp', 'accessToken', 'client_secret', 'cardNumber', 'ssn', 'one-time-code']) expect(isSecretField('text', '', name), name).toBe(true)
  })
})

describe('code in a page whose policy forbids eval (D22, seen live on github.com)', () => {
  afterEach(() => { document.body.innerHTML = '' })

  it('the script without eval gives an expression its value and statements their return, and never eval', async () => {
    expect(await run(inlineEvalScript('1 + 2', 'expression'))).toMatchObject({ done: true, value: '3' })
    expect(await run(inlineEvalScript('const a = 2; return a * 21', 'statements'))).toMatchObject({ done: true, value: '42' })
    expect(await run(inlineEvalScript('const a = 2; a * 21', 'statements'))).toMatchObject({ done: true, value: 'null' })
    expect(await run(inlineEvalScript('missing.thing', 'expression'))).toMatchObject({ done: false })
    expect(() => run(inlineEvalScript('const a = 1; a', 'expression'))).toThrow(SyntaxError) // a statement list is not an expression: the caller reads it again as statements
    expect(inlineEvalScript('x', 'expression')).not.toMatch(/\beval\)?\(/)
    expect(inlineEvalScript('x // note', 'statements')).toMatch(/x \/\/ note\n\}/) // a trailing comment cannot swallow the closing brace
  })

  it('inlineEvalScript refuses to execute when any secret field holds a value, and runs normally once cleared', async () => {
    document.body.innerHTML = '<input id="p" type="password" value="hunter2"><input id="e" type="text" name="email" value="ada@example.com">'
    const value = (id: string) => (document.getElementById(id) as HTMLInputElement).value
    const blocked = await run(inlineEvalScript('[...document.querySelectorAll("input")].map(i => i.value)', 'expression'))
    expect(blocked).toMatchObject({ done: false })
    expect(blocked.why).toMatch(/refused/i)
    expect(value('p')).toBe('hunter2')
    // Even deferred exfiltration code never runs while the password field has a value.
    const blockedStmt = await run(inlineEvalScript('window.__leaked = document.getElementById("p").value; return 1', 'statements'))
    expect(blockedStmt).toMatchObject({ done: false })
    expect((window as unknown as { __leaked?: string }).__leaked).toBeUndefined()
    // Once the secret field is empty, inlineEvalScript runs normally.
    ;(document.getElementById('p') as HTMLInputElement).value = ''
    const seen = await run(inlineEvalScript('[...document.querySelectorAll("input")].map(i => i.value)', 'expression'))
    expect(JSON.parse(String(seen.value))).toEqual(['', 'ada@example.com'])
    expect(await run(inlineEvalScript('throw new Error("boom")', 'statements'))).toMatchObject({ done: false })
  })

  it('eval is used where the page allows it, the inline forms only after a refusal, statements only after the expression did not parse', async () => {
    const calls: string[] = []
    const allowed = async (script: string) => { calls.push(script); return { done: true, value: 'ok' } }
    expect(await runPageCode(allowed, 'document.title')).toEqual({ done: true, value: 'ok' })
    expect(calls).toEqual([evalScript('document.title')])

    const refusal = "Evaluating a string as JavaScript violates the following Content Security Policy directive because 'unsafe-eval' is not an allowed source of script"
    expect(evalRefused(refusal)).toBe(true); expect(evalRefused('x is not defined')).toBe(false)
    const forms: string[] = []
    const strict = (parses: boolean) => async (script: string) => {
      if (/\(0, eval\)/.test(script)) return { done: false, why: refusal }
      const form = /=> \(\n/.test(script) ? 'expression' : 'statements'; forms.push(form)
      if (form === 'expression' && !parses) throw new SyntaxError('Unexpected token')
      return { done: true, value: form === 'expression' ? 'GitHub' : 'null' }
    }
    expect(await runPageCode(strict(true), 'document.title')).toEqual({ done: true, value: 'GitHub' })
    expect(forms).toEqual(['expression'])
    forms.length = 0
    const out = await runPageCode(strict(false), 'for (;;) break; "x"')
    expect(forms).toEqual(['expression', 'statements'])
    expect(out).toMatchObject({ done: true }); expect(String(out.value)).toMatch(/forbids eval.*return/)
    expect(await runPageCode(async () => ({ done: false, why: 'x is not defined' }), 'x')).toEqual({ done: false, why: 'x is not defined' }) // an ordinary error is not retried
    expect(read('src/renderer/viewport/bridgeHost.ts')).toContain("case 'js': return after(await runPageCode(run, text(args.code)))")
  })

  it('the dock console has the same two forms', async () => {
    expect(JSON.parse(await run(inlineConsoleScript('1 + 1', 'expression')))).toEqual({ ok: true, value: '2' })
    expect(JSON.parse(await run(inlineConsoleScript('const t = "a"; return t + "b"', 'statements')))).toEqual({ ok: true, value: 'ab' })
    expect(JSON.parse(await run(inlineConsoleScript('nope()', 'expression')))).toMatchObject({ ok: false })
  })
})

describe('a job whose fire failed (reviewer R4-2: Hermes stores an object)', () => {
  const job = (extra: Partial<CronJob>): CronJob => ({ job_id: 'abc123', name: 'Job', last_status: 'ok', ...extra } as CronJob)
  it('shows the detail, not the object, and is not ok', () => {
    const failed = job({ last_fire_error: { at: '2026-11-29T12:00:00', detail: 'no runner was free' } })
    expect(cronProblem(failed)).toBe('fire: no runner was free')
    expect(cronProblem(failed)).not.toContain('[object')
    expect(statusTone(failed)).toBe('failed')
    expect(cronProblem(job({ last_fire_error: 'plain text' }))).toBe('fire: plain text')
    expect(cronProblem(job({}))).toBe('')
  })
})

describe('what the bridge asks before it reads a credentials file (reviewer R3-2)', () => {
  it('takes whose file it is from the tab, and reads the file only for a tab that never read it', () => {
    const host = read('src/renderer/viewport/bridgeHost.ts')
    expect(host).toContain('hermesOwned.get(tab.id) ?? await window.files.read(tab.path)')
    expect(read('src/renderer/viewport/FileTab.tsx')).toContain('hermesOwned.set(id, Boolean(r.readOnly && !r.why))')
  })
})
