import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from 'react'
import type { LucideIcon } from 'lucide-react'
import { JUDGE_CRITERIA, type JudgeCriterion, type JudgeScore, type Sample } from '../../shared/modelLabRecord'
import { useHost } from '../ui/host'

/** The colour that stands for a model wherever it is drawn. */
export const seriesColor = (i: number): string => (i >= 0 && i < 4 ? `var(--series-${i + 1})` : 'var(--series-rest)')
export const Swatch = ({ color }: { color: string }) => <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: color }} />

export const fmtMs = (ms: number | undefined): string => (ms === undefined || !Number.isFinite(ms) ? '—' : ms < 1000 ? `${Math.round(ms)} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s` : `${Math.floor(ms / 60_000)}m ${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}s`)
export const fmtInt = (n: number | undefined): string => (n === undefined || !Number.isFinite(n) ? '—' : Math.round(n).toLocaleString('en-US'))
/** Two figures that count, however small the amount: a cheap model's $0.00042 is not $0.00. */
export function fmtUsd(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—'
  if (n === 0) return '$0'
  if (n >= 100) return `$${Math.round(n).toLocaleString('en-US')}`
  return n >= 1 ? `$${n.toFixed(2)}` : `$${n.toFixed(Math.min(7, Math.max(2, 1 - Math.floor(Math.log10(n)))))}`
}
/** On an axis: $50, not $50.00. */
const fmtTick = (n: number): string => (n >= 1 ? `$${+n.toFixed(2)}` : fmtUsd(n))
const fmtChars = (n: number): string => (n >= 1000 ? `${+(n / 1000).toFixed(1)}k` : String(n))

export function Section({ title, icon: Icon, note, actions, children, className = '' }: { title: string; icon?: LucideIcon; note?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`ml-section ${className}`} aria-label={title}>
      <header>{Icon ? <Icon size={15} strokeWidth={1.6} aria-hidden className="shrink-0 text-tx3" /> : null}<h3>{title}</h3>{note ? <span className="min-w-0 flex-1 truncate text-xs text-tx3" title={typeof note === 'string' ? note : undefined}>{note}</span> : <span className="flex-1" />}{actions}</header>
      <div className="ml-section-body">{children}</div>
    </section>
  )
}

export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: ReadonlyArray<readonly [T, string]>; onChange(v: T): void }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map(([v, text]) => <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}>{text}</button>)}
    </div>
  )
}

/** The element's own size, so a chart is drawn in real pixels and its text is never stretched. Hidden, it keeps the last one. */
export function useSize<T extends HTMLElement>(): [RefObject<T | null>, { w: number; h: number }] {
  const ref = useRef<T>(null)
  const host = useHost()
  const [size, setSize] = useState({ w: 0, h: 0 })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const read = () => el.clientWidth && setSize(s => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }))
    const observer = new host.ResizeObserver(read)
    observer.observe(el)
    read()
    return () => observer.disconnect()
  }, [host])
  return [ref, size]
}

/** A round step that puts about `count` ticks between 0 and `max`. */
export function niceStep(max: number, count = 4): number {
  if (!(max > 0)) return 1
  const rough = max / count
  const mag = 10 ** Math.floor(Math.log10(rough))
  return [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= rough - 1e-12) ?? 10 * mag
}
const ticksTo = (max: number, step: number) => Array.from({ length: Math.floor(max / step + 1e-9) + 1 }, (_, i) => i * step)

interface Box { l: number; r: number; t: number; b: number }
const meet = (a: Box, b: Box) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b

/** Finds room for the name of each mark inside the plot: beside it, above, on the other side, below, then further away. A name
 *  never covers another name or any mark. Without room it is null when `strict`, else it goes where it covers least. `taken`
 *  grows with every name placed, so a second call keeps clear of the first. */
export function placeLabels(marks: ReadonlyArray<{ x: number; y: number; r: number; w: number; h: number }>, plot: Box, taken: Box[], strict = false): Array<Box | null> {
  return marks.map(({ x, y, r, w, h }) => {
    const at = (l: number, t: number): Box => ({ l, r: l + w, t, b: t + h })
    const inX = Math.min(Math.max(x - w / 2, plot.l + 4), plot.r - w - 4)
    const spots = [at(x + r + 8, y - h / 2), at(inX, y - r - 5 - h), at(x - r - 8 - w, y - h / 2), at(inX, y + r + 5)]
    if (!strict) for (let i = 1; i <= 8; i += 1) for (const d of [-1, 1]) spots.push(at(x + r + 8, y - h / 2 + (d * i * h) / 2), at(inX, y - h / 2 + d * (r + h / 2 + (i * h) / 2)))
    const inside = spots.filter(s => s.l >= plot.l + 2 && s.r <= plot.r - 2 && s.t >= plot.t + 2 && s.b <= plot.b - 2)
    const hits = (s: Box) => taken.filter(o => meet(s, o)).length
    const spot = inside.find(s => !hits(s)) ?? (strict ? null : [...inside].sort((a, b) => hits(a) - hits(b))[0] ?? at(Math.max(plot.l + 4, inX), Math.max(plot.t + 2, y - r - 5 - h)))
    if (spot) taken.push({ l: spot.l - 4, r: spot.r + 4, t: spot.t - 1, b: spot.b + 1 })
    return spot
  })
}
const markBox = (x: number, y: number, r: number): Box => ({ l: x - r - 2, r: x + r + 2, t: y - r - 2, b: y + r + 2 })
const HALO = { paintOrder: 'stroke', stroke: 'var(--ml-field)', strokeWidth: 5, strokeLinejoin: 'round' } as const
const nameWidth = (s: string) => s.length * 7.9 // 14 px, semibold
const axisWidth = (s: string) => s.length * 7.3 // 12 px, mono

/** The field a chart is drawn on: a sunken plate with its grid, so the drawing has a place even where there is no data. */
function Field({ x, y, w, h, xs, ys }: { x: number; y: number; w: number; h: number; xs: readonly number[]; ys: readonly number[] }) {
  return <>
    <rect x={x} y={y} width={w} height={h} rx={4} fill="var(--ml-field)" />
    {ys.filter(v => v > y + 1 && v < y + h - 1).map(v => <line key={`y${v}`} x1={x} x2={x + w} y1={v} y2={v} stroke="var(--ln-soft)" />)}
    {xs.filter(v => v > x + 1 && v < x + w - 1).map(v => <line key={`x${v}`} x1={v} x2={v} y1={y} y2={y + h} stroke="var(--ln-soft)" />)}
  </>
}

// ---------------------------------------------------------------- Output over time

export interface RaceLane { key: string; name: string; color: string; samples: readonly Sample[]; running: boolean; failed: boolean }

/** Output against time, one line per model. Flat is waiting, broken is thinking, solid is the answer, steep is fast and the
 *  end of a line is when it finished and how much it wrote: what three bar charts said apart. Draws while the models write. */
export function OutputOverTime({ lanes, nowMs }: { lanes: readonly RaceLane[]; nowMs?: Record<string, number> }) {
  const [box, { w, h }] = useSize<HTMLDivElement>()
  const drawn = lanes.map(l => {
    const pts: Array<[number, number, boolean]> = l.samples.map(([ms, think, ans]) => [ms, think + ans, ans > 0])
    const last = pts[pts.length - 1]
    const live = l.running ? nowMs?.[l.key] : undefined
    if (live !== undefined && live > (last?.[0] ?? 0)) pts.push([live, last?.[1] ?? 0, last?.[2] ?? false])
    return { ...l, pts }
  }).filter(l => l.pts.length)
  const M = { l: 44, r: 2, t: 28, b: 26 }
  const pw = Math.max(1, w - M.l - M.r), ph = Math.max(1, h - M.t - M.b)
  const spanX = Math.max(1000, ...drawn.flatMap(l => l.pts.map(p => p[0]))) * 1.02
  const stepX = niceStep(spanX / 1000, Math.max(4, Math.floor(pw / 80)))
  const topY = Math.max(100, ...drawn.flatMap(l => l.pts.map(p => p[1])))
  const stepY = niceStep(topY, Math.max(2, Math.min(5, Math.floor(ph / 52))))
  const maxY = Math.ceil(topY / stepY) * stepY
  const x = (ms: number) => M.l + (ms / spanX) * pw
  const y = (n: number) => M.t + ph - (n / maxY) * ph
  const ends = drawn.map(l => {
    const [ms, n] = l.pts[l.pts.length - 1]
    const text = `${l.name}  ${l.failed ? 'stopped at ' : ''}${fmtMs(ms)}`
    return { text, x: x(ms), y: y(n), r: 5.5, w: nameWidth(text), h: 18 }
  })
  const spots = placeLabels(ends, { l: M.l, r: M.l + pw, t: M.t, b: M.t + ph }, ends.map(e => markBox(e.x, e.y, e.r)))
  const ticksX = ticksTo(spanX / 1000, stepX), ticksY = ticksTo(maxY, stepY)

  return (
    <div ref={box} className="ml-plot" role="img" aria-label={`Output over time. ${drawn.map(l => `${l.name}: ${fmtInt(l.pts[l.pts.length - 1][1])} characters after ${fmtMs(l.pts[l.pts.length - 1][0])}`).join('; ')}`}>
      {w > 0 && h > 0 ? (
        <svg width={w} height={h} className="ml-svg">
          <text x={0} y={12} className="ml-axis">Characters written</text>
          <g transform={`translate(${w - 158},8)`}>
            <line x1={0} x2={18} y1={0} y2={0} stroke="var(--tx3)" strokeWidth={2} strokeDasharray="2 4" strokeLinecap="round" /><text x={24} y={4} className="ml-axis">thinking</text>
            <line x1={88} x2={106} y1={0} y2={0} stroke="var(--tx3)" strokeWidth={2} strokeLinecap="round" /><text x={112} y={4} className="ml-axis">answer</text>
          </g>
          <Field x={M.l} y={M.t} w={pw} h={ph} xs={ticksX.map(t => x(t * 1000))} ys={ticksY.map(y)} />
          {ticksY.map(t => <text key={t} x={M.l - 8} y={y(t) + 4} textAnchor="end" className="ml-axis">{fmtChars(t)}</text>)}
          {ticksX.map(t => <text key={t} x={x(t * 1000)} y={h - 6} textAnchor={t === 0 ? 'start' : 'middle'} className="ml-axis">{t === 0 ? '0' : `${+t.toFixed(2)} s`}</text>)}
          {drawn.map(l => {
            const turn = l.pts.findIndex(p => p[2])
            const at = (p: readonly [number, number, boolean]) => `${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`
            // Silence before the first sign of life runs along the floor; a line never slopes up out of nothing.
            const think = turn < 0 ? l.pts : l.pts.slice(0, Math.max(1, turn))
            const lead = `M${x(0)},${y(0)}L${x(l.pts[0][0]).toFixed(1)},${y(0)}L${at(l.pts[0])}`
            const [ms, n] = l.pts[l.pts.length - 1]
            return (
              <g key={l.key} fill="none" stroke={l.color} strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" opacity={l.failed ? 0.55 : 1}>
                <path d={`M${x(l.pts[0][0]).toFixed(1)},${y(0)}L${l.pts.map(at).join('L')}L${x(ms).toFixed(1)},${y(0)}Z`} fill={l.color} fillOpacity={0.09} stroke="none" />
                <path d={lead} strokeOpacity={0.45} />
                {turn !== 0 ? <path d={`M${think.map(at).join('L')}`} strokeDasharray="1.5 5" /> : null}
                {turn >= 0 ? <path d={`M${l.pts.slice(Math.max(0, turn - 1)).map(at).join('L')}`} /> : null}
                <circle cx={x(ms)} cy={y(n)} r={l.running ? 4 : 5.5} fill={l.running ? 'var(--ml-field)' : l.color} />
              </g>
            )
          })}
          {ends.map((e, i) => <text key={e.text} x={spots[i]!.l} y={spots[i]!.t + 14} className="ml-name" style={HALO}>{e.text}</text>)}
        </svg>
      ) : null}
    </div>
  )
}

// ---------------------------------------------------------------- Value map

export interface ValuePoint { key: string; name: string; color: string; x: number; y: number; /** Drawn as the size of the mark. */ size?: number }
/** A model that is not being compared: drawn small and grey, so the others have something to stand against. */
export interface MarketPoint { id: string; name: string; x: number; y: number }

/** The points nothing else beats on both price and quality, cheapest first. */
export function bestValue<P extends { x: number; y: number }>(points: readonly P[]): P[] {
  const out: P[] = []
  for (const p of [...points].sort((a, b) => a.x - b.x || b.y - a.y)) if (!out.length || p.y > out[out.length - 1].y) out.push(p)
  return out
}

/** Quality against price. The stepped line joins the best value at each price; a mark under it is beaten on both counts. A few
 *  points alone get lines to both axes, so each can be read off; with a `market` behind them its best models are named too. */
export function ValueMap({ points, market = [], onPick, xLabel, yLabel, sizeLabel, yMax, empty }: {
  points: readonly ValuePoint[]; market?: readonly MarketPoint[]; onPick?(id: string): void; xLabel: string; yLabel: string; sizeLabel?: string; yMax: number; empty: string
}) {
  const [box, { w, h }] = useSize<HTMLDivElement>()
  const usable = points.filter(p => p.x > 0 && Number.isFinite(p.y))
  const left = points.filter(p => !usable.includes(p)) // free or without a price: no place on this axis, so they are named
  const all: ReadonlyArray<{ x: number; y: number }> = [...usable, ...market]
  const M = { l: 34, r: 2, t: left.length ? 44 : 28, b: 44 }
  const pw = Math.max(1, w - M.l - M.r), ph = Math.max(1, h - M.t - M.b), floor = M.t + ph
  const xs = all.map(p => p.x), ys = all.map(p => p.y)
  const loX = Math.min(...xs), hiX = Math.max(...xs)
  // Prices of models lie far apart: from eight times on, equal steps are equal ratios.
  const log = hiX / loX >= 8
  const [ax, bx] = log ? [Math.log10(loX) - 0.15, Math.log10(hiX) + 0.25] : [0, hiX * 1.3]
  const x = (v: number) => M.l + (((log ? Math.log10(v) : v) - ax) / (bx - ax)) * pw
  // At least three tenths of the scale is shown, so a small difference is not drawn as a large one.
  const spanY = Math.max(yMax * 0.3, (Math.max(...ys) - Math.min(...ys)) * 1.15)
  const stepY = niceStep(spanY, Math.max(3, Math.min(6, Math.floor(ph / 70))))
  const loY = Math.max(0, Math.floor((Math.max(...ys) - spanY) / stepY) * stepY)
  const hiY = Math.min(yMax, Math.ceil((Math.max(...ys) + stepY * 0.3) / stepY) * stepY)
  const y = (v: number) => floor - ((v - loY) / (hiY - loY || 1)) * ph
  const ticksX = log
    ? Array.from({ length: Math.ceil(bx) - Math.floor(ax) + 1 }, (_, i) => 10 ** (Math.floor(ax) + i)).flatMap(d => (pw / (bx - ax) > 130 ? [d, d * 3] : [d])).filter(t => Math.log10(t) >= ax && Math.log10(t) <= bx)
    : ticksTo(bx, niceStep(bx, 4)).filter(t => t > 0)
  const ticksY = ticksTo(hiY - loY, stepY).map(t => loY + t)
  const big = Math.max(...usable.map(p => p.size ?? 0))
  const sized = usable.some(p => p.size !== big)
  const r = (p: ValuePoint) => (sized && p.size ? 5 + 8 * Math.sqrt(p.size / big) : 8)
  const front = bestValue(all)
  const edge = front.length ? `M${x(front[0].x)},${floor}${front.map((p, i) => `L${x(p.x)},${i ? y(front[i - 1].y) : y(p.y)}L${x(p.x)},${y(p.y)}`).join('')}L${M.l + pw},${y(front[front.length - 1].y)}` : ''
  const figure = (p: { x: number; y: number }) => `${+p.y.toFixed(1)} for ${fmtUsd(p.x)}`
  const plot = { l: M.l, r: M.l + pw, t: M.t, b: floor }
  const taken = usable.map(p => markBox(x(p.x), y(p.y), r(p)))
  const spots = placeLabels(usable.map(p => ({ x: x(p.x), y: y(p.y), r: r(p), w: Math.max(nameWidth(p.name), axisWidth(figure(p))), h: 35 })), plot, taken)
  // The market's best are named too, dearest first, wherever that leaves the compared models readable.
  const best = market.filter(p => front.includes(p)).sort((a, b) => b.y - a.y)
  const named = placeLabels(best.map(p => ({ x: x(p.x), y: y(p.y), r: 4, w: axisWidth(p.name), h: 15 })), plot, taken, true)

  return (
    <div ref={box} className="ml-plot">
      {!all.length ? <p className="ml-empty">{empty}</p> : w > 0 && h > 0 ? <>
        <svg width={w} height={h} className="ml-svg" role="img" aria-label={`${yLabel} against ${xLabel}. ${usable.map(p => `${p.name}: ${p.y.toFixed(1)}, ${fmtUsd(p.x)}`).join('; ')}${market.length ? `; among ${market.length} other models` : ''}`}>
          <text x={0} y={14} className="ml-axis">{yLabel}</text>
          {left.length ? <text x={0} y={32} className="ml-axis">not placed, no cost: {left.map(p => p.name).join(', ')}</text> : null}
          {sizeLabel && sized ? <text x={w - 2} y={14} textAnchor="end" className="ml-axis">{sizeLabel}</text> : null}
          <Field x={M.l} y={M.t} w={pw} h={ph} xs={ticksX.map(x)} ys={ticksY.map(y)} />
          {ticksY.map(t => <text key={t} x={M.l - 8} y={y(t) + 4} textAnchor="end" className="ml-axis">{+t.toFixed(1)}</text>)}
          {ticksX.map(t => <text key={t} x={x(t)} y={h - 25} textAnchor="middle" className="ml-axis">{fmtTick(t)}</text>)}
          <text x={M.l + pw / 2} y={h - 6} textAnchor="middle" className="ml-axis">{xLabel}</text>
          {all.length > 1 ? <>
            <path d={`${edge}L${M.l + pw},${floor}Z`} fill="var(--plate)" />
            <path d={edge} fill="none" stroke="var(--tx3)" strokeWidth={1.5} strokeDasharray="5 4" />
          </> : null}
          {market.length || usable.length > 4 ? null : usable.map(p => <path key={p.key} d={`M${M.l},${y(p.y)}H${x(p.x)}V${floor}`} fill="none" stroke={p.color} strokeOpacity={0.4} />)}
          {best.map((p, i) => (named[i] ? <text key={p.id} x={named[i].l} y={named[i].t + 12} className="ml-axis" style={HALO}>{p.name}</text> : null))}
        </svg>
        {/* A convenience for the pointer: the model list does the same from the keyboard, so these are not tab stops. */}
        {market.map(p => <button key={p.id} type="button" tabIndex={-1} aria-hidden className="ml-mark" aria-disabled={!onPick} style={{ left: x(p.x), top: y(p.y) }} title={`${p.name}: ${figure(p)}${onPick ? '. Click to compare it' : ''}`} onClick={() => onPick?.(p.id)} />)}
        <svg width={w} height={h} className="ml-svg pointer-events-none" aria-hidden>
          {usable.map(p => <circle key={p.key} cx={x(p.x)} cy={y(p.y)} r={r(p)} fill={p.color} fillOpacity={front.includes(p) ? 1 : 0.35} stroke={p.color} strokeWidth={2} />)}
          {usable.map((p, i) => <g key={p.key} style={HALO}><text x={spots[i]!.l} y={spots[i]!.t + 14} className="ml-name">{p.name}</text><text x={spots[i]!.l} y={spots[i]!.t + 31} className="ml-axis">{figure(p)}</text></g>)}
        </svg>
      </> : null}
    </div>
  )
}

// ---------------------------------------------------------------- Dots on one scale

export interface DotRow { label: string; values: Array<number | undefined>; /** The same figure of models that are not compared. */ market?: readonly number[] }

/** One line per subject, every model a dot on the same scale: the distance between dots is the difference. Fine strokes behind
 *  them are the rest of the market. */
export function DotRows({ rows, names, colors, max = 100, empty = 'No published index for these models.' }: { rows: readonly DotRow[]; names: readonly string[]; colors: readonly string[]; max?: 10 | 100; empty?: string }) {
  const shown = rows.filter(r => r.values.some(v => v !== undefined))
  const all = shown.flatMap(r => [...r.values.filter((v): v is number => v !== undefined), ...(r.market ?? [])])
  if (!all.length) return <p className="ml-empty">{empty}</p>
  const unit = max / 10
  const hi = Math.min(max, Math.ceil((Math.max(...all) + 0.3 * unit) / unit) * unit)
  const lo = Math.max(0, Math.min(hi - 3 * unit, Math.floor((Math.min(...all) - 0.3 * unit) / unit) * unit))
  const at = (v: number) => `${((v - lo) / (hi - lo)) * 100}%`
  const ticks = ticksTo(hi - lo, (hi - lo) / unit > 5 ? 2 * unit : unit).map(t => lo + t)
  const cols = { gridTemplateColumns: `${max === 10 ? 86 : 116}px minmax(0, 1fr) repeat(${names.length}, 32px)` }
  // Dots that would hide each other step apart, up and down, by a share of the track's height.
  const shift = (values: DotRow['values'], i: number) => {
    const near = values.flatMap((v, j) => (v !== undefined && Math.abs(v - values[i]!) < (hi - lo) * 0.03 ? [j] : []))
    return `calc(${50 + (near.indexOf(i) - (near.length - 1) / 2) * 27}% - 6px)`
  }
  return (
    <div className="ml-dots">
      <div className="ml-dots-row !min-h-0 !flex-none" style={cols} aria-hidden><span /><span />{colors.map((c, i) => <span key={i} className="flex justify-end"><Swatch color={c} /></span>)}</div>
      {shown.map(row => {
        const present = row.values.filter((v): v is number => v !== undefined)
        const top = Math.max(...present)
        return (
          <div key={row.label} className="ml-dots-row" style={cols}>
            <span className="truncate text-sm text-tx" title={row.label}>{row.label}</span>
            <div className="ml-dots-track" aria-hidden>
              {ticks.map(t => <i key={t} style={{ left: at(t) }} />)}
              {row.market?.map((v, i) => <u key={i} style={{ left: at(v) }} />)}
              <b style={{ left: at(Math.min(...present)), right: `calc(100% - ${at(top)})` }} />
              {row.values.map((v, i) => (v === undefined ? null : <span key={i} title={`${names[i]}: ${+v.toFixed(1)}`} style={{ left: at(v), top: shift(row.values, i), background: colors[i] }} />))}
            </div>
            {row.values.map((v, i) => <span key={i} className={`num text-right text-sm ${v === top && present.length > 1 ? 'font-semibold text-tx' : 'text-tx2'}`}><span className="sr-only">{names[i]}: </span>{v === undefined ? '—' : max === 10 ? v.toFixed(1) : Math.round(v)}</span>)}
          </div>
        )
      })}
      <div className="ml-dots-row !min-h-0 !flex-none" style={cols} aria-hidden><span /><div className="relative h-4">{ticks.map(t => <span key={t} className="ml-axis absolute -translate-x-1/2" style={{ left: at(t) }}>{t}</span>)}</div></div>
    </div>
  )
}

/** The names that go with the colours, for a chart whose marks carry none. */
export const Legend = ({ names, colors }: { names: readonly string[]; colors: readonly string[] }) => (
  <span className="flex min-w-0 flex-wrap justify-end gap-x-3 text-xs text-tx2">{names.map((n, i) => <span key={i} className="inline-flex items-center gap-1.5"><Swatch color={colors[i]} />{n}</span>)}</span>
)

// ---------------------------------------------------------------- Boards: one row per model

export const CRITERION: Record<JudgeCriterion, string> = { accuracy: 'Accuracy', instructions: 'Instructions', reasoning: 'Reasoning', clarity: 'Clarity' }

/** One measure of every model. `best` says which end is good; without it nothing is marked. `big` is a score: "1.6 times worse"
 *  means nothing there, so it only marks the best. */
export interface Measure { head: string; tip: string; values: Array<number | undefined>; show(n: number): string; best?: 'min' | 'max'; big?: boolean; bar?: false }

/** A figure of one model within its measure: marked when it is the best, else by how much it trails, over a bar of its size. */
export function Figure({ m, i, color }: { m: Measure; i: number; color: string }) {
  const v = m.values[i]
  const present = m.values.filter((n): n is number => n !== undefined)
  const best = m.best && present.length > 1 ? (m.best === 'min' ? Math.min(...present) : Math.max(...present)) : undefined
  const ratio = m.big || v === undefined || best === undefined || !best || !v || v === best ? 0 : m.best === 'min' ? v / best : best / v
  const most = Math.max(...present, 0)
  return (
    <td>
      <span className="flex items-baseline justify-end gap-2">
        {ratio >= 1.05 ? <span className="text-xs text-tx3">{ratio >= 10 ? Math.round(ratio) : ratio.toFixed(1)}×</span> : null}
        <span className={`${m.big ? 'ml-big' : ''} ${v !== undefined && v === best ? 'ml-best' : ''}`}>{v === undefined ? '—' : m.show(v)}</span>
      </span>
      {m.bar === false ? null : <span className="ml-cellbar" data-table-bar={v === undefined ? undefined : ''} aria-hidden>{v === undefined || most <= 0 ? null : <i style={{ width: `${Math.max(1, (v / most) * 100)}%`, background: color }} />}</span>}
    </td>
  )
}

export interface CardLane {
  key: string; name: string; color: string; score?: JudgeScore
  totalMs?: number; firstWordMs?: number; tokensPerSec?: number; costUsd?: number; tokensIn?: number; tokensOut?: number; tokensThinking?: number; provider?: string
}

/** Every exact figure of a comparison once, one row per model: another model adds a row and squeezes nothing. */
export function Scorecard({ lanes }: { lanes: readonly CardLane[] }) {
  const measures: Measure[] = [
    ...(lanes.some(l => l.score) ? [{ head: 'Judge', tip: 'Score of the whole answer, 0 to 10', values: lanes.map(l => l.score?.overall), show: (n: number) => n.toFixed(1), best: 'max' as const, big: true }] : []),
    { head: 'Time', tip: 'From sending the prompt to the end of the answer', values: lanes.map(l => l.totalMs), show: fmtMs, best: 'min' },
    { head: 'First word', tip: 'From sending the prompt to the first word of the answer, thinking left out', values: lanes.map(l => l.firstWordMs), show: fmtMs, best: 'min' },
    { head: 'Tokens per second', tip: 'Writing speed', values: lanes.map(l => l.tokensPerSec), show: n => n.toFixed(n < 100 ? 1 : 0), best: 'max' },
    { head: 'Cost', tip: 'What this answer cost', values: lanes.map(l => l.costUsd), show: fmtUsd, best: 'min' },
    { head: 'Tokens in', tip: 'Length of the prompt as this model counts it', values: lanes.map(l => l.tokensIn), show: fmtInt },
    { head: 'Tokens out', tip: 'Everything it wrote, thinking included', values: lanes.map(l => l.tokensOut), show: fmtInt },
    { head: 'Thinking', tip: 'Share of the tokens out that went into thinking', values: lanes.map(l => (l.tokensOut ? (l.tokensThinking ?? 0) / l.tokensOut : undefined)), show: n => `${Math.round(n * 100)}%` }
  ]
  return (
    <table className="ml-board">
      <thead><tr><th scope="col">Model</th>{measures.map(m => <th key={m.head} scope="col" title={m.tip}>{m.head}</th>)}<th scope="col">Served by</th></tr></thead>
      <tbody>{lanes.map((l, i) => (
        <tr key={l.key}>
          <th scope="row"><span className="flex min-w-0 items-center gap-2.5"><Swatch color={l.color} /><span className="truncate" title={l.name}>{l.name}</span></span></th>
          {measures.map(m => <Figure key={m.head} m={m} i={i} color={l.color} />)}
          <td className="truncate !font-sans" title={l.provider}>{l.provider ?? '—'}</td>
        </tr>
      ))}</tbody>
    </table>
  )
}
export const criterionRows = (lanes: ReadonlyArray<{ score?: JudgeScore }>): DotRow[] => [
  { label: 'Overall', values: lanes.map(l => l.score?.overall) }, ...JUDGE_CRITERIA.map(c => ({ label: CRITERION[c], values: lanes.map(l => l.score?.[c]) }))
]

// ---------------------------------------------------------------- Usage

/** Every day of the range, so a day without work is a gap and not a missing column. */
export function fillDays(days: readonly string[]): string[] {
  if (!days.length) return []
  const out: string[] = []
  const last = days[days.length - 1]
  for (const d = new Date(`${days[0]}T12:00:00Z`); out.length < 400; d.setUTCDate(d.getUTCDate() + 1)) {
    const key = d.toISOString().slice(0, 10)
    out.push(key)
    if (key >= last) break
  }
  return out
}

export function SpendByDay({ daily, colorOf, nameOf }: { daily: ReadonlyArray<{ day: string; model: string; costUsd: number }>; colorOf(model: string): string; nameOf(model: string): string }) {
  const { days, byDay, step, max } = useMemo(() => {
    const byDay = new Map<string, Array<{ model: string; costUsd: number }>>()
    for (const d of daily) if (d.costUsd > 0) byDay.set(d.day, [...(byDay.get(d.day) ?? []), d])
    const top = Math.max(0, ...[...byDay.values()].map(l => l.reduce((s, m) => s + m.costUsd, 0)))
    const step = niceStep(top, 4)
    return { days: fillDays([...byDay.keys()].sort()), byDay, step, max: Math.max(step, Math.ceil(top / step) * step) }
  }, [daily])
  if (!days.length) return <p className="ml-empty">No spend in this time.</p>
  const every = Math.ceil(days.length / 10)
  const short = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  return (
    <div className="ml-days">
      <div className="ml-days-plot">
        {ticksTo(max, step).map(t => <i key={t} style={{ bottom: `${(t / max) * 100}%` }}><span className="ml-axis">{fmtTick(t)}</span></i>)}
        {days.map(day => {
          const items = [...(byDay.get(day) ?? [])].sort((a, b) => b.costUsd - a.costUsd)
          const sum = items.reduce((s, m) => s + m.costUsd, 0)
          return (
            <div key={day} className="ml-day" title={items.length ? `${short(day)}: ${fmtUsd(sum)}. ${items.slice(0, 5).map(m => `${nameOf(m.model)} ${fmtUsd(m.costUsd)}`).join(', ')}` : `${short(day)}: nothing spent`}>
              {items.map(m => <span key={m.model} style={{ height: `${(m.costUsd / max) * 100}%`, background: colorOf(m.model) }} />)}
            </div>
          )
        })}
      </div>
      <div className="ml-days-axis">{days.map((d, i) => <span key={d} className="ml-axis">{i % every === 0 ? <span>{short(d)}</span> : null}</span>)}</div>
    </div>
  )
}
