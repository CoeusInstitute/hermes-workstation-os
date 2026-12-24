import { AUDIO_EXTENSIONS, VIDEO_EXTENSIONS } from './canvasFiles'

/** The kinds of file Windows can be told to open in the Workstation. Each has a viewer in the canvas, and none is a program or a script. */
export interface FileKind { id: string; name: string; exts: readonly string[] }
export const FILE_KINDS: readonly FileKind[] = [
  { id: 'Page', name: 'Web page', exts: ['html', 'htm', 'xhtml'] },
  { id: 'Pdf', name: 'PDF document', exts: ['pdf'] },
  { id: 'Image', name: 'Picture', exts: ['png', 'jpg', 'jpeg', 'jfif', 'gif', 'webp', 'bmp', 'svg', 'avif', 'ico'] },
  { id: 'Media', name: 'Video or sound', exts: [...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS] },
  { id: 'Text', name: 'Text', exts: ['md', 'markdown', 'txt', 'log', 'json', 'jsonl', 'yaml', 'yml', 'toml', 'xml'] },
  { id: 'Office', name: 'Office document', exts: ['docx', 'xlsx', 'pptx', 'csv', 'tsv'] }
]
export interface FileTypesState { /** Only the packaged app can be registered: a development copy has no address of its own. */ can: boolean; on: boolean; /** The endings Windows opens in the Workstation now. */ mine: string[] }
