/** A question the gateway sends to a client window (json-rpc server request). */
export interface IncomingRequest {
  id?: string
  method: string
  params?: Record<string, any> & { session_id?: string }
  respond?: (result: Record<string, unknown>) => boolean | void
  fail(code: number, message: string): boolean | void
  decline?: (message: string) => void
}

// Prompts only a person can answer. The other server requests are native-Desktop bridges (preview, terminal, theme, tour)
// that the agent copes without, so declining those needs no notice.
/** A prompt only a person can answer, which this window has no card for (native Desktop has). */
export const needsPerson = (method: string): boolean => NEEDS_PERSON.has(method)
const NEEDS_PERSON = new Set(['secret', 'sudo', 'vault.code', 'vault.save_login', 'vault.unlock_prompt', 'theme.pick', 'setup_beat', 'display.install.sudo'])

/** Declines a request this shell has no card for, and tells the window when a person was being asked, so nothing is refused silently.
 *  A decline (rather than a failure) lets native Desktop, if it also shows the session, still answer. */
export function answerUnsupported(request: IncomingRequest, notify: (event: { type: string; session_id?: string; payload: { method: string } }) => void): void {
  const message = `hermes-workstation does not implement ${request.method}`
  if (request.decline) request.decline(message)
  else request.fail(-32601, message)
  if (NEEDS_PERSON.has(request.method)) notify({ type: 'shell.unsupported_request', session_id: request.params?.session_id, payload: { method: request.method } })
}
