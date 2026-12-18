/** Why a draft cannot steer the running reply, as the words for its tooltip; null when it can. Desktop's rule: text only,
 *  never a slash command (those run inline), and not while Hermes waits on an answer (the steer cannot reach the model). */
export function steerBlock(text: string, attachments: number, waitingOnAnswer: boolean): string | null {
  const typed = text.trim()
  if (!typed) return 'Type the message first: a steer carries text only.'
  if (typed.startsWith('/')) return 'A slash command cannot steer the reply. Use Queue.'
  if (attachments > 0) return 'A message with files cannot steer the reply. Use Queue.'
  if (waitingOnAnswer) return 'Hermes is waiting for your answer above, so a steer would not reach it. Use Queue.'
  return null
}

/** Hermes's busy input policy (`display.busy_input_mode`, read per session with `config.get` key `busy`). */
export type BusyMode = 'interrupt' | 'steer' | 'queue'
export const busyMode = (value: unknown): BusyMode | null => (value === 'interrupt' || value === 'steer' || value === 'queue' ? value : null)

/** What Enter does with a draft while a reply runs, as in native Desktop (`deriveBusySubmitState`): the policy for
 *  text that can reach the running reply, else queue. A policy that is not known yet queues: a reply is never
 *  interrupted by default. Ctrl+Enter always queues. */
export const busyAction = (mode: BusyMode | null, blocked: string | null): BusyMode => (blocked || !mode ? 'queue' : mode)

/** What to tell the user when a correction did not land (the text stays in the field); null when it did or was sent on. */
export const steerNotice = (outcome: 'steered' | 'undelivered' | 'rejected'): string | null =>
  outcome === 'rejected' ? 'Hermes refused it. Your text is still here; Queue sends it when the reply ends.' : null

export const queueHeading = (count: number, held = 0): string => {
  const waiting = count - held
  const said = (n: number) => `${n} ${n === 1 ? 'message' : 'messages'}`
  if (!held) return `${said(count)} waiting, sent in order when the reply ends`
  return waiting ? `${said(held)} held by Stop, ${waiting} waiting` : `${said(held)} held by Stop`
}
