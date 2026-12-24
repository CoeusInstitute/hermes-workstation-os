import type * as React from 'react'
import type { DocxEditOp, FilePreviewData, FilePreviewMode, XlsxSheetUpdate } from '../../shared/fileObservation'

declare global {
  interface Window {
    viewportKeys: { onShortcut(listener: (key: unknown) => void): () => void }
    files: {
      /** `why`: the reason in words when the file is read-only for a reason other than being in Hermes's own folder. */
      read(path: string): Promise<{ text: string; mtimeMs: number; readOnly?: boolean; why?: string }>
      /** Bounded preview or full-viewer payload (images, PDF, HTML, Markdown, code, CSV, DOCX, PPTX, XLSX, ZIP, media, metadata). */
      preview(path: string, mode?: FilePreviewMode): Promise<FilePreviewData>
      /** `base`: the mtime this editor loaded. Saving over any other version is refused unless forced. */
      write(path: string, text: string, force?: boolean, base?: number): Promise<{ mtimeMs: number }>
      writeDocx(path: string, baseMtimeMs: number, ops: DocxEditOp[], force?: boolean): Promise<{ mtimeMs: number }>
      writeXlsx(path: string, baseMtimeMs: number, sheets: XlsxSheetUpdate[], force?: boolean): Promise<{ mtimeMs: number }>
      copyImage(path: string): Promise<boolean>
      /** Whether the PDF viewer in this guest page has read its file: before that it undoes any zoom. */
      pdfReady(contentsId: number): Promise<boolean>
      /** Shows a folder, or a file in its folder, in the Workstation's own explorer. */
      reveal(path: string): Promise<void>
      /** The Downloads folder in the Workstation's explorer. */
      openDownloads(): Promise<void>
      /** The same in Windows' Explorer: only for the rows of the Workstation's explorer that name it. */
      revealInWindows(path: string): Promise<void>
      onReveal(listener: (at: { dir: string; select?: string }) => void): () => void
      /** A file or folder asked of the user in the explorer, instead of Windows' Open and Save windows (`main/picker.ts`). */
      onPick(listener: (ask: import('../../shared/picker').PickAsk) => void): () => void
      onPickWithdrawn(listener: (id: string) => void): () => void
      onPickNote(listener: (text: string) => void): () => void
      pickShown(id: string): void
      pickDone(id: string, answer: import('../../shared/picker').PickAnswer): Promise<import('../../shared/picker').PickReply>
      /** Copies the file object to the Windows clipboard (CF_HDROP) so it can be pasted into Explorer, email, or chat. */
      copyFile(path: string): Promise<boolean>
      /** Asks where, then copies the file there. The chosen path, or null when cancelled. */
      saveCopy(path: string): Promise<string | null>
      /** Opens the file in the app Windows uses for it. Refused for programs and scripts. */
      openExternal(path: string): Promise<void>
      /** Asks where, then writes the text for the file kind chosen there. The saved path, or null when cancelled. */
      saveText(name: string, variants: Record<string, string>): Promise<string | null>
      pick(kinds?: string[]): Promise<string[]>
      pickDirectory(): Promise<string | null>
      /** A file or folder was opened with the Workstation from Windows: `handedOver` gives what waits, once. */
      onHandedOver?(listener: () => void): () => void
      handedOver?(): Promise<Array<{ path: string; dir: boolean }>>
      /** The Workstation in Windows' list of programs for a kind of file (`main/fileTypes.ts`). */
      types?(): Promise<import('../../shared/fileTypes').FileTypesState>
      setTypes?(on: boolean): Promise<import('../../shared/fileTypes').FileTypesState>
      chooseTypes?(): Promise<void>
    }
  }
}

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      webview: React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & { src?: string; partition?: string }
    }
  }
}
