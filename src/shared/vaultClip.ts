/** Pure Notes-Vault clip formatting, dynamic folder classification, slug hygiene, and URL deduplication helpers. */

export type ClipKind = 'selection' | 'link' | 'page' | 'chat'

export interface VaultClipInput {
  kind: ClipKind
  text?: string
  url?: string
  title?: string
  /** The local file the text was selected in. */
  file?: string
  linkUrl?: string
  linkText?: string
  profile?: 'work' | 'personal'
  folder?: string
  tags?: string[]
  capturedAt?: Date
}

export interface VaultClipResult {
  ok: boolean
  path: string
  relativePath: string
  vaultDir: string
  folder: string
  title: string
  appended: boolean
  error?: string
}

const MAX_TITLE = 84
const MAX_SLUG = 64
const MAX_BODY = 32_000
const WIN_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i

/** Formats an http(s) URL safely for Markdown `[label](url)` links (returns empty string for non-http(s)). */
export function safeMarkdownHttpUrl(raw: string | undefined): string {
  const s = (raw ?? '').trim()
  if (!s) return ''
  try {
    const u = new URL(s)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    return u.toString().replace(/\)/g, '%29').replace(/\(/g, '%28')
  } catch {
    return ''
  }
}

/** Normalizes a web URL for deduplicating multiple clips taken from the same page or post. */
export function normalizeClipUrl(raw: string | undefined): string {
  const s = (raw ?? '').trim()
  if (!s) return ''
  try {
    const u = new URL(s)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    u.hash = ''
    const host = u.hostname.replace(/^www\./i, '').toLowerCase()
    const isSocialX = host === 'x.com' || host === 'twitter.com' || host.endsWith('.x.com') || host.endsWith('.twitter.com')
    for (const key of [...u.searchParams.keys()]) {
      if (/^(?:utm_.*|fbclid|gclid|ref|ref_src|ref_url)$/i.test(key) || (isSocialX && /^(?:s|t)$/i.test(key))) {
        u.searchParams.delete(key)
      }
    }
    const path = u.pathname.replace(/\/+$/, '') || '/'
    const qs = u.searchParams.toString()
    return `${u.protocol}//${host}${path}${qs ? `?${qs}` : ''}`
  } catch {
    return ''
  }
}

export function hostOfClipUrl(raw: string | undefined): string {
  if (!raw) return ''
  try {
    return new URL(raw).hostname.replace(/^www\./i, '').toLowerCase()
  } catch {
    return ''
  }
}

/** Dynamically routes each clip into a tidy top-level Notes-Vault folder based on source host and clip kind. */
export function classifyClipFolder(input: VaultClipInput): string {
  if (input.folder && typeof input.folder === 'string') {
    const cleaned = input.folder
      .replace(/[\u0000-\u001f]+/g, ' ')
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 48)
      .replace(/[. ]+$/g, '')
    if (cleaned && !cleaned.includes('..') && !cleaned.startsWith('.') && !WIN_RESERVED.test(cleaned)) return cleaned
  }
  const url = (input.kind === 'link' ? input.linkUrl : input.url) || input.url || input.linkUrl || ''
  const host = hostOfClipUrl(url)
  if (input.kind === 'chat') return 'Chat Excerpts'
  if (/^(?:x\.com|twitter\.com|linkedin\.com|reddit\.com|news\.ycombinator\.com|threads\.net|bsky\.app)$/.test(host) || host.endsWith('.reddit.com')) {
    return 'Social & Threads'
  }
  if (/^(?:github\.com|gitlab\.com|vercel\.com|supabase\.com|portal\.azure\.com|npmjs\.com|pypi\.org|stackoverflow\.com|developer\.mozilla\.org|docs\.)/.test(host)
    || host.endsWith('.azurewebsites.net') || host.endsWith('.vercel.app')) {
    return 'Dev & Stack'
  }
  if (/^(?:openrouter\.ai|arxiv\.org|huggingface\.co|openai\.com|anthropic\.com|deepmind\.google|perplexity\.ai|chatgpt\.com|claude\.ai)$/.test(host)) {
    return 'AI & Research'
  }
  if (/^(?:mail\.google\.com|outlook\.cloud\.microsoft|outlook\.office\.com|outlook\.live\.com|proton\.me)$/.test(host)) {
    return 'Mail & Comms'
  }
  if (host === 'youtube.com' || host === 'youtu.be') return 'Videos'
  if (input.kind === 'link') return 'Bookmarks & Links'
  return 'Web Clips'
}

/** Derives a readable, safe note title from page title, link text, selected quote, or host. */
export function deriveClipTitle(input: VaultClipInput): string {
  const candidates = [
    input.kind === 'link' ? input.linkText : undefined,
    input.title,
    input.text?.split(/\r?\n/).find(l => l.trim().length >= 3),
    hostOfClipUrl(input.kind === 'link' ? input.linkUrl : input.url)
  ]
  for (const raw of candidates) {
    const clean = (raw ?? '')
      .replace(/[\u0000-\u001f]+/g, ' ')
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/[\\/:*?"<>|#[\]]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (clean.length >= 2) return clean.length > MAX_TITLE ? `${clean.slice(0, MAX_TITLE - 1).trimEnd()}…` : clean
  }
  return input.kind === 'chat' ? 'Hermes Excerpt' : 'Saved Clip'
}

export function slugifyClipName(title: string): string {
  const clean = title
    .replace(/[\u0000-\u001f]+/g, ' ')
    .replace(/[\\/:*?"<>|#[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SLUG)
    .replace(/[. ]+$/g, '')
  if (!clean || WIN_RESERVED.test(clean)) return 'Saved Clip'
  return clean
}

export function formatIsoLocal(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const tz = -date.getTimezoneOffset()
  const sign = tz >= 0 ? '+' : '-'
  const abs = Math.abs(tz)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
}

export function dateStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

const yamlQuote = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ')}"`

function buildTags(input: VaultClipInput, folder: string, host: string): string[] {
  const out = new Set<string>(['clip', `clip/${input.kind}`])
  const folderTag = folder.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  if (folderTag) out.add(folderTag)
  if (host) {
    const siteTag = host.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    if (siteTag) out.add(`site/${siteTag}`)
  }
  if (input.profile === 'personal') out.add('personal')
  for (const t of input.tags ?? []) {
    const clean = t.trim().toLowerCase().replace(/[^a-z0-9/_-]+/g, '-')
    if (clean) out.add(clean)
  }
  return [...out]
}

const quoteBlock = (text: string) =>
  text
    .trim()
    .slice(0, MAX_BODY)
    .split(/\r?\n/)
    .map(line => `> ${line}`)
    .join('\n')

/** Builds a new Obsidian-ready Markdown note for a clipped selection, link, page, or chat excerpt. */
export function buildClipMarkdown(input: VaultClipInput, opts: { title: string; folder: string; now: Date }): string {
  const rawPrimaryUrl = (input.kind === 'link' ? input.linkUrl : input.url) || input.url || input.linkUrl || ''
  const primaryUrl = safeMarkdownHttpUrl(rawPrimaryUrl)
  const pageUrl = safeMarkdownHttpUrl(input.url)
  const normUrl = normalizeClipUrl(rawPrimaryUrl)
  const host = hostOfClipUrl(primaryUrl)
  const iso = formatIsoLocal(opts.now)
  const tags = buildTags(input, opts.folder, host)

  const fm = [
    '---',
    `title: ${yamlQuote(opts.title)}`,
    'type: clip',
    `clip_kind: ${yamlQuote(input.kind)}`,
    `folder: ${yamlQuote(opts.folder)}`,
    `captured: ${yamlQuote(iso)}`,
    `updated: ${yamlQuote(iso)}`,
    ...(input.file ? [`source_file: ${yamlQuote(input.file)}`] : []),
    ...(primaryUrl ? [`source_url: ${yamlQuote(primaryUrl)}`] : []),
    ...(normUrl ? [`source_key: ${yamlQuote(normUrl)}`] : []),
    ...(host ? [`source_host: ${yamlQuote(host)}`] : []),
    ...(pageUrl && pageUrl !== primaryUrl ? [`from_page: ${yamlQuote(pageUrl)}`] : []),
    ...(input.profile ? [`profile: ${yamlQuote(input.profile)}`] : []),
    'tags:',
    ...tags.map(t => `  - ${yamlQuote(t)}`),
    '---'
  ].join('\n')

  const headerLines = [`# ${opts.title}`, '']
  const metaParts: string[] = [`Captured ${iso.slice(0, 16).replace('T', ' ')}`]
  if (input.file) metaParts.push(`From \`${input.file.replace(/`/g, "'")}\``)
  if (primaryUrl) metaParts.push(`[Source](${primaryUrl})`)
  if (pageUrl && pageUrl !== primaryUrl) metaParts.push(`[Found on](${pageUrl})`)
  headerLines.push(metaParts.join(' · '), '')

  const body = (input.text ?? '').trim()
  if (body) {
    headerLines.push(input.kind === 'chat' ? '## Excerpt' : '## Highlight', '', quoteBlock(body), '')
  } else if (input.kind === 'link' && primaryUrl) {
    headerLines.push('## Link', '', `- [${(input.linkText?.trim() || opts.title).replace(/[\[\]]/g, '')}](${primaryUrl})`, '')
  } else if (primaryUrl) {
    headerLines.push('## Page', '', `- [${opts.title.replace(/[\[\]]/g, '')}](${primaryUrl})`, '')
  }

  return `${fm}\n\n${headerLines.join('\n')}`
}

/** Formats an additional highlight or note block appended to an existing note when clipping the same URL again. */
export function buildClipAppendBlock(input: VaultClipInput, now: Date): string {
  const stamp = formatIsoLocal(now).slice(0, 16).replace('T', ' ')
  const body = (input.text ?? '').trim()
  if (body) return `\n## Clip · ${stamp}\n\n${quoteBlock(body)}\n`
  const safeLink = safeMarkdownHttpUrl(input.linkUrl)
  if (input.kind === 'link' && safeLink) {
    return `\n## Link · ${stamp}\n\n- [${(input.linkText?.trim() || safeLink).replace(/[\[\]]/g, '')}](${safeLink})\n`
  }
  return `\n## Revisited · ${stamp}\n`
}

export function buildIndexEntry(opts: { date: string; relativePath: string; title: string; folder: string; host: string }): string {
  const target = opts.relativePath.replace(/\.md$/i, '').replace(/\\/g, '/')
  const safeTitle = opts.title.replace(/[\[\]|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Saved Clip'
  return `- ${opts.date} · [[${target}|${safeTitle}]] · ${opts.folder}${opts.host ? ` · ${opts.host}` : ''}`
}
