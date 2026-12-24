import { describe, expect, it, vi } from 'vitest'

const calls: string[][] = []
let offer = ''
vi.mock('node:child_process', () => ({ execFile: (_file: string, args: string[], _options: unknown, done: (e: Error | null, out: string) => void) => {
  calls.push(args)
  if (args[0] === 'query' && args.includes('Offer') && offer) return done(null, `    Offer    REG_SZ    ${offer}\r\n`)
  done(new Error('not found'), '')
} }))

const { offerFileTypes } = await import('../src/main/fileTypes')

describe('"Open with" is opt-in', () => {
  it('writes nothing to the registry until it was switched on', async () => {
    for (const value of ['', 'no']) {
      offer = value
      calls.length = 0
      await offerFileTypes('C:\\App\\Hermes Workstation.exe')
      expect(calls.every(args => args[0] === 'query')).toBe(true)
    }
    offer = 'yes'
    calls.length = 0
    await offerFileTypes('C:\\App\\Hermes Workstation.exe').catch(() => {}) // the import is refused by the mock
    expect(calls.some(args => args[0] === 'import')).toBe(true) // positive control: switched on, it writes
  })
})
