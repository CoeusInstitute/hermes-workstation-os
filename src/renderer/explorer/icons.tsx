import { Bookmark, Bot, Box, Brain, Briefcase, Building2, Camera, Car, Code, Database, DollarSign, File, FileText, Film, Flag, Folder, FolderArchive, FolderCode, FolderGit2, FolderHeart, FolderKey, Gamepad2, Gem, GraduationCap, HardDrive, Heart, House, Image, Key, Landmark, Lock, Mail, MapPin, Music, Phone, Printer, Rocket, Scale, Shield, ShoppingCart, Star, Trophy, type LucideIcon, Users, Wrench, Zap } from 'lucide-react'
import { useState } from 'react'
import { type FxEntry, thumbUrl } from '../../shared/explorer'
import { FileIcon, fileExt, fileTypeMeta } from '../viewport/fileIcon'
import { type FxIcon, useExplorer } from './useExplorer'

/** The icon of a file or folder in the explorer: the one the user chose for it, else the one the user chose for its kind, else its own. */

export const TONE = { ac: 'text-ac', nu: 'text-nu', ps: 'text-ps', ng: 'text-ng', rk: 'text-rk', muted: 'text-tx3' } as const
export const TONE_NAME: Record<keyof typeof TONE, string> = { ac: 'Accent', nu: 'Neutral', ps: 'Green', ng: 'Amber', rk: 'Red', muted: 'Grey' }
export const ICONS: Record<string, LucideIcon> = {
  folder: Folder, 'folder-code': FolderCode, 'folder-git': FolderGit2, 'folder-key': FolderKey, 'folder-heart': FolderHeart, 'folder-archive': FolderArchive, file: File, text: FileText,
  star: Star, heart: Heart, flag: Flag, bookmark: Bookmark, briefcase: Briefcase, building: Building2, bank: Landmark, money: DollarSign, scale: Scale, users: Users,
  code: Code, database: Database, bot: Bot, brain: Brain, rocket: Rocket, zap: Zap, wrench: Wrench, box: Box, drive: HardDrive, printer: Printer,
  image: Image, camera: Camera, film: Film, music: Music, game: Gamepad2, trophy: Trophy, gem: Gem, school: GraduationCap,
  house: House, car: Car, pin: MapPin, cart: ShoppingCart, mail: Mail, phone: Phone, key: Key, lock: Lock, shield: Shield
}
/** What an icon is kept under: the path itself, or the kind (`.pdf`, or `dir` for every folder). No path starts with a dot or is `dir`. */
export const kindKey = (e: Pick<FxEntry, 'dir' | 'path'>): string => (e.dir ? 'dir' : `.${fileExt(e.path)}`)
export const pathKey = (path: string): string => path.toLowerCase()

/** The stroke of an icon in lucide's own 24 units. Its line grew with it (4 px in a large tile): a full unit thinner now,
 *  but never under one pixel, where a small icon would fade away. */
export const strokeFor = (size: number): number => Math.min(1.5, Math.max(0.5, 24 / size))

export function Glyph({ icon, size, className = '' }: { icon: FxIcon; size: number; className?: string }) {
  const [bad, setBad] = useState(false)
  if (icon.picture && !bad) return <img src={thumbUrl({ path: icon.picture, mtime: icon.at ?? 0 }, size > 90 ? 256 : 96)} alt="" draggable={false} style={{ width: size, height: size }} className={`shrink-0 rounded-sm object-contain ${className}`} onError={() => setBad(true)} />
  const Icon = ICONS[icon.name ?? ''] ?? File
  return <Icon size={size} strokeWidth={strokeFor(size)} className={`shrink-0 ${TONE[icon.tone ?? 'ac']} ${className}`} />
}
export function EntryIcon({ e, size = 15 }: { e: Pick<FxEntry, 'dir' | 'path'>; size?: number }) {
  const own = useExplorer(s => s.icons[pathKey(e.path)] ?? s.icons[kindKey(e)])
  if (own) return <Glyph icon={own} size={size} />
  return e.dir ? <Folder size={size} strokeWidth={strokeFor(size)} className="shrink-0 fill-ac/20 text-ac" /> : <FileIcon path={e.path} size={size} strokeWidth={strokeFor(size)} className={`shrink-0 ${TONE[fileTypeMeta(e.path).tone]}`} />
}
