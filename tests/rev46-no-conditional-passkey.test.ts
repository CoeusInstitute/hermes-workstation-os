// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { disableConditionalPasskeyScript } from '../src/shared/loginFill'

const readSrc = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n')

describe('rev 46: suppress unsolicited WebAuthn conditional passkey dialogs on Windows', () => {
  it('disables conditional mediation while preserving explicit user-initiated passkey calls', async () => {
    const origGet = vi.fn().mockResolvedValue({ id: 'explicit-passkey' })
    const origCreate = vi.fn().mockResolvedValue({ id: 'created-passkey' })

    class FakeCredentialsContainer {}
    ;(FakeCredentialsContainer.prototype as any).get = origGet
    ;(FakeCredentialsContainer.prototype as any).create = origCreate

    const FakePKC = {
      isConditionalMediationAvailable: async () => true,
      getClientCapabilities: async () => ({
        conditionalGet: true,
        conditionalCreate: true,
        passkeyPlatformAuthenticator: true
      })
    }

    const prevPKC = (globalThis as any).PublicKeyCredential
    const prevCC = (globalThis as any).CredentialsContainer
    ;(globalThis as any).PublicKeyCredential = FakePKC
    ;(globalThis as any).CredentialsContainer = FakeCredentialsContainer

    try {
      window.eval(disableConditionalPasskeyScript())

      expect(await (globalThis as any).PublicKeyCredential.isConditionalMediationAvailable()).toBe(false)
      expect(await (globalThis as any).PublicKeyCredential.getClientCapabilities()).toEqual({
        conditionalGet: false,
        conditionalCreate: false,
        passkeyPlatformAuthenticator: true
      })

      const creds = new FakeCredentialsContainer() as any
      await expect(creds.get({ mediation: 'conditional', publicKey: {} })).rejects.toThrow(/Conditional mediation is not supported/)
      await expect(creds.create({ mediation: 'conditional', publicKey: {} })).rejects.toThrow(/Conditional mediation is not supported/)
      expect(origGet).not.toHaveBeenCalled()
      expect(origCreate).not.toHaveBeenCalled()

      // Explicit passkey sign-in (mediation omitted or 'optional'/'required') still passes straight through!
      expect(await creds.get({ mediation: 'optional', publicKey: {} })).toEqual({ id: 'explicit-passkey' })
      expect(await creds.create({ publicKey: {} })).toEqual({ id: 'created-passkey' })
      expect(origGet).toHaveBeenCalledTimes(1)
      expect(origCreate).toHaveBeenCalledTimes(1)
    } finally {
      ;(globalThis as any).PublicKeyCredential = prevPKC
      ;(globalThis as any).CredentialsContainer = prevCC
    }
  })

  it('wires webFrame.executeJavaScript(disableConditionalPasskeyScript()) in guest preload and attaches guestPreload to OAuth popups', () => {
    const guest = readSrc('src/preload/guest.ts')
    expect(guest).toContain('webFrame.executeJavaScript(disableConditionalPasskeyScript())')
    const browser = readSrc('src/main/browser.ts')
    expect(browser).toContain('preload: guestPreload')
  })
})
