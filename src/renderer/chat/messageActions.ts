import type { QueueEntry } from './queue'

/** Why Edit, Retry, Rewind and Compress cannot be used now (the words of the store's `idle()` refusal), or '' when they can. */
export const actionBlock = (busy: boolean, waiting: boolean): string =>
  busy ? 'A reply is still running. Stop it first.' : waiting ? 'Messages are waiting behind the reply. Send or remove them first.' : ''

/** A held row of the running turn is drawn only when the message field's queue strip does not already show it: the held step's key is its queue entry's id. */
export const heldShown = (key: string, queue: QueueEntry[]): boolean => !queue.some(entry => entry.id === key)
