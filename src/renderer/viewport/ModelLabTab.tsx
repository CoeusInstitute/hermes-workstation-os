import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  AlertTriangle,
  ArrowLeftRight,
  BarChart3,
  BookOpen,
  Brain,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  Download,
  ExternalLink,
  FileDiff,
  FileText,
  Film,
  FlaskConical,
  Image,
  Maximize2,
  Paperclip,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Trophy,
  Type,
  Volume2
} from 'lucide-react'
import type { ArenaDeltaEvent, ModelLabTelemetry, OpenRouterModelBenchmark } from '../../main/modelLab'
import {
  ARENA_PROMPT_FAMILIES,
  buildComparisonReportMarkdown,
  buildJudgePrompt,
  computeArenaSummary,
  diffWords,
  explainArenaError,
  type ArenaMetricLane,
  type ArenaPreset
} from '../../shared/modelLabUtils'
import { clampEffort, effortsFor, findProvider, platforms } from '../chat/models'
import { ModelPicker, shortModel, useModelCatalog } from '../chat/ModelMenus'
import { usePromptLibrary } from '../chat/promptLibrary'
import { safeMarkdownUrl } from '../ui/LinkContextMenu'
import { Menu } from '../ui/Menu'
import { Modal } from '../ui/Modal'
import { TerminalLoader } from '../ui/TerminalLoader'
import {
  BarTrack,
  CostAndSpeedSvgChart,
  IntelligenceBarChart,
  laneColor,
  LatencySvgChart,
  PostRunBenchmarkTable,
  TokensSvgChart
} from './ModelLabCharts'
import { openWeb } from './useTabs'

const cap = (s: string) => (s === 'xhigh' ? 'Extra high' : s.charAt(0).toUpperCase() + s.slice(1))

const MD_COMPONENTS = {
  a: ({ node: _n, ...props }: any) => <a {...props} target="_blank" rel="noreferrer" />,
  img: ({ src, alt }: any) => (src ? <a href={src} target="_blank" rel="noreferrer">{alt || src}</a> : <span>{alt || ''}</span>)
}

interface LaneState extends ArenaMetricLane {
  runId: string | null
  lastRunId: string | null
  startedAt: number | null
  reasoningEffort: string | null
  rawMode: boolean
  reasoningOpen: boolean
}

interface JudgeState {
  model: string
  runId: string | null
  startedAt: number | null
  status: 'idle' | 'running' | 'done' | 'error'
  text: string
  reasoning: string
  elapsedMs?: number
  promptTokens?: number
  completionTokens?: number
  costUsd?: number
  error?: string
}

const LANES_STORAGE_KEY = 'hermes-workstation.model-lab.lanes.v2'
const DEFAULT_MODELS = [
  'google/gemini-4-neon',
  'deepseek/deepseek-v4.1-flash-1214',
  'anthropic/claude-opus-5.5'
]
const DEFAULT_JUDGE_MODEL = 'deepseek/deepseek-v4.1-flash-1214'
const FALLBACK_MODELS = [
  'google/gemini-4-neon',
  'deepseek/deepseek-v4.1-flash-1214',
  'anthropic/claude-opus-5.5',
  'openai/gpt-6.1-sol-pro',
  'qwen/qwen4-35b-a3b',
  'mistralai/mistral-5-nano-20261217',
  'x-ai/grok-4.7'
]

function loadSavedModels(): string[] {
  try {
    const raw = localStorage.getItem(LANES_STORAGE_KEY)
    if (!raw) return DEFAULT_MODELS
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      const clean = parsed.filter((m): m is string => typeof m === 'string' && m.trim().length > 0).slice(0, 4)
      if (clean.length >= 2) return clean
    }
  } catch { /* ignore */ }
  return DEFAULT_MODELS
}

/** Renders OpenRouter modality names as compact, tooltip-labeled icons instead of verbose text lists. */
function ModalityIcons({ raw }: { raw: string | undefined }) {
  if (!raw || raw === '—') return <span className="text-tx3">—</span>
  const tokens = raw.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
  if (!tokens.length) return <span className="text-tx3">—</span>
  const iconFor = (mod: string) => {
    if (mod.includes('text')) return { Icon: Type, label: 'Text' }
    if (mod.includes('image')) return { Icon: Image, label: 'Image' }
    if (mod.includes('audio')) return { Icon: Volume2, label: 'Audio' }
    if (mod.includes('video')) return { Icon: Film, label: 'Video' }
    if (mod.includes('file') || mod.includes('pdf') || mod.includes('doc')) return { Icon: Paperclip, label: 'File' }
    return { Icon: FileText, label: mod.charAt(0).toUpperCase() + mod.slice(1) }
  }
  return (
    <span className="inline-flex items-center justify-end gap-1" title={raw} aria-label={raw}>
      {tokens.map((tok, i) => {
        const { Icon, label } = iconFor(tok)
        return (
          <span
            key={`${tok}-${i}`}
            title={label}
            aria-label={label}
            className="inline-flex h-5 w-5 items-center justify-center rounded-sm border border-ln/70 bg-sf2 text-tx2"
          >
            <Icon size={11} strokeWidth={1.7} />
          </span>
        )
      })}
    </span>
  )
}

const makeLane = (laneId: string, model: string): LaneState => ({
  laneId,
  model,
  status: 'idle',
  text: '',
  reasoning: '',
  runId: null,
  lastRunId: null,
  startedAt: null,
  reasoningEffort: null,
  rawMode: false,
  reasoningOpen: false
})

const resetLaneForRun = (l: LaneState, runId: string): LaneState => ({
  ...l,
  status: 'running',
  text: '',
  reasoning: '',
  runId,
  lastRunId: runId,
  startedAt: Date.now(),
  ttftMs: undefined,
  elapsedMs: undefined,
  tokensPerSec: undefined,
  promptTokens: undefined,
  completionTokens: undefined,
  reasoningTokens: undefined,
  costUsd: undefined,
  provider: undefined,
  policyPinned: undefined,
  error: undefined
})

const fmtUsd = (n: number | null | undefined, preciseSubDollar = false) => {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—'
  if (n === 0) return '$0.00'
  if (preciseSubDollar ? n < 1 : n < 0.01) return `$${n.toFixed(4)}`
  return `$${n.toFixed(2)}`
}
const fmtMs = (ms: number | undefined) => (ms === undefined || !Number.isFinite(ms) ? '—' : ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`)
const fmtInt = (n: number | undefined) => (n === undefined || !Number.isFinite(n) ? '—' : n.toLocaleString())
const fmtCtx = (n: number | undefined) => (!n || !Number.isFinite(n) ? '—' : n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(2)}M` : `${Math.round(n / 1000)}k`)
const ipcMessage = (err: unknown) => String((err as Error)?.message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const fireToast = (detail: string) => window.dispatchEvent(new CustomEvent('hw:toast', { detail }))

const DIFFICULTY_CHIP: Record<ArenaPreset['difficulty'], string> = {
  Standard: 'border border-ps/35 bg-ps/12 text-ps',
  Hard: 'border border-ac/35 bg-ac/12 text-ac',
  Expert: 'border border-ng/35 bg-ng/12 text-ng'
}

/** Unmistakable Workstation-styled horizontal drag splitter sitting inside the dark sunk canvas channel. */
function HorizontalSplitBar({ label }: { label: string }) {
  return (
    <PanelResizeHandle
      aria-label={label}
      className="group relative flex h-3.5 shrink-0 cursor-row-resize items-center justify-center bg-sunk transition-colors hover:bg-ac/10 data-[resize-handle-active]:bg-ac/16"
    >
      <div className="h-px w-full bg-ln/80 transition-colors group-hover:bg-ac/70 group-data-[resize-handle-active]:bg-ac" />
      <div className="absolute flex items-center gap-1 rounded-sm border border-ln2/70 bg-sf2 px-3 py-0.5 transition-colors group-hover:border-ac/75 group-data-[resize-handle-active]:border-ac">
        <span className="h-0.5 w-8 rounded-sm bg-tx3/80 transition-colors group-hover:bg-ac group-data-[resize-handle-active]:bg-ac" />
      </div>
    </PanelResizeHandle>
  )
}

/** Clean vertical resize handle sitting inside the dark sunk canvas channel between side-by-side cards. */
function VerticalSplitBar({ label }: { label: string }) {
  return (
    <PanelResizeHandle
      aria-label={label}
      className="group relative flex w-3 shrink-0 cursor-col-resize items-center justify-center bg-sunk transition-colors hover:bg-ac/10 data-[resize-handle-active]:bg-ac/16"
    >
      <div className="h-full w-px bg-ln/70 transition-colors group-hover:bg-ac/70 group-data-[resize-handle-active]:bg-ac" />
      <div className="absolute h-8 w-1 rounded-sm bg-tx3/60 transition-colors group-hover:bg-ac group-data-[resize-handle-active]:bg-ac" />
    </PanelResizeHandle>
  )
}

/** Model Lab & Prompt Arena Canvas tab: widescreen 3-zone evaluation workbench aligned to Workstation aesthetics. */
export function ModelLabTab() {
  const [tab, setTab] = useState<'arena' | 'telemetry'>('arena')
  const [lanes, setLanes] = useState<LaneState[]>(() => loadSavedModels().map((model, i) => makeLane(`lane-${i + 1}`, model)))
  const [prompt, setPrompt] = useState('')
  const [activePresetId, setActivePresetId] = useState<string | null>(null)
  const [system, setSystem] = useState('')
  const [systemOpen, setSystemOpen] = useState(false)
  const [topCollapsed, setTopCollapsed] = useState(false)
  const [bottomOpen, setBottomOpen] = useState(true)
  const [bottomTab, setBottomTab] = useState<'benchmarks' | 'diff' | 'judge'>('benchmarks')
  const [specMode, setSpecMode] = useState<'overview' | 'benchmarks'>('overview')
  const [enforcePolicy, setEnforcePolicy] = useState(true)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [expandedLaneId, setExpandedLaneId] = useState<string | null>(null)
  const [diffPair, setDiffPair] = useState<[number, number]>([0, 1])
  const [diffMode, setDiffMode] = useState<'lines' | 'words'>('lines')
  const [savingVault, setSavingVault] = useState(false)
  const [tickNow, setTickNow] = useState(() => Date.now())

  const [benchmarks, setBenchmarks] = useState<Record<string, OpenRouterModelBenchmark>>({})
  const [benchLoading, setBenchLoading] = useState(false)

  const [judge, setJudge] = useState<JudgeState>({
    model: DEFAULT_JUDGE_MODEL,
    runId: null,
    startedAt: null,
    status: 'idle',
    text: '',
    reasoning: ''
  })

  const activeRunIdsRef = useRef<Set<string>>(new Set())
  const judgeRunIdRef = useRef<string | null>(null)
  const copiedTimerRef = useRef<number | null>(null)

  const catalog = useModelCatalog(s => s.catalog)
  const ensureCatalog = useModelCatalog(s => s.ensure)
  const modelOptions = useModelCatalog(s => s.options)
  const savedPrompts = usePromptLibrary(s => s.prompts)

  useEffect(() => { ensureCatalog() }, [ensureCatalog])

  const openrouterPlatform = useMemo(
    () => findProvider(platforms(modelOptions?.providers ?? []), 'openrouter'),
    [modelOptions]
  )
  const policySet = useMemo(() => new Set(catalog?.policy ?? []), [catalog?.policy])
  const catalogById = useMemo(() => new Map((catalog?.models ?? []).map(m => [m.id, m])), [catalog?.models])
  const selectedModelKey = useMemo(() => lanes.map(l => l.model).join('|'), [lanes])

  useEffect(() => {
    try { localStorage.setItem(LANES_STORAGE_KEY, JSON.stringify(lanes.map(l => l.model))) } catch { /* ignore */ }
  }, [lanes])

  const fetchBenchmarks = useCallback(async (models: string[], force = false) => {
    if (!window.modelLab?.benchmarks || !models.length) return
    setBenchLoading(true)
    try {
      const data = await window.modelLab.benchmarks(models, force)
      setBenchmarks(prev => ({ ...prev, ...data }))
    } catch { /* catalog fallback remains active */ }
    finally { setBenchLoading(false) }
  }, [])

  useEffect(() => {
    void fetchBenchmarks(selectedModelKey.split('|').filter(Boolean), false)
  }, [selectedModelKey, fetchBenchmarks])

  const anyRunning = lanes.some(l => l.status === 'running')
  const anyRan = lanes.some(l => l.status !== 'idle')
  const summary = useMemo(() => computeArenaSummary(lanes), [lanes])

  useEffect(() => {
    if (!anyRunning && judge.status !== 'running') return
    const timer = window.setInterval(() => setTickNow(Date.now()), 200)
    return () => window.clearInterval(timer)
  }, [anyRunning, judge.status])

  useEffect(() => () => {
    for (const id of activeRunIdsRef.current) void window.modelLab?.cancel?.(id).catch(() => {})
    activeRunIdsRef.current.clear()
    if (judgeRunIdRef.current) void window.modelLab?.cancel?.(judgeRunIdRef.current).catch(() => {})
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
  }, [])

  useEffect(() => {
    if (!window.modelLab?.onDelta) return
    return window.modelLab.onDelta((ev: ArenaDeltaEvent) => {
      if (ev.runId === judgeRunIdRef.current) {
        setJudge(prev => {
          if (ev.type === 'start') return { ...prev, status: 'running', text: '', reasoning: '', error: undefined }
          if (ev.type === 'reasoning') return { ...prev, status: 'running', reasoning: prev.reasoning + (ev.text ?? ''), elapsedMs: ev.elapsedMs ?? prev.elapsedMs }
          if (ev.type === 'delta') return { ...prev, status: 'running', text: prev.text + (ev.text ?? ''), elapsedMs: ev.elapsedMs ?? prev.elapsedMs }
          if (ev.type === 'done') {
            const exhausted = !prev.text.trim() && prev.reasoning.trim().length > 0
            return {
              ...prev,
              status: exhausted ? 'error' : 'done',
              runId: null,
              startedAt: null,
              ...(exhausted ? { error: 'Judge model finished reasoning without writing a verdict. Pick another judge model or click Re-analyze.' } : {}),
              elapsedMs: ev.elapsedMs ?? prev.elapsedMs,
              promptTokens: ev.promptTokens ?? prev.promptTokens,
              completionTokens: ev.completionTokens ?? prev.completionTokens,
              costUsd: ev.costUsd ?? prev.costUsd
            }
          }
          if (ev.type === 'error') return { ...prev, status: 'error', runId: null, startedAt: null, elapsedMs: ev.elapsedMs ?? prev.elapsedMs, error: ev.error || 'Analysis failed' }
          return prev
        })
        return
      }
      setLanes(prev => {
        if (!prev.some(l => l.laneId === ev.laneId && l.lastRunId === ev.runId)) return prev
        return prev.map(lane => {
          if (lane.laneId !== ev.laneId || lane.lastRunId !== ev.runId) return lane
          if (ev.type === 'start') return { ...lane, status: 'running', policyPinned: ev.policyPinned }
          if (ev.type === 'reasoning') {
            return {
              ...lane,
              status: 'running',
              reasoning: (lane.reasoning ?? '') + (ev.text ?? ''),
              elapsedMs: ev.elapsedMs ?? lane.elapsedMs,
              provider: ev.provider ?? lane.provider
            }
          }
          if (ev.type === 'delta') {
            return {
              ...lane,
              status: 'running',
              text: lane.text + (ev.text ?? ''),
              ttftMs: ev.ttftMs ?? lane.ttftMs,
              elapsedMs: ev.elapsedMs ?? lane.elapsedMs,
              provider: ev.provider ?? lane.provider
            }
          }
          if (ev.type === 'done') {
            activeRunIdsRef.current.delete(ev.runId)
            return {
              ...lane,
              status: 'done',
              runId: null,
              startedAt: null,
              ttftMs: ev.ttftMs ?? lane.ttftMs,
              elapsedMs: ev.elapsedMs ?? lane.elapsedMs,
              tokensPerSec: ev.tokensPerSec ?? lane.tokensPerSec,
              promptTokens: ev.promptTokens ?? lane.promptTokens,
              completionTokens: ev.completionTokens ?? lane.completionTokens,
              reasoningTokens: ev.reasoningTokens ?? lane.reasoningTokens,
              costUsd: ev.costUsd ?? lane.costUsd,
              provider: ev.provider ?? lane.provider,
              policyPinned: ev.policyPinned ?? lane.policyPinned
            }
          }
          activeRunIdsRef.current.delete(ev.runId)
          return {
            ...lane,
            status: 'error',
            runId: null,
            startedAt: null,
            elapsedMs: ev.elapsedMs ?? lane.elapsedMs,
            error: ev.error || 'Request failed'
          }
        })
      })
    })
  }, [])

  const launchLanes = useCallback(async (targets: LaneState[]) => {
    const cleanPrompt = prompt.trim()
    if (!cleanPrompt || targets.length === 0) return
    const sys = system.trim()
    judgeRunIdRef.current = null
    setJudge(prev => (prev.status === 'idle' ? prev : { model: prev.model, runId: null, startedAt: null, status: 'idle', text: '', reasoning: '' }))
    setBottomOpen(true)

    await Promise.all(targets.map(async target => {
      if (target.runId) {
        activeRunIdsRef.current.delete(target.runId)
        void window.modelLab.cancel(target.runId).catch(() => {})
      }
      const runId = `arena-${target.laneId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      activeRunIdsRef.current.add(runId)
      const validEfforts = effortsFor(target.model, openrouterPlatform, catalog)
      const sentEffort = target.reasoningEffort ? clampEffort(target.reasoningEffort, validEfforts) : null
      setLanes(prev => prev.map(l => (l.laneId === target.laneId ? resetLaneForRun(l, runId) : l)))
      try {
        await window.modelLab.run({
          runId,
          prompt: cleanPrompt,
          ...(sys ? { system: sys } : {}),
          enforcePolicy,
          lanes: [{
            laneId: target.laneId,
            model: target.model,
            ...(sentEffort ? { reasoningEffort: sentEffort } : {})
          }]
        })
      } catch (err) {
        const msg = ipcMessage(err)
        setLanes(prev => prev.map(l => (l.laneId === target.laneId && l.lastRunId === runId ? { ...l, status: 'error', runId: null, startedAt: null, error: msg } : l)))
      } finally {
        activeRunIdsRef.current.delete(runId)
        setLanes(prev => prev.map(l => (l.laneId === target.laneId && l.lastRunId === runId && l.status === 'running' ? { ...l, status: 'done', runId: null, startedAt: null } : l)))
      }
    }))
  }, [prompt, system, enforcePolicy, openrouterPlatform, catalog])

  const runAllLanes = () => { void launchLanes(lanes) }
  const runSingleLane = (laneId: string) => {
    const target = lanes.find(l => l.laneId === laneId)
    if (target) void launchLanes([target])
  }
  const stopSingleLane = (laneId: string) => {
    const target = lanes.find(l => l.laneId === laneId)
    if (target?.runId) void window.modelLab.cancel(target.runId).catch(() => {})
  }
  const stopAllLanes = () => {
    for (const lane of lanes) {
      if (lane.runId) void window.modelLab.cancel(lane.runId).catch(() => {})
    }
  }

  const runJudgeAnalysis = async () => {
    if (summary.completedCount < 2 || judge.status === 'running') return
    const runId = `judge-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    judgeRunIdRef.current = runId
    setJudge(prev => ({ ...prev, runId, startedAt: Date.now(), status: 'running', text: '', reasoning: '', error: undefined, elapsedMs: undefined, promptTokens: undefined, completionTokens: undefined, costUsd: undefined }))
    try {
      await window.modelLab.run({
        runId,
        prompt: buildJudgePrompt(prompt, system, lanes),
        system: 'You are an objective LLM benchmark evaluator. Score strictly on evidence in the outputs provided.',
        enforcePolicy,
        lanes: [{ laneId: 'judge', model: judge.model, temperature: 0.2 }]
      })
    } catch (err) {
      const msg = ipcMessage(err)
      setJudge(prev => (prev.runId === runId ? { ...prev, status: 'error', runId: null, startedAt: null, error: msg } : prev))
    } finally {
      setJudge(prev => (prev.runId === runId && prev.status === 'running' ? { ...prev, status: 'done', runId: null, startedAt: null } : prev))
    }
  }

  const addLane = () => {
    if (lanes.length >= 4) return
    const taken = new Set(lanes.map(l => l.model))
    const next = FALLBACK_MODELS.find(m => !taken.has(m)) ?? catalog?.models?.[0]?.id ?? DEFAULT_MODELS[0]
    setLanes(prev => [...prev, makeLane(`lane-${Date.now().toString(36)}`, next)])
  }

  const removeLane = (laneId: string) => {
    if (lanes.length <= 2) return
    const target = lanes.find(l => l.laneId === laneId)
    if (target?.runId) void window.modelLab.cancel(target.runId).catch(() => {})
    setLanes(prev => prev.filter(l => l.laneId !== laneId))
  }

  const patchLane = (laneId: string, patch: Partial<LaneState>) => {
    setLanes(prev => prev.map(l => (l.laneId === laneId ? { ...l, ...patch } : l)))
  }

  const setLaneModel = (laneId: string, model: string) => {
    patchLane(laneId, { model, reasoningEffort: null })
  }

  const applyPreset = (preset: ArenaPreset) => {
    setPrompt(preset.prompt)
    setActivePresetId(preset.id)
    if (preset.system) { setSystem(preset.system); setSystemOpen(true) }
  }

  const copyText = (id: string, text: string, toastLabel?: string) => {
    if (!text) return
    void navigator.clipboard?.writeText(text).catch(() => {})
    setCopiedId(id)
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
    copiedTimerRef.current = window.setTimeout(() => setCopiedId(c => (c === id ? null : c)), 1400)
    if (toastLabel) fireToast(toastLabel)
  }

  const insertInChat = (text: string) => {
    if (!text) return
    window.dispatchEvent(new CustomEvent('hw:compose', { detail: { text, append: true } }))
    fireToast('Inserted response into chat composer')
  }

  const exportReportMarkdown = () => {
    const md = buildComparisonReportMarkdown({
      prompt,
      system,
      lanes,
      judgeAnalysis: judge.text,
      judgeModel: judge.text ? judge.model : null
    })
    copyText('export-md', md, 'Copied Markdown comparison report')
  }

  const saveReportToVault = async () => {
    if (!window.vaultClip?.save || savingVault || !prompt.trim()) return
    setSavingVault(true)
    try {
      const md = buildComparisonReportMarkdown({
        prompt,
        system,
        lanes,
        judgeAnalysis: judge.text,
        judgeModel: judge.text ? judge.model : null
      })
      const names = lanes.map(l => shortModel(l.model)).slice(0, 3).join(' vs ')
      const saved = await window.vaultClip.save({
        kind: 'chat',
        title: `Model Lab · ${names}`,
        folder: 'AI & Models',
        text: md,
        tags: ['model-lab', 'benchmark']
      })
      if (!saved.ok) fireToast(`Could not save report: ${saved.error || 'unknown error'}`)
      else fireToast('Saved benchmark report to Notes-Vault')
    } catch (err) {
      fireToast(`Could not save report: ${ipcMessage(err)}`)
    } finally {
      setSavingVault(false)
    }
  }

  const openOnOpenRouter = () => {
    const path = lanes.map(l => l.model.split('/').map(encodeURIComponent).join('/')).join('/')
    openWeb(`https://openrouter.ai/compare/${path}`)
  }

  const estTokens = useMemo(() => Math.max(0, Math.ceil((prompt.trim().length + system.trim().length) / 4)), [prompt, system])
  const safeDiffA = Math.min(diffPair[0], Math.max(0, lanes.length - 1))
  const safeDiffB = Math.min(diffPair[1] === safeDiffA ? (safeDiffA + 1) % lanes.length : diffPair[1], Math.max(0, lanes.length - 1))
  const laneA = lanes[safeDiffA]
  const laneB = lanes[safeDiffB]

  const wordDiff = useMemo(() => {
    if (bottomTab !== 'diff' || !laneA?.text || !laneB?.text) return null
    return diffWords(laneA.text, laneB.text, diffMode)
  }, [bottomTab, laneA?.text, laneB?.text, diffMode])

  const expandedLane = useMemo(() => lanes.find(l => l.laneId === expandedLaneId) ?? null, [lanes, expandedLaneId])

  const specRows = useMemo(() => {
    const numericWinner = (vals: Array<number | undefined>, mode: 'max' | 'min'): number | null => {
      const present = vals.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
      if (present.length < 2) return null
      return mode === 'max' ? Math.max(...present) : Math.min(...present)
    }
    const pctOf = (v: number | undefined, max: number): number | undefined => {
      if (v === undefined || !Number.isFinite(v) || v <= 0 || max <= 0) return undefined
      return Math.max(4, Math.min(100, (v / max) * 100))
    }

    const overviewSpecs: Array<{ label: string; cells: Array<{ text: string; best: boolean; pct?: number }> }> = [
      (() => {
        const raw = lanes.map(l => benchmarks[l.model]?.intelligenceIndex)
        const best = numericWinner(raw, 'max')
        return { label: 'Intelligence', cells: raw.map(v => ({ text: v !== undefined ? v.toFixed(1) : '—', best: v !== undefined && best !== null && v === best, pct: pctOf(v, 100) })) }
      })(),
      (() => {
        const raw = lanes.map(l => benchmarks[l.model]?.latencyP50Sec)
        const best = numericWinner(raw, 'min')
        const max = Math.max(0, ...raw.map(v => v ?? 0))
        return { label: 'Latency (p50)', cells: raw.map(v => ({ text: v !== undefined ? `${v.toFixed(2)}s` : '—', best: v !== undefined && best !== null && v === best, pct: pctOf(v, max) })) }
      })(),
      (() => {
        const raw = lanes.map(l => benchmarks[l.model]?.throughputP50Tps)
        const best = numericWinner(raw, 'max')
        const max = Math.max(0, ...raw.map(v => v ?? 0))
        return { label: 'Speed (p50)', cells: raw.map(v => ({ text: v !== undefined ? `${Math.round(v)} tok/s` : '—', best: v !== undefined && best !== null && v === best, pct: pctOf(v, max) })) }
      })(),
      (() => {
        const raw = lanes.map(l => catalogById.get(l.model)?.in)
        const best = numericWinner(raw, 'min')
        const max = Math.max(0, ...raw.map(v => v ?? 0))
        return {
          label: 'Price ($/M)',
          cells: lanes.map((l, idx) => {
            const c = catalogById.get(l.model)
            const b = benchmarks[l.model]
            const text = c && c.in !== undefined && c.out !== undefined
              ? `${fmtUsd(c.in, true)} / ${fmtUsd(c.out, true)}`
              : b?.inputPrice ? `${b.inputPrice.replace(' / M tokens', '')} / ${(b.outputPrice ?? '—').replace(' / M tokens', '')}` : '—'
            return { text, best: raw[idx] !== undefined && best !== null && raw[idx] === best, pct: pctOf(raw[idx], max) }
          })
        }
      })(),
      {
        label: 'Cached Input',
        cells: lanes.map(l => ({ text: benchmarks[l.model]?.cachedInputPrice?.replace(' / M tokens', '/M') ?? '—', best: false }))
      },
      {
        label: 'Context · Max Out',
        cells: lanes.map(l => {
          const ctx = benchmarks[l.model]?.contextLength?.replace(' tokens', '') ?? fmtCtx(catalogById.get(l.model)?.context)
          const maxOut = benchmarks[l.model]?.maxOutputTokens
          return { text: maxOut ? `${ctx} · ${maxOut}` : ctx, best: false }
        })
      },
      {
        label: 'Modalities',
        cells: lanes.map(l => ({ text: benchmarks[l.model]?.inputModalities ?? '—', best: false }))
      },
      {
        label: 'Routing Policy',
        cells: lanes.map(l => {
          const pin = policySet.has(l.model)
          return { text: pin ? 'Native pinned' : 'Allowlist', best: pin }
        })
      },
      {
        label: 'Capabilities',
        cells: lanes.map(l => {
          const b = benchmarks[l.model]
          if (!b?.toolUse && !b?.caching && !b?.noPromptTraining) return { text: '—', best: false }
          return { text: [b.toolUse === 'Yes' ? 'Tools' : '', b.caching === 'Yes' ? 'Cache' : '', b.noPromptTraining === 'Yes' ? 'No-Train' : ''].filter(Boolean).join(' · ') || '—', best: false }
        })
      }
    ]

    const benchmarkSpecs = ([
      ['Intelligence Index', (b?: OpenRouterModelBenchmark) => b?.intelligenceIndex],
      ['Engineering', (b?: OpenRouterModelBenchmark) => b?.engineeringIndex],
      ['Coding Agent', (b?: OpenRouterModelBenchmark) => b?.codingAgentIndex],
      ['Strategy & Ops', (b?: OpenRouterModelBenchmark) => b?.strategyIndex],
      ['Finance', (b?: OpenRouterModelBenchmark) => b?.financeIndex],
      ['Legal', (b?: OpenRouterModelBenchmark) => b?.legalIndex],
      ['Economics', (b?: OpenRouterModelBenchmark) => b?.economicsIndex],
      ['Healthcare', (b?: OpenRouterModelBenchmark) => b?.healthcareIndex]
    ] as Array<[string, (b?: OpenRouterModelBenchmark) => number | undefined]>).map(([label, getter]) => {
      const raw = lanes.map(l => getter(benchmarks[l.model]))
      const best = numericWinner(raw, 'max')
      return {
        label,
        cells: raw.map(v => ({ text: v !== undefined ? v.toFixed(1) : '—', best: v !== undefined && best !== null && v === best, pct: pctOf(v, 100) }))
      }
    })

    const list = specMode === 'overview' ? overviewSpecs : benchmarkSpecs
    const filtered = list.filter(row => row.cells.some(c => c.text !== '—'))
    return filtered.length ? filtered : list.slice(0, 4)
  }, [lanes, benchmarks, catalogById, policySet, specMode])

  // Telemetry & Policy tab state
  const [days, setDays] = useState<number>(30)
  const [telemetry, setTelemetry] = useState<ModelLabTelemetry | null>(null)
  const [loadingTel, setLoadingTel] = useState(false)
  const [telError, setTelError] = useState<string | null>(null)

  const loadTelemetry = useCallback(async (d: number, force = false) => {
    if (!window.modelLab?.telemetry) return
    setLoadingTel(true)
    setTelError(null)
    try {
      const data = await window.modelLab.telemetry(d, force)
      setTelemetry(data)
    } catch (err) {
      setTelError(ipcMessage(err))
    } finally {
      setLoadingTel(false)
    }
  }, [])

  useEffect(() => {
    if (tab === 'telemetry') void loadTelemetry(days, false)
  }, [tab, days, loadTelemetry])

  const loadModelIntoArena = (modelId: string) => {
    setLanes(prev => {
      if (prev.some(l => l.model === modelId)) return prev
      const next = [...prev]
      next[next.length - 1] = { ...next[next.length - 1], model: modelId, reasoningEffort: null }
      return next
    })
    setTab('arena')
    fireToast(`Loaded ${shortModel(modelId)} into Prompt Arena`)
  }

  // Detect duplicate model names across different providers in Telemetry so bars never carry ambiguous duplicate labels.
  const duplicateTelemetryNames = useMemo(() => {
    const counts = new Map<string, number>()
    for (const m of telemetry?.models ?? []) {
      const s = shortModel(m.model)
      counts.set(s, (counts.get(s) ?? 0) + 1)
    }
    return new Set([...counts.entries()].filter(([, n]) => n > 1).map(([k]) => k))
  }, [telemetry?.models])

  return (
    <div className="flex h-full min-h-0 flex-col bg-sunk text-tx" data-model-lab>
      {/* Distinct Section Rail Header (bg-sb over bg-sunk canvas) */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-ln bg-sb px-4 py-2">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <FlaskConical size={15} strokeWidth={1.6} className="text-ac" />
            <h2 className="text-sm font-medium tracking-tight text-tx">Model Lab</h2>
          </div>
          <div className="segmented" role="tablist" aria-label="Model Lab view">
            <button type="button" role="tab" id="ml-tab-arena" aria-selected={tab === 'arena'} aria-controls="ml-panel-arena" data-on={tab === 'arena' ? '' : undefined} onClick={() => setTab('arena')}>
              Prompt Arena
            </button>
            <button type="button" role="tab" id="ml-tab-telemetry" aria-selected={tab === 'telemetry'} aria-controls="ml-panel-telemetry" data-on={tab === 'telemetry' ? '' : undefined} onClick={() => setTab('telemetry')}>
              Telemetry &amp; Policy
            </button>
          </div>
        </div>

        {tab === 'arena' ? (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-tx2" title="Pin native providers from OpenRouter routing policy when available">
              <input type="checkbox" checked={enforcePolicy} onChange={e => setEnforcePolicy(e.target.checked)} className="accent-[var(--ac)]" />
              <span>Enforce policy</span>
            </label>
            <button
              type="button"
              className="btn btn-secondary !h-7 px-2.5 text-xs"
              disabled={lanes.length >= 4}
              onClick={addLane}
            >
              <Plus size={12} strokeWidth={1.6} />Add model ({lanes.length}/4)
            </button>
            <button
              type="button"
              className="btn btn-quiet !h-7 px-2 text-xs"
              title="Open this comparison on openrouter.ai"
              onClick={openOnOpenRouter}
            >
              <ExternalLink size={12} strokeWidth={1.6} />Compare on web
            </button>
            <button
              type="button"
              className="btn btn-quiet !h-7 px-2 text-xs"
              title={topCollapsed ? 'Expand prompt & intelligence panel' : 'Collapse top studio for reading focus'}
              onClick={() => setTopCollapsed(c => !c)}
            >
              {topCollapsed ? <ChevronDown size={13} strokeWidth={1.6} /> : <ChevronUp size={13} strokeWidth={1.6} />}
              <span>{topCollapsed ? 'Show Studio' : 'Hide Studio'}</span>
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <div className="segmented" role="group" aria-label="Telemetry time window">
              {[7, 30, 90, 0].map(d => (
                <button key={d} type="button" aria-pressed={days === d} data-on={days === d ? '' : undefined} onClick={() => setDays(d)}>
                  {d === 0 ? 'All' : `${d}d`}
                </button>
              ))}
            </div>
            <button type="button" className="icon-btn" aria-label="Refresh telemetry" title="Refresh telemetry" onClick={() => void loadTelemetry(days, true)}>
              <RefreshCw size={14} strokeWidth={1.6} className={loadingTel ? 'animate-spin' : ''} />
            </button>
          </div>
        )}
      </div>

      {/* ═══════════════════════════ PROMPT ARENA (WIDESCREEN 3-ZONE WORKBENCH) ═══════════════════════════ */}
      {tab === 'arena' ? (
        <div id="ml-panel-arena" role="tabpanel" aria-labelledby="ml-tab-arena" className="flex min-h-0 flex-1 flex-col overflow-hidden p-3">
          {topCollapsed ? (
            <div className="mb-2 flex shrink-0 items-center justify-between gap-3 rounded-lg border border-ln bg-bg2 px-3 py-1.5 text-xs">
              <div className="flex min-w-0 items-center gap-2">
                <span className="label shrink-0 text-tx2">Prompt</span>
                <span className="truncate text-tx2">{prompt.trim() || 'Empty prompt — click Show Studio to compose'}</span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {anyRunning ? (
                  <button type="button" className="inline-flex h-7 items-center gap-1.5 rounded-md border border-rk/45 bg-rk/12 px-2.5 text-xs font-medium text-rk hover:bg-rk/20" onClick={stopAllLanes}>
                    <Square size={11} strokeWidth={1.8} />Stop all
                  </button>
                ) : (
                  <button type="button" className="btn btn-primary !h-7 px-3 text-xs" disabled={!prompt.trim()} onClick={runAllLanes}>
                    <Play size={11} strokeWidth={1.8} />Run {lanes.length} models
                  </button>
                )}
              </div>
            </div>
          ) : null}

          <PanelGroup direction="vertical" className="min-h-0 flex-1">
            {/* ─────────── ZONE 1: 45% PROMPT STUDIO | 55% LIVE OPENROUTER INTELLIGENCE COMPARE ─────────── */}
            {!topCollapsed ? (
              <>
                <Panel defaultSize={anyRan && bottomOpen ? 28 : 36} minSize={18} maxSize={62} className="flex min-h-0 flex-col">
                  <PanelGroup direction="horizontal" className="min-h-0 flex-1">
                    {/* LEFT: PROMPT STUDIO */}
                    <Panel defaultSize={46} minSize={30} className="flex min-h-0 flex-col">
                      <section className="card flex min-h-0 flex-1 flex-col overflow-hidden border border-ln2/45 p-3">
                        {/* Balanced Panel Header matching OpenRouter Comparison on the right */}
                        <div className="mb-2 flex shrink-0 items-center justify-between gap-2">
                          <span className="label text-tx2">Prompt Studio</span>
                          <div className="flex items-center gap-1 text-xs">
                            <button
                              type="button"
                              className={`btn !h-6 px-2 text-xs ${systemOpen || system.trim() ? 'btn-secondary' : 'btn-quiet'}`}
                              onClick={() => setSystemOpen(o => !o)}
                            >
                              System{system.trim() ? ' ●' : ''}
                            </button>
                            {prompt ? (
                              <button type="button" className="btn btn-quiet !h-6 px-2 text-xs" onClick={() => { setPrompt(''); setActivePresetId(null) }}>
                                Clear
                              </button>
                            ) : null}
                          </div>
                        </div>

                        {/* 6 Prompt Family Dropdowns + Library — ALL left-aligned so popovers stay strictly inside Model Lab */}
                        <div className="mb-2 flex shrink-0 flex-wrap items-center gap-1">
                          {ARENA_PROMPT_FAMILIES.map(fam => (
                            <Menu key={fam.id} align="left" label={fam.label} title={`${fam.label}: ${fam.description}`} width={390}>
                              {close => (
                                <div className="py-1">
                                  <div className="flex items-baseline justify-between border-b border-ln-soft px-3 pb-2 pt-1">
                                    <span className="text-xs font-semibold text-tx">{fam.label} Benchmarks</span>
                                    <span className="text-xs text-tx3">{fam.prompts.length} prompts</span>
                                  </div>
                                  <div className="max-h-[460px] divide-y divide-ln/35 overflow-y-auto px-1 pb-2 pt-1">
                                    {fam.prompts.map(item => {
                                      const selected = activePresetId === item.id
                                      return (
                                        <button
                                          key={item.id}
                                          type="button"
                                          role="menuitem"
                                          className={`flex w-full flex-col gap-1 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-sf2 ${selected ? 'bg-ac/10' : ''}`}
                                          onClick={() => { applyPreset(item); close() }}
                                        >
                                          <div className="flex items-center justify-between gap-2">
                                            <span className="min-w-0 flex-1 truncate text-xs font-medium text-tx">{item.title}</span>
                                            <span className={`shrink-0 rounded-sm px-1.5 py-0.5 text-xs font-medium ${DIFFICULTY_CHIP[item.difficulty]}`}>
                                              {item.difficulty}
                                            </span>
                                          </div>
                                          <span className="truncate text-xs text-tx2">{item.prompt.replace(/\s+/g, ' ')}</span>
                                        </button>
                                      )
                                    })}
                                  </div>
                                </div>
                              )}
                            </Menu>
                          ))}

                          <Menu
                            align="left"
                            label={<span className="inline-flex items-center gap-1"><BookOpen size={12} strokeWidth={1.6} />Library</span>}
                            title="Insert a saved prompt from your Prompt Library"
                            width={340}
                          >
                            {close => (
                              <div className="py-1">
                                <div className="border-b border-ln-soft px-3 pb-2 pt-1 text-xs font-semibold text-tx">Saved Prompt Library</div>
                                <div className="max-h-72 overflow-y-auto px-1 pb-2 pt-1">
                                  {savedPrompts.length ? savedPrompts.map(item => (
                                    <button
                                      key={item.id}
                                      type="button"
                                      role="menuitem"
                                      className="flex w-full flex-col gap-0.5 rounded-md px-2.5 py-2 text-left hover:bg-sf2"
                                      onClick={() => { setPrompt(item.text); setActivePresetId(null); close() }}
                                    >
                                      <span className="truncate text-xs font-medium text-tx">{item.title}</span>
                                      <span className="truncate text-xs text-tx2">{item.text.replace(/\s+/g, ' ').slice(0, 95)}</span>
                                    </button>
                                  )) : (
                                    <div className="px-3 py-2 text-xs text-tx3">No saved prompts yet. Save prompts from the chat composer library.</div>
                                  )}
                                </div>
                              </div>
                            )}
                          </Menu>
                        </div>

                        {systemOpen ? (
                          <textarea
                            rows={2}
                            aria-label="System instruction"
                            className="input mb-2 shrink-0 resize-none font-sans text-xs"
                            placeholder="Optional shared system instruction applied to every model..."
                            value={system}
                            onChange={e => setSystem(e.target.value)}
                          />
                        ) : null}

                        {/* Workstation-native recessed Composer well with clear primary CTA */}
                        <div className="flex min-h-0 flex-1 flex-col rounded-lg border border-ln bg-bg focus-within:border-ac/65">
                          <textarea
                            aria-label="Shared test prompt"
                            className="min-h-0 flex-1 resize-none bg-transparent px-3 py-2.5 text-sm leading-relaxed text-tx placeholder:text-tx3 focus:outline-none"
                            placeholder="Write an evaluation prompt or choose a difficulty-rated benchmark from the families above..."
                            value={prompt}
                            onChange={e => { setPrompt(e.target.value); setActivePresetId(null) }}
                            onKeyDown={e => {
                              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !anyRunning && prompt.trim()) {
                                e.preventDefault()
                                runAllLanes()
                              }
                            }}
                          />
                          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-ln/70 bg-sb/80 px-3 py-1.5 text-xs">
                            <div className="flex items-center gap-2 text-tx2">
                              <span className="num">{estTokens.toLocaleString()} tok</span>
                              <span className="text-tx3">·</span>
                              <span className="text-tx3">Ctrl+Enter</span>
                            </div>
                            {anyRunning ? (
                              <button
                                type="button"
                                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-rk/45 bg-rk/14 px-3 text-xs font-medium text-rk transition-colors hover:bg-rk/22"
                                onClick={stopAllLanes}
                              >
                                <Square size={11} strokeWidth={1.8} />Stop all
                              </button>
                            ) : (
                              <button
                                type="button"
                                className={`btn !h-7 px-3 text-xs ${prompt.trim() ? 'btn-primary' : 'btn-secondary opacity-65'}`}
                                disabled={!prompt.trim()}
                                onClick={runAllLanes}
                              >
                                <Play size={11} strokeWidth={1.8} />Run {lanes.length} models
                              </button>
                            )}
                          </div>
                        </div>
                      </section>
                    </Panel>

                    <VerticalSplitBar label="Resize prompt studio and OpenRouter model comparison" />

                    {/* RIGHT: OPENROUTER INTELLIGENCE & SPEC COMPARISON (54% default for spacious table) */}
                    <Panel defaultSize={54} minSize={32} className="flex min-h-0 flex-col">
                      <section className="card flex min-h-0 flex-1 flex-col overflow-hidden border border-ln2/45 p-3">
                        <div className="mb-2 flex shrink-0 items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="label text-tx2">OpenRouter Model Comparison</span>
                            {benchLoading ? <span className="text-xs text-tx3">Updating…</span> : null}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <div className="segmented" role="group" aria-label="OpenRouter comparison view">
                              <button type="button" aria-pressed={specMode === 'overview'} data-on={specMode === 'overview' ? '' : undefined} onClick={() => setSpecMode('overview')}>
                                Overview
                              </button>
                              <button type="button" aria-pressed={specMode === 'benchmarks'} data-on={specMode === 'benchmarks' ? '' : undefined} onClick={() => setSpecMode('benchmarks')}>
                                Intelligence
                              </button>
                            </div>
                            <button
                              type="button"
                              className="icon-btn !h-6 !w-6"
                              aria-label="Refresh OpenRouter benchmarks"
                              title="Refresh live OpenRouter benchmarks"
                              onClick={() => void fetchBenchmarks(lanes.map(l => l.model), true)}
                            >
                              <RefreshCw size={12} strokeWidth={1.6} className={benchLoading ? 'animate-spin' : ''} />
                            </button>
                          </div>
                        </div>

                        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto pr-0.5">
                          <IntelligenceBarChart lanes={lanes} benchmarks={benchmarks} />

                          <div className="rounded-md border border-ln/80 bg-bg">
                            <table className="w-full table-fixed text-left text-xs" style={{ borderCollapse: 'separate', borderSpacing: 0 }}>
                              <colgroup>
                                <col className="w-32" />
                                {lanes.map(l => <col key={l.laneId} />)}
                              </colgroup>
                              <thead>
                                <tr>
                                  <th className="sticky top-0 z-10 whitespace-nowrap rounded-tl-md border-b border-ln2/60 bg-sf3 px-2.5 py-1.5 font-medium text-tx">Metric</th>
                                  {lanes.map((l, i) => (
                                    <th key={l.laneId} className={`sticky top-0 z-10 whitespace-nowrap border-b border-l border-ln2/60 border-l-ln/55 bg-sf3 px-2.5 py-1.5 text-right font-medium text-tx ${i === lanes.length - 1 ? 'rounded-tr-md' : ''}`}>
                                      <span className="inline-flex max-w-full items-center justify-end gap-1.5">
                                        <span className="h-2 w-2 shrink-0 rounded-sm" style={{ backgroundColor: laneColor(i) }} />
                                        <span className="num truncate">M{i + 1} · {shortModel(l.model)}</span>
                                      </span>
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {specRows.map((row, rowIdx) => (
                                  <tr key={row.label} className={`${rowIdx % 2 === 1 ? 'bg-bg2/45' : ''} hover:bg-sf2/40`}>
                                    <td className="truncate whitespace-nowrap border-b border-ln/45 px-2.5 py-1.5 text-tx2">{row.label}</td>
                                    {row.cells.map((cell, idx) => (
                                      <td key={idx} className={`num whitespace-nowrap border-b border-l border-ln/45 border-l-ln/55 px-2.5 py-1.5 text-right ${cell.best ? 'font-semibold text-ps' : 'text-tx'}`}>
                                        {row.label === 'Modalities' ? (
                                          <ModalityIcons raw={cell.text} />
                                        ) : cell.pct !== undefined ? (
                                          <div className="flex items-center justify-end gap-2">
                                            <div className="min-w-[28px] flex-1" data-table-bar>
                                              <BarTrack segments={[{ pct: cell.pct, color: laneColor(idx), opacity: cell.best ? 0.96 : 0.78 }]} className="h-1.5" />
                                            </div>
                                            <span className="shrink-0">{cell.text}</span>
                                          </div>
                                        ) : (
                                          <span className="block truncate">{cell.text}</span>
                                        )}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </section>
                    </Panel>
                  </PanelGroup>
                </Panel>

                {/* UNMISTAKABLE HORIZONTAL RESIZE BAR DIRECTLY ABOVE MODEL COLUMNS */}
                <HorizontalSplitBar label="Resize top studio and model output columns" />
              </>
            ) : null}

            {/* ─────────── ZONE 2: RESIZABLE SIDE-BY-SIDE MODEL OUTPUT COLUMNS ─────────── */}
            <Panel defaultSize={anyRan && bottomOpen ? 40 : 64} minSize={24} className="flex min-h-0 flex-col">
              <PanelGroup direction="horizontal" className="min-h-0 flex-1">
                {lanes.map((lane, idx) => {
                  const isFastest = summary.fastestTotalId === lane.laneId
                  const isCheapest = summary.cheapestId === lane.laneId
                  const isPolicy = policySet.has(lane.model)
                  const laneEfforts = effortsFor(lane.model, openrouterPlatform, catalog)
                  const activeEffort = lane.reasoningEffort ? clampEffort(lane.reasoningEffort, laneEfforts) : null
                  const catDefaultEffort = catalogById.get(lane.model)?.defaultEffort
                  const thinkingDisplay = activeEffort
                    ? cap(activeEffort)
                    : catDefaultEffort
                      ? cap(catDefaultEffort)
                      : 'Thinking'
                  const liveMs = lane.status === 'running' && lane.startedAt ? tickNow - lane.startedAt : lane.elapsedMs
                  const explainedErr = lane.error ? explainArenaError(lane.error) : null

                  return (
                    <div key={lane.laneId} className="contents">
                      <Panel defaultSize={Math.floor(100 / lanes.length)} minSize={18} className="flex min-h-0 flex-col">
                        <section className="card flex min-h-0 flex-1 flex-col overflow-hidden border border-ln2/45">
                          {/* Subtle 2px model identity accent line linking charts ↔ column ↔ table */}
                          <div className="h-0.5 w-full shrink-0" style={{ backgroundColor: laneColor(idx), opacity: 0.9 }} />

                          {/* Clean 2-row Section Rail Header (bg-sb over bg-sf card body): [Model + Thinking] left, [Fastest / Lowest cost] centered larger, [Run/Retry + Remove] right */}
                          <header className="shrink-0 border-b border-ln2/45 bg-sb px-3 py-2">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                              {/* Left: M-badge + Model Picker + Thinking Dropdown directly beside it */}
                              <div className="flex min-w-0 shrink items-center gap-1.5">
                                <span className="kbd shrink-0" style={{ borderColor: laneColor(idx) }}>M{idx + 1}</span>
                                <div className="min-w-0 max-w-[156px] overflow-hidden">
                                  <ModelPicker
                                    align="left"
                                    value={lane.model}
                                    providerSlug="openrouter"
                                    onSelect={m => setLaneModel(lane.laneId, m)}
                                    title={`Choose OpenRouter model for M${idx + 1} (${lane.model})`}
                                    label={
                                      <span className="block max-w-[128px] truncate text-left font-mono text-xs font-medium text-tx">
                                        {shortModel(lane.model)}
                                      </span>
                                    }
                                  />
                                </div>

                                {laneEfforts.length > 0 ? (
                                  <Menu
                                    align="left"
                                    label={
                                      <span className="inline-flex items-center gap-1 text-xs">
                                        <Brain size={13} strokeWidth={1.6} className={activeEffort && activeEffort !== 'none' ? 'text-ac' : 'text-tx2'} />
                                        <span className="whitespace-nowrap">{thinkingDisplay}</span>
                                      </span>
                                    }
                                    title={`Thinking level for ${shortModel(lane.model)} (${activeEffort ? cap(activeEffort) : catDefaultEffort ? `Default · ${cap(catDefaultEffort)}` : 'Model default'})`}
                                    width={220}
                                  >
                                    {close => (
                                      <div className="py-1">
                                        <div className="border-b border-ln-soft px-3 pb-1.5 pt-1">
                                          <div className="text-xs font-semibold text-tx">M{idx + 1} Thinking Level</div>
                                          <div className="num truncate text-xs text-tx3">{shortModel(lane.model)}</div>
                                        </div>
                                        <div className="space-y-0.5 px-1 pb-1 pt-1">
                                          <button
                                            type="button"
                                            role="menuitem"
                                            className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-sf2 ${!activeEffort ? 'bg-ac/14 font-medium text-tx' : 'text-tx2'}`}
                                            onClick={() => { patchLane(lane.laneId, { reasoningEffort: null }); close() }}
                                          >
                                            <span>Default{catDefaultEffort ? ` · ${cap(catDefaultEffort)}` : ''}</span>
                                            {!activeEffort ? <Check size={13} strokeWidth={1.8} className="text-ac" /> : null}
                                          </button>
                                          {laneEfforts.map(eff => {
                                            const selected = activeEffort === eff
                                            return (
                                              <button
                                                key={eff}
                                                type="button"
                                                role="menuitem"
                                                className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-sf2 ${selected ? 'bg-ac/14 font-medium text-tx' : 'text-tx2'}`}
                                                onClick={() => { patchLane(lane.laneId, { reasoningEffort: eff }); close() }}
                                              >
                                                <span>{cap(eff)}</span>
                                                {selected ? <Check size={13} strokeWidth={1.8} className="text-ac" /> : null}
                                              </button>
                                            )
                                          })}
                                        </div>
                                      </div>
                                    )}
                                  </Menu>
                                ) : (
                                  <span className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-ln-soft px-2 text-xs text-tx3" title="This model does not expose configurable thinking levels">
                                    <Brain size={12} strokeWidth={1.5} className="opacity-50" />Standard
                                  </span>
                                )}
                              </div>

                              {/* Center: Fastest & Lowest cost badges one font step larger (text-sm), centered between dropdowns and Retry */}
                              <div className="flex min-w-0 flex-1 flex-wrap items-center justify-center gap-1.5">
                                {isFastest ? (
                                  <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-sm border border-ps/35 bg-ps/14 px-2 py-0.5 text-sm font-semibold text-ps">
                                    <Trophy size={13} strokeWidth={1.8} />Fastest
                                  </span>
                                ) : null}
                                {isCheapest ? (
                                  <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-sm border border-ac/35 bg-ac/14 px-2 py-0.5 text-sm font-semibold text-ac">
                                    Lowest cost
                                  </span>
                                ) : null}
                              </div>

                              {/* Right: Run/Retry + Remove */}
                              <div className="flex shrink-0 items-center gap-1">
                                {lane.status === 'running' ? (
                                  <button type="button" className="btn btn-quiet !h-7 !px-2 text-xs text-rk" aria-label={`Stop ${shortModel(lane.model)}`} title="Stop this lane" onClick={() => stopSingleLane(lane.laneId)}>
                                    <Square size={12} strokeWidth={1.8} />
                                  </button>
                                ) : (
                                  <button type="button" className="btn btn-secondary !h-7 !px-2 text-xs" disabled={!prompt.trim()} aria-label={`Run ${shortModel(lane.model)}`} title={lane.status === 'idle' ? 'Run only this model' : 'Retry only this model'} onClick={() => runSingleLane(lane.laneId)}>
                                    {lane.status === 'idle' ? <Play size={12} strokeWidth={1.7} /> : <RotateCcw size={12} strokeWidth={1.7} />}
                                  </button>
                                )}

                                {lanes.length > 2 ? (
                                  <button type="button" className="icon-btn !h-7 !w-7" aria-label="Remove lane" title="Remove model" onClick={() => removeLane(lane.laneId)}>
                                    <Trash2 size={12} strokeWidth={1.6} />
                                  </button>
                                ) : null}
                              </div>
                            </div>

                            {/* Slim Row 2: Policy badge + live TTFT / Total / tok/s / Cost */}
                            <div className="mt-1.5 flex flex-wrap items-center gap-2.5 text-xs">
                              {isPolicy ? (
                                <span className="inline-flex items-center gap-1 text-ps">
                                  <ShieldCheck size={12} strokeWidth={1.6} />
                                  {lane.policyPinned?.length ? `Pinned: ${lane.policyPinned.join(', ')}` : 'Policy'}
                                </span>
                              ) : (
                                <span className="text-tx3">Allowlist</span>
                              )}
                              {lane.status !== 'idle' ? (
                                <>
                                  <span className="num text-tx3">TTFT <strong className="font-medium text-tx">{fmtMs(lane.ttftMs)}</strong></span>
                                  <span className="num text-tx3">Total <strong className="font-medium text-tx">{fmtMs(liveMs)}</strong></span>
                                  {lane.tokensPerSec !== undefined ? <span className="num text-tx2">{lane.tokensPerSec} tok/s</span> : null}
                                  {lane.costUsd !== undefined ? <span className="num font-medium text-ac">{fmtUsd(lane.costUsd, true)}</span> : null}
                                  {lane.provider ? <span className="text-tx3">via {lane.provider}</span> : null}
                                </>
                              ) : (
                                <span className="num text-tx3">
                                  {benchmarks[lane.model]?.intelligenceIndex !== undefined ? `Intel ${benchmarks[lane.model].intelligenceIndex!.toFixed(1)}` : 'Ready'}
                                  {benchmarks[lane.model]?.latencyP50Sec !== undefined ? ` · p50 ${benchmarks[lane.model].latencyP50Sec!.toFixed(2)}s` : ''}
                                </span>
                              )}
                            </div>
                          </header>

                          {/* Scrollable Response Body */}
                          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-sm leading-relaxed">
                            {explainedErr ? (
                              <div role="alert" className="space-y-2 rounded-lg border border-rk/35 bg-rk/10 p-3.5 text-xs">
                                <div className="flex items-start gap-2">
                                  <AlertTriangle size={15} strokeWidth={1.7} className="mt-0.5 shrink-0 text-rk" />
                                  <div className="min-w-0 flex-1 space-y-1">
                                    <p className="font-semibold text-rk">{explainedErr.headline}</p>
                                    <p className="break-words leading-relaxed text-tx2">{explainedErr.detail}</p>
                                    {explainedErr.hint ? <p className="pt-1 leading-relaxed text-tx3">{explainedErr.hint}</p> : null}
                                  </div>
                                </div>
                                <div className="flex items-center gap-2 pt-1">
                                  <button type="button" className="btn btn-secondary !h-7 text-xs" disabled={!prompt.trim()} onClick={() => runSingleLane(lane.laneId)}>
                                    <RotateCcw size={12} strokeWidth={1.6} />Retry lane
                                  </button>
                                </div>
                              </div>
                            ) : lane.status === 'running' && !lane.text ? (
                              <div className="space-y-3 py-1">
                                <TerminalLoader
                                  label={lane.reasoning ? `Reasoning (${lane.reasoning.length.toLocaleString()} chars)` : `Streaming ${shortModel(lane.model)}`}
                                  detail={fmtMs(liveMs)}
                                />
                                {lane.reasoning ? (
                                  <div className="rounded-md bg-well p-2.5 font-mono text-xs leading-relaxed text-tx3">
                                    {lane.reasoning.slice(-360)}
                                  </div>
                                ) : null}
                              </div>
                            ) : lane.text || lane.reasoning || lane.status === 'done' ? (
                              <>
                                {lane.status === 'done' && !lane.text.trim() ? (() => {
                                  const hitReasoningOnly = Boolean(lane.reasoning?.trim() || (lane.reasoningTokens && lane.reasoningTokens > 0))
                                  return (
                                    <div role="status" className="mb-3 space-y-2 rounded-lg border border-ln bg-sf2 p-3.5 text-xs">
                                      <div className="flex items-start gap-2">
                                        <AlertTriangle size={15} strokeWidth={1.7} className="mt-0.5 shrink-0 text-ng" />
                                        <div className="min-w-0 flex-1 space-y-1">
                                          <p className="font-semibold text-ng">
                                            {hitReasoningOnly
                                              ? `No visible answer — model stopped after ${fmtInt(lane.completionTokens ?? lane.reasoningTokens)} reasoning tokens`
                                              : 'Model finished without returning visible text'}
                                          </p>
                                          <p className="leading-relaxed text-tx2">
                                            {hitReasoningOnly
                                              ? 'Lower the thinking level in the header or inspect the reasoning trace below.'
                                              : 'The upstream provider closed the stream with zero content tokens.'}
                                          </p>
                                        </div>
                                      </div>
                                      <div className="flex flex-wrap items-center gap-2">
                                        <button type="button" className="btn btn-secondary !h-7 text-xs" disabled={!prompt.trim()} onClick={() => runSingleLane(lane.laneId)}>
                                          <RotateCcw size={12} strokeWidth={1.6} />Retry lane
                                        </button>
                                      </div>
                                    </div>
                                  )
                                })() : null}

                                {lane.reasoning && (lane.text || lane.status !== 'running') ? (
                                  <div className="mb-3 rounded-md bg-well px-2.5 py-1.5 text-xs">
                                    <button
                                      type="button"
                                      className="flex w-full items-center justify-between text-left text-tx2 hover:text-tx"
                                      onClick={() => patchLane(lane.laneId, { reasoningOpen: !lane.reasoningOpen })}
                                    >
                                      <span className="font-medium">
                                        Reasoning trace ({lane.reasoningTokens ? `${fmtInt(lane.reasoningTokens)} tokens` : `${lane.reasoning.length.toLocaleString()} chars`})
                                      </span>
                                      {lane.reasoningOpen ? <ChevronUp size={13} strokeWidth={1.6} /> : <ChevronDown size={13} strokeWidth={1.6} />}
                                    </button>
                                    {lane.reasoningOpen ? (
                                      <pre className="mt-2 max-h-52 overflow-y-auto whitespace-pre-wrap border-t border-ln-soft pt-2 font-mono text-xs leading-relaxed text-tx3">
                                        {lane.reasoning}
                                      </pre>
                                    ) : null}
                                  </div>
                                ) : null}

                                {lane.text ? (
                                  lane.rawMode ? (
                                    <pre className="whitespace-pre-wrap font-mono text-xs leading-relaxed text-tx">{lane.text}</pre>
                                  ) : (
                                    <div className="prose-hw max-w-none">
                                      <Markdown remarkPlugins={[remarkGfm]} urlTransform={safeMarkdownUrl} components={MD_COMPONENTS}>
                                        {lane.text}
                                      </Markdown>
                                    </div>
                                  )
                                ) : null}
                              </>
                            ) : (
                              <div className="flex h-full min-h-[100px] flex-col items-center justify-center gap-1.5 text-center text-xs text-tx3">
                                <span className="num font-medium text-tx2">{shortModel(lane.model)}</span>
                                <span>Choose a benchmark prompt above and press Run {lanes.length} models.</span>
                              </div>
                            )}
                          </div>

                          {/* Crisp Footer Rail (bg-sb) */}
                          <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-ln2/45 bg-sb px-3 py-1.5 text-xs">
                            <span className="num truncate text-tx2" title={lane.promptTokens !== undefined ? `${fmtInt(lane.promptTokens)} in · ${fmtInt(lane.completionTokens)} out${lane.reasoningTokens ? ` (${fmtInt(lane.reasoningTokens)} reasoning)` : ''}` : undefined}>
                              {lane.promptTokens !== undefined || lane.completionTokens !== undefined
                                ? `${fmtInt(lane.promptTokens)} in · ${fmtInt(lane.completionTokens)} out${lane.reasoningTokens ? ` (${fmtInt(lane.reasoningTokens)} rsn)` : ''}`
                                : 'Ready'}
                            </span>
                            <div className="flex shrink-0 items-center gap-1">
                              <button type="button" className="btn btn-quiet !h-6 px-1.5 text-xs" disabled={!lane.text} title={lane.rawMode ? 'Render formatted Markdown' : 'View raw source'} onClick={() => patchLane(lane.laneId, { rawMode: !lane.rawMode })}>
                                {lane.rawMode ? <FileText size={11} strokeWidth={1.6} /> : <Code2 size={11} strokeWidth={1.6} />}
                                {lane.rawMode ? 'Md' : 'Raw'}
                              </button>
                              <button type="button" className="icon-btn !h-6 !w-6" disabled={!lane.text} aria-label="Expand response" title="Open full-width reader" onClick={() => setExpandedLaneId(lane.laneId)}>
                                <Maximize2 size={11} strokeWidth={1.6} />
                              </button>
                              <button type="button" className="btn btn-quiet !h-6 px-1.5 text-xs" disabled={!lane.text} onClick={() => copyText(lane.laneId, lane.text)}>
                                {copiedId === lane.laneId ? <Check size={11} strokeWidth={1.8} className="text-ps" /> : <Copy size={11} strokeWidth={1.6} />}
                                {copiedId === lane.laneId ? 'Copied' : 'Copy'}
                              </button>
                              <button type="button" className="btn btn-quiet !h-6 px-1.5 text-xs" disabled={!lane.text} onClick={() => insertInChat(lane.text)}>
                                <Send size={11} strokeWidth={1.6} />Chat
                              </button>
                            </div>
                          </footer>
                        </section>
                      </Panel>
                      {idx < lanes.length - 1 ? <VerticalSplitBar label={`Resize model ${idx + 1} and model ${idx + 2}`} /> : null}
                    </div>
                  )
                })}
              </PanelGroup>
            </Panel>

            {/* ─────────── ZONE 3: PROMPTLENZ-STYLE POST-RUN BENCHMARKED STATS, CHARTS, DIFF & AI JUDGE ─────────── */}
            {anyRan && bottomOpen ? (
              <>
                <HorizontalSplitBar label="Resize model outputs and post-run benchmark comparison" />
                <Panel defaultSize={32} minSize={16} maxSize={68} className="flex min-h-0 flex-col">
                  <section className="card flex min-h-0 flex-1 flex-col overflow-hidden border border-ln2/45">
                    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-ln2/45 bg-sb px-3 py-2 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="label text-tx2">Post-Run Benchmarks</span>
                        <div className="segmented" role="group" aria-label="Post-run analysis view">
                          <button type="button" aria-pressed={bottomTab === 'benchmarks'} data-on={bottomTab === 'benchmarks' ? '' : undefined} onClick={() => setBottomTab('benchmarks')}>
                            <BarChart3 size={12} strokeWidth={1.6} />Charts &amp; Stats
                          </button>
                          <button type="button" aria-pressed={bottomTab === 'diff'} data-on={bottomTab === 'diff' ? '' : undefined} onClick={() => setBottomTab('diff')}>
                            <FileDiff size={12} strokeWidth={1.6} />Output Diff
                          </button>
                          <button type="button" aria-pressed={bottomTab === 'judge'} data-on={bottomTab === 'judge' ? '' : undefined} onClick={() => setBottomTab('judge')}>
                            <Sparkles size={12} strokeWidth={1.6} />AI Judge
                          </button>
                        </div>
                        {summary.fastestTotalId ? (
                          <span className="hidden items-center gap-1.5 rounded-sm bg-ps/12 px-2 py-0.5 text-xs text-ps xl:inline-flex">
                            <Trophy size={11} strokeWidth={1.8} />
                            <span>Fastest:</span>
                            <strong className="num">{shortModel(lanes.find(l => l.laneId === summary.fastestTotalId)?.model)}</strong>
                            {summary.latencyDeltaText ? <span className="num text-tx2">· {summary.latencyDeltaText.split(' (')[0]}</span> : null}
                          </span>
                        ) : null}
                        {summary.cheapestId && summary.costDeltaText ? (
                          <span className="hidden items-center gap-1.5 rounded-sm bg-ac/12 px-2 py-0.5 text-xs text-ac 2xl:inline-flex">
                            <span>Lowest cost:</span>
                            <strong className="num">{shortModel(lanes.find(l => l.laneId === summary.cheapestId)?.model)}</strong>
                            <span className="num text-tx2">· {summary.costDeltaText.split(' (')[0]}</span>
                          </span>
                        ) : null}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button type="button" className="btn btn-quiet !h-6 px-2 text-xs" disabled={summary.completedCount === 0} onClick={exportReportMarkdown}>
                          {copiedId === 'export-md' ? <Check size={11} strokeWidth={1.8} className="text-ps" /> : <Copy size={11} strokeWidth={1.6} />}
                          Copy MD
                        </button>
                        <button type="button" className="btn btn-quiet !h-6 px-2 text-xs" disabled={summary.completedCount === 0 || savingVault} onClick={() => void saveReportToVault()}>
                          <Download size={11} strokeWidth={1.6} />{savingVault ? 'Saving…' : 'Save Vault'}
                        </button>
                        <button type="button" className="icon-btn !h-6 !w-6" aria-label="Hide benchmark panel" title="Hide post-run benchmarks" onClick={() => setBottomOpen(false)}>
                          <ChevronDown size={13} strokeWidth={1.6} />
                        </button>
                      </div>
                    </div>

                    {/* Zero top padding on scroll container so sticky table headers pin flush at y=0 with no peeking rows above */}
                    <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-5">
                      {bottomTab === 'benchmarks' ? (
                        <div className="space-y-3 pt-3">
                          <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
                            <LatencySvgChart lanes={lanes} summary={summary} />
                            <TokensSvgChart lanes={lanes} summary={summary} />
                            <CostAndSpeedSvgChart lanes={lanes} summary={summary} />
                          </div>
                          <PostRunBenchmarkTable lanes={lanes} summary={summary} benchmarks={benchmarks} />
                        </div>
                      ) : bottomTab === 'diff' ? (
                        <div className="space-y-2.5 pt-3">
                          <div className="flex flex-wrap items-center gap-3 text-xs">
                            <div className="flex items-center gap-1.5">
                              <span className="text-tx3">Base</span>
                              <select aria-label="Base model for diff" className="input h-7 w-auto !py-0 pr-7 text-xs" value={safeDiffA} onChange={e => setDiffPair([Number(e.target.value), safeDiffB])}>
                                {lanes.map((l, i) => <option key={l.laneId} value={i}>M{i + 1}: {shortModel(l.model)}</option>)}
                              </select>
                              <button type="button" className="icon-btn !h-7 !w-7" aria-label="Swap compared models" title="Swap base and comparison models" onClick={() => setDiffPair([safeDiffB, safeDiffA])}>
                                <ArrowLeftRight size={12} strokeWidth={1.6} />
                              </button>
                              <select aria-label="Comparison model for diff" className="input h-7 w-auto !py-0 pr-7 text-xs" value={safeDiffB} onChange={e => setDiffPair([safeDiffA, Number(e.target.value)])}>
                                {lanes.map((l, i) => <option key={l.laneId} value={i}>M{i + 1}: {shortModel(l.model)}</option>)}
                              </select>
                            </div>
                            <div className="segmented" role="group" aria-label="Diff granularity">
                              <button type="button" aria-pressed={diffMode === 'lines'} data-on={diffMode === 'lines' ? '' : undefined} className="!px-2 !py-0.5 !text-xs" onClick={() => setDiffMode('lines')}>Lines</button>
                              <button type="button" aria-pressed={diffMode === 'words'} data-on={diffMode === 'words' ? '' : undefined} className="!px-2 !py-0.5 !text-xs" onClick={() => setDiffMode('words')}>Words</button>
                            </div>
                            {wordDiff ? (
                              <div className="num flex flex-wrap items-center gap-3">
                                <span className="text-tx2">Overlap <strong className="text-tx">{wordDiff.similarityPct}%</strong></span>
                                <span className="text-ps">+{wordDiff.addedWords}w in {shortModel(laneB?.model)}</span>
                                <span className="text-ng">-{wordDiff.removedWords}w from {shortModel(laneA?.model)}</span>
                              </div>
                            ) : null}
                          </div>
                          <div className="rounded-md bg-bg2 p-3 font-mono text-xs leading-relaxed">
                            {wordDiff ? (
                              <div className="whitespace-pre-wrap break-words">
                                {wordDiff.parts.map((part, i) => (
                                  part.kind === 'same' ? (
                                    <span key={i} className="text-tx2">{part.value}</span>
                                  ) : part.kind === 'add' ? (
                                    <span key={i} className="rounded-sm bg-ps/16 px-0.5 text-ps">{part.value}</span>
                                  ) : (
                                    <span key={i} className="rounded-sm bg-ng/16 px-0.5 text-ng line-through decoration-ng/60">{part.value}</span>
                                  )
                                ))}
                              </div>
                            ) : (
                              <div className="py-6 text-center font-sans text-tx3">Complete both selected lanes to inspect their output diff.</div>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-3 pt-3">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-tx2">Judge model</span>
                              <ModelPicker
                                align="left"
                                value={judge.model}
                                providerSlug="openrouter"
                                onSelect={m => setJudge(prev => ({ ...prev, model: m }))}
                                title="Choose AI Judge model"
                                label={<span className="num text-xs font-medium text-tx">{shortModel(judge.model)}</span>}
                              />
                              {judge.costUsd !== undefined ? (
                                <span className="num text-tx3">{fmtMs(judge.elapsedMs)} · {fmtUsd(judge.costUsd, true)}</span>
                              ) : null}
                            </div>
                            {judge.status === 'running' ? (
                              <button type="button" className="inline-flex h-7 items-center gap-1.5 rounded-md border border-rk/45 bg-rk/14 px-2.5 text-xs font-medium text-rk" onClick={() => judge.runId && void window.modelLab.cancel(judge.runId).catch(() => {})}>
                                <Square size={11} strokeWidth={1.8} />Stop judge
                              </button>
                            ) : (
                              <button type="button" className="btn btn-primary !h-7 px-3 text-xs" disabled={summary.completedCount < 2} onClick={() => void runJudgeAnalysis()}>
                                <Sparkles size={12} strokeWidth={1.7} />
                                {judge.text ? 'Re-analyze' : 'Analyze responses'}
                              </button>
                            )}
                          </div>
                          {judge.error ? (
                            <div role="alert" className="rounded-md border border-rk/35 bg-rk/10 p-3 text-xs text-rk">{judge.error}</div>
                          ) : null}
                          {judge.status === 'running' && !judge.text ? (
                            <TerminalLoader
                              label={judge.reasoning ? `Reasoning with ${shortModel(judge.model)} (${judge.reasoning.length.toLocaleString()} chars)` : `Evaluating with ${shortModel(judge.model)}`}
                              detail={fmtMs(judge.startedAt ? tickNow - judge.startedAt : judge.elapsedMs)}
                            />
                          ) : null}
                          {judge.text ? (
                            <div className="prose-hw max-w-none text-sm">
                              <Markdown remarkPlugins={[remarkGfm]} urlTransform={safeMarkdownUrl} components={MD_COMPONENTS}>
                                {judge.text}
                              </Markdown>
                            </div>
                          ) : judge.status === 'idle' ? (
                            <p className="text-xs text-tx3">
                              {summary.completedCount < 2
                                ? 'Run at least two models to unlock blind AI Judge scoring and verdict synthesis.'
                                : 'Click Analyze responses to generate a scored rubric table, key differences, and speed/cost tradeoff verdict.'}
                            </p>
                          ) : null}
                        </div>
                      )}
                    </div>
                  </section>
                </Panel>
              </>
            ) : anyRan && !bottomOpen ? (
              <div className="mt-2 flex shrink-0 items-center justify-between rounded-md border border-ln bg-bg2 px-3 py-1.5 text-xs">
                <span className="text-tx2">Post-run benchmarks &amp; charts collapsed</span>
                <button type="button" className="btn btn-secondary !h-6 px-2.5 text-xs" onClick={() => setBottomOpen(true)}>
                  <ChevronUp size={12} strokeWidth={1.6} />Show Benchmarks
                </button>
              </div>
            ) : null}
          </PanelGroup>
        </div>
      ) : (
        /* ═══════════════════════════ TELEMETRY & POLICY TAB ═══════════════════════════ */
        <div id="ml-panel-telemetry" role="tabpanel" aria-labelledby="ml-tab-telemetry" className="min-h-0 flex-1 overflow-y-auto p-4 pb-6">
          <div className="mx-auto max-w-6xl space-y-4">
            {telError ? <div role="alert" className="rounded-lg border border-rk/35 bg-rk/10 p-3 text-xs text-rk">{telError}</div> : null}

            <div className="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-3">
              <div className="card border border-ln/85 p-3.5">
                <div className="label text-tx2">Observed spend ({days === 0 ? 'all' : `${days}d`})</div>
                <div className="num mt-1 text-lg font-semibold text-tx">{telemetry ? fmtUsd(telemetry.totalCostUsd) : '—'}</div>
              </div>
              <div className="card border border-ln/85 p-3.5">
                <div className="label text-tx2">API calls ({days === 0 ? 'all' : `${days}d`})</div>
                <div className="num mt-1 text-lg font-semibold text-tx">{telemetry ? fmtInt(telemetry.totalCalls) : '—'}</div>
              </div>
              <div className="card border border-ln/85 p-3.5">
                <div className="label text-tx2">Unique sessions ({days === 0 ? 'all' : `${days}d`})</div>
                <div className="num mt-1 text-lg font-semibold text-tx">{telemetry ? fmtInt(telemetry.totalSessions) : '—'}</div>
              </div>
              <div className="card border border-ln/85 p-3.5">
                <div className="label text-tx2">Policy-pinned models</div>
                <div className="num mt-1 text-lg font-semibold text-ps">{telemetry ? fmtInt(telemetry.policyCount) : '—'}</div>
              </div>
            </div>

            {telemetry?.models.length ? (() => {
              const top = telemetry.models.slice(0, 6)
              const topSum = top.reduce((s, m) => s + m.costUsd, 0)
              const maxSpend = Math.max(top[0]?.costUsd ?? 1, 0.01)
              return (
                <section className="card border border-ln/85 p-4" role="img" aria-label="Observed model spend chart">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="label text-tx2">Top Spend Distribution ({days === 0 ? 'All time' : `Last ${days} days`})</h3>
                      <p className="num mt-0.5 text-xs text-tx3">
                        Top {top.length} of {telemetry.models.length} models · {fmtUsd(topSum)} of {fmtUsd(telemetry.totalCostUsd)} total
                      </p>
                    </div>
                    <div className="flex items-center gap-3 text-xs text-tx3">
                      <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-ac" />Policy-pinned</span>
                      <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-nu" />Unpinned</span>
                    </div>
                  </div>
                  <div className="space-y-2.5">
                    {top.map(m => {
                      const sName = shortModel(m.model)
                      const label = duplicateTelemetryNames.has(sName) && m.provider ? `${sName} · ${m.provider}` : sName
                      const pct = m.costUsd > 0 ? Math.max(3, (m.costUsd / maxSpend) * 100) : 0
                      const rawPct = telemetry.totalCostUsd > 0 ? (m.costUsd / telemetry.totalCostUsd) * 100 : 0
                      const share = rawPct > 0 && rawPct < 0.5 ? '<1%' : `${Math.round(rawPct)}%`
                      return (
                        <div key={`${m.model}:${m.provider}`} className="space-y-1">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="num truncate font-medium text-tx">{label}</span>
                            <span className="num shrink-0 text-tx">
                              <strong>{fmtUsd(m.costUsd)}</strong> <span className="text-tx3">({share})</span>
                            </span>
                          </div>
                          <svg viewBox="0 0 100 8" preserveAspectRatio="none" className="h-2.5 w-full overflow-hidden rounded-sm bg-sunk" aria-hidden="true">
                            {[25, 50, 75].map(t => (
                              <line key={t} x1={t} y1={0} x2={t} y2={8} stroke="var(--ln)" strokeOpacity={0.45} strokeWidth={0.45} vectorEffect="non-scaling-stroke" />
                            ))}
                            {pct > 0 ? <rect x={0} y={0} width={pct} height={8} rx={1.2} fill={m.inPolicy ? 'var(--ac)' : 'var(--nu)'} fillOpacity={0.9} /> : null}
                          </svg>
                        </div>
                      )
                    })}
                  </div>
                  <div className="num mt-2 flex justify-between border-t border-ln-soft pt-1.5 text-xs text-tx3">
                    <span>$0</span><span>{fmtUsd(maxSpend / 2)}</span><span>{fmtUsd(maxSpend)}</span>
                  </div>
                </section>
              )
            })() : null}

            <div className="card overflow-hidden border border-ln/85">
              <div className="flex items-center justify-between border-b border-ln bg-sf2 px-3.5 py-2.5 text-xs">
                <span className="label text-tx2">Observed Models ({telemetry?.models.length ?? 0})</span>
                <span className="text-tx3">
                  {telemetry ? (days === 0 ? 'Hermes local ledger' : 'Hermes gateway analytics') : 'Loading…'}
                </span>
              </div>
              {loadingTel && !telemetry ? (
                <div className="p-4"><TerminalLoader label="Loading model telemetry" /></div>
              ) : telemetry && telemetry.models.length ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs" style={{ borderCollapse: 'collapse' }}>
                    <thead>
                      <tr className="border-b border-ln bg-bg2/60 text-tx2">
                        <th className="whitespace-nowrap px-2.5 py-2 font-medium">Model</th>
                        <th className="whitespace-nowrap px-2.5 py-2 font-medium">Policy</th>
                        <th className="whitespace-nowrap px-2.5 py-2 text-right font-medium">Calls</th>
                        <th className="whitespace-nowrap px-2.5 py-2 text-right font-medium">Cache</th>
                        <th className="whitespace-nowrap px-2.5 py-2 text-right font-medium">Avg/call</th>
                        <th className="whitespace-nowrap px-2.5 py-2 font-medium">Share</th>
                        <th className="whitespace-nowrap px-2.5 py-2 text-right font-medium">Spend</th>
                        <th className="whitespace-nowrap px-2.5 py-2 text-right font-medium">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-ln/45">
                      {telemetry.models.map(m => {
                        const rawPct = telemetry.totalCostUsd > 0 ? (m.costUsd / telemetry.totalCostUsd) * 100 : 0
                        const sharePct = Math.min(100, Math.round(rawPct))
                        const shareLabel = rawPct > 0 && rawPct < 0.5 ? '<1%' : `${sharePct}%`
                        return (
                          <tr key={`${m.model}:${m.provider}`} className="even:bg-bg2/30 hover:bg-sf2/40">
                            <td className="max-w-[220px] truncate px-2.5 py-2 font-medium text-tx" title={`${m.model}${m.provider ? ` (${m.provider})` : ''}`}>
                              <span className="num">{shortModel(m.model)}</span>
                              {m.provider ? <span className="ml-1 text-tx3">· {m.provider}</span> : null}
                            </td>
                            <td className="whitespace-nowrap px-2.5 py-2">
                              {m.inPolicy ? (
                                <span className="inline-flex items-center gap-1 text-ps">
                                  <ShieldCheck size={12} strokeWidth={1.6} />{m.pinnedProviders.join(', ') || 'Pinned'}
                                </span>
                              ) : (
                                <span className="text-tx3">—</span>
                              )}
                            </td>
                            <td className="num whitespace-nowrap px-2.5 py-2 text-right text-tx2" title={`${fmtInt(m.sessions)} sessions`}>{fmtInt(m.calls)}</td>
                            <td className="num whitespace-nowrap px-2.5 py-2 text-right text-tx2">{m.cacheHitPct !== null ? `${m.cacheHitPct}%` : '—'}</td>
                            <td className="num whitespace-nowrap px-2.5 py-2 text-right text-tx2">{fmtUsd(m.avgCostPerCallUsd, true)}</td>
                            <td className="w-24 whitespace-nowrap px-2.5 py-2" title={`${rawPct.toFixed(2)}% of total spend`}>
                              <div className="flex items-center gap-1.5">
                                <div className="h-1.5 flex-1 overflow-hidden rounded-sm bg-sunk">
                                  <div className="h-full rounded-sm bg-ac/85" style={{ width: `${Math.max(sharePct, m.costUsd > 0 ? 4 : 0)}%` }} />
                                </div>
                                <span className="num w-8 text-right text-tx2">{shareLabel}</span>
                              </div>
                            </td>
                            <td className="num whitespace-nowrap px-2.5 py-2 text-right font-medium text-tx">{fmtUsd(m.costUsd)}</td>
                            <td className="whitespace-nowrap px-2.5 py-2 text-right">
                              <button type="button" className="btn btn-secondary !h-6 px-2 text-xs" onClick={() => loadModelIntoArena(m.model)}>
                                Arena
                              </button>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                    <tfoot>
                      <tr className="border-t border-ln bg-bg2/70 font-medium text-tx">
                        <td className="px-2.5 py-2" colSpan={2}>Total ({telemetry.models.length} models · {fmtInt(telemetry.totalSessions)} sessions)</td>
                        <td className="num px-2.5 py-2 text-right">{fmtInt(telemetry.totalCalls)}</td>
                        <td className="px-2.5 py-2" colSpan={2} />
                        <td className="num px-2.5 py-2 text-right text-tx2">100%</td>
                        <td className="num px-2.5 py-2 text-right font-semibold text-tx">{fmtUsd(telemetry.totalCostUsd)}</td>
                        <td className="px-2.5 py-2" />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              ) : (
                <div className="p-6 text-center text-xs text-tx3">No observed model calls in this time window.</div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Fullscreen Movable Modal Reader for Long Responses */}
      {expandedLane ? (
        <Modal
          title={expandedLane.model}
          subtitle={[
            `TTFT ${fmtMs(expandedLane.ttftMs)}`,
            `Total ${fmtMs(expandedLane.elapsedMs)}`,
            expandedLane.tokensPerSec ? `${expandedLane.tokensPerSec} tok/s` : '',
            expandedLane.costUsd !== undefined ? fmtUsd(expandedLane.costUsd, true) : ''
          ].filter(Boolean).join(' · ')}
          icon={<FlaskConical size={15} strokeWidth={1.6} />}
          widthClass="w-[min(900px,92vw)]"
          closeOnBackdrop
          onClose={() => setExpandedLaneId(null)}
          footer={
            <div className="flex w-full items-center justify-between gap-2">
              <span className="num text-xs text-tx3">
                {expandedLane.promptTokens !== undefined || expandedLane.completionTokens !== undefined
                  ? `${fmtInt(expandedLane.promptTokens)} in · ${fmtInt(expandedLane.completionTokens)} out${expandedLane.reasoningTokens ? ` (${fmtInt(expandedLane.reasoningTokens)} reasoning)` : ''}`
                  : ''}
              </span>
              <div className="flex items-center gap-2">
                <button type="button" className="btn btn-secondary !h-7 text-xs" onClick={() => copyText(`modal:${expandedLane.laneId}`, expandedLane.text, 'Copied response')}>
                  {copiedId === `modal:${expandedLane.laneId}` ? <Check size={12} strokeWidth={1.8} className="text-ps" /> : <Copy size={12} strokeWidth={1.6} />}
                  <span>{copiedId === `modal:${expandedLane.laneId}` ? 'Copied' : 'Copy'}</span>
                </button>
                <button type="button" className="btn btn-primary !h-7 px-3 text-xs" onClick={() => { insertInChat(expandedLane.text); setExpandedLaneId(null) }}>
                  <Send size={12} strokeWidth={1.6} />Insert in chat
                </button>
              </div>
            </div>
          }
        >
          <div className="max-h-[70vh] overflow-y-auto pr-1 text-sm leading-relaxed">
            {expandedLane.rawMode ? (
              <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-tx2">{expandedLane.text}</pre>
            ) : (
              <div className="prose-hw max-w-none">
                <Markdown remarkPlugins={[remarkGfm]} urlTransform={safeMarkdownUrl} components={MD_COMPONENTS}>
                  {expandedLane.text}
                </Markdown>
              </div>
            )}
          </div>
        </Modal>
      ) : null}
    </div>
  )
}
