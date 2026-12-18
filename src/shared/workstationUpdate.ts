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

/** Concise, editable agent prompt prefilled (never auto-submitted) into a fresh New Session tab. */
export function buildWorkstationUpdatePrompt(info?: WorkstationUpdateInfo | null): string {
  const verNote = info?.latestVersion && info.updateAvailable
    ? ` (currently v${info.currentVersion}, latest v${info.latestVersion})`
    : info?.currentVersion
      ? ` (currently v${info.currentVersion})`
      : ''
  return [
    `Please check ${WORKSTATION_REPO_URL}${verNote} for the latest updates, fixes, and patches, inspect the changes for any potential security risks, and carefully update my local Hermes-Workstation installation by following the "Updating an Existing Install" section of AGENT_INSTALL.md in that repository.`,
    '',
    'Requirements:',
    '- Handle rewritten/squashed upstream git history safely without losing any local customizations, saved browser profile data, logins, bookmarks, or Hermes configuration.',
    '- Leave native Hermes Desktop completely untouched as fallback.',
    '- Update bundled Workstation skills if installed, run `npm run verify`, rebuild and reinstall the packaged app, and summarize what changed.'
  ].join('\n')
}
