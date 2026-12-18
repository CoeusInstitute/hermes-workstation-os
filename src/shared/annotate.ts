/**
 * Unified Inspect & Annotate pure logic (DOM-free, shared between renderer and tests).
 *
 * Aligns directly with Hermes Desktop's Browser Comment Mode contract (`lib/preview-annotate`):
 * - Curated 27-property CSS snapshot + 600-char outerHTML budget + semantic target line
 * - Stable 1..N pin numbering across deletes and flushes (Comment N always matches marker N)
 * - Structural DOM-subtree grouping for 4+ comments so Hermes can batch/delegate disjoint subtrees
 * - Cohesive Hermes prompt packing with honest image references
 */

export const ANNOTATE_CROP_PAD = 12
export const ANNOTATE_HTML_BUDGET = 600
export const ANNOTATE_MARKER_SIZE = 22
export const ANNOTATE_CARD_WIDTH = 312
export const ANNOTATE_CARD_HEIGHT = 96

export const ANNOTATE_CSS_KEYS = [
  'color', 'background-color', 'font-size', 'font-family', 'font-weight',
  'line-height', 'letter-spacing', 'text-align', 'display', 'position',
  'width', 'height', 'max-width', 'padding', 'margin', 'border',
  'border-radius', 'box-shadow', 'opacity', 'overflow', 'z-index',
  'transform', 'flex-direction', 'gap', 'grid-template-columns',
  'justify-content', 'align-items'
] as const

export interface AnnotateRect {
  x: number
  y: number
  width: number
  height: number
}

export interface ElementSnapshot {
  tag: string
  selector: string
  text: string
  html?: string
  css: Record<string, string>
  frameUrl?: string
}

export interface AnnotateIdentity {
  tag: string
  selector: string
  text: string
  html: string
  css: Record<string, string>
  frameUrl?: string
}

export type AnnotatePinKind = 'element' | 'area'

export interface AnnotatePin {
  id: string
  number: number
  kind: AnnotatePinKind
  rect: AnnotateRect
  pageUrl: string
  pageTitle: string
  note: string
  imageDataUrl: string
  imageBytes: number
  identity?: AnnotateIdentity
}

export type AnnotatePinDraft = Omit<AnnotatePin, 'id' | 'number'> & { id?: string }

export interface AnnotateStack {
  nextNumber: number
  pins: AnnotatePin[]
}

export interface PackedAnnotation {
  number: number
  note: string
  imageDataUrl: string
  imageBytes: number
  identity?: AnnotateIdentity
  prompt: string
}

export interface AnnotateGroup {
  key: string
  label: string
  items: PackedAnnotation[]
}

const MAX_TEXT = 80
const MAX_SELECTOR = 180
const MAX_CSS_VALUE = 80
const GROUP_THRESHOLD = 4
const SEMANTIC_TAGS = new Set(['a', 'button', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'img', 'input', 'label', 'select', 'textarea'])

function clip(value: string, max: number): string {
  const trimmed = String(value || '').replace(/\s+/g, ' ').trim()
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}…`
}

export function compactIdentity(snapshot: ElementSnapshot): AnnotateIdentity {
  const css: Record<string, string> = {}
  const rawCss = snapshot.css ?? {}
  for (const key of ANNOTATE_CSS_KEYS) {
    const camel = key.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
    const raw = rawCss[key] ?? rawCss[camel]
    if (!raw || raw === 'normal' || raw === 'none' || raw === 'auto' || raw === '0px') continue
    css[key] = clip(raw, MAX_CSS_VALUE)
  }
  const tag = (snapshot.tag || 'div').toLowerCase().slice(0, 40)
  const cleanFrame = (snapshot.frameUrl || '').split(/[?#]/)[0].trim()
  return {
    tag,
    selector: clip(snapshot.selector || tag, MAX_SELECTOR),
    text: clip(snapshot.text || '', MAX_TEXT),
    html: clip(snapshot.html || '', ANNOTATE_HTML_BUDGET),
    css,
    ...(cleanFrame ? { frameUrl: cleanFrame } : {})
  }
}

export function formatIdentityLine(identity: AnnotateIdentity): string {
  if (!identity.text) return identity.selector || identity.tag
  const quoted = `"${identity.text}"`
  return SEMANTIC_TAGS.has(identity.tag) ? `${identity.tag} ${quoted}` : quoted
}

export function padRect(rect: AnnotateRect, pad = ANNOTATE_CROP_PAD): AnnotateRect {
  return {
    x: Math.max(0, rect.x - pad),
    y: Math.max(0, rect.y - pad),
    width: Math.max(1, rect.width + pad * 2),
    height: Math.max(1, rect.height + pad * 2)
  }
}

export function emptyAnnotateStack(): AnnotateStack {
  return { nextNumber: 1, pins: [] }
}

export function addAnnotatePin(stack: AnnotateStack, draft: AnnotatePinDraft): AnnotateStack {
  const pin: AnnotatePin = {
    ...draft,
    // Cut to what a hand-over between windows takes (`cleanAnnotatePins`): a page with a very long title or address still gets its comment.
    pageUrl: draft.pageUrl.slice(0, MAX_PIN_URL),
    pageTitle: draft.pageTitle.slice(0, MAX_PIN_TITLE),
    note: draft.note.slice(0, MAX_PIN_NOTE),
    id: draft.id || `annotate-${stack.nextNumber}`,
    number: stack.nextNumber
  }
  return { nextNumber: stack.nextNumber + 1, pins: [...stack.pins, pin] }
}

export function updateAnnotatePinNote(stack: AnnotateStack, id: string, note: string): AnnotateStack {
  return { ...stack, pins: stack.pins.map(pin => (pin.id === id ? { ...pin, note: note.slice(0, MAX_PIN_NOTE) } : pin)) }
}

export function removeAnnotatePin(stack: AnnotateStack, id: string): AnnotateStack {
  return { ...stack, pins: stack.pins.filter(pin => pin.id !== id) }
}

/** Clears flushed pins while keeping pin numbers monotonic for the rest of this page session. */
export function clearAnnotatePins(stack: AnnotateStack): AnnotateStack {
  return { ...stack, pins: [] }
}

export function packageAnnotatePin(pin: AnnotatePin): PackedAnnotation {
  const target = pin.identity
    ? formatIdentityLine(pin.identity)
    : `area on the page (${Math.round(pin.rect.width)}×${Math.round(pin.rect.height)}px)`
  const note = pin.note.trim()
  const cssEntries = pin.identity ? Object.entries(pin.identity.css) : []
  const cssLine = cssEntries.length ? `Styles: ${cssEntries.map(([k, v]) => `${k}: ${v}`).join('; ')}` : ''

  const pageBase = (pin.pageUrl || '').split(/[?#]/)[0]
  const frameLine = pin.identity?.frameUrl && pin.identity.frameUrl !== pageBase ? `Frame: ${pin.identity.frameUrl}` : ''

  const prompt = [
    `Comment ${pin.number}`,
    `Target: ${target}`,
    frameLine,
    pin.identity?.selector ? `Selector: ${pin.identity.selector}` : '',
    pin.identity?.html ? `HTML: ${pin.identity.html}` : '',
    cssLine,
    note ? `Note: ${note}` : '',
    pin.imageDataUrl ? `Image ${pin.number} marks the target in blue.` : ''
  ].filter(Boolean).join('\n')

  return {
    number: pin.number,
    note,
    imageDataUrl: pin.imageDataUrl,
    imageBytes: pin.imageBytes,
    identity: pin.identity,
    prompt
  }
}

export function packageAnnotateStack(pins: readonly AnnotatePin[]): PackedAnnotation[] {
  return pins.map(packageAnnotatePin)
}

const SEP = '>'
const segments = (selector: string) => selector.split(SEP).map(s => s.trim()).filter(Boolean)
const ancestorPath = (selector: string) => {
  const parts = segments(selector)
  return parts.length > 1 ? parts.slice(0, -1) : parts
}
const prefixAt = (parts: string[], depth: number) => parts.slice(0, depth).join(SEP)
const labelFor = (key: string) => { const parts = segments(key); return parts[parts.length - 1] || '' }

export function annotateSplitDepth(selectors: readonly string[]): number {
  const parts = selectors.map(ancestorPath)
  if (parts.length < 2) return parts[0]?.length ? 1 : 0
  const shortest = Math.min(...parts.map(list => list.length))
  for (let depth = 1; depth <= shortest; depth += 1) {
    if (new Set(parts.map(list => prefixAt(list, depth))).size > 1) return depth
  }
  return parts.some(list => list.length > shortest) ? shortest + 1 : shortest
}

function bucket(items: readonly PackedAnnotation[], depth: number): AnnotateGroup[] {
  const byKey = new Map<string, AnnotateGroup>()
  for (const item of items) {
    const key = prefixAt(ancestorPath(item.identity?.selector || ''), depth)
    const existing = byKey.get(key)
    if (existing) existing.items.push(item)
    else byKey.set(key, { key, label: labelFor(key), items: [item] })
  }
  return Array.from(byKey.values())
}

function refine(groups: AnnotateGroup[], total: number): AnnotateGroup[] {
  const ceiling = Math.max(2, Math.ceil(total / 3))
  let current = groups
  for (let pass = 0; pass < total; pass += 1) {
    const target = current.find(g => g.items.length > ceiling)
    if (!target) break
    const deeper = annotateSplitDepth(target.items.map(i => i.identity?.selector || ''))
    const split = bucket(target.items, deeper)
    if (split.length < 2) break
    current = current.flatMap(g => (g === target ? split : [g]))
  }
  return current
}

function sharedSelectorPrefix(selectors: string[]): string {
  if (!selectors.length) return ''
  const parts = selectors.map(segments)
  const shortest = Math.min(...parts.map(list => list.length))
  const common: string[] = []
  for (let i = 0; i < shortest; i += 1) {
    const seg = parts[0]?.[i]
    if (!seg || parts.some(list => list[i] !== seg)) break
    common.push(seg)
  }
  return common.join(SEP)
}

function flattenNested(groups: AnnotateGroup[]): AnnotateGroup[] {
  const firstNum = (g: AnnotateGroup) => g.items[0]?.number ?? 0
  const selsOf = (g: AnnotateGroup) => g.items.map(i => i.identity?.selector || '').filter(Boolean)
  const owns = (parent: AnnotateGroup, child: AnnotateGroup) => {
    const parents = selsOf(parent)
    const children = selsOf(child)
    if (!parents.length || !children.length) return false
    return children.every(c => parents.some(p => c === p || c.startsWith(`${p}>`)))
  }
  const sorted = [...groups].sort((a, b) => {
    const minA = Math.min(...selsOf(a).map(s => s.length))
    const minB = Math.min(...selsOf(b).map(s => s.length))
    return minA !== minB ? minA - minB : firstNum(a) - firstNum(b)
  })
  const kept: AnnotateGroup[] = []
  for (const group of sorted) {
    const parent = kept.find(c => c.key !== '' && owns(c, group))
    if (parent) {
      parent.items.push(...group.items)
      parent.items.sort((a, b) => a.number - b.number)
      const key = sharedSelectorPrefix(selsOf(parent))
      parent.key = key
      parent.label = labelFor(key)
    } else {
      kept.push({ key: group.key, label: group.label, items: [...group.items] })
    }
  }
  kept.sort((a, b) => firstNum(a) - firstNum(b))
  return kept
}

export function groupAnnotations(items: readonly PackedAnnotation[]): AnnotateGroup[] {
  const placed = items.filter(i => i.identity?.selector)
  const loose = items.filter(i => !i.identity?.selector)
  const depth = annotateSplitDepth(placed.map(i => i.identity?.selector || ''))
  const groups = placed.length ? flattenNested(refine(bucket(placed, depth), placed.length)) : []
  if (loose.length) groups.push({ key: '', label: '', items: [...loose] })
  return groups
}

function batchGuidance(groupCount: number, total: number): string {
  return [
    `These ${total} comments are pre-grouped by where they sit in the page — each group is a different part of the DOM, so the groups should touch mostly separate files.`,
    `Work them as ${groupCount} pieces of work, not ${total}. Fold comments in the same group into one change.`,
    'If you delegate, delegate whole groups — never split one group across workers, and never form new groups by theme (all the spacing ones, all the copy ones): those cut across the same files and the workers will collide.',
    'Regroup if the code disagrees with this split — it is derived from the page structure, not from your source layout.'
  ].join(' ')
}

export function buildAnnotatePrompt(items: readonly PackedAnnotation[], pageUrl?: string): string {
  const cleanUrl = (pageUrl || '').split(/[?#]/)[0]
  const where = cleanUrl && cleanUrl !== 'about:blank' ? ` on ${cleanUrl}` : ''
  const count = items.length
  if (count === 0) return ''
  if (count === 1) {
    return [
      `I left a comment${where} in the in-app browser. Address it and keep the scope narrow.`,
      '',
      items[0].prompt
    ].join('\n')
  }
  const groups = groupAnnotations(items)
  // One comment per group is no grouping: the guidance would read "work them as 5 pieces, not 5".
  if (count < GROUP_THRESHOLD || groups.length < 2 || groups.length === count) {
    return [
      `I left ${count} comments${where} in the in-app browser. Address them and keep the scope narrow.`,
      '',
      ...items.map(i => i.prompt)
    ].join('\n')
  }
  const sections = groups.flatMap((group, index) => [
    `Group ${index + 1} — ${group.label ? `\`${group.label}\`` : 'Unanchored (dragged areas)'} (${group.items.length} comment${group.items.length === 1 ? '' : 's'})`,
    ...group.items.map(i => i.prompt),
    ''
  ])
  return [
    `I left ${count} comments${where} in the in-app browser. Address them and keep the scope narrow.`,
    batchGuidance(groups.length, count),
    '',
    ...sections
  ].join('\n').trimEnd()
}

/** Places the floating comment card beside a picked pin, clamped inside the browser pane. */
export function placeAnnotateCard(paneWidth: number, paneHeight: number, rect: AnnotateRect): { left: number; top: number } {
  const pad = 12
  const gap = 10
  const width = Math.min(ANNOTATE_CARD_WIDTH, Math.max(0, paneWidth - pad * 2))
  const maxLeft = Math.max(pad, paneWidth - width - pad)
  const maxTop = Math.max(pad, paneHeight - ANNOTATE_CARD_HEIGHT - pad)
  const preferRight = rect.x + ANNOTATE_MARKER_SIZE / 2 + gap
  const preferLeft = rect.x - ANNOTATE_MARKER_SIZE / 2 - gap - width
  const left = preferRight + width + pad <= paneWidth || preferLeft < pad
    ? Math.min(Math.max(pad, preferRight), maxLeft)
    : Math.min(Math.max(pad, preferLeft), maxLeft)
  const top = Math.min(Math.max(pad, rect.y - ANNOTATE_CARD_HEIGHT / 2), maxTop)
  return { left: Math.round(left), top: Math.round(top) }
}

/** As many comments as one hand-over from a browser window of its own may carry, how large one screenshot may be and how
 *  large all of them together (base64 characters). */
export const MAX_HANDOFF_PINS = 40
const MAX_IMAGE_CHARS = 12 * 1024 * 1024
const MAX_HANDOFF_IMAGE_CHARS = 24 * 1024 * 1024
/** What a page's address, its title and a note are cut to when a comment is made, so every comment Annotate makes can be handed over. */
export const MAX_PIN_URL = 8192
export const MAX_PIN_TITLE = 400
export const MAX_PIN_NOTE = 4000
const PNG_DATA = 'data:image/png;base64,iVBORw0KGgo' // a PNG's first eight bytes, as base64 writes them

/** Comments made in a browser window of its own, as main lets them through to the Workstation window (revision 52): every
 *  field of the shape, bounded; a screenshot is a PNG data address or nothing. Anything off refuses the whole batch, and
 *  the answer is then the reason in words: nothing is half taken. */
export function cleanAnnotatePins(raw: unknown): AnnotatePin[] | string {
  if (!Array.isArray(raw) || raw.length === 0) return 'there are no comments to hand over'
  if (raw.length > MAX_HANDOFF_PINS) return `more than ${MAX_HANDOFF_PINS} comments at once: add them in two batches`
  const shape = 'a comment is not in the shape Annotate makes'
  const str = (value: unknown, max: number): string | null => (typeof value === 'string' && value.length <= max ? value : null)
  const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 1e7 ? value : null)
  const out: AnnotatePin[] = []
  let pictures = 0
  for (const item of raw as Array<Record<string, unknown> | null>) {
    if (!item || typeof item !== 'object') return shape
    const rect = item.rect as Record<string, unknown> | null
    const box = rect && typeof rect === 'object' ? [num(rect.x), num(rect.y), num(rect.width), num(rect.height)] : [null]
    const id = str(item.id, 80), pageUrl = str(item.pageUrl, MAX_PIN_URL), pageTitle = str(item.pageTitle, MAX_PIN_TITLE), note = str(item.note, MAX_PIN_NOTE)
    const number = num(item.number), imageBytes = num(item.imageBytes)
    if (typeof item.imageDataUrl !== 'string') return shape
    if (item.imageDataUrl.length > MAX_IMAGE_CHARS) return 'a screenshot is too large to hand over: comment on a smaller area'
    const image = item.imageDataUrl
    pictures += image.length
    if (pictures > MAX_HANDOFF_IMAGE_CHARS) return 'the screenshots are too large together: add the comments in two batches'
    if (id === null || pageUrl === null || pageTitle === null || note === null || number === null || imageBytes === null || box.includes(null)) return shape
    if (!Number.isInteger(number) || number < 1 || number > 9999 || (item.kind !== 'element' && item.kind !== 'area')) return shape
    if (image && !(image.startsWith(PNG_DATA) && /^[A-Za-z0-9+/]*={0,2}$/.test(image.slice(22)))) return shape
    let identity: AnnotateIdentity | undefined
    if (item.identity !== undefined && item.identity !== null) {
      const from = item.identity as Record<string, unknown>
      if (typeof from !== 'object') return shape
      const css = from.css as Record<string, unknown> | null
      const tag = str(from.tag, 60), selector = str(from.selector, 1000), text = str(from.text, 1000), html = str(from.html, 4000)
      const frameUrl = from.frameUrl === undefined ? undefined : str(from.frameUrl, MAX_PIN_URL)
      const pairs = css && typeof css === 'object' && !Array.isArray(css) ? Object.entries(css) : null
      if (tag === null || selector === null || text === null || html === null || frameUrl === null || !pairs || pairs.length > 60) return shape
      if (pairs.some(([key, value]) => key.length > 60 || str(value, 400) === null)) return shape
      identity = { tag, selector, text, html, css: Object.fromEntries(pairs) as Record<string, string>, ...(frameUrl !== undefined ? { frameUrl } : {}) }
    }
    out.push({ id, number, kind: item.kind, rect: { x: box[0]!, y: box[1]!, width: box[2]!, height: box[3]! }, pageUrl, pageTitle, note, imageDataUrl: image, imageBytes: Math.max(0, imageBytes), ...(identity ? { identity } : {}) })
  }
  return out
}
