/**
 * Native Settings -> Voice -> Conversation card for Left Alt Fast Voice Control & Reflexes.
 * Configures rollout mode (Off / Observe / On), Left Alt scope, spoken clarification reply mode,
 * unprefixed harness policy, deep turn model routing, feedback style, search engine, approved
 * Windows apps, learned recipes, and live Observe/Timing trace inspection.
 */
import { AudioLines, Check, Plus, RefreshCw, RotateCcw, Trash2 } from 'lucide-react'
import { useState } from 'react'
import {
  DEFAULT_APPROVED_WINDOWS_APPS,
  DEFAULT_PERSONAL_VOCABULARY,
  type VoiceClarifyReplyMode,
  type VoiceControlMode,
  type VoiceControlScope,
  type VoiceFeedbackMode,
  type VoiceRecipe,
  type VoiceRecipeStep,
  type VoiceRecipeStepKind,
  type VoiceSearchEngine,
  type VoiceUnprefixedPolicy
} from '../../shared/voiceControl'
import { useVoiceControl } from '../chat/voiceControlEngine'
import { useTwoClick } from '../ui/twoClick'
import { useSettings } from './useSettings'

const APP_LABELS: Record<string, string> = {
  calculator: 'Calculator',
  outlook: 'Outlook',
  explorer: 'Windows Explorer',
  downloads: 'Downloads',
  documents: 'Documents',
  vscode: 'VS Code',
  cursor: 'Cursor',
  teams: 'Teams',
  word: 'Word',
  excel: 'Excel',
  obsidian: 'Obsidian',
  blender: 'Blender',
  edge: 'Edge',
  notepad: 'Notepad'
}

export function FastVoiceControlCard() {
  const prefs = useVoiceControl(s => s.prefs)
  const warmState = useVoiceControl(s => s.warmState)
  const warmInfo = useVoiceControl(s => s.warmInfo)
  const traces = useVoiceControl(s => s.traces)
  const installedApps = useVoiceControl(s => s.installedApps.length)
  const pinnedFolders = useVoiceControl(s => s.pinnedFolders)
  const setPrefs = useVoiceControl(s => s.setPrefs)
  const warmEngine = useVoiceControl(s => s.warmEngine)
  const addRecipe = useVoiceControl(s => s.addRecipe)
  const removeRecipe = useVoiceControl(s => s.removeRecipe)
  const toggleRecipe = useVoiceControl(s => s.toggleRecipe)
  const clearTraces = useVoiceControl(s => s.clearTraces)

  const [recipePhrase, setRecipePhrase] = useState('')
  const [recipeTarget, setRecipeTarget] = useState('')
  const [recipeKind, setRecipeKind] = useState<VoiceRecipeStepKind>('open-url')
  const [draftSteps, setDraftSteps] = useState<VoiceRecipeStep[]>([])
  const twoClick = useTwoClick()

  const toggleApp = (app: string) => {
    const has = prefs.approvedApps.includes(app)
    setPrefs({ approvedApps: has ? prefs.approvedApps.filter(a => a !== app) : [...prefs.approvedApps, app] })
  }

  const pushDraftStep = () => {
    if (draftSteps.length >= 8) return
    const target = recipeKind === 'clip-page' ? 'active-page' : recipeTarget.trim()
    if (!target) return
    setDraftSteps(prev => [...prev, { kind: recipeKind, target }].slice(0, 8))
    setRecipeTarget('')
  }

  const saveRecipe = () => {
    const phrase = recipePhrase.trim()
    const pendingTarget = recipeKind === 'clip-page'
      ? (draftSteps.at(-1)?.kind === 'clip-page' ? '' : 'active-page')
      : recipeTarget.trim()
    const steps = [...draftSteps, ...(pendingTarget ? [{ kind: recipeKind, target: pendingTarget }] : [])].slice(0, 8)
    if (!phrase || steps.length === 0) return
    const item: VoiceRecipe = {
      id: `rec-${Date.now()}`,
      phrase,
      label: phrase,
      enabled: true,
      steps
    }
    addRecipe(item)
    setRecipePhrase('')
    setRecipeTarget('')
    setDraftSteps([])
  }

  return (
    <section className="set-card" aria-label="Fast voice control" data-fast-voice-control-card>
      <div className="set-card-head flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <AudioLines size={15} strokeWidth={1.6} className="text-ac" />
            <h3 className="text-base font-medium text-tx">Fast Left Alt Voice Control</h3>
            <span className={`set-chip ${warmState === 'ready' ? 'bg-ps/15 text-ps' : warmState === 'warming' ? 'bg-ng/15 text-ng' : warmState === 'error' ? 'bg-rk/15 text-rk' : 'bg-sf3 text-tx3'}`}>
              {warmState === 'ready'
                ? `${warmInfo?.provider || 'local'} warm${warmInfo?.elapsedMs ? ` · ${warmInfo.elapsedMs} ms` : ''}`
                : warmState === 'warming'
                  ? 'Warming GPU…'
                  : warmState === 'error'
                    ? 'Warm-up failed'
                    : 'Standby'}
            </span>
          </div>
          <p className="mt-0.5 text-xs leading-5 text-tx2">
            Control-first Left Alt routing: Workstation and Windows commands run locally in milliseconds, saying <strong>Query</strong> stages text in the input box, simple questions open a fast side-answer card without creating a new session, and ambiguous requests ask a brief spoken clarifying question.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-quiet !h-8 px-3 text-xs"
          disabled={warmState === 'warming'}
          onClick={() => void warmEngine(true)}
        >
          <RefreshCw size={13} strokeWidth={1.6} className={warmState === 'warming' ? 'animate-spin' : ''} />
          <span>Pre-warm GPU</span>
        </button>
      </div>

      {/* Mode & Rollout */}
      <div className="set-row flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-[200px] flex-1">
          <div className="text-xs font-medium text-tx">Rollout mode</div>
          <p className="text-xs text-tx3">Use Observe Only to verify routing on your voice before executing actions, or Off to restore classic Composer-only Left Alt.</p>
        </div>
        <div className="flex items-center gap-1" role="group" aria-label="Rollout mode">
          {([['off', 'Off'], ['observe', 'Observe Only'], ['on', 'On']] as const satisfies readonly [VoiceControlMode, string][]).map(([val, label]) => (
            <button key={val} type="button" aria-pressed={prefs.mode === val} className={`btn !h-7 px-2.5 text-xs ${prefs.mode === val ? 'btn-primary' : 'btn-quiet'}`} onClick={() => setPrefs({ mode: val })}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Left Alt Scope */}
      <div className="set-row flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-[200px] flex-1">
          <div className="text-xs font-medium text-tx">Left Alt scope</div>
          <p className="text-xs text-tx3">Global Windows lets you hold Left Alt from any Windows 11 app across all monitors (polls only while Workstation is unfocused).</p>
        </div>
        <div className="flex items-center gap-1" role="group" aria-label="Left Alt scope">
          {([['composer', 'Composer'], ['workstation', 'Workstation + Canvas'], ['global', 'Global Windows']] as const satisfies readonly [VoiceControlScope, string][]).map(([val, label]) => (
            <button key={val} type="button" aria-pressed={prefs.scope === val} className={`btn !h-7 px-2.5 text-xs ${prefs.scope === val ? 'btn-primary' : 'btn-quiet'}`} onClick={() => setPrefs({ scope: val })}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Unprefixed Harness Policy */}
      <div className="set-row flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-[200px] flex-1">
          <div className="text-xs font-medium text-tx">Unprefixed Hermes requests</div>
          <p className="text-xs text-tx3">What happens to words no command matched. Smart acts on what you meant, asks only when two meanings fit, and sends work for Hermes to this session.</p>
        </div>
        <div className="flex items-center gap-1" role="group" aria-label="Unprefixed Hermes requests">
          {([['smart', 'Smart'], ['clarify', 'Always ask'], ['submit', 'Submit immediately'], ['draft', 'Stage in box']] as const satisfies readonly [VoiceUnprefixedPolicy, string][]).map(([val, label]) => (
            <button key={val} type="button" aria-pressed={prefs.unprefixedHarness === val} className={`btn !h-7 px-2.5 text-xs ${prefs.unprefixedHarness === val ? 'btn-primary' : 'btn-quiet'}`} onClick={() => setPrefs({ unprefixedHarness: val })}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Clarification Reply Mode */}
      <div className="set-row flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-[200px] flex-1">
          <div className="text-xs font-medium text-tx">Answering spoken clarifications</div>
          <p className="text-xs text-tx3">Hold Left Alt again (safest) or open a brief 5-second automatic listen window right after Hermes asks.</p>
        </div>
        <div className="flex items-center gap-1" role="group" aria-label="Answering spoken clarifications">
          {([['alt', 'Hold Left Alt'], ['auto', '5 s auto-listen']] as const satisfies readonly [VoiceClarifyReplyMode, string][]).map(([val, label]) => (
            <button key={val} type="button" aria-pressed={prefs.clarifyReply === val} className={`btn !h-7 px-2.5 text-xs ${prefs.clarifyReply === val ? 'btn-primary' : 'btn-quiet'}`} onClick={() => setPrefs({ clarifyReply: val })}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Remembered answers to "in Windows, or the tab in Workstation?" */}
      {Object.keys(prefs.surfaceChoice).length > 0 ? (
        <div className="set-row flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-[200px] flex-1">
            <div className="text-xs font-medium text-tx">Remembered Windows or Workstation choices</div>
            <p className="text-xs text-tx3">
              {Object.entries(prefs.surfaceChoice).map(([name, surface]) => `${APP_LABELS[name] ?? name}: ${surface === 'windows' ? 'Windows app' : 'Workstation tab'}`).join(' · ')}
            </p>
          </div>
          <button
            type="button"
            className={`btn btn-quiet !h-7 px-2.5 text-xs ${twoClick.armed === 'forget-surface' ? '!text-rk' : ''}`}
            title={twoClick.armed === 'forget-surface' ? 'Click again to forget all remembered Windows or Workstation choices.' : 'Ask again the next time a name is both a Windows app and an open tab. Takes a second click.'}
            onClick={() => { if (twoClick.confirm('forget-surface')) setPrefs({ surfaceChoice: {} }) }}
          >
            {twoClick.armed === 'forget-surface' ? 'Forget all?' : 'Forget'}
          </button>
        </div>
      ) : null}

      {/* Search Engine & Quick-Action Feedback */}
      <div className="set-row flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-[200px] flex-1">
          <div className="text-xs font-medium text-tx">Canvas &ldquo;search for …&rdquo; engine</div>
          <p className="text-xs text-tx3">Opens a new Canvas browser tab and searches immediately.</p>
        </div>
        <div className="flex items-center gap-1" role="group" aria-label="Canvas search engine">
          {([['duckduckgo', 'DuckDuckGo'], ['google', 'Google'], ['perplexity', 'Perplexity']] as const satisfies readonly [VoiceSearchEngine, string][]).map(([val, label]) => (
            <button key={val} type="button" aria-pressed={prefs.searchEngine === val} className={`btn !h-7 px-2.5 text-xs ${prefs.searchEngine === val ? 'btn-primary' : 'btn-quiet'}`} onClick={() => setPrefs({ searchEngine: val })}>
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="set-row flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-[200px] flex-1">
          <div className="text-xs font-medium text-tx">Quick-action confirmation</div>
          <p className="text-xs text-tx3">Visual pill only keeps fast moves quiet; Spoken reads non-scroll confirmations aloud.</p>
        </div>
        <div className="flex items-center gap-1" role="group" aria-label="Quick-action confirmation">
          {([['visual', 'Visual pill'], ['chime', 'Subtle chime'], ['spoken', 'Short spoken']] as const satisfies readonly [VoiceFeedbackMode, string][]).map(([val, label]) => (
            <button key={val} type="button" aria-pressed={prefs.feedback === val} className={`btn !h-7 px-2.5 text-xs ${prefs.feedback === val ? 'btn-primary' : 'btn-quiet'}`} onClick={() => setPrefs({ feedback: val })}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Boolean toggles */}
      <div className="set-row grid grid-cols-1 gap-2 sm:grid-cols-2">
        {([
          ['deepUseSessionModel', 'Deep voice turns use selected session model', 'Keeps full reasoning quality instead of downgrading to the smaller auxiliary voice model.'],
          ['prewarmOnStart', 'Pre-warm local speech on startup', 'Loads the local speech engine in the background so your first command is instant.'],
          ['keepMicHot', 'Keep microphone hot while armed', 'Cuts microphone open latency at the cost of keeping the Windows taskbar mic indicator visible.'],
          ['privacyPaused', 'Privacy pause (block page reads)', 'Prevents Quick Answer from reading active browser page excerpts on sensitive tabs.']
        ] as const).map(([key, label, desc]) => {
          const checked = prefs[key]
          return (
            <button
              key={key}
              type="button"
              role="switch"
              aria-checked={checked}
              className="flex items-start gap-2.5 rounded-lg border border-ln/70 bg-bg3/40 p-2.5 text-left transition-colors hover:border-ln2"
              onClick={() => setPrefs({ [key]: !checked })}
            >
              <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${checked ? 'border-ac bg-ac/20 text-ac' : 'border-ln2 bg-sf2 text-transparent'}`}>
                <Check size={11} strokeWidth={2.2} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-medium text-tx">{label}</span>
                <span className="mt-0.5 block text-xs text-tx3">{desc}</span>
              </span>
            </button>
          )
        })}
      </div>

      {/* Approved Windows 11 Apps */}
      <div className="set-row space-y-2">
        <div>
          <div className="text-xs font-medium text-tx">Windows 11 apps (&ldquo;open …&rdquo;, &ldquo;close …&rdquo;)</div>
          <p className="text-xs text-tx3">
            Apps in the Windows Start menu open and close by name{installedApps ? ` (${installedApps} found)` : ' (the list is read when voice is first used)'}.
            The apps below are also found at fixed paths; switch one off and voice does not open it, under any of its names.
            {pinnedFolders.length ? ` Folders pinned to Quick access open by name: ${pinnedFolders.join(', ')}.` : ''}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {DEFAULT_APPROVED_WINDOWS_APPS.map(app => {
            const on = prefs.approvedApps.includes(app)
            return (
              <button
                key={app}
                type="button"
                aria-pressed={on}
                className={`btn !h-7 px-2.5 text-xs ${on ? 'btn-primary' : 'btn-quiet text-tx3'}`}
                onClick={() => toggleApp(app)}
              >
                {APP_LABELS[app] ?? app}
              </button>
            )
          })}
        </div>
      </div>

      {/* Learned Voice Recipes & Personal Vocabulary Reset */}
      <div className="set-row flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-[200px] flex-1">
          <div className="text-xs font-medium text-tx">Personal vocabulary hints</div>
          <p className="text-xs text-tx3">Restore the default Hermes proper-noun vocabulary hints (Hermes, Workstation, Obsidian, OpenRouter, PowerShell, etc.) in the local speech engine.</p>
        </div>
        <button
          type="button"
          className={`btn btn-quiet !h-7 px-2.5 text-xs ${twoClick.armed === 'restore-vocab' ? '!text-rk' : ''}`}
          title={twoClick.armed === 'restore-vocab' ? 'Click again to overwrite stt.local.initial_prompt with the recommended vocabulary list.' : 'Restore recommended proper-noun hints in the local speech engine. Takes a second click.'}
          onClick={() => {
            if (!twoClick.confirm('restore-vocab')) return
            void useSettings.getState().set('stt.local.initial_prompt', DEFAULT_PERSONAL_VOCABULARY).then(() => {
              const write = useSettings.getState().writes['stt.local.initial_prompt']
              const ok = write?.state !== 'error'
              window.dispatchEvent(new CustomEvent('hw:toast', {
                detail: ok ? 'Restored recommended personal vocabulary hints' : `Could not restore vocabulary: ${write?.text || 'save failed'}`
              }))
            })
          }}
        >
          <RotateCcw size={12} strokeWidth={1.6} /><span>{twoClick.armed === 'restore-vocab' ? 'Restore now?' : 'Restore vocabulary'}</span>
        </button>
      </div>

      {/* Learned Multi-Step Voice Recipes */}
      <div className="set-row space-y-2">
        <div>
          <div className="text-xs font-medium text-tx">Multi-step voice recipes</div>
          <p className="text-xs text-tx3">Chain up to 8 steps (Loadout, URL, Canvas tab, Windows app, window snap, prompt, or Notes-Vault clip) under one spoken phrase.</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            type="text"
            aria-label="Spoken recipe phrase"
            className="input !h-7 min-w-[140px] flex-1 !py-1 text-xs"
            placeholder="Spoken phrase (e.g. morning desk)"
            value={recipePhrase}
            onChange={e => setRecipePhrase(e.target.value)}
          />
          <select
            aria-label="Recipe action type"
            className="input !h-7 !w-auto !py-1 text-xs"
            value={recipeKind}
            onChange={e => setRecipeKind(e.target.value as VoiceRecipeStepKind)}
          >
            <option value="open-url">Open URL</option>
            <option value="loadout">Canvas Loadout</option>
            <option value="open-tab">Canvas Tab</option>
            <option value="open-app">Windows App</option>
            <option value="prompt">Stage Prompt</option>
            <option value="win-snap">Snap / Monitor</option>
            <option value="clip-page">Clip to Notes-Vault</option>
          </select>
          {recipeKind !== 'clip-page' ? (
            <input
              type="text"
              aria-label="Recipe target"
              className="input !h-7 min-w-[180px] flex-1 !py-1 text-xs"
              placeholder={
                recipeKind === 'open-url' ? 'https://vercel.com/...'
                  : recipeKind === 'loadout' ? 'Loadout name'
                    : recipeKind === 'open-tab' ? 'explorer, rapid, kanban, model-lab, graph, obsidian'
                      : recipeKind === 'prompt' ? 'Prompt or /skill command'
                        : recipeKind === 'win-snap' ? 'left, right, top, main, maximize'
                          : 'App name (e.g. cursor)'
              }
              value={recipeTarget}
              onChange={e => setRecipeTarget(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') saveRecipe() }}
            />
          ) : null}
          <button type="button" className="btn btn-secondary !h-7 px-2 text-xs" disabled={draftSteps.length >= 8 || (recipeKind !== 'clip-page' && !recipeTarget.trim())} title={draftSteps.length >= 8 ? 'Maximum 8 steps per recipe' : 'Add this step and chain another step'} onClick={pushDraftStep}>
            <Plus size={12} strokeWidth={1.8} /><span>Step</span>
          </button>
          <button type="button" className="btn btn-primary !h-7 px-2.5 text-xs" disabled={!recipePhrase.trim() || (draftSteps.length === 0 && recipeKind !== 'clip-page' && !recipeTarget.trim())} onClick={saveRecipe}>
            <Check size={12} strokeWidth={1.8} /><span>Save</span>
          </button>
        </div>
        {draftSteps.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-ln/60 bg-sunk/40 px-2 py-1.5 text-xs">
            <span className="text-tx3">Queued steps:</span>
            {draftSteps.map((s, idx) => (
              <span key={`${s.kind}:${idx}`} className="set-chip flex items-center gap-1 bg-sf2 text-tx2">
                {idx + 1}. {s.kind}: {s.target}
                <button type="button" className="text-tx3 hover:text-rk" aria-label={`Remove step ${idx + 1}`} onClick={() => setDraftSteps(prev => prev.filter((_, i) => i !== idx))}>×</button>
              </span>
            ))}
          </div>
        ) : null}
        {prefs.recipes.length > 0 ? (
          <div className="space-y-1">
            {prefs.recipes.map(r => (
              <div key={r.id} className="flex items-center justify-between gap-2 rounded-md border border-ln/60 bg-bg3/30 px-2.5 py-1.5 text-xs">
                <button type="button" aria-pressed={r.enabled} className={`min-w-0 flex-1 truncate text-left ${r.enabled ? 'text-tx' : 'text-tx3 line-through'}`} onClick={() => toggleRecipe(r.id)}>
                  <strong>&ldquo;{r.phrase}&rdquo;</strong> · {r.steps.map(s => `${s.kind}: ${s.target}`).join(', ')}
                </button>
                <button
                  type="button"
                  className={`icon-btn !h-6 shrink-0 ${twoClick.armed === `recipe:${r.id}` ? '!w-auto px-1.5 !text-rk' : '!w-6 text-tx3 hover:text-rk'}`}
                  aria-label={twoClick.armed === `recipe:${r.id}` ? `Confirm delete recipe ${r.phrase}` : `Delete recipe ${r.phrase}`}
                  title={twoClick.armed === `recipe:${r.id}` ? 'Click again to delete this recipe. It cannot be undone.' : 'Delete this recipe. Takes a second click.'}
                  onClick={() => { if (twoClick.confirm(`recipe:${r.id}`)) removeRecipe(r.id) }}
                >
                  {twoClick.armed === `recipe:${r.id}` ? <span className="text-xs">Delete?</span> : <Trash2 size={12} strokeWidth={1.6} />}
                </button>
              </div>
            ))}
          </div>
        ) : null}
      </div>

      {/* Live Latency & Observe Trace Log */}
      {traces.length > 0 ? (
        <div className="set-row space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-tx">Recent Left Alt timing &amp; route log ({traces.length})</span>
            <button type="button" className="btn btn-quiet !h-6 px-2 text-xs text-tx3" onClick={clearTraces}>Clear</button>
          </div>
          <div className="max-h-40 space-y-1 overflow-y-auto">
            {traces.slice(0, 10).map(tr => (
              <div key={tr.id} className="flex items-center justify-between gap-2 rounded bg-bg3/40 px-2 py-1 text-xs">
                <span className="set-chip shrink-0 bg-sf3 text-tx2">{tr.lane}</span>
                <span className="min-w-0 flex-1 truncate text-tx" title={tr.transcript}>&ldquo;{tr.transcript}&rdquo; → {tr.summary}</span>
                <span className="num shrink-0 text-tx3">
                  {typeof tr.transcribeMs === 'number' ? `stt ${tr.transcribeMs}ms · ` : ''}{tr.totalMs ?? 0} ms
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  )
}
