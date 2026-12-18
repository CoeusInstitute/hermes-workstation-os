import { app } from 'electron'
import { evaluateWorkstationUpdate, WORKSTATION_REPO, type WorkstationUpdateInfo } from '../shared/workstationUpdate'

declare const __WORKSTATION_BUILD_DATE__: string | undefined

const RAW_PKG_URL = `https://raw.githubusercontent.com/${WORKSTATION_REPO}/main/package.json`
const COMMIT_API_URL = `https://api.github.com/repos/${WORKSTATION_REPO}/commits/main`
const TIMEOUT_MS = 8_000

const localBuildDate = (): string | null => {
  try {
    return typeof __WORKSTATION_BUILD_DATE__ === 'string' && __WORKSTATION_BUILD_DATE__ ? __WORKSTATION_BUILD_DATE__ : null
  } catch {
    return null
  }
}

export async function checkWorkstationUpdate(fetcher: typeof fetch = fetch): Promise<WorkstationUpdateInfo> {
  const currentVersion = app.getVersion()
  const buildDate = localBuildDate()
  let latestVersion: string | null = null
  let latestCommitSha: string | null = null
  let latestCommitDate: string | null = null
  let latestCommitMessage: string | null = null
  let rateLimited = false

  const pkgRes = await fetcher(RAW_PKG_URL, {
    headers: { 'User-Agent': 'hermes-workstation-os' },
    signal: AbortSignal.timeout(TIMEOUT_MS)
  })
  if (!pkgRes.ok) throw new Error(`GitHub version check failed (HTTP ${pkgRes.status})`)
  const pkg = (await pkgRes.json()) as { version?: unknown }
  latestVersion = typeof pkg?.version === 'string' && pkg.version.trim() ? pkg.version.trim() : null
  if (!latestVersion) throw new Error('Upstream package.json had no valid version field')

  try {
    const commitRes = await fetcher(COMMIT_API_URL, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'hermes-workstation-os' },
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
    if (commitRes.status === 403 || commitRes.status === 429) {
      rateLimited = true
    } else if (commitRes.ok) {
      const data = (await commitRes.json()) as { sha?: unknown; commit?: { committer?: { date?: unknown }; author?: { date?: unknown }; message?: unknown } }
      if (typeof data?.sha === 'string' && data.sha) latestCommitSha = data.sha.slice(0, 12)
      const date = data?.commit?.committer?.date ?? data?.commit?.author?.date
      if (typeof date === 'string' && date) latestCommitDate = date
      if (typeof data?.commit?.message === 'string' && data.commit.message) {
        latestCommitMessage = data.commit.message.split('\n')[0].trim().slice(0, 140)
      }
    }
  } catch {
    // Commit API is optional enrichment; raw package.json already established the version.
  }

  return evaluateWorkstationUpdate({
    currentVersion,
    localBuildDate: buildDate,
    latestVersion,
    latestCommitSha,
    latestCommitDate,
    latestCommitMessage,
    rateLimited
  })
}
