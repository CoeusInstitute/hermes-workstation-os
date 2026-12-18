import { describe, expect, it } from 'vitest'
import { knowledgeHeaderPercent } from '../src/renderer/graph/knowledge'
import { fillLoginScript, hostOf, loginMatches } from '../src/shared/loginFill'
import { consoleLine, consoleScript } from '../src/renderer/viewport/pageConsole'

describe('browser dock logic', () => {
  it('reads a host without www or a port', () => {
    expect(hostOf('https://www.example.com:8443/a')).toBe('example.com')
    expect(hostOf('not a url')).toBe('')
  })

  it('fills only on the site the login belongs to, including its subdomains', () => {
    expect(loginMatches('example.com', 'https://www.example.com/inbox')).toBe(true)
    expect(loginMatches('example.com', 'https://mail.example.com/')).toBe(true)
    expect(loginMatches('example.com', 'https://badexample.com/')).toBe(false)
    expect(loginMatches('example.com', 'file:///C:/x.html')).toBe(false)
  })

  it('escapes a password into the fill script instead of pasting it raw', () => {
    const nasty = `p"a\\ss'</script>`
    const script = fillLoginScript('user@example.com', nasty)
    expect(script).toContain(JSON.stringify(nasty))
    expect(script).not.toContain(`pass = ${nasty}`)
  })

  it('builds a console script that reports a value or an error', () => {
    expect(consoleScript('1 + 1')).toContain('"1 + 1"')
    expect(consoleScript('document.title')).toContain('JSON.stringify')
  })

  it('maps console levels and caps long messages', () => {
    expect(consoleLine(0, 'a').level).toBe('debug')
    expect(consoleLine(3, 'a').level).toBe('error')
    expect(consoleLine('2', 'a').level).toBe('warn')
    expect(consoleLine(1, 'x'.repeat(2000)).text).toHaveLength(600)
  })
})

describe('knowledge strip height', () => {
  it('is a fixed 34 px line at any panel height', () => {
    expect(knowledgeHeaderPercent(640)).toBeCloseTo(5.3, 1)
    expect(knowledgeHeaderPercent(2000)).toBe(2) // clamped
    expect(knowledgeHeaderPercent(100)).toBe(14) // clamped
    expect(knowledgeHeaderPercent(0)).toBe(14)
  })
})
