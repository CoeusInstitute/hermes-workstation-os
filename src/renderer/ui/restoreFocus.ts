/** Gives the focus back to where it was when a dialog opened, unless something else has taken it since (a command that focuses the message field). */
export function restoreFocus(from: Element | null): void {
  const doc = from?.ownerDocument ?? document, now = doc.activeElement
  if (from?.isConnected && (!now || now === doc.body)) (from as HTMLElement).focus?.()
}
