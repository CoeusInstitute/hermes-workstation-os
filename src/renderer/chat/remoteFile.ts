import { create } from 'zustand'
import { openFile } from '../viewport/useTabs'

/** For chat and agent surfaces only (the explorer keeps the store's `openFile`): a path named by another machine's chat is a
 *  file over there, and the same path on this computer is some other file or none. */

/** The name of the machine the chats on screen run on, '' for this computer. `useInstances` keeps it: the chat store reads
 *  it, and importing the instance store from there would be a cycle. */
export const useElsewhere = create<{ name: string }>(() => ({ name: '' }))
export const otherMachine = (): string => useElsewhere.getState().name

/** True, after saying where it is, when `path` is on another machine: the caller must not open, reveal or copy it here. */
export function heldElsewhere(path: string): boolean {
  const name = otherMachine()
  if (name) window.dispatchEvent(new CustomEvent('hw:toast', { detail: `${path.split(/[\\/]/).pop() || path} is on ${name}, not on this computer.` }))
  return Boolean(name)
}

export function openChatFile(path: string): void {
  if (!heldElsewhere(path)) openFile(path)
}
