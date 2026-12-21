import { Trophy } from 'lucide-react'
import type { OpenRouterModelBenchmark } from '../../main/modelLab'
import type { ArenaMetricLane, ArenaSummary } from '../../shared/modelLabUtils'
import { shortModel } from '../chat/ModelMenus'

export const LANE_COLORS = ['var(--ac)', 'var(--ps)', 'var(--ng)', 'var(--nu)'] as const
export const laneColor = (idx: number) => LANE_COLORS[idx % LANE_COLORS.length]

const fmtMs = (ms: number | undefined) => (ms === undefined || !Number.isFinite(ms) ? '—' : ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`)
const fmtUsd = (n: number | null | undefined) => {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—'
  if (n === 0) return '$0.00'
  return n < 1 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`
}
const fmtInt = (n: number | undefined) => (n === undefined || !Number.isFinite(n) ? '—' : n.toLocaleString())

/** Reusable precision SVG horizontal track with crisp vertical reference gridlines and 0–100% scale. */
export function BarTrack({ segments, ticks = [25, 50, 75], className = 'h-2.5' }: {
  segments: Array<{ pct: number; color: string; opacity?: number }>
  ticks?: readonly number[]
  className?: string
}) {
  let cursor = 0
  return (
    <svg viewBox="0 0 100 8" preserveAspectRatio="none" className={`${className} w-full overflow-hidden rounded-sm bg-sunk shadow-[inset_0_0_0_1px_var(--ln-soft)]`} aria-hidden="true">
      {ticks.map(t => (
        <line key={t} x1={t} y1={0} x2={t} y2={8} stroke="var(--ln)" strokeOpacity={0.55} strokeWidth={0.5} vectorEffect="non-scaling-stroke" />
      ))}
      {segments.map((seg, idx) => {
        if (seg.pct <= 0) return null
        const x = cursor
        const w = Math.min(100 - x, seg.pct)
        cursor += w
        return <rect key={idx} x={x} y={0} width={w} height={8} rx={idx === 0 ? 1.2 : 0} fill={seg.color} fillOpacity={seg.opacity ?? 0.9} />
      })}
    </svg>
  )
}

/** Crisp full-width Artificial Analysis Intelligence Index (0–100) comparison chart — zero label truncation. */
export function IntelligenceBarChart({ lanes, benchmarks }: {
  lanes: readonly { laneId: string; model: string }[]
  benchmarks: Record<string, OpenRouterModelBenchmark>
}) {
  const items = lanes.map((l, idx) => ({
    key: l.laneId,
    idx,
    tag: `M${idx + 1}`,
    name: shortModel(l.model),
    score: benchmarks[l.model]?.intelligenceIndex
  }))
  const scored = items.filter(i => typeof i.score === 'number')
  if (!scored.length) return null
  const best = Math.max(...scored.map(i => i.score!))

  return (
    <div className="rounded-md border border-ln/70 bg-bg px-3 py-2.5" role="img" aria-label="Model Intelligence Index comparison">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <span className="label text-tx2">Intelligence Index (0–100)</span>
        <span className="text-xs text-tx3">Artificial Analysis</span>
      </div>
      <div className="space-y-2">
        {items.map(item => {
          const isBest = item.score !== undefined && scored.length >= 2 && item.score === best
          const pct = item.score !== undefined ? Math.max(3, Math.min(100, item.score)) : 0
          return (
            <div key={item.key} className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="h-2 w-2 shrink-0 rounded-sm" style={{ backgroundColor: laneColor(item.idx) }} />
                  <span className="num shrink-0 text-tx3">{item.tag}</span>
                  <span className="num truncate font-medium text-tx">{item.name}</span>
                </span>
                <span className={`num shrink-0 font-semibold ${isBest ? 'text-ps' : 'text-tx'}`}>
                  {item.score !== undefined ? item.score.toFixed(1) : '—'}
                </span>
              </div>
              <BarTrack segments={pct > 0 ? [{ pct, color: laneColor(item.idx), opacity: isBest ? 0.95 : 0.78 }] : []} />
            </div>
          )
        })}
      </div>
      <div className="num mt-1.5 flex justify-between text-xs text-tx3">
        <span>0</span><span>25</span><span>50</span><span>75</span><span>100</span>
      </div>
    </div>
  )
}

/** Post-run Latency Breakdown chart: TTFT + Decode stacked bars with full model names & explicit segment readouts. */
export function LatencySvgChart({ lanes, summary }: { lanes: readonly ArenaMetricLane[]; summary: ArenaSummary }) {
  const maxMs = Math.max(summary.maxElapsedMs, 100)
  return (
    <section className="flex flex-col justify-between rounded-lg border border-ln/80 bg-bg p-3.5" role="img" aria-label="Response latency comparison chart">
      <div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h4 className="label text-tx2">Latency Breakdown</h4>
          <div className="flex items-center gap-3 text-xs text-tx3">
            <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-ps" />TTFT</span>
            <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-ac" />Decode</span>
          </div>
        </div>
        <div className="space-y-3">
          {lanes.map((l, i) => {
            const total = l.elapsedMs ?? 0
            const ttft = Math.min(total, l.ttftMs ?? 0)
            const decode = Math.max(0, total - ttft)
            const ttftPct = total > 0 ? Math.max(ttft > 0 ? 2 : 0, (ttft / maxMs) * 100) : 0
            const decodePct = total > 0 ? Math.max(decode > 0 ? 2 : 0, (decode / maxMs) * 100) : 0
            const fastest = summary.fastestTotalId === l.laneId
            return (
              <div key={l.laneId} className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="h-2 w-2 shrink-0 rounded-sm" style={{ backgroundColor: laneColor(i) }} />
                    <span className="num shrink-0 text-tx3">M{i + 1}</span>
                    <span className="num truncate font-medium text-tx">{shortModel(l.model)}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {fastest ? <span className="rounded-sm bg-ps/14 px-1.5 py-0.5 text-xs font-medium text-ps">Fastest</span> : null}
                    <span className={`num font-semibold ${fastest ? 'text-ps' : 'text-tx'}`}>{fmtMs(l.elapsedMs)}</span>
                  </span>
                </div>
                <BarTrack segments={[
                  { pct: ttftPct, color: 'var(--ps)', opacity: 0.92 },
                  { pct: decodePct, color: 'var(--ac)', opacity: 0.85 }
                ]} />
                <div className="num flex items-center justify-between text-xs text-tx2">
                  <span>TTFT {fmtMs(l.ttftMs)}</span>
                  <span>Decode {total > 0 ? fmtMs(decode) : '—'}</span>
                </div>
              </div>
            )
          })}
        </div>
      </div>
      <div className="num mt-3 flex justify-between border-t border-ln-soft pt-1.5 text-xs text-tx3">
        <span>0s</span><span>{fmtMs(maxMs / 2)}</span><span>{fmtMs(maxMs)}</span>
      </div>
    </section>
  )
}

/** Post-run Token Composition chart: Input + Visible Output + Hidden Reasoning tokens reconciled per model. */
export function TokensSvgChart({ lanes, summary }: { lanes: readonly ArenaMetricLane[]; summary: ArenaSummary }) {
  const maxTok = Math.max(summary.maxTotalTokens, 10)
  return (
    <section className="flex flex-col justify-between rounded-lg border border-ln/80 bg-bg p-3.5" role="img" aria-label="Token usage composition chart">
      <div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h4 className="label text-tx2">Token Composition</h4>
          <div className="flex items-center gap-2.5 text-xs text-tx3">
            <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-nu" />In</span>
            <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-ac" />Visible</span>
            <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-ng" />Reason</span>
          </div>
        </div>
        <div className="space-y-3">
          {lanes.map((l, i) => {
            const pTok = l.promptTokens ?? 0
            const cTok = l.completionTokens ?? 0
            const rTok = Math.min(cTok, l.reasoningTokens ?? 0)
            const visTok = Math.max(0, cTok - rTok)
            const tot = pTok + cTok
            const pPct = tot > 0 ? Math.max(pTok > 0 ? 2 : 0, (pTok / maxTok) * 100) : 0
            const vPct = tot > 0 ? Math.max(visTok > 0 ? 2 : 0, (visTok / maxTok) * 100) : 0
            const rPct = tot > 0 ? Math.max(rTok > 0 ? 2 : 0, (rTok / maxTok) * 100) : 0
            return (
              <div key={l.laneId} className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="h-2 w-2 shrink-0 rounded-sm" style={{ backgroundColor: laneColor(i) }} />
                    <span className="num shrink-0 text-tx3">M{i + 1}</span>
                    <span className="num truncate font-medium text-tx">{shortModel(l.model)}</span>
                  </span>
                  <span className="num shrink-0 font-semibold text-tx">{tot > 0 ? `${fmtInt(tot)} tok` : '—'}</span>
                </div>
                <BarTrack segments={[
                  { pct: pPct, color: 'var(--nu)', opacity: 0.85 },
                  { pct: vPct, color: 'var(--ac)', opacity: 0.92 },
                  { pct: rPct, color: 'var(--ng)', opacity: 0.88 }
                ]} />
                <div className="num flex flex-wrap items-center justify-between gap-1 text-xs text-tx2">
                  <span>{fmtInt(pTok)} in · {fmtInt(visTok)} visible</span>
                  <span>{rTok > 0 ? `${fmtInt(rTok)} reasoning` : '0 reasoning'}</span>
                </div>
              </div>
            )
          })}
        </div>
      </div>
      <div className="num mt-3 flex justify-between border-t border-ln-soft pt-1.5 text-xs text-tx3">
        <span>0</span><span>{fmtInt(Math.round(maxTok / 2))}</span><span>{fmtInt(maxTok)} tok</span>
      </div>
    </section>
  )
}

/** Post-run Cost & Throughput comparison chart with minimum visible bar floor so 30x cheaper models stay legible. */
export function CostAndSpeedSvgChart({ lanes, summary }: { lanes: readonly ArenaMetricLane[]; summary: ArenaSummary }) {
  const maxCost = Math.max(summary.maxCostUsd, 0.0001)
  return (
    <section className="flex flex-col justify-between rounded-lg border border-ln/80 bg-bg p-3.5" role="img" aria-label="Cost per run comparison chart">
      <div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h4 className="label text-tx2">Cost &amp; Throughput</h4>
          {summary.costDeltaText ? (
            <span className="num rounded-sm bg-ac/12 px-1.5 py-0.5 text-xs font-medium text-ac">
              {summary.costDeltaText.split(' (')[0]}
            </span>
          ) : null}
        </div>
        <div className="space-y-3">
          {lanes.map((l, i) => {
            const cost = l.costUsd ?? 0
            const pct = cost > 0 ? Math.max(6, (cost / maxCost) * 100) : 0
            const cheapest = summary.cheapestId === l.laneId
            const ratio = cost > 0 && summary.minCostUsd > 0 && cost > summary.minCostUsd
              ? `${(cost / summary.minCostUsd).toFixed(1)}x cost`
              : null
            return (
              <div key={l.laneId} className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="h-2 w-2 shrink-0 rounded-sm" style={{ backgroundColor: laneColor(i) }} />
                    <span className="num shrink-0 text-tx3">M{i + 1}</span>
                    <span className="num truncate font-medium text-tx">{shortModel(l.model)}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {cheapest ? <span className="rounded-sm bg-ps/14 px-1.5 py-0.5 text-xs font-medium text-ps">Lowest</span> : null}
                    <span className={`num font-semibold ${cheapest ? 'text-ps' : 'text-tx'}`}>{fmtUsd(l.costUsd)}</span>
                  </span>
                </div>
                <BarTrack segments={pct > 0 ? [{ pct, color: cheapest ? 'var(--ps)' : laneColor(i), opacity: 0.9 }] : []} />
                <div className="num flex items-center justify-between text-xs text-tx2">
                  <span>{l.tokensPerSec !== undefined ? `${l.tokensPerSec} tok/s` : '—'}</span>
                  <span>{ratio ?? (cheapest ? 'Baseline cost' : l.provider || '—')}</span>
                </div>
              </div>
            )
          })}
        </div>
      </div>
      <div className="num mt-3 flex justify-between border-t border-ln-soft pt-1.5 text-xs text-tx3">
        <span>$0</span><span>{fmtUsd(maxCost / 2)}</span><span>{fmtUsd(maxCost)}</span>
      </div>
    </section>
  )
}

const barPct = (value: number | undefined, max: number): number => {
  if (value === undefined || !Number.isFinite(value) || value <= 0 || max <= 0) return 0
  return Math.max(4, Math.min(100, (value / max) * 100))
}

/** Audit-grade side-by-side post-run benchmark comparison matrix with equal-width model columns, inline proportional bars, sticky headers, and clear winner tags. */
export function PostRunBenchmarkTable({ lanes, summary, benchmarks }: {
  lanes: readonly ArenaMetricLane[]
  summary: ArenaSummary
  benchmarks: Record<string, OpenRouterModelBenchmark>
}) {
  const bestIntel = Math.max(...lanes.map(l => benchmarks[l.model]?.intelligenceIndex ?? -1))
  const maxTps = Math.max(0, ...lanes.map(l => l.tokensPerSec ?? 0))
  const maxReasoning = Math.max(0, ...lanes.map(l => l.reasoningTokens ?? 0))
  const singleBar = (pct: number, idx: number, winner?: boolean) =>
    pct > 0 ? [{ pct, color: laneColor(idx), opacity: winner ? 0.96 : 0.78 }] : []

  const rows: Array<{
    label: string
    hint: string
    cells: Array<{
      text: string
      delta?: string
      winner?: boolean
      segments?: Array<{ pct: number; color: string; opacity?: number }>
    }>
  }> = [
    {
      label: 'Total Latency',
      hint: 'Lower is faster',
      cells: lanes.map((l, idx) => {
        const ms = l.elapsedMs
        const delta = ms !== undefined && summary.minElapsedMs > 0 && ms > summary.minElapsedMs
          ? `+${fmtMs(ms - summary.minElapsedMs)}`
          : undefined
        const winner = summary.fastestTotalId === l.laneId
        return { text: fmtMs(ms), delta, winner, segments: singleBar(barPct(ms, summary.maxElapsedMs), idx, winner) }
      })
    },
    {
      label: 'Time to First Token',
      hint: 'Lower is faster',
      cells: lanes.map((l, idx) => {
        const winner = summary.fastestTtftId === l.laneId
        return { text: fmtMs(l.ttftMs), winner, segments: singleBar(barPct(l.ttftMs, summary.maxTtftMs), idx, winner) }
      })
    },
    {
      label: 'Throughput',
      hint: 'Higher is faster',
      cells: lanes.map((l, idx) => {
        const winner = summary.highestTpsId === l.laneId
        return {
          text: l.tokensPerSec !== undefined ? `${l.tokensPerSec} tok/s` : '—',
          winner,
          segments: singleBar(barPct(l.tokensPerSec, maxTps), idx, winner)
        }
      })
    },
    {
      label: 'Run Cost',
      hint: 'Lower is cheaper',
      cells: lanes.map((l, idx) => {
        const c = l.costUsd
        const delta = c !== undefined && summary.minCostUsd > 0 && c > summary.minCostUsd
          ? `${(c / summary.minCostUsd).toFixed(1)}x cost`
          : undefined
        const winner = summary.cheapestId === l.laneId
        return { text: fmtUsd(c), delta, winner, segments: singleBar(barPct(c, summary.maxCostUsd), idx, winner) }
      })
    },
    {
      label: 'Tokens (In / Out)',
      hint: 'Prompt / Completion',
      cells: lanes.map((l, idx) => {
        const pTok = l.promptTokens ?? 0
        const cTok = l.completionTokens ?? 0
        const hasTok = l.promptTokens !== undefined || l.completionTokens !== undefined
        const maxTok = Math.max(summary.maxTotalTokens, 1)
        const segments = hasTok && pTok + cTok > 0
          ? [
              ...(pTok > 0 ? [{ pct: Math.max(2, (pTok / maxTok) * 100), color: 'var(--nu)', opacity: 0.85 }] : []),
              ...(cTok > 0 ? [{ pct: Math.max(3, (cTok / maxTok) * 100), color: laneColor(idx), opacity: 0.88 }] : [])
            ]
          : []
        return {
          text: hasTok ? `${fmtInt(l.promptTokens)} / ${fmtInt(l.completionTokens)}` : '—',
          segments
        }
      })
    },
    {
      label: 'Reasoning Tokens',
      hint: 'Hidden thinking',
      cells: lanes.map((l, idx) => ({
        text: l.reasoningTokens
          ? fmtInt(l.reasoningTokens)
          : l.status === 'done' && l.completionTokens !== undefined
            ? '0'
            : '—',
        segments: singleBar(barPct(l.reasoningTokens, maxReasoning), idx, false)
      }))
    },
    {
      label: 'Intelligence Index',
      hint: 'Higher is better',
      cells: lanes.map((l, idx) => {
        const v = benchmarks[l.model]?.intelligenceIndex
        const winner = v !== undefined && bestIntel > 0 && lanes.length >= 2 && v === bestIntel
        return { text: v !== undefined ? v.toFixed(1) : '—', winner, segments: singleBar(barPct(v, 100), idx, winner) }
      })
    },
    {
      label: 'Served Provider',
      hint: 'OpenRouter host',
      cells: lanes.map(l => ({ text: l.provider || (l.error ? 'Error' : '—') }))
    }
  ]

  return (
    <section className="mb-4 rounded-lg border border-ln/80 bg-bg">
      <table className="w-full table-fixed text-left text-xs" style={{ borderCollapse: 'separate', borderSpacing: 0 }}>
        <colgroup>
          <col className="w-48" />
          {lanes.map(l => <col key={l.laneId} />)}
        </colgroup>
        <thead>
          <tr>
            <th className="sticky top-0 z-20 whitespace-nowrap rounded-tl-lg border-b border-ln2/60 bg-sf3 px-3 py-2.5 font-medium text-tx">Benchmark Metric</th>
            {lanes.map((l, i) => (
              <th key={l.laneId} className={`sticky top-0 z-20 whitespace-nowrap border-b border-l border-ln2/60 border-l-ln/55 bg-sf3 px-3 py-2.5 text-right font-medium text-tx ${i === lanes.length - 1 ? 'rounded-tr-lg' : ''}`}>
                <span className="inline-flex max-w-full items-center justify-end gap-1.5">
                  <span className="h-2 w-2 shrink-0 rounded-sm" style={{ backgroundColor: laneColor(i) }} />
                  <span className="kbd shrink-0">M{i + 1}</span>
                  <span className="num truncate">{shortModel(l.model)}</span>
                  {l.status === 'running' ? <span className="shrink-0 text-xs font-normal text-ac">(running)</span> : null}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIdx) => (
            <tr key={row.label} className={`${rowIdx % 2 === 1 ? 'bg-bg2/45' : ''} hover:bg-sf2/45`}>
              <td className="whitespace-nowrap border-b border-ln/45 px-3 py-2">
                <div className="font-medium text-tx">{row.label}</div>
                <div className="text-xs text-tx3">{row.hint}</div>
              </td>
              {row.cells.map((cell, idx) => (
                <td key={idx} className="num whitespace-nowrap border-b border-l border-ln/45 border-l-ln/55 px-3 py-2 text-right align-middle">
                  <div className="flex items-center justify-end gap-2.5">
                    {cell.segments !== undefined ? (
                      <div className="min-w-[40px] flex-1" data-table-bar>
                        <BarTrack segments={cell.segments} className="h-2" />
                      </div>
                    ) : null}
                    <div className="flex shrink-0 items-center justify-end gap-1.5">
                      {cell.delta ? (
                        <span className="rounded-sm bg-sf2 px-1.5 py-0.5 text-xs text-tx2">{cell.delta}</span>
                      ) : null}
                      {cell.winner ? (
                        <span className="inline-flex items-center gap-1 rounded-sm bg-ps/14 px-1.5 py-0.5 text-xs font-medium text-ps">
                          <Trophy size={11} strokeWidth={1.8} />Best
                        </span>
                      ) : null}
                      <span className={cell.winner ? 'font-semibold text-ps' : 'text-tx'}>{cell.text}</span>
                    </div>
                  </div>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}
