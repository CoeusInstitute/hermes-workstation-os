import { type ReactNode, useEffect, useState } from 'react'
import { mediaUrl, viewerFor } from '../../shared/canvasFiles'
import { ATTR, type FxEntry, isSecret, thumbUrl } from '../../shared/explorer'
import { useAsked } from './asked'
import { EntryIcon, kindKey, pathKey } from './icons'
import { Mini } from './Mini'
import { useExplorer } from './useExplorer'

const OPENS = new Set(['docx', 'slides', 'sheet', 'archive', 'page', 'text']) // what `fxMini.ts` reads

/** A picture in a sheet fills it, unless that would cut a wide logo to pieces or blow a small icon up. */
export const fills = (nw: number, nh: number, w: number, h: number): boolean => { const off = (nw / nh) / (w / h); return nw >= w * 0.9 && nh >= h * 0.9 && off < 1.7 && off > 1 / 1.7 }

/** A file's picture, the best there is: Windows' own, else one drawn from its contents (`w` and `h` say how large), else the
 *  icon of its program, else a drawn icon. A chosen icon comes before all of them. `seen`: it is a sheet in a folder, and
 *  this much of it is above the flap; a page runs on behind the flap, a picture or an icon stands in the part in sight. */
export function Thumb({ e, px, icon, w = 0, h = 0, seen }: { e: FxEntry; px: 96 | 256 | 512; icon: number; w?: number; h?: number; seen?: number }) {
  const own = useExplorer(s => Boolean(s.icons[pathKey(e.path)] ?? s.icons[kindKey(e)]))
  const src = thumbUrl(e, px), viewer = viewerFor(e.name)
  const secret = isSecret(e.path), cloud = Boolean(e.attr & (ATTR.cloud | ATTR.link)) // a file that is only in the cloud is not fetched for its picture; a link does not say whether its file is
  const start = secret ? 2 : 0
  const [at, setAt] = useState({ src, step: start })
  const [full, setFull] = useState(true)
  useEffect(() => setAt({ src, step: start }), [src, start])
  const step = at.src === src ? at.step : start, further = (to: number) => setAt({ src, step: to })
  const drawn = step === 1 && !cloud && w > 0 && OPENS.has(viewer)
  const mini = useAsked(drawn ? `mini|${e.path}|${e.mtime}` : null, () => window.fx!.mini(e.path))
  const stand = (node: ReactNode) => (seen === undefined ? node : <span className="flex w-full items-center justify-center self-start" style={{ height: seen }}>{node}</span>)
  if (e.dir || own || step > 2) return stand(<EntryIcon e={e} size={icon} />)
  const page = viewer === 'pdf' || viewer === 'docx' || viewer === 'sheet'
  const picture = (from: string, next: number) => {
    const image = <img src={from} alt="" draggable={false} loading="lazy" decoding="async" onError={() => further(next)} onLoad={seen === undefined ? undefined : ev => setFull(page || fills(ev.currentTarget.naturalWidth, ev.currentTarget.naturalHeight, w, seen))}
      className={seen === undefined ? 'max-h-full max-w-full rounded-sm object-contain' : page ? 'h-full w-full object-cover object-top' : full ? 'h-full w-full object-cover' : 'max-h-[86%] max-w-[86%] object-contain'} />
    return page ? image : stand(image)
  }
  if (step === 0) return picture(src, 1)
  if (step === 1 && !cloud && viewer === 'image' && e.size < 40 * 1024 * 1024) return picture(`${mediaUrl(e.path)}?v=${Math.round(e.mtime)}`, 2)
  if (drawn && mini === undefined) return null
  if (drawn && mini) return <Mini e={e} mini={mini} w={w} h={h} cover={seen !== undefined} />
  return stand(<img src={thumbUrl(e, icon > 90 ? 256 : 96, true)} alt="" draggable={false} style={{ width: icon, height: icon }} className="object-contain" onError={() => further(3)} />)
}
