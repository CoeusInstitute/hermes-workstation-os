/** Login fill rules shared by the main process (which performs the fill) and the window (which only decides whether to offer it). */

/** A login entry belongs to the site it was saved for: the tab's host must match it before anything is filled. */
export function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./i, '').toLowerCase() } catch { return '' }
}

// Multi-tenant hosting suffixes: a login saved for `vercel.app` or `github.io` must NEVER auto-fill on arbitrary tenant subdomains (D10).
const PUBLIC_MULTI_TENANT = new Set([
  'github.io', 'gitlab.io', 'vercel.app', 'netlify.app', 'pages.dev', 'web.app', 'firebaseapp.com',
  'azurewebsites.net', 'herokuapp.com', 'onrender.com', 'fly.dev', 'railway.app', 'workers.dev',
  'blogspot.com', 'wordpress.com', 'cloudfront.net', 'amazonaws.com', 'googleusercontent.com', 'ngrok-free.dev', 'ngrok.io'
])

export const isPublicMultiTenant = (site: string): boolean => PUBLIC_MULTI_TENANT.has(site.trim().toLowerCase().replace(/^www\./, ''))

/** True only over https, or http on this machine (localhost / 127.0.0.1). Never capture or fill passwords over plain remote http. */
export function isSecureLoginUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.replace(/^www\./i, '').toLowerCase()
    if (!host) return false
    return parsed.protocol === 'https:' || (parsed.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1'))
  } catch {
    return false
  }
}

export const loginMatches = (site: string, url: string): boolean => {
  const host = hostOf(url)
  if (!host || !isSecureLoginUrl(url)) return false
  const wanted = site.toLowerCase().replace(/^https?:\/\//, '').split('/')[0].replace(/^www\./i, '')
  if (!wanted) return false
  if (host === wanted) return true
  if (PUBLIC_MULTI_TENANT.has(wanted)) return false
  return host.endsWith(`.${wanted}`)
}

/** Fills the first username-ish field and every password field, the way a person would. Values are JSON-escaped into the
 *  page, so a quote or a backslash in a password cannot break out of the script. */
export function fillLoginScript(username: string, password: string, origin?: string): string {
  // The page may have navigated since main checked its address: fill only the origin that was checked (null = nothing filled).
  return `(() => {
    ${origin ? `if (location.origin !== ${JSON.stringify(origin)}) return null` : ''}
    const user = ${JSON.stringify(username)}
    const pass = ${JSON.stringify(password)}
    const set = (el, v) => {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    }
    const visible = el => {
      if (!el || el.disabled) return false
      const r = el.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) return false
      const st = getComputedStyle(el)
      return st.visibility !== 'hidden' && st.display !== 'none'
    }
    const userField = [...document.querySelectorAll('input[type=email],input[autocomplete=username],input[autocomplete=email],input[name*=email i],input[id*=email i],input[name*=user i],input[id*=user i],input[name*=login i],input[id*=login i],input[type=text]')].find(visible)
    const passFields = [...document.querySelectorAll('input[type=password]')].filter(visible)
    if (userField && user) set(userField, user)
    // The mark tells the page-read scripts that this field holds a saved password, whatever its type becomes later.
    for (const field of passFields) { field.setAttribute('data-hw-secret', '1'); set(field, pass) }
    if (userField) userField.focus()
    return { user: Boolean(userField && user), passwords: passFields.length }
  })()`
}

/**
 * Disables WebAuthn conditional mediation (`mediation: 'conditional'`) in guest webviews.
 *
 * Electron advertises conditional mediation (`isConditionalMediationAvailable() === true`) even though
 * it has no inline autofill UI, causing Chromium on Windows 11 to fall back to the modal Windows Security
 * "Choose a passkey" dialog automatically on login pages (Google, LinkedIn, GitHub, Microsoft).
 * Explicit user-initiated passkey requests (`mediation !== 'conditional'`) still pass through untouched.
 */
export function disableConditionalPasskeyScript(): string {
  return `(() => {
    try {
      const PKC = globalThis.PublicKeyCredential
      if (PKC) {
        if (typeof PKC.isConditionalMediationAvailable === 'function') {
          Object.defineProperty(PKC, 'isConditionalMediationAvailable', {
            configurable: true,
            value: () => Promise.resolve(false)
          })
        }
        if (typeof PKC.getClientCapabilities === 'function') {
          const origCaps = PKC.getClientCapabilities.bind(PKC)
          Object.defineProperty(PKC, 'getClientCapabilities', {
            configurable: true,
            value: async () => {
              const caps = await origCaps()
              return { ...caps, conditionalGet: false, conditionalCreate: false }
            }
          })
        }
      }
      const proto = globalThis.CredentialsContainer && globalThis.CredentialsContainer.prototype
      if (proto && typeof proto.get === 'function') {
        const origGet = proto.get
        Object.defineProperty(proto, 'get', {
          configurable: true,
          value: function (options) {
            if (options && options.mediation === 'conditional') {
              return Promise.reject(new DOMException('Conditional mediation is not supported', 'NotSupportedError'))
            }
            return origGet.call(this, options)
          }
        })
      }
      if (proto && typeof proto.create === 'function') {
        const origCreate = proto.create
        Object.defineProperty(proto, 'create', {
          configurable: true,
          value: function (options) {
            if (options && options.mediation === 'conditional') {
              return Promise.reject(new DOMException('Conditional mediation is not supported', 'NotSupportedError'))
            }
            return origCreate.call(this, options)
          }
        })
      }
    } catch { /* never break guest page startup */ }
  })()`
}
