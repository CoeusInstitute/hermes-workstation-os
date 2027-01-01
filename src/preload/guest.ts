import { ipcRenderer, webFrame } from 'electron'
import { fileAccessScript } from '../shared/fileAccess'
import { disableConditionalPasskeyScript } from '../shared/loginFill'

/**
 * Isolated, sandboxed preload attached ONLY to `persist:hw-browser` `<webview>` pages by main.
 *
 * Exposes ZERO globals to the guest page (`contextBridge` is never called). Disables Electron's
 * broken WebAuthn conditional mediation (which spams modal Windows Security passkey dialogs on load)
 * while keeping explicit passkey prompts working, and passively observes password-form presence and
 * login form submissions (sending `{ username, password }` directly to main over IPC, never to the
 * Workstation window, so main can offer to save or update the credential after sign-in succeeds).
 */
void webFrame.executeJavaScript(disableConditionalPasskeyScript()).catch(() => {})

// A page's own file pickers (not upload fields) keep Windows' window: see `shared/fileAccess.ts`.
const fileKey = `f${Math.random().toString(36).slice(2)}`
window.addEventListener(`${fileKey}ask`, () => { void ipcRenderer.invoke('upload:native-files', true).catch(() => {}).then(() => window.dispatchEvent(new Event(`${fileKey}ready`))) })
window.addEventListener(`${fileKey}done`, () => { void ipcRenderer.invoke('upload:native-files', false).catch(() => {}) })
void webFrame.executeJavaScript(fileAccessScript(fileKey)).catch(() => {})

const USER_SELECTOR = 'input[type=email],input[autocomplete=username],input[autocomplete=email],input[name*=email i],input[id*=email i],input[name*=user i],input[id*=user i],input[name*=login i],input[id*=login i],input[type=text],input[type=tel]'

const isVisible = (el: Element | null): el is HTMLInputElement => {
  if (!(el instanceof HTMLInputElement) || el.disabled || el.readOnly) return false
  const r = el.getBoundingClientRect()
  if (r.width <= 0 || r.height <= 0) return false
  const st = getComputedStyle(el)
  return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) !== 0
}

const visiblePasswordInputs = (root: ParentNode = document): HTMLInputElement[] =>
  [...root.querySelectorAll('input[type=password]')].filter(isVisible)

function findUsername(scope: ParentNode): string {
  const candidates = [...scope.querySelectorAll(USER_SELECTOR)].filter(isVisible)
  for (const el of candidates) {
    const v = el.value.trim()
    if (v && v.length <= 200) return v
  }
  if (scope !== document) return findUsername(document)
  return ''
}

function pickPassword(passwords: HTMLInputElement[]): string {
  // Prefer `autocomplete="new-password"` when filled (password-change / reset forms) so we save the new password.
  const newPw = passwords.find(p => /\bnew-password\b/i.test(p.getAttribute('autocomplete') ?? '') && p.value.length > 0)
  if (newPw) return newPw.value
  for (let i = passwords.length - 1; i >= 0; i -= 1) {
    if (passwords[i].value.length > 0) return passwords[i].value
  }
  return ''
}

let lastFormState: boolean | null = null
let formTimer: ReturnType<typeof setTimeout> | null = null
let typedPassword = false
let typedUsername = false
let lastSentKey = ''
let lastSentAt = 0

function reportFormState(): void {
  const hasPasswordForm = visiblePasswordInputs().length > 0
  if (hasPasswordForm === lastFormState) return
  lastFormState = hasPasswordForm
  ipcRenderer.send('guest:form-state', { hasPasswordForm })
}

function scheduleFormCheck(delay = 180): void {
  if (formTimer) clearTimeout(formTimer)
  formTimer = setTimeout(() => {
    formTimer = null
    reportFormState()
  }, delay)
}

function reportUsernameHint(scope: ParentNode = document): void {
  const username = findUsername(scope)
  if (username) ipcRenderer.send('guest:username-hint', { username })
}

function captureAttempt(scope: ParentNode = document): void {
  const passwords = visiblePasswordInputs(scope)
  const effective = passwords.length > 0 ? passwords : visiblePasswordInputs(document)
  const password = pickPassword(effective)
  if (!password) {
    // Multi-step login (e.g. Google/Microsoft email step before password step): remember the entered username.
    reportUsernameHint(scope)
    return
  }
  const username = findUsername(scope)
  const now = Date.now()
  const key = `${username}\0${password.length}`
  if (key === lastSentKey && now - lastSentAt < 600) return
  lastSentKey = key
  lastSentAt = now
  typedPassword = false
  typedUsername = false
  ipcRenderer.send('guest:login-attempt', { username, password })
  // Watch closely after submission in case an SPA unmounts the login modal without reloading the page.
  scheduleFormCheck(500)
}

document.addEventListener('input', e => {
  const target = e.target
  if (!(target instanceof HTMLInputElement)) return
  if (target.type === 'password' && target.value.length > 0) {
    typedPassword = true
  } else if (target.type !== 'password' && target.matches(USER_SELECTOR) && target.value.trim()) {
    typedUsername = true
    reportUsernameHint(target.form ?? document)
  }
}, true)

document.addEventListener('submit', e => {
  const form = e.target instanceof HTMLFormElement ? e.target : document
  captureAttempt(form)
}, true)

document.addEventListener('keydown', e => {
  if (e.key !== 'Enter') return
  const target = e.target
  if (!(target instanceof HTMLInputElement)) return
  if (target.type === 'password' || target.matches(USER_SELECTOR)) {
    captureAttempt(target.form ?? document)
  }
}, true)

document.addEventListener('click', e => {
  const el = e.target instanceof Element ? e.target.closest('button,input[type=submit],input[type=button],[role=button]') : null
  if (!el) return
  const form = el.closest('form')
  // Skip full-document DOM/layout scans on unrelated clicks (Gmail/X/GitHub buttons) unless inside a form, after login typing/form visibility, or a multi-step email/username field is present.
  if (!form && !typedPassword && !typedUsername && !lastFormState && !document.querySelector('input[type=email],input[autocomplete=username],input[autocomplete=email]')) return
  const scope: ParentNode = form ?? document
  if (typedPassword || visiblePasswordInputs(scope).some(p => p.value.length > 0)) {
    captureAttempt(scope)
  } else if (findUsername(scope)) {
    reportUsernameHint(scope)
  }
}, true)

window.addEventListener('pagehide', () => {
  if (typedPassword) captureAttempt(document)
})

// Alt + mouse wheel zooms the guest page in or out via the host window's standard zoom shortcut.
// Must remain attached regardless of keyboard focus because wheel events follow the pointer even when focus sits in Chat or an iframe.
window.addEventListener('wheel', e => {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.deltaY === 0) return
  e.preventDefault()
  ipcRenderer.send('guest:zoom-wheel', e.deltaY < 0 ? 'in' : 'out')
}, { capture: true, passive: false })

// Dismiss any open non-focus-stealing page context menu when the user clicks back into the guest page or presses Escape.
window.addEventListener('pointerdown', e => {
  if (e.button !== 2) ipcRenderer.send('guest:pointer-down')
}, { capture: true, passive: true })
// Where a press on a link leads: a page that then asks to stay never says it itself (`main/leaveQuestion.ts`). Enter on a link is a click too.
window.addEventListener('click', e => {
  const link = e.composedPath().find(node => node instanceof HTMLAnchorElement && node.href)
  if (link) ipcRenderer.send('guest:link', (link as HTMLAnchorElement).href)
}, { capture: true, passive: true })
window.addEventListener('keydown', e => {
  if (e.key === 'Escape') ipcRenderer.send('guest:pointer-down')
}, { capture: true, passive: true })

const nodeMayCarryPassword = (node: Node): boolean => {
  if (node instanceof HTMLInputElement) return node.type === 'password'
  if (node instanceof HTMLFormElement) return true
  return node instanceof Element && Boolean(node.querySelector('input[type=password]'))
}

// Adaptive two-mode observer: pages with zero `<input type="password">` in the DOM (Gmail, Outlook, X, Azure, GitHub)
// watch only `childList` + `attributeFilter: ['type']` (zero style/class noise or forced layouts). As soon as a password
// input exists in the DOM (even hidden via CSS class/style for an SPA modal), upgrade to watch `style`/`class`/`hidden`
// so modal reveal/hide and post-AJAX save prompts stay 100% accurate, and downgrade again once removed.
let observerMode: 'idle' | 'full' | null = null
let activeObserver: MutationObserver | null = null

const syncObserverMode = (): void => {
  if (!activeObserver || !document.documentElement) return
  const wanted: 'idle' | 'full' = document.querySelector('input[type=password]') ? 'full' : 'idle'
  if (wanted === observerMode) return
  observerMode = wanted
  activeObserver.disconnect()
  activeObserver.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: wanted === 'full' ? ['type', 'style', 'class', 'hidden'] : ['type']
  })
}

const mutationAffectsPasswordForm = (records: MutationRecord[]): boolean => {
  if (observerMode === 'full') return true
  for (const m of records) {
    if (m.type === 'attributes') {
      if (m.target instanceof HTMLInputElement && (m.target.type === 'password' || m.attributeName === 'type')) return true
      continue
    }
    if (m.type === 'childList') {
      for (const n of m.addedNodes) if (nodeMayCarryPassword(n)) return true
      if (lastFormState) {
        for (const n of m.removedNodes) if (nodeMayCarryPassword(n)) return true
      }
    }
  }
  return false
}

const startObserver = () => {
  reportFormState()
  if (!document.documentElement) return
  activeObserver = new MutationObserver(records => {
    if (!mutationAffectsPasswordForm(records)) return
    syncObserverMode()
    scheduleFormCheck(250)
  })
  syncObserverMode()
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', startObserver, { once: true })
} else {
  startObserver()
}
window.addEventListener('load', () => { syncObserverMode(); reportFormState() }, { once: true })
