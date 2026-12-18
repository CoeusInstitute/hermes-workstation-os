/** Gives the focus back to where it was when a dialog opened, unless something else has taken it since (a command that focuses the message field). */
export function restoreFocus(from: Element | null): void {
  const now = document.activeElement
  if (from instanceof HTMLElement && from.isConnected && (!now || now === document.body)) from.focus()
}
