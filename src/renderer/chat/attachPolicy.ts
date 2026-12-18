export type AttachReason = 'select' | 'send' | 'list-update'

/** A resume fires the gateway's on_session_open plugin hooks. Browsing must not, so the shell attaches only
 *  when there is a live turn to watch or the user is about to write. */
export const shouldAttach = (row: { running?: boolean } | undefined, reason: AttachReason): boolean =>
  reason === 'send' || Boolean(row?.running)
