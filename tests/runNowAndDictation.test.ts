import { describe, expect, it } from 'vitest'
import { cronJobPath, isJobId } from '../src/main/ops'
import { checkAudio, MAX_AUDIO, readTicketLine } from '../src/main/voice'

describe('running a scheduled job now', () => {
  it('names a job by its id and nothing else: Hermes\'s own trigger route, scoped to the gateway\'s profile', () => {
    expect(isJobId('aaaaaaaa0001')).toBe(true)
    expect(cronJobPath('aaaaaaaa0001', 'trigger', 'C:\\Users\\x\\hermes')).toBe('/api/cron/jobs/aaaaaaaa0001/trigger?profile=default')
  })
  it('refuses anything that could put text on a command line', () => {
    for (const bad of ['', 'abc', 'aaaaaaaa0001 && del x', '--help', 'aaaaaaaa0001"', 'Gmail Triage 8am', null, 42]) expect(isJobId(bad), String(bad)).toBe(false)
  })
})

describe('dictation', () => {
  it('takes an audio recording of a sane size and nothing else', () => {
    const audio = new Uint8Array([1, 2, 3]).buffer
    expect(checkAudio(audio, 'audio/webm;codecs=opus').bytes.length).toBe(3)
    expect(() => checkAudio(new ArrayBuffer(0), 'audio/webm')).toThrow(/empty/)
    expect(() => checkAudio(audio, 'text/html')).toThrow(/not an audio/)
    expect(() => checkAudio(audio, 'audio/webm"><script>')).toThrow(/not an audio/)
    expect(() => checkAudio('not bytes', 'audio/webm')).toThrow(/empty/)
    expect(() => checkAudio(new ArrayBuffer(MAX_AUDIO + 1), 'audio/webm')).toThrow(/20 MB/)
  })
  it('reads the ticket service\'s answers by id, and passes over its hello line', () => {
    expect(readTicketLine('{"id":1,"ok":true,"ticket":"t","expires_in":30}')).toEqual({ id: 1, ticket: 't' })
    expect(readTicketLine('{"id":2,"ok":false,"error":"no gateway"}')).toEqual({ id: 2, error: 'no gateway' })
    expect(readTicketLine('{"type":"hello","protocol":1,"endpoint":{}}')).toBe(null)
    expect(readTicketLine('Hermes notice')).toBe(null)
  })
})
