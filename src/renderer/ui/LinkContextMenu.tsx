import { AppWindow, Copy, Download, ExternalLink, Files, FileText, FolderOpen, Globe, Info, PackageOpen, PanelTop } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { withoutLineReference } from '@hermes/shared/file-url'
import { asWindowsPath, extension, hasKnownExtension, isFilePath, isRunnable } from '../../shared/canvasFiles'
import { normalizeSessionFilePath } from '../../shared/sessionFiles'
import { openChatFile } from '../chat/remoteFile'
import { fileUrlPath, openFile, openWeb, useTabs } from '../viewport/useTabs'
import { askLink } from '../../shared/askText'
import { referenceFor } from '../viewport/projectLogic'
import { ARCHIVES } from '../../shared/explorer'
import { extractFiles } from '../explorer/useExplorer'
import { AskRow, MenuRow } from './ContextMenu'
import { ipcMessage } from './ipcMessage'
import { menuKeys } from './Menu'
import { useHost } from './host'

export type LinkMenuTarget = { kind: 'file'; path: string } | { kind: 'url'; url: string }

const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/
const GIT_BASH_DRIVE = /^\/[A-Za-z]\//

// react-markdown hands a destination percent-encoded: a backslash arrives as %5C, a space as %20.
const decoded = (text: string): string => { try { return decodeURIComponent(text) } catch { return text } }
const withoutLine = (path: string): string => withoutLineReference(path) ?? path

/** Resolves an anchor `href` or path string into a safe local file target or http(s) URL target, rejecting scripts/UNC/data URIs.
 *  A relative file name is one under `folder`, the conversation's own; main still decides what may be opened. */
export function resolveLinkTarget(raw: string | null | undefined, folder?: string | null): LinkMenuTarget | null {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return null
  if (/^https?:\/\//i.test(trimmed)) return { kind: 'url', url: trimmed }
  const fromFile = fileUrlPath(trimmed)
  if (fromFile) {
    if (/^[\\/]{2}/.test(fromFile)) return null // reject UNC shares
    return { kind: 'file', path: asWindowsPath(withoutLine(fromFile)) }
  }
  const path = withoutLine(decoded(trimmed))
  if (WINDOWS_DRIVE.test(path) || (GIT_BASH_DRIVE.test(path) && isFilePath(path))) {
    return { kind: 'file', path: asWindowsPath(path) }
  }
  const full = !path.startsWith('#') && hasKnownExtension(path) ? normalizeSessionFilePath(path, folder, true) : null
  return full ? { kind: 'file', path: full } : null
}

/** Safe URL transform for react-markdown: preserves http(s), mailto, file:/// and local Windows drive paths while blocking dangerous schemes. */
export function safeMarkdownUrl(raw: string): string {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return ''
  if (/^(?:https?|mailto|ircs?|xmpp):/i.test(trimmed)) return trimmed
  if (/^file:\/\/\//i.test(trimmed)) return trimmed
  if (WINDOWS_DRIVE.test(decoded(trimmed))) return trimmed
  // `report.md:12` is a file and its line, not a scheme.
  const bare = withoutLine(trimmed)
  if (!bare.includes(':') && hasKnownExtension(bare)) return trimmed
  // Relative or hash links (no scheme colon before slash/query/hash)
  const colon = trimmed.indexOf(':')
  if (colon < 0) return trimmed
  const slash = trimmed.search(/[/?#]/)
  if (slash >= 0 && slash < colon) return trimmed
  return ''
}

/** A link in a markdown view outside the transcript: it never navigates the app window. A local file link opens the file. */
export function MdAnchor({ node: _node, href, children, className: _className, ...props }: any) {
  const safe = safeMarkdownUrl(href)
  const target = safe ? resolveLinkTarget(safe) : null
  if (!safe) return <span className="text-tx2">{children}</span>
  if (target?.kind === 'file') {
    return (
      <button
        type="button"
        className="inline cursor-pointer border-0 bg-transparent p-0 text-left text-ac underline underline-offset-2"
        title={target.path}
        onClick={e => { e.preventDefault(); openChatFile(target.path) }}
      >
        {children}
      </button>
    )
  }
  return <a {...props} href={safe} target="_blank" rel="noreferrer">{children}</a>
}

const toast = (text: string) => window.dispatchEvent(new CustomEvent('hw:toast', { detail: text }))

/** Glass right-click context menu for agent-created files and links: Reveal in File Explorer, Copy location, Open in canvas, Open externally. */
export function LinkContextMenu({ target, x, y, elsewhere = '', onClose }: { target: LinkMenuTarget; x: number; y: number; /** The other machine a chat's file is on: nothing then opens, reveals or copies that path here. */ elsewhere?: string; onClose(): void }) {
  const host = useHost()
  const box = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close.current() }
    const onDown = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) close.current() }
    const onGone = () => close.current()
    host.addEventListener('keydown', onKey)
    host.addEventListener('mousedown', onDown)
    host.addEventListener('resize', onGone)
    host.addEventListener('blur', onGone)
    return () => {
      host.removeEventListener('keydown', onKey)
      host.removeEventListener('mousedown', onDown)
      host.removeEventListener('resize', onGone)
      host.removeEventListener('blur', onGone)
    }
  }, [host])

  const isFile = target.kind === 'file'
  const away = isFile ? elsewhere : ''
  const canOpenExternal = isFile && !isRunnable(target.path)
  const locationText = isFile ? target.path : target.url
  const selectedText = host.getSelection?.()?.toString() ?? ''
  const hasSelection = selectedText.trim().length > 0
  const rowCount = (away ? 3 : isFile ? (canOpenExternal ? 9 : 8) + (ARCHIVES.has(extension(target.path)) ? 1 : 0) : 5) + (hasSelection ? 1 : 0)
  const width = 216
  const height = rowCount * 32 + (hasSelection ? 26 : 17)
  const left = Math.max(8, Math.min(x, host.innerWidth - width - 8))
  const top = Math.max(8, Math.min(y, host.innerHeight - height - 8))

  const copyLocation = () => {
    onClose()
    void window.shell.copy(locationText).then(ok => { if (ok) toast('Location copied') })
  }
  const copySelected = () => {
    onClose()
    void window.shell.copy(selectedText).then(ok => { if (ok) toast('Copied to clipboard') })
  }

  return createPortal(
    <div ref={box} role="menu" aria-label={isFile ? 'File actions' : 'Link actions'} data-link-menu className="menu-panel no-drag fixed z-[110]" style={{ left, top, width }}
      onMouseDown={e => e.preventDefault()} onKeyDown={e => menuKeys(e, onClose)}>
      {hasSelection ? (
        <>
          <button type="button" role="menuitem" className="menu-item" title="Copy the highlighted text to the clipboard" onClick={copySelected}>
            <Copy size={14} strokeWidth={1.5} className="shrink-0 text-tx3" /><span className="flex-1">Copy selected text</span><span className="num text-xs text-tx3">Ctrl+C</span>
          </button>
          <div className="divider my-1" />
        </>
      ) : null}
      <AskRow text={isFile ? referenceFor(target.path, false) : askLink('', target.url)} onClose={onClose} />
      {away ? (
        <>
          <p className="max-w-full break-words px-2 py-1 text-xs text-tx3">This file is on {away}, not on this computer.</p>
          <button type="button" role="menuitem" className="menu-item" title="Copy this file's full path to the clipboard" onClick={copyLocation}>
            <Copy size={14} strokeWidth={1.5} className="shrink-0 text-tx3" /><span className="flex-1">Copy location</span>
          </button>
        </>
      ) : isFile ? (
        <>
          <button type="button" role="menuitem" className="menu-item" title="Show this file in the Workstation's file explorer"
            onClick={() => { onClose(); void window.files.reveal(target.path).catch(err => toast(`Could not open in File Explorer: ${ipcMessage(err)}`)) }}>
            <FolderOpen size={14} strokeWidth={1.5} className="shrink-0 text-tx3" /><span className="flex-1">Open in File Explorer</span>
          </button>
          <button type="button" role="menuitem" className="menu-item" title="Copy this file's full path to the clipboard" onClick={copyLocation}>
            <Copy size={14} strokeWidth={1.5} className="shrink-0 text-tx3" /><span className="flex-1">Copy location</span>
          </button>
          <button type="button" role="menuitem" className="menu-item" title="Copy this file to the clipboard so you can paste it into Explorer, email, or chat"
            onClick={() => { onClose(); void window.files.copyFile(target.path).then(ok => { if (ok) toast('File copied to clipboard') }).catch(err => toast(`Could not copy file: ${ipcMessage(err)}`)) }}>
            <Files size={14} strokeWidth={1.5} className="shrink-0 text-tx3" /><span className="flex-1">Copy file</span>
          </button>
          <button type="button" role="menuitem" className="menu-item" title="Save a copy of this file to another folder"
            onClick={() => { onClose(); void window.files.saveCopy(target.path).then(saved => { if (saved) toast('Saved copy') }).catch(err => toast(`Could not save copy: ${ipcMessage(err)}`)) }}>
            <Download size={14} strokeWidth={1.5} className="shrink-0 text-tx3" /><span className="flex-1">Save a copy…</span>
          </button>
          <div className="divider my-1" />
          <button type="button" role="menuitem" className="menu-item" title="Open this file in a canvas tab" onClick={() => { onClose(); openFile(target.path) }}>
            <FileText size={14} strokeWidth={1.5} className="shrink-0 text-tx3" /><span className="flex-1">Open in canvas</span>
          </button>
          {canOpenExternal ? (
            <button type="button" role="menuitem" className="menu-item" title="Open this file in the app Windows uses for it"
              onClick={() => { onClose(); void window.files.openExternal(target.path).catch(err => toast(`Could not open file: ${ipcMessage(err)}`)) }}>
              <ExternalLink size={14} strokeWidth={1.5} className="shrink-0 text-tx3" /><span className="flex-1">Open in default app</span>
            </button>
          ) : null}
          {window.fx ? (
            <>
              <MenuRow icon={AppWindow} label="Open with…" onPick={() => { onClose(); void window.fx!.openWith(target.path).catch(err => toast(ipcMessage(err))) }} />
              {ARCHIVES.has(extension(target.path)) ? <MenuRow icon={PackageOpen} label="Extract all here" onPick={() => { onClose(); void extractFiles([target.path]) }} /> : null}
              <MenuRow icon={Info} label="Properties" onPick={() => { onClose(); void window.fx!.properties([target.path]).catch(err => toast(ipcMessage(err))) }} />
            </>
          ) : null}
        </>
      ) : (
        <>
          <button type="button" role="menuitem" className="menu-item" title="Open this link in a browser tab in the canvas" onClick={() => { onClose(); openWeb(target.url) }}>
            <Globe size={14} strokeWidth={1.5} className="shrink-0 text-tx3" /><span className="flex-1">Open in canvas</span>
          </button>
          <MenuRow icon={PanelTop} label="Open behind this tab" onPick={() => { onClose(); useTabs.getState().openWeb(target.url, true) }} />
          <button type="button" role="menuitem" className="menu-item" title="Open this link in your default browser" onClick={() => { onClose(); void window.shell.openUrl(target.url) }}>
            <ExternalLink size={14} strokeWidth={1.5} className="shrink-0 text-tx3" /><span className="flex-1">Open in browser</span>
          </button>
          <div className="divider my-1" />
          <button type="button" role="menuitem" className="menu-item" title="Copy this link's address to the clipboard" onClick={copyLocation}>
            <Copy size={14} strokeWidth={1.5} className="shrink-0 text-tx3" /><span className="flex-1">Copy location</span>
          </button>
        </>
      )}
    </div>,
    host.document.body
  )
}
