import { randomBytes } from 'node:crypto'
import type { IpcMain, WebContents } from 'electron'

/**
 * One question to the page of an app window, and its one answer (revision 52). The windows of the app talk to each other only
 * through main: the Workstation window asks a browser window of its own to act on one of its tabs, and a browser window hands
 * its comments to the Workstation window. Main names who is asked; the answer counts only when it comes from that page.
 */
export type Answer = { ok: true; result: unknown } | { ok: false; error: string }

export function createAsker(ipcMain: Pick<IpcMain, 'on'>, answerChannel = 'window:answer') {
  const pending = new Map<string, { from: WebContents; done(answer: Answer): void }>()
  ipcMain.on(answerChannel, (event, id: unknown, answer: unknown) => {
    const slot = pending.get(String(id))
    if (!slot || slot.from !== event.sender) return // only the page that was asked answers
    const a = answer as Partial<{ ok: boolean; result: unknown; error: unknown }> | null
    slot.done(a && a.ok === true ? { ok: true, result: a.result } : { ok: false, error: String(a?.error ?? 'the window gave no answer') })
  })
  /** Asks `to` on `channel`; resolves with its answer, or says why there was none (never rejects). */
  return function ask(to: WebContents | null | undefined, channel: string, payload: Record<string, unknown>, ms = 18_000): Promise<Answer> {
    if (!to || to.isDestroyed()) return Promise.resolve({ ok: false, error: 'that window is not open' })
    const id = randomBytes(8).toString('hex')
    return new Promise(resolve => {
      const gone = () => done({ ok: false, error: 'that window closed before it answered' })
      const timer = setTimeout(() => done({ ok: false, error: `the window did not answer in ${Math.round(ms / 1000)} s` }), ms)
      const done = (answer: Answer) => {
        if (!pending.delete(id)) return
        clearTimeout(timer)
        try { to.removeListener('destroyed', gone) } catch { /* already gone */ }
        resolve(answer)
      }
      pending.set(id, { from: to, done })
      to.once('destroyed', gone)
      try { to.send(channel, { id, ...payload }) } catch { done({ ok: false, error: 'that window is not open' }) }
    })
  }
}
