import { describe, expect, it } from 'vitest'
import { serialQueue } from '../src/shared/serial'

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

describe('one writer at a time', () => {
  it('runs queued tasks in order, never overlapping, even when a later one is faster', async () => {
    const queue = serialQueue()
    const log: string[] = []
    let running = 0
    let overlapped = false
    const task = (name: string, ms: number) => queue(async () => {
      running += 1
      if (running > 1) overlapped = true
      log.push(`start ${name}`)
      await wait(ms)
      log.push(`end ${name}`)
      running -= 1
      return name
    })
    const results = await Promise.all([task('slow', 30), task('fast', 1), task('mid', 10)])
    expect(results).toEqual(['slow', 'fast', 'mid'])
    expect(log).toEqual(['start slow', 'end slow', 'start fast', 'end fast', 'start mid', 'end mid'])
    expect(overlapped).toBe(false)
  })

  it('gives a failure to its own caller and keeps going', async () => {
    const queue = serialQueue()
    const order: string[] = []
    const first = queue(async () => { order.push('a'); throw new Error('a failed') })
    const second = queue(async () => { order.push('b'); return 'b ok' })
    await expect(first).rejects.toThrow('a failed')
    await expect(second).resolves.toBe('b ok')
    expect(order).toEqual(['a', 'b'])
  })

  it('reads its inputs when the task runs, not when it was queued', async () => {
    // A queued write must see what the write before it left behind.
    const queue = serialQueue()
    let state = 0
    const seen: number[] = []
    void queue(async () => { await wait(5); state = 1 })
    await queue(async () => { seen.push(state) })
    expect(seen).toEqual([1])
  })
})
