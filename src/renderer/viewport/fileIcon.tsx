import { File, FileArchive, FileCode, FileJson, FileSpreadsheet, FileText, Film, Image, Music, Presentation } from 'lucide-react'
import { isAudioExt, isVideoExt, viewerFor, type Viewer } from '../../shared/canvasFiles'

export type FileTone = 'ac' | 'nu' | 'ps' | 'ng' | 'rk' | 'muted'

const SHEET_EXT = new Set(['xls', 'xlsx', 'xlsm', 'csv', 'tsv', 'ods'])
const SLIDE_EXT = new Set(['ppt', 'pptx', 'ppsx', 'pps', 'pptm', 'key', 'odp'])
const ARCHIVE_EXT = new Set(['zip', 'tar', 'gz', 'tgz', '7z', 'rar'])
const JSON_EXT = new Set(['json', 'jsonl', 'yaml', 'yml', 'toml'])
const DOC_EXT = new Set(['doc', 'docx', 'rtf', 'odt', 'md', 'markdown', 'mdx', 'txt', 'log'])
const CODE_EXT = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rs', 'go', 'java', 'c', 'cpp', 'h', 'cs', 'rb', 'php', 'css', 'scss', 'sql', 'sh', 'ps1', 'bat', 'html', 'htm', 'xhtml', 'xml'])

export interface FileTypeMeta {
  ext: string
  label: string
  viewer: Viewer
  tone: FileTone
  isAudio: boolean
  isVideo: boolean
}

export function fileExt(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? ''
  const dot = base.lastIndexOf('.')
  return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : ''
}

/** Semantic metadata for a file path (extension badge + Workstation token tone + audio/video split). */
export function fileTypeMeta(path: string): FileTypeMeta {
  const ext = fileExt(path)
  const viewer = viewerFor(path)
  const isAudio = isAudioExt(ext)
  const isVideo = isVideoExt(ext)
  const label = (ext ? ext.slice(0, 4) : 'file').toUpperCase()
  let tone: FileTone = 'muted'
  if (ext === 'pdf') tone = 'rk'
  else if (SHEET_EXT.has(ext)) tone = 'ps'
  else if (SLIDE_EXT.has(ext)) tone = 'ng'
  else if (viewer === 'image' || CODE_EXT.has(ext) || JSON_EXT.has(ext)) tone = 'ac'
  else if (viewer === 'media' || DOC_EXT.has(ext)) tone = 'nu'
  return { ext, label, viewer, tone, isAudio, isVideo }
}

function iconFor(path: string): typeof File {
  const ext = fileExt(path)
  const viewer = viewerFor(path)
  if (viewer === 'image') return Image
  if (isAudioExt(ext)) return Music
  if (isVideoExt(ext) || viewer === 'media') return Film
  if (viewer === 'sheet' || SHEET_EXT.has(ext)) return FileSpreadsheet
  if (viewer === 'slides' || SLIDE_EXT.has(ext)) return Presentation
  if (viewer === 'archive' || ARCHIVE_EXT.has(ext)) return FileArchive
  if (JSON_EXT.has(ext)) return FileJson
  if (viewer === 'page' || CODE_EXT.has(ext)) return FileCode
  if (viewer === 'pdf' || viewer === 'docx' || viewer === 'text' || DOC_EXT.has(ext)) return FileText
  return File
}

/** The icon of a file by its extension/viewer: the same mark on its tab and on its card in a reply. */
export function FileIcon({ path, size = 12, className, strokeWidth = 1.5 }: { path: string; size?: number; className?: string; strokeWidth?: number }) {
  const Icon = iconFor(path)
  return <Icon size={size} strokeWidth={strokeWidth} className={className ?? 'shrink-0 text-tx3'} />
}
