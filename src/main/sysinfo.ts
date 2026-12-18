import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cpus, freemem, totalmem } from 'node:os'
import { join } from 'node:path'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import type { GpuSample, SystemResources } from '../shared/types'

export interface CpuSnapshot { idle: number; total: number }

const MIN_SAMPLE_MS = 1_000
const NVIDIA_ARGS = [
  '--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu',
  '--format=csv,noheader,nounits'
]

/** Resolves `nvidia-smi.exe` from fixed Windows system folders rather than bare PATH (avoids cwd lookup). */
export function resolveNvidiaSmi(exists = existsSync, env = process.env): string | null {
  const sysRoot = env.SystemRoot || 'C:\\Windows'
  const progFiles = env.ProgramFiles || 'C:\\Program Files'
  const candidates = [
    join(sysRoot, 'System32', 'nvidia-smi.exe'),
    join(progFiles, 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe')
  ]
  return candidates.find(p => exists(p)) ?? null
}

/** Sums idle and total CPU ticks across every logical core. Pure over `os.cpus()`. */
export function snapshotCpu(list = cpus()): CpuSnapshot {
  let idle = 0
  let total = 0
  for (const c of list) {
    const t = c.times
    idle += t.idle
    total += t.user + t.nice + t.sys + t.idle + t.irq
  }
  return { idle, total }
}

/** CPU utilisation percent (0-100) from two consecutive tick snapshots, or null when no ticks elapsed. */
export function cpuPercentFromDelta(prev: CpuSnapshot | null, next: CpuSnapshot): number | null {
  if (!prev) return null
  const totalDelta = next.total - prev.total
  const idleDelta = next.idle - prev.idle
  if (totalDelta <= 0) return null
  return Math.max(0, Math.min(100, Math.round(((totalDelta - idleDelta) / totalDelta) * 100)))
}

const finiteNum = (raw: string | undefined): number | null => {
  if (!raw) return null
  const n = Number(raw.trim())
  return Number.isFinite(n) ? n : null
}

/** Parses one `nvidia-smi --format=csv,noheader,nounits` line into a clean GPU reading (first GPU if multiple). */
export function parseNvidiaSmi(output: string): GpuSample | null {
  const line = output.split(/\r?\n/).map(s => s.trim()).find(Boolean)
  if (!line) return null
  const parts = line.split(',').map(s => s.trim())
  if (parts.length < 4 || !parts[0]) return null
  const util = finiteNum(parts[1])
  const used = finiteNum(parts[2])
  const total = finiteNum(parts[3])
  if (util === null || used === null || total === null || total <= 0) return null
  const temp = finiteNum(parts[4])
  return {
    name: parts[0].slice(0, 100),
    utilPercent: Math.max(0, Math.min(100, Math.round(util))),
    vramUsedMb: Math.max(0, Math.round(used)),
    vramTotalMb: Math.round(total),
    tempC: temp !== null ? Math.round(temp) : null
  }
}

export type NvidiaQueryResult = { kind: 'ok'; output: string } | { kind: 'missing' } | { kind: 'error' }

export interface SamplerDeps {
  readCpus?: () => ReturnType<typeof cpus>
  readTotalMem?: () => number
  readFreeMem?: () => number
  queryNvidia?: () => Promise<NvidiaQueryResult>
  now?: () => number
  minIntervalMs?: number
}

function defaultNvidiaQuery(): Promise<NvidiaQueryResult> {
  const exe = resolveNvidiaSmi()
  if (!exe) return Promise.resolve({ kind: 'missing' })
  return new Promise(resolve => {
    execFile(exe, NVIDIA_ARGS, { windowsHide: true, timeout: 3000, maxBuffer: 64 * 1024 }, (err, stdout) => {
      if (err) {
        resolve((err as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'missing' } : { kind: 'error' })
        return
      }
      resolve({ kind: 'ok', output: stdout })
    })
  })
}

/** Coalesced host-resource sampler: zero shell calls for CPU/RAM, fixed-path `nvidia-smi.exe` for NVIDIA GPUs, min 1 s cache. */
export function createSystemSampler(deps: SamplerDeps = {}): () => Promise<SystemResources> {
  const readCpus = deps.readCpus ?? cpus
  const readTotalMem = deps.readTotalMem ?? totalmem
  const readFreeMem = deps.readFreeMem ?? freemem
  const queryNvidia = deps.queryNvidia ?? defaultNvidiaQuery
  const now = deps.now ?? Date.now
  const minIntervalMs = deps.minIntervalMs ?? MIN_SAMPLE_MS

  let prevCpu: CpuSnapshot | null = snapshotCpu(readCpus())
  let nvidiaMissing = false
  let lastSample: SystemResources | null = null
  let inflight: Promise<SystemResources> | null = null

  const run = async (): Promise<SystemResources> => {
    const coreList = readCpus()
    const nextCpu = snapshotCpu(coreList)
    const cpuPercent = cpuPercentFromDelta(prevCpu, nextCpu)
    prevCpu = nextCpu

    const ramTotalBytes = Math.max(1, readTotalMem())
    const ramFree = Math.max(0, Math.min(ramTotalBytes, readFreeMem()))
    const ramUsedBytes = ramTotalBytes - ramFree
    const ramPercent = Math.max(0, Math.min(100, Math.round((ramUsedBytes / ramTotalBytes) * 100)))

    let gpu: GpuSample | null = null
    if (!nvidiaMissing) {
      try {
        const res = await queryNvidia()
        if (res.kind === 'missing') nvidiaMissing = true
        else if (res.kind === 'ok') gpu = parseNvidiaSmi(res.output)
      } catch {
        // Transient error: keep nvidia-smi enabled for subsequent polls.
      }
    }

    const result: SystemResources = { cpuPercent, cpuCores: coreList.length, ramUsedBytes, ramTotalBytes, ramPercent, gpu, sampledAt: now() }
    lastSample = result
    return result
  }

  return () => {
    if (lastSample && now() - lastSample.sampledAt < minIntervalMs) return Promise.resolve(lastSample)
    if (!inflight) inflight = run().finally(() => { inflight = null })
    return inflight
  }
}

/** Exposes read-only host resource readings (`sys:resources`) to the Workstation window only. */
export function registerSysInfoIpc(
  ipcMain: Pick<IpcMain, 'handle'>,
  fromMainWindow: (event: IpcMainInvokeEvent) => void,
  sample = createSystemSampler()
): void {
  ipcMain.handle('sys:resources', event => {
    fromMainWindow(event)
    return sample()
  })
}
