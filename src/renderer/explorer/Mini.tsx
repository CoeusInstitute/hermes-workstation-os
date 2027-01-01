import { type CSSProperties, memo } from 'react'
import { archiveMediaUrl } from '../../shared/canvasFiles'
import type { FxEntry, FxMini, MiniBlock } from '../../shared/explorer'
import { isDarkHex, SlideCanvas } from '../ui/FilePreviewBody'
import { FileIcon } from '../viewport/fileIcon'

/** A file drawn small from its own contents (`fxMini.ts`): laid out at its real size and scaled, so it looks like the page
 *  it is. `cover` fills the width and lets the bottom run out of sight, for a sheet in a folder. */

const hex = (c: string | undefined): string | undefined => (c ? `#${c}` : undefined)

function Blocks({ blocks, path, at, dark }: { blocks: MiniBlock[]; path: string; at: number; dark: boolean }) {
  return blocks.map((b, i) => {
    if (b.kind === 'picture') return <img key={i} src={archiveMediaUrl(path, b.entry, at)} alt="" draggable={false} style={{ width: b.width, height: b.height, maxWidth: '100%', objectFit: 'contain', objectPosition: b.align ?? 'left', margin: b.align === 'center' ? '0 auto' : b.align === 'right' ? '0 0 0 auto' : undefined, display: 'block' }} />
    if (b.kind === 'text') {
      const on = b.fill ? isDarkHex(b.fill) : dark
      return (
        <div key={i} style={{ textAlign: b.align, backgroundColor: hex(b.fill), color: b.fill ? (on ? 'var(--paper)' : 'var(--paper-ink)') : undefined, marginTop: b.before, marginBottom: b.after, paddingLeft: b.indent + (b.list ? 14 : 0), textIndent: b.list ? -12 : undefined, lineHeight: b.line >= 4 ? `${b.line}px` : b.line * 1.2, whiteSpace: 'pre-wrap', overflowWrap: 'break-word' }}>
          {b.list ? <span style={{ fontSize: b.runs[0].size }}>{'\u2022  '}</span> : null}
          {b.runs.map((r, n) => <span key={n} style={{ fontSize: r.size, fontWeight: r.bold ? 650 : undefined, fontStyle: r.italic ? 'italic' : undefined, color: hex(r.color) }}>{r.text}</span>)}
        </div>
      )
    }
    const wide = Math.max(...b.rows.map(r => r.cells.reduce((sum, c) => sum + c.width, 0)))
    return (
      <div key={i} style={{ width: wide, maxWidth: '100%', margin: b.align === 'center' ? '0 auto' : b.align === 'right' ? '0 0 0 auto' : undefined, border: b.lines ? '0.75px solid var(--paper-line)' : undefined }}>
        {b.rows.map((r, n) => (
          <div key={n} style={{ display: 'flex', minHeight: r.height, borderTop: b.lines && n ? '0.75px solid var(--paper-line)' : undefined }}>
            {r.cells.map((c, m) => {
              const on = c.fill ? isDarkHex(c.fill) : dark
              return (
                <div key={m} style={{ flex: `${c.width} 1 0`, minWidth: 0, boxSizing: 'border-box', padding: c.pad.map(p => `${p}px`).join(' '), backgroundColor: hex(c.fill), color: c.fill ? (on ? 'var(--paper)' : 'var(--paper-ink)') : undefined, borderLeft: b.lines && m ? '0.75px solid var(--paper-line)' : undefined, display: 'flex', flexDirection: 'column', justifyContent: c.middle ? 'center' : undefined }}>
                  <Blocks blocks={c.blocks} path={path} at={at} dark={on} />
                </div>
              )
            })}
          </div>
        ))}
      </div>
    )
  })
}

/** `wide` x `high` is the size it is laid out at, before it is scaled into the tile. */
function Sheet({ wide, high, w, h, cover, style, children, kind }: { wide: number; high: number; w: number; h: number; cover?: boolean; style?: CSSProperties; children: React.ReactNode; kind: string }) {
  const scale = cover ? w / wide : Math.min(w / wide, h / high)
  return (
    <div data-fx-mini={kind} aria-hidden="true" className="shrink-0 overflow-hidden rounded-sm" style={{ width: Math.round(wide * scale), height: cover ? h : Math.round(high * scale), contain: 'strict', background: 'var(--paper)' }}>
      <div style={{ width: wide, height: cover ? h / scale : high, transform: `scale(${scale})`, transformOrigin: '0 0', overflow: 'hidden', boxSizing: 'border-box', color: 'var(--paper-ink)', ...style }}>{children}</div>
    </div>
  )
}

export const Mini = memo(function Mini({ e, mini, w, h, cover }: { e: Pick<FxEntry, 'path' | 'mtime'>; mini: FxMini; w: number; h: number; cover?: boolean }) {
  const fit = { w, h, cover, kind: mini.kind }
  if (mini.kind === 'page') {
    const dark = mini.fill ? isDarkHex(mini.fill) : false
    return <Sheet {...fit} wide={mini.width} high={mini.height} style={{ padding: mini.pad.map(p => `${p}px`).join(' '), background: hex(mini.fill), color: dark ? 'var(--paper)' : 'var(--paper-ink)', fontFamily: mini.serif ? 'var(--font-serif)' : undefined }}><Blocks blocks={mini.blocks} path={e.path} at={Math.round(e.mtime)} dark={dark} /></Sheet>
  }
  if (mini.kind === 'slide') {
    const high = (320 * mini.height) / mini.width
    return <Sheet {...fit} wide={320} high={high}><SlideCanvas filePath={e.path} slide={mini.slide} widthPt={mini.width} heightPt={mini.height} version={Math.round(e.mtime)} maxWidth={320} /></Sheet>
  }
  if (mini.kind === 'grid') {
    const cols = Math.min(6, Math.max(...mini.rows.map(r => r.length)))
    return (
      <Sheet {...fit} wide={400} high={(400 * h) / w}>
        {mini.rows.map((r, i) => (
          <div key={i} style={{ display: 'flex', height: 24, background: i ? undefined : 'var(--paper-head)', borderBottom: '1px solid var(--paper-line)', fontSize: 13, lineHeight: '23px', fontWeight: i ? undefined : 600 }}>
            {Array.from({ length: cols }, (_, c) => <span key={c} style={{ flex: '1 1 0', minWidth: 0, padding: '0 6px', overflow: 'hidden', whiteSpace: 'nowrap', borderRight: '1px solid var(--paper-line)' }}>{r[c] ?? ''}</span>)}
          </div>
        ))}
      </Sheet>
    )
  }
  const dark = { background: 'var(--sf)', color: 'var(--tx2)', padding: '12px 14px' }
  if (mini.kind === 'code') return <Sheet {...fit} wide={300} high={(300 * h) / w} style={{ ...dark, fontFamily: 'var(--font-mono)', fontSize: 12, lineHeight: '17px', whiteSpace: 'pre' }}>{mini.text.split('\n').map((line, i) => <div key={i} style={{ minHeight: 17, color: /^\s*(\/\/|#|\/?\*|<!--|--|"""|')/.test(line) ? 'var(--n1)' : /^\s*(import|export|from|class|def|function|const|package|using|<\w)/.test(line) ? 'var(--act)' : undefined }}>{line}</div>)}</Sheet>
  return (
    <Sheet {...fit} wide={230} high={(230 * h) / w} style={{ ...dark, fontSize: 14, lineHeight: '23px' }}>
      <div style={{ color: 'var(--tx3)', marginBottom: 4 }}>{mini.total.toLocaleString()} {mini.total === 1 ? 'entry' : 'entries'}</div>
      {mini.names.map((name, i) => <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 7, whiteSpace: 'nowrap' }}><FileIcon path={name} size={14} />{name.slice(name.lastIndexOf('/') + 1)}</div>)}
    </Sheet>
  )
})
