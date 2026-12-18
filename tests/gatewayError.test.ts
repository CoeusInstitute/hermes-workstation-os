import { describe, expect, it } from 'vitest'
import { parseGatewayError } from '../src/renderer/chat/useChat'

describe('parseGatewayError', () => {
  it('recovers code and data from the message Electron wraps around a gateway error', () => {
    const wrapped = new Error(`Error invoking remote method 'gw:request': Error: {"gw":{"message":"revision_conflict","code":4001,"data":{"reason":"revision_conflict","revision":7,"execution_generation":3}}}`)
    const out = parseGatewayError(wrapped) as Error & { code?: number; data?: any }
    expect(out.message).toBe('revision_conflict')
    expect(out.code).toBe(4001)
    expect(out.data).toEqual({ reason: 'revision_conflict', revision: 7, execution_generation: 3 })
  })
  it('passes an ordinary error through unchanged', () => {
    const plain = new Error('method not allowed: shell.exec')
    expect(parseGatewayError(plain)).toBe(plain)
  })
})
