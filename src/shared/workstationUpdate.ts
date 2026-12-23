export const WORKSTATION_REPO = 'CoeusInstitute/hermes-workstation-os'
export const WORKSTATION_REPO_URL = `https://github.com/${WORKSTATION_REPO}`

export interface WorkstationUpdateInfo {
  currentVersion: string
  latestVersion: string | null
  localBuildDate: string | null
  latestCommitSha: string | null
  latestCommitDate: string | null
  latestCommitMessage: string | null
  updateAvailable: boolean
  reason: 'version' | 'commit' | 'current' | 'unknown'
  checkedAt: number
  rateLimited?: boolean
  error?: string
}

/** Compares numeric semver triples (`major.minor.patch`). Returns >0 if a > b, <0 if a < b, 0 if equal or unparseable. */
export function compareSemver(a: string, b: string): number {
  const parse = (raw: string): [number, number, number] | null => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(raw ?? '').trim())
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
  }
  const pa = parse(a)
  const pb = parse(b)
  if (!pa || !pb) return 0
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i]
  }
  return 0
}

export interface EvaluateWorkstationUpdateInput {
  currentVersion: string
  localBuildDate?: string | null
  latestVersion?: string | null
  latestCommitSha?: string | null
  latestCommitDate?: string | null
  latestCommitMessage?: string | null
  rateLimited?: boolean
  now?: number
}

/** Decides whether upstream `hermes-workstation-os` is newer than this build (semver primary, commit timestamp fallback). */
export function evaluateWorkstationUpdate(input: EvaluateWorkstationUpdateInput): WorkstationUpdateInfo {
  const currentVersion = String(input.currentVersion || '0.0.0').trim()
  const latestVersion = input.latestVersion ? String(input.latestVersion).trim() : null
  const localBuildDate = input.localBuildDate || null
  const latestCommitSha = input.latestCommitSha || null
  const latestCommitDate = input.latestCommitDate || null
  const latestCommitMessage = input.latestCommitMessage || null
  const checkedAt = input.now ?? Date.now()

  let updateAvailable = false
  let reason: WorkstationUpdateInfo['reason'] = 'unknown'

  if (latestVersion) {
    const cmp = compareSemver(latestVersion, currentVersion)
    if (cmp > 0) {
      updateAvailable = true
      reason = 'version'
    } else if (cmp === 0) {
      const localMs = localBuildDate ? Date.parse(localBuildDate) : Number.NaN
      const remoteMs = latestCommitDate ? Date.parse(latestCommitDate) : Number.NaN
      // Require >5 minutes newer commit than local build timestamp so building right after a push never false-triggers.
      if (Number.isFinite(localMs) && Number.isFinite(remoteMs) && remoteMs - localMs > 5 * 60_000) {
        updateAvailable = true
        reason = 'commit'
      } else {
        updateAvailable = false
        reason = 'current'
      }
    } else {
      updateAvailable = false
      reason = 'current'
    }
  }

  return {
    currentVersion,
    latestVersion,
    localBuildDate,
    latestCommitSha,
    latestCommitDate,
    latestCommitMessage,
    updateAvailable,
    reason,
    checkedAt,
    ...(input.rateLimited ? { rateLimited: true } : {})
  }
}

/** Structured, editable agent prompt prefilled (never auto-submitted) into a fresh New Session tab.
 *  Explicitly numbered with hard guardrails so smaller, cheaper, or older models execute upgrades safely. */
export function buildWorkstationUpdatePrompt(info?: WorkstationUpdateInfo | null): string {
  const verNote = info?.latestVersion && info.updateAvailable
    ? ` (currently v${info.currentVersion}, latest v${info.latestVersion})`
    : info?.currentVersion
      ? ` (currently v${info.currentVersion})`
      : ''
  return [
    `Please safely update my local Hermes-Workstation installation from ${WORKSTATION_REPO_URL}${verNote}.`,
    'Follow the "Updating an Existing Install" section of AGENT_INSTALL.md in that repository step by step. Do not improvise or skip verification gates.',
    '',
    'Step-by-step plan (execute in order):',
    '1. Locate my existing local `hermes-workstation-os` clone (check the target path of `Hermes Workstation OS.lnk` if unsure) and inspect `git status --short`, `git diff`, and `git remote get-url origin`.',
    '2. Back up any uncommitted edits or custom local commits to a patch file outside Git (under `%LOCALAPPDATA%\\hermes-workstation-os-install\\backup-<timestamp>\\`) before changing anything.',
    '3. Fetch `origin/main` (`git fetch origin main`), inspect the incoming changes for security risks (`git diff HEAD..origin/main --stat`), and align cleanly even if upstream history was squashed/rewritten — re-applying any intentional local customizations after reviewing conflicts.',
    '4. Refresh dependencies if `package-lock.json` changed (`powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -InstallDeps`), ensure `node_modules/electron/dist/electron.exe` exists (`node node_modules/electron/install.js` if missing), and check whether `vendor/` needs syncing against my local Hermes checkout.',
    '5. Run `npm run verify` and require all 5 gates to exit 0 (TypeScript, Vitest, design check, ESLint, production build).',
    '6. Rebuild and swap the packaged app with `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -Build` and confirm the output prints `RELEASED` (keep `release/win-unpacked.prev` for rollback).',
    '7. Refresh the `canvas` CLI shim and bundled Workstation skills (`workstation-canvas`, `hermes-workstation-doctor`, `hermes-workstation-shell`, `rapid-response`, `kanban`) using `node scripts/integrations.mjs` without overwriting any skills I customized.',
    '8. Run `node scripts/doctor.mjs --repo "<clone>" --json`, verify the updated version launches cleanly, and summarize what changed, what was verified, and where the rollback backup lives.',
    '',
    'Strict guardrails (NEVER violate):',
    '- NEVER run `git reset --hard`, `git clean`, or delete `%APPDATA%\\hermes-workstation-os` (my bookmarks, saved logins, browser cookies, and loadouts live there).',
    '- NEVER modify or remove native Hermes Desktop (keep it untouched as fallback).',
    '- NEVER hand-edit my Hermes `config.yaml`, `.env`, sessions, memory, or restart the running gateway during this turn.',
    '- NEVER print secrets from `.env` or bypass a failed check. If any verification or build gate fails twice, STOP immediately and report the exact error.'
  ].join('\n')
}
