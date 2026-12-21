/**
 * Context-aware "Spell check all" for the Composer draft via stateless `llm.oneshot`.
 *
 * Routes explicitly to the fast low-effort `voice_chat` auxiliary lane (never defaulting to
 * `title_generation` or a heavy high-effort session reasoning model), masks code blocks, inline code,
 * URLs, file paths, snake_case identifiers, `/slash` commands, and `@file` mentions, and parses JSON
 * tolerantly (including unescaped newlines inside multi-line drafts or trailing JSON after prose)
 * before validating every placeholder and length bound.
 */

export interface SpellCheckGateway {
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>
}

export interface SpellFix {
  from: string
  to: string
}

export interface SpellCheckAllResult {
  text: string
  changed: boolean
  count: number
  fixes: SpellFix[]
}

export const MAX_SPELLCHECK_CHARS = 16_000
const SPELLCHECK_TIMEOUT_MS = 30_000

const PROTECTED_RE = new RegExp(
  [
    '```[\\s\\S]*?```', // fenced code blocks
    '`[^`\\n]+`', // inline code
    'https?:\\/\\/[^\\s<>()\\[\\]"\']+', // URLs
    '[A-Za-z]:\\\\[^\\s"\'<>|]+', // Windows paths
    '[A-Za-z]:\\/[^\\s"\'<>|]+', // Forward-slash Windows paths
    '(?:^|\\s)\\/[a-zA-Z][a-zA-Z0-9:_-]*(?=(?:\\s|$))', // slash commands
    '(?:^|\\s)@[\\w./\\\\:-]+', // @mentions / file references
    '(?:^|\\s)(?:[A-Za-z0-9_.-]+\\/)+[A-Za-z0-9_.-]+', // relative slash file paths
    '\\b[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+\\b' // snake_case identifiers
  ].join('|'),
  'g'
)

const SPELLCHECK_INSTRUCTIONS = [
  'You are an accurate, conservative spell-checker for a chat draft.',
  'Fix ONLY genuine spelling mistakes, typos, transposed/missing/extra letters, and obvious wrong-word typos in context (for example: "imporve" -> "improve", "neccessary" -> "necessary", "handel" -> "handle", "corrisponding" -> "corresponding", "there house" -> "their house").',
  'Rules:',
  '1. NEVER rewrite sentences, never change tone, wording, punctuation style, capitalization style, numbering, or line breaks.',
  '2. NEVER modify any placeholder token shaped like __HW_KEEP_0__, __HW_KEEP_1__, etc. Keep every placeholder exact and in place.',
  '3. NEVER alter proper nouns, product/brand names, acronyms, or technical identifiers (e.g. Hermes, Electron, OpenRouter, Obsidian, Honcho, TypeScript, PowerShell, GitHub).',
  '4. If there are no misspellings, return the exact input unchanged with an empty fixes array.',
  '5. Respond with ONLY valid JSON in this exact shape (no markdown fences, no commentary; escape newlines as \\n inside strings):',
  '{"corrected":"<full corrected text>","fixes":[{"from":"<original word>","to":"<replacement word>"}]}'
].join('\n')

export function protectSpecialSpans(input: string): { masked: string; tokens: string[] } {
  const tokens: string[] = []
  const masked = input.replace(PROTECTED_RE, match => {
    const lead = /^\s/.exec(match)?.[0] ?? ''
    const core = lead ? match.slice(lead.length) : match
    const id = tokens.length
    tokens.push(core)
    return `${lead}__HW_KEEP_${id}__`
  })
  return { masked, tokens }
}

export function restoreSpecialSpans(masked: string, tokens: readonly string[]): string | null {
  for (let i = 0; i < tokens.length; i += 1) {
    if (!masked.includes(`__HW_KEEP_${i}__`)) return null
  }
  return masked.replace(/__HW_KEEP_(\d+)__/g, (full, idxStr: string) => {
    const idx = Number(idxStr)
    return Number.isInteger(idx) && idx >= 0 && idx < tokens.length ? tokens[idx] : full
  })
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim()
  const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(trimmed)
  return (fenced ? fenced[1] : trimmed).trim()
}

/** Escapes literal control characters (newlines/tabs) inside JSON string literals when an LLM emits raw line breaks in multi-line drafts. */
function escapeRawControlCharsInJsonStrings(raw: string): string {
  let out = ''
  let inString = false
  let escaped = false
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (!inString) {
      if (ch === '"') inString = true
      out += ch
      continue
    }
    if (escaped) {
      out += ch
      escaped = false
      continue
    }
    if (ch === '\\') {
      out += ch
      escaped = true
      continue
    }
    if (ch === '"') {
      inString = false
      out += ch
      continue
    }
    if (ch === '\n') { out += '\\n'; continue }
    if (ch === '\r') { out += '\\r'; continue }
    if (ch === '\t') { out += '\\t'; continue }
    out += ch
  }
  return out
}

function tryParseSpellPayload(slice: string): { corrected?: unknown; fixes?: unknown } | null {
  try {
    const parsed = JSON.parse(slice)
    if (parsed && typeof parsed === 'object' && typeof (parsed as { corrected?: unknown }).corrected === 'string') {
      return parsed as { corrected: string; fixes?: unknown }
    }
  } catch { /* fall through to control-char repair */ }
  try {
    const repaired = JSON.parse(escapeRawControlCharsInJsonStrings(slice))
    if (repaired && typeof repaired === 'object' && typeof (repaired as { corrected?: unknown }).corrected === 'string') {
      return repaired as { corrected: string; fixes?: unknown }
    }
  } catch { /* not parseable */ }
  return null
}

/** Extracts the spellcheck JSON object even if the model added prose before/after it or emitted raw newlines inside `"corrected"`. */
function extractSpellPayload(raw: string): { corrected?: unknown; fixes?: unknown } | null {
  const cleaned = stripJsonFences(raw)
  const direct = tryParseSpellPayload(cleaned)
  if (direct) return direct

  const first = cleaned.indexOf('{')
  const last = cleaned.lastIndexOf('}')
  if (first >= 0 && last > first) {
    const whole = tryParseSpellPayload(cleaned.slice(first, last + 1))
    if (whole) return whole
  }

  // Scan balanced `{...}` candidates from the end (handles reasoning prose or `{braces}` appearing earlier in the output).
  const starts: number[] = []
  let inStr = false
  let esc = false
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') inStr = true
    else if (ch === '{') starts.push(i)
    else if (ch === '}' && starts.length > 0) {
      const s = starts.pop()!
      if (starts.length === 0) {
        const cand = tryParseSpellPayload(cleaned.slice(s, i + 1))
        if (cand) return cand
      }
    }
  }
  return null
}

function countWordDiffs(before: string, after: string): number {
  const a = before.split(/\s+/).filter(Boolean)
  const b = after.split(/\s+/).filter(Boolean)
  const len = Math.max(a.length, b.length)
  let diff = 0
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) diff += 1
  }
  return diff
}

export function parseSpellcheckResponse(raw: string, maskedOriginal: string, tokens: readonly string[], original: string): SpellCheckAllResult {
  const parsed = extractSpellPayload(raw)
  if (!parsed) throw new Error('Spell check returned an unreadable response')
  if (typeof parsed.corrected !== 'string') throw new Error('Spell check response missed corrected text')

  // Preserve original leading/trailing whitespace if the model stripped it.
  const leadWs = /^\s*/.exec(maskedOriginal)?.[0] ?? ''
  const trailWs = /\s*$/.exec(maskedOriginal)?.[0] ?? ''
  let correctedMasked = parsed.corrected
  if (leadWs && !correctedMasked.startsWith(leadWs)) correctedMasked = leadWs + correctedMasked.trimStart()
  if (trailWs && !correctedMasked.endsWith(trailWs)) correctedMasked = correctedMasked.trimEnd() + trailWs

  const restored = restoreSpecialSpans(correctedMasked, tokens)
  if (restored === null) {
    throw new Error('Spell check altered a protected link, path, or code span; draft left unchanged')
  }
  // Guardrail against accidental truncation or verbose rewrites.
  const baseLen = Math.max(20, maskedOriginal.length)
  if (Math.abs(correctedMasked.length - maskedOriginal.length) > Math.max(40, Math.round(baseLen * 0.35))) {
    throw new Error('Spell check output diverged too far from your draft; draft left unchanged')
  }
  const fixes: SpellFix[] = Array.isArray(parsed.fixes)
    ? parsed.fixes
      .filter((f): f is { from: string; to: string } => Boolean(f && typeof f === 'object' && typeof (f as { from?: unknown }).from === 'string' && typeof (f as { to?: unknown }).to === 'string'))
      .map(f => ({ from: f.from.trim(), to: f.to.trim() }))
      .filter(f => f.from && f.to && f.from !== f.to && !/^__HW_KEEP_\d+__$/.test(f.from))
    : []
  const changed = restored !== original
  const count = changed ? (fixes.length > 0 ? fixes.length : Math.max(1, countWordDiffs(maskedOriginal, correctedMasked))) : 0
  return { text: restored, changed, count, fixes }
}

export async function spellCheckAllText(
  rawText: unknown,
  sessionId: unknown,
  gw: SpellCheckGateway | null | undefined
): Promise<SpellCheckAllResult> {
  if (typeof rawText !== 'string') throw new Error('Spell check expects text')
  if (!rawText.trim()) return { text: rawText, changed: false, count: 0, fixes: [] }
  if (rawText.length > MAX_SPELLCHECK_CHARS) throw new Error(`Draft is too long to spell check all at once (max ${MAX_SPELLCHECK_CHARS} characters)`)
  if (!gw) throw new Error('Hermes is not connected yet')
  const { masked, tokens } = protectSpecialSpans(rawText)
  if (!/[A-Za-z]{2,}/.test(masked.replace(/__HW_KEEP_\d+__/g, ''))) {
    return { text: rawText, changed: false, count: 0, fixes: [] }
  }
  // Generous output headroom so fast reasoning-capable aux models never starve JSON output.
  const maxTokens = Math.min(8192, Math.max(2048, Math.ceil(masked.length * 1.8) + 1536))
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    const req = gw.request('llm.oneshot', {
      task: 'voice_chat',
      ...(typeof sessionId === 'string' && sessionId ? { session_id: sessionId } : {}),
      instructions: SPELLCHECK_INSTRUCTIONS,
      input: masked,
      temperature: 0,
      max_tokens: maxTokens
    }, SPELLCHECK_TIMEOUT_MS) as Promise<{ text?: string }>
    req.catch(() => {})
    const timedOut = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Spell check timed out')), SPELLCHECK_TIMEOUT_MS)
    })
    const out = await Promise.race([req, timedOut])
    const reply = String(out?.text ?? '').trim()
    if (!reply) throw new Error('Spell check returned an empty response')
    return parseSpellcheckResponse(reply, masked, tokens, rawText)
  } finally {
    if (timer) clearTimeout(timer)
  }
}
