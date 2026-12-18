/// <reference types="vite/client" />

// The right-click menu of a browser tab's page (preload `pageMenu`): shared/pageMenu.ts decides the rows, main acts on an action id.
interface Window {
  pageMenu: {
    onMenu(listener: (menu: import('../shared/pageMenu').PageMenuPayload) => void): () => void
    act(contentsId: number, actionId: string): Promise<boolean>
    dismiss?(): void
    onPopupShow?(listener: (event: { token: number; payload: import('../shared/pageMenu').PageMenuPayload }) => void): () => void
    onPopupHide?(listener: () => void): () => void
    popupPick?(token: number, actionId: string): Promise<boolean>
    popupSize?(token: number, height: number): void
    popupReady?(): void
  }
}
