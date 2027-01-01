/** Picks one language Chromium's built-in spell checker can use from the user's preferred system languages. */
export function pickSpellCheckerLanguage(
  available: readonly string[],
  preferred: readonly string[],
  locale: string
): string | null {
  const have = available.map(code => code.toLowerCase())
  const find = (code: string): string | null => {
    const lower = code.trim().toLowerCase()
    if (!lower) return null
    const exact = have.indexOf(lower)
    if (exact >= 0) return available[exact]
    // Windows may report only a language without a region (e.g. "en"): take a matching regional variant.
    const base = lower.split('-')[0]
    const match = have.findIndex(code2 => code2.split('-')[0] === base)
    return match >= 0 ? available[match] : null
  }
  for (const code of [...preferred, locale, 'en-US']) {
    const found = find(code)
    if (found) return found
  }
  return null
}
