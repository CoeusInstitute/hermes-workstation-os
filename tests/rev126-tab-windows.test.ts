import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('revision 126: a terminal carried between windows keeps drawing', () => {
  it('the installed xterm still has the frame that `staleFrame` drops', () => {
    const lib = readFileSync(join(__dirname, '../node_modules/@xterm/xterm/lib/xterm.mjs'), 'utf8')
    expect(lib).toContain('_renderService')
    expect(lib).toContain('_renderDebouncer')
    expect(lib).toMatch(/dispose\(\)\{this\._animationFrame&&\([^}]*cancelAnimationFrame\(this\._animationFrame\),this\._animationFrame=void 0\)\}/)
  })
})
