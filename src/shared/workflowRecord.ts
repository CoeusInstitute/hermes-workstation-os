/**
 * Browser workflow recording model, matching the Hermes `workflow-record` plugin (version 1).
 *
 * Pure module (zero Electron or DOM dependencies) so both main and renderer share one schema,
 * one secret-masking rule, and one `/learn` handoff format.
 *
 * Secret masking is two-layered, matching `plugins/workflow-record/recording.py`:
 *   1. In-page (`recorderScript`): never reads `.value` of password or secret-autocomplete fields;
 *      emits `{SECRET:<name>}` before anything crosses CDP.
 *   2. Host-side (`normalizeEvent`): re-masks from reported `inputType` and `autocomplete` and
 *      strips `text` on form-field clicks so a mutating or forged page event cannot write a secret.
 */

export const RECORDING_VERSION = 1
export const BINDING_NAME = '__hermesRecord'
export const SKILL_REF = 'workflow-record:replay-recording'
export const MAX_RAW_EVENTS = 10_000

export const SECRET_INPUT_TYPES = ['password'] as const
export const SECRET_AUTOCOMPLETE = [
  'current-password',
  'new-password',
  'one-time-code',
  'cc-number',
  'cc-csc'
] as const

const SECRET_AUTOCOMPLETE_PATTERN = `(?:^|\\s)(?:${SECRET_AUTOCOMPLETE.join('|')})(?:\\s|$)`
export const SECRET_AUTOCOMPLETE_RE = new RegExp(SECRET_AUTOCOMPLETE_PATTERN, 'i')
// A field is also secret by its name when the page sets no type or autocomplete for it (a revealed password, a one-time code, a card or an ID number).
// Whole words only (after camelCase is split): `passenger`, `businessName` and `compass` are ordinary fields.
const SECRET_NAME_PATTERN = 'password|passwd|passcode|passphrase|(^|[^a-z])(pass|pwd|pw|secret|token|otp|one.?time|cvv|cvc|card.?num(ber)?|cc.?num(ber)?|iban|ssn)($|[^a-z])'
const splitCamel = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
export const SECRET_NAME_RE = new RegExp(SECRET_NAME_PATTERN, 'i')

const KNOWN_EVENT_TYPES = new Set(['click', 'input', 'enter', 'navigate', 'manual'])
const BUTTON_INPUT_TYPES = new Set(['button', 'submit', 'reset'])
const SECRET_PLACEHOLDER_RE = /^\{SECRET:[^{}]*\}$/
const IGNORABLE_URL_RE = /^(?:about:|chrome:|devtools:|chrome-error:)/i

export interface RawWorkflowEvent {
  t?: number
  type?: string
  selector?: string
  tag?: string
  inputType?: string
  autocomplete?: string
  name?: string
  text?: string
  value?: unknown
  url?: string
}

export interface WorkflowStep {
  t: number
  type: 'click' | 'input' | 'enter' | 'navigate' | 'manual'
  selector?: string
  text?: string
  value?: string
  url?: string
}

export interface WorkflowRecording {
  version: typeof RECORDING_VERSION
  started_at: string
  url: string
  steps: WorkflowStep[]
}

export interface RecordableTabRef {
  id: string
  kind: string
  url?: string
  title?: string
}

export const isSecretPlaceholder = (value: unknown): boolean =>
  typeof value === 'string' && SECRET_PLACEHOLDER_RE.test(value)

export const isSecretField = (inputType = '', autocomplete = '', name = ''): boolean =>
  (SECRET_INPUT_TYPES as readonly string[]).includes(inputType.trim().toLowerCase()) ||
  SECRET_AUTOCOMPLETE_RE.test(autocomplete) ||
  SECRET_NAME_RE.test(splitCamel(name))

export function maskValue(value: unknown, inputType = '', autocomplete = '', name = ''): string {
  const text = value == null ? '' : String(value)
  if (isSecretPlaceholder(text) || !isSecretField(inputType, autocomplete, name)) return text.slice(0, 500)
  const label = name.trim() || inputType.trim().toLowerCase() || 'secret'
  return `{SECRET:${label}}`
}

export function selectorFor(event: Record<string, unknown>): string {
  const selector = String(event.selector ?? '').trim()
  if (selector) return selector.slice(0, 500)
  const tag = String(event.tag ?? '').trim().toLowerCase()
  const text = String(event.text ?? '').trim()
  if (tag && text) return `${tag}:contains(${JSON.stringify(text.slice(0, 40))})`
  return tag || '*'
}

function isFieldClick(raw: RawWorkflowEvent, inputType: string, autocomplete: string): boolean {
  const tag = String(raw.tag ?? '').trim().toLowerCase()
  if (tag === 'textarea' || tag === 'select') return true
  if (tag === 'input' && !BUTTON_INPUT_TYPES.has(inputType.trim().toLowerCase())) return true
  return isSecretField(inputType, autocomplete)
}

export const isIgnorableNavUrl = (url: string): boolean => !url.trim() || IGNORABLE_URL_RE.test(url.trim())

export function normalizeEvent(raw: unknown): WorkflowStep | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const ev = raw as RawWorkflowEvent
  const etype = String(ev.type ?? '').trim().toLowerCase()
  if (!KNOWN_EVENT_TYPES.has(etype)) return null
  const numT = Number(ev.t)
  const t = Number.isFinite(numT) ? numT : 0

  if (etype === 'navigate') {
    const url = String(ev.url ?? '').trim().slice(0, 2000)
    if (!url || isIgnorableNavUrl(url)) return null
    return { t, type: 'navigate', url }
  }
  if (etype === 'manual') {
    const text = String(ev.text ?? '').trim().slice(0, 500)
    if (!text) return null
    return { t, type: 'manual', text }
  }

  const selector = selectorFor(ev as Record<string, unknown>)
  const inputType = String(ev.inputType ?? '')
  const autocomplete = String(ev.autocomplete ?? '')
  if (etype === 'click') {
    const text = String(ev.text ?? '').trim().slice(0, 120)
    const step: WorkflowStep = { t, type: 'click', selector }
    if (text && !isFieldClick(ev, inputType, autocomplete)) step.text = text
    return step
  }
  if (etype === 'input') {
    return {
      t,
      type: 'input',
      selector,
      value: maskValue(ev.value, inputType, autocomplete, String(ev.name ?? ''))
    }
  }
  return { t, type: 'enter', selector }
}

const round3 = (n: number) => Math.round(n * 1000) / 1000

export function buildRecording(url: string, startedAt: string, events: readonly unknown[]): WorkflowRecording {
  const steps = events
    .map(normalizeEvent)
    .filter((s): s is WorkflowStep => s !== null)
    .sort((a, b) => a.t - b.t)

  if (steps.length > 0) {
    const base = steps[0].t
    for (const s of steps) {
      const rel = s.t - base
      s.t = base > 1e10 ? round3(rel / 1000) : round3(rel)
    }
  }

  const trimmedUrl = (url || '').trim()
  const firstNav = steps.find(s => s.type === 'navigate' && s.url)?.url ?? ''
  const startUrl = !trimmedUrl || trimmedUrl === 'about:blank' ? firstNav : trimmedUrl
  return { version: RECORDING_VERSION, started_at: startedAt, url: startUrl, steps }
}

export function slugForUrl(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./i, '').toLowerCase()
    const clean = host.replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
    return clean || 'recording'
  } catch {
    return 'recording'
  }
}

export function formatUtcStamp(now: Date): string {
  const two = (n: number) => String(n).padStart(2, '0')
  return `${now.getUTCFullYear()}${two(now.getUTCMonth() + 1)}${two(now.getUTCDate())}-${two(now.getUTCHours())}${two(now.getUTCMinutes())}${two(now.getUTCSeconds())}`
}

export function learnPromptFor(filePath: string): string {
  const quoted = /\s/.test(filePath) ? `"${filePath}"` : filePath
  return `/learn the browser workflow recorded in ${quoted} (follow the ${SKILL_REF} skill; for Workstation use workstation-canvas references/recordings.md and canvas instead of browser tools)`
}

/** Browser tabs that can be recorded: web pages and webmail tabs (both backed by a Chromium `<webview>`). */
export const isBrowserTab = (tab: { kind: string }): boolean => tab.kind === 'web' || tab.kind === 'mail'

/** Target browser tab for Record: the active tab if it is a browser tab, else the most recently opened browser tab, or null if none is open. */
export function pickRecordableTab<T extends RecordableTabRef>(tabs: readonly T[], activeId: string): T | null {
  const active = tabs.find(t => t.id === activeId)
  if (active && isBrowserTab(active)) return active
  for (let i = tabs.length - 1; i >= 0; i -= 1) {
    if (isBrowserTab(tabs[i])) return tabs[i]
  }
  return null
}

/**
 * In-page recorder injected via CDP (`Page.addScriptToEvaluateOnNewDocument` + `Runtime.evaluate`).
 * Matches `workflow-record/recording.py` selector generation and Layer-1 secret masking, plus
 * clean `AbortController` teardown (`__hermesRecorderStop`) and pending-input flush (`__hermesRecorderFlush`).
 */
export function recorderScript(): string {
  return `(() => {
  if (window.__hermesRecorderInstalled) return;
  window.__hermesRecorderInstalled = true;

  const SECRET_TYPES = ${JSON.stringify([...SECRET_INPUT_TYPES])};
  const SECRET_AUTOCOMPLETE = new RegExp(${JSON.stringify(SECRET_AUTOCOMPLETE_PATTERN)}, "i");
  const SECRET_NAME = new RegExp(${JSON.stringify(SECRET_NAME_PATTERN)}, "i");
  const BINDING = ${JSON.stringify(BINDING_NAME)};
  // Taken and removed before any page script runs, so the page cannot call it or plant steps.
  const native = window[BINDING];
  try { delete window[BINDING]; } catch (e) { /* non-configurable: the page-side cap in main still applies */ }
  const ac = new AbortController();
  const dirty = new WeakSet();
  const secretEls = new WeakSet();
  const trusted = (e) => e.isTrusted;

  const send = (ev) => {
    try {
      if (typeof native === "function") native(JSON.stringify(ev));
    } catch (e) { /* the recorder must never break the page */ }
  };

  const cssAttr = (v) => String(v).replace(/\\\\/g, "\\\\\\\\").replace(/"/g, '\\\\"');

  const cssPath = (el) => {
    if (!(el instanceof Element)) return "";
    const parts = [];
    while (el && el.nodeType === Node.ELEMENT_NODE) {
      let part = el.nodeName.toLowerCase();
      if (el.id) {
        parts.unshift(part + String.fromCharCode(35) + CSS.escape(el.id));
        break;
      }
      const name = el.getAttribute("name");
      const testId = el.getAttribute("data-testid") || el.getAttribute("data-test-id");
      const aria = el.getAttribute("aria-label");
      if (testId) part += \`[data-testid="\${cssAttr(testId)}"]\`;
      else if (name) part += \`[name="\${cssAttr(name)}"]\`;
      else if (aria) part += \`[aria-label="\${cssAttr(aria)}"]\`;
      else {
        let sib = el, nth = 1;
        while ((sib = sib.previousElementSibling)) {
          if (sib.nodeName === el.nodeName) nth++;
        }
        if (nth > 1 || el.nextElementSibling) part += \`:nth-of-type(\${nth})\`;
      }
      parts.unshift(part);
      el = el.parentElement;
    }
    return parts.join(" > ");
  };

  const lower = (v) => String(v || "").toLowerCase();
  const autocompleteOf = (el) => lower(el.getAttribute && el.getAttribute("autocomplete"));
  const fieldName = (el) =>
    el.name || el.id || el.getAttribute("aria-label") || el.placeholder || el.type || "secret";
  // A field seen as secret stays secret for its life: a show-password toggle turns type=password into text.
  const isSecretField = (el) => {
    const secret = secretEls.has(el) || SECRET_TYPES.includes(lower(el.type)) || SECRET_AUTOCOMPLETE.test(autocompleteOf(el)) || SECRET_NAME.test(String(fieldName(el)).replace(/([a-z0-9])([A-Z])/g, "$1 $2"));
    if (secret) secretEls.add(el);
    return secret;
  };

  const BUTTON_TYPES = ["button", "submit", "reset"];
  const clickText = (el) => {
    const tag = el.nodeName.toLowerCase();
    if (tag === "input") return BUTTON_TYPES.includes(lower(el.type)) ? String(el.value || "") : "";
    if (tag === "textarea" || tag === "select") return "";
    return String(el.innerText || "");
  };

  const isOverlay = (el) => Boolean(el && el.closest && el.closest("hermes-annotate, hermes-agent-marks"));

  const emitInput = (el) => {
    if (!el || typeof el.value === "undefined" || isOverlay(el)) return;
    const secret = isSecretField(el);
    send({
      t: Date.now(),
      type: "input",
      selector: cssPath(el),
      tag: lower(el.nodeName),
      inputType: lower(el.type),
      autocomplete: autocompleteOf(el),
      name: fieldName(el),
      value: secret ? "{SECRET:" + fieldName(el) + "}" : String(el.value).slice(0, 500),
    });
  };

  document.addEventListener("click", (e) => {
    const el = e.target instanceof Element ? e.target : null;
    if (!trusted(e) || !el || isOverlay(el)) return;
    if (typeof el.value !== "undefined") isSecretField(el);
    send({
      t: Date.now(),
      type: "click",
      selector: cssPath(el),
      tag: el.nodeName.toLowerCase(),
      inputType: lower(el.type),
      autocomplete: autocompleteOf(el),
      text: clickText(el).trim().slice(0, 120),
    });
  }, { capture: true, signal: ac.signal });

  document.addEventListener("input", (e) => {
    const el = e.target;
    if (trusted(e) && el && typeof el.value !== "undefined" && !isOverlay(el)) { isSecretField(el); dirty.add(el); }
  }, { capture: true, signal: ac.signal });

  document.addEventListener("change", (e) => {
    const el = e.target;
    if (!trusted(e) || !el || typeof el.value === "undefined") return;
    dirty.delete(el);
    emitInput(el);
  }, { capture: true, signal: ac.signal });

  document.addEventListener("keydown", (e) => {
    if (!trusted(e) || e.key !== "Enter") return;
    const el = e.target instanceof Element ? e.target : null;
    if (el && isOverlay(el)) return;
    send({ t: Date.now(), type: "enter", selector: el ? cssPath(el) : "" });
  }, { capture: true, signal: ac.signal });

  window.__hermesRecorderFlush = () => {
    const el = document.activeElement;
    if (el && dirty.has(el) && typeof el.value !== "undefined") {
      dirty.delete(el);
      emitInput(el);
    }
  };

  window.__hermesRecorderStop = () => {
    ac.abort();
    delete window.__hermesRecorderInstalled;
    delete window.__hermesRecorderFlush;
    delete window.__hermesRecorderStop;
    try { delete window[BINDING]; } catch (e) { /* binding property may be non-configurable */ }
  };
})();`
}
