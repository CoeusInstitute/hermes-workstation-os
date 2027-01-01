/**
 * The scripts the tab bridge runs inside a page (a web tab, a mailbox, an HTML file). Each is one expression that returns
 * plain data. A page is not trusted: what comes back is treated as text, capped, and never run.
 *
 * `look` numbers the things a person could act on and leaves each its number as an attribute, so the next command can say
 * "12" instead of describing the element again. The numbers hold until the page is looked at again.
 */

const REF = 'data-hw-ref'

const HELPERS = `
  const styleOf = el => (el.ownerDocument === document ? getComputedStyle(el) : ((el.ownerDocument && el.ownerDocument.defaultView && el.ownerDocument.defaultView.getComputedStyle) ? el.ownerDocument.defaultView.getComputedStyle(el) : getComputedStyle(el)));
  const visible = el => { const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false; const s = styleOf(el); return s.visibility !== 'hidden' && s.display !== 'none' };
  const isSecretField = el => { if (!el || el.tagName !== 'INPUT') return false; if (el.hasAttribute('data-hw-secret')) return true; const t = (el.type || '').toLowerCase(); if (t === 'password') return true; const ac = (el.getAttribute('autocomplete') || '').toLowerCase(); const n = ((el.name || '') + ' ' + (el.id || '')).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase(); if (/(password|cc-number|cc-csc|cvv|cvc)/.test(ac) || /password|passwd|passcode|(^|[^a-z])(pass|pwd|pw|cvv|cvc|card.?num(ber)?|cc.?num(ber)?)($|[^a-z])/.test(n)) return true; const masked = styleOf(el).webkitTextSecurity; return !!masked && masked !== 'none'; };
  const short = (text, max) => { const t = String(text || '').replace(/\\s+/g, ' ').trim(); return t.length > max ? t.slice(0, max - 1) + '…' : t };
  const walkRoots = (root, visit) => { const stack = [root]; const seen = new Set(); while (stack.length) { const cur = stack.pop(); if (!cur || seen.has(cur)) continue; seen.add(cur); visit(cur); const els = cur.querySelectorAll ? cur.querySelectorAll('*') : []; for (let i = els.length - 1; i >= 0; i -= 1) { const el = els[i]; if (el.shadowRoot) stack.push(el.shadowRoot); if (el.tagName === 'IFRAME') { try { if (el.contentDocument) stack.push(el.contentDocument); } catch (e) {} } } } };
  const queryAllDeep = (selector, root = document) => { const out = []; walkRoots(root, r => { if (r.querySelectorAll) for (const el of r.querySelectorAll(selector)) out.push(el); }); return out; };
  const queryOneDeep = (selector, root = document) => { let hit = null; walkRoots(root, r => { if (!hit && r.querySelector) hit = r.querySelector(selector); }); return hit; };
  const hasDeepSubtree = root => { if (!root || !root.querySelectorAll) return false; for (const el of root.querySelectorAll('*')) { if (el.shadowRoot) return true; if (el.tagName === 'IFRAME') { try { if (el.contentDocument && el.contentDocument.body) return true; } catch (e) {} } } return false; };
  const textDeep = root => { if (!root) return ''; if (!hasDeepSubtree(root)) return typeof root.innerText === 'string' ? root.innerText : (root.textContent || ''); const parts = []; const SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1 }; const BLOCK = { DIV: 1, P: 1, LI: 1, TR: 1, SECTION: 1, ARTICLE: 1, HEADER: 1, FOOTER: 1, MAIN: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, BR: 1 }; const walk = n => { if (!n) return; if (n.nodeType === 3) { const s = String(n.nodeValue || '').replace(/\\s+/g, ' '); if (s.trim()) parts.push(s.trim()); return; } if (n.nodeType === 11) { for (const c of n.childNodes) walk(c); return; } if (n.nodeType !== 1) return; if (SKIP[n.tagName]) return; const st = styleOf(n); if (st.display === 'none' || st.visibility === 'hidden') return; if (n.tagName === 'BR') { parts.push('\\n'); return; } if (n.shadowRoot) walk(n.shadowRoot); if (n.tagName === 'IFRAME') { try { if (n.contentDocument && n.contentDocument.body) walk(n.contentDocument.body); } catch (e) {} } for (const c of n.childNodes) walk(c); if (BLOCK[n.tagName]) parts.push('\\n'); }; walk(root); return parts.join(' ').replace(/ *\\n */g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim(); };
  const nameOf = el => short(el.getAttribute('aria-label') || (el.labels && el.labels[0] && (el.labels[0].innerText || el.labels[0].textContent)) || (el.tagName === 'SELECT' ? '' : (el.innerText || el.textContent)) || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || el.getAttribute('name') || (isSecretField(el) ? '' : el.value) || '', 90);
  const roleOf = el => { const tag = el.tagName.toLowerCase(); const type = (el.getAttribute('type') || '').toLowerCase(); return el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'button' || type === 'submit' || type === 'button' ? 'button' : tag === 'select' ? 'select' : tag === 'textarea' || el.isContentEditable ? 'textbox' : tag === 'input' ? (type === 'password' ? 'password' : type === 'checkbox' || type === 'radio' ? type : 'textbox') : tag) };
  const press = el => { el.scrollIntoView({ block: 'center', inline: 'nearest' }); const win = (el.ownerDocument && el.ownerDocument.defaultView) || window; const r = el.getBoundingClientRect(); const at = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 }; for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) { const Ctor = type.startsWith('pointer') ? (win.PointerEvent || PointerEvent) : (win.MouseEvent || MouseEvent); try { el.dispatchEvent(new Ctor(type, { ...at, view: win })); } catch (e) { el.dispatchEvent(new Ctor(type, at)); } } el.click() };
  const typeInto = (el, text, replace) => { const doc = el.ownerDocument || document; const win = doc.defaultView || window; el.focus(); const sel = win.getSelection(); const range = doc.createRange(); range.selectNodeContents(el); if (!replace) range.collapse(false); sel.removeAllRanges(); sel.addRange(range); if (!doc.execCommand('insertText', false, text)) { el.textContent = (replace ? '' : el.textContent) + text; el.dispatchEvent(new (win.InputEvent || InputEvent)('input', { bubbles: true, inputType: 'insertText', data: text })) } };
  const setValue = (el, text) => { const win = (el.ownerDocument && el.ownerDocument.defaultView) || window; el.focus(); if (el.isContentEditable) typeInto(el, text, true); else { const proto = el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? win.HTMLSelectElement.prototype : win.HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text); el.dispatchEvent(new (win.Event || Event)('input', { bubbles: true })); el.dispatchEvent(new (win.Event || Event)('change', { bubbles: true })) } };
  const byRef = ref => queryOneDeep('[${REF}="' + String(ref).replace(/[^0-9]/g, '') + '"]');
`

const ACTIONABLE = 'a[href],button,input:not([type=hidden]),textarea,select,summary,[contenteditable=""],[contenteditable=true],[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=radio],[role=switch],[role=textbox],[role=combobox],[role=treeitem],[role=row][tabindex],[onclick],[tabindex="0"]'

/** The page as a short list of what can be acted on: `{n, role, name, value?, href?, state?}`, what is in view first.
 *  Traverses open Shadow DOM and accessible same-origin iframes. Optional `filter` and `inViewOnly` cut token output on dense SPAs. */
export const lookScript = (max = 120, opts: { filter?: string; inViewOnly?: boolean } = {}) => `(() => {${HELPERS}
  queryAllDeep('[${REF}]').forEach(el => el.removeAttribute('${REF}'));
  const all = queryAllDeep(${JSON.stringify(ACTIONABLE)}).filter(el => visible(el) && !el.disabled);
  const inView = el => { const win = (el.ownerDocument && el.ownerDocument.defaultView) || window; const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < win.innerHeight };
  const inViewOnly = ${opts.inViewOnly ? 'true' : 'false'};
  const needle = ${JSON.stringify((opts.filter ?? '').trim().toLowerCase())};
  const ordered = inViewOnly ? all.filter(inView) : [...all.filter(inView), ...all.filter(el => !inView(el))];
  const seen = new Set(); const items = []; let matched = 0;
  for (const el of ordered) {
    const role = roleOf(el); const name = nameOf(el);
    if (!name && role !== 'textbox' && role !== 'select') continue;
    const rawHref = role === 'link' ? (el.getAttribute('href') || '') : '';
    const href = rawHref && !rawHref.startsWith('javascript:') ? short(rawHref.split('?')[0], 80) : '';
    if (needle && !(name.toLowerCase().includes(needle) || role.toLowerCase().includes(needle) || href.toLowerCase().includes(needle))) continue;
    const key = role + '|' + name + '|' + rawHref;
    if (seen.has(key) && role === 'link') continue;
    seen.add(key);
    matched += 1;
    if (items.length >= ${max}) continue;
    const n = items.length + 1; el.setAttribute('${REF}', String(n));
    const item = { n, role, name };
    if (role === 'password') { item.value = el.value ? '[redacted]' : '' }
    else if (role === 'textbox' || role === 'select') { const value = isSecretField(el) ? (el.value ? '[redacted]' : '') : short(el.isContentEditable ? (el.innerText || el.textContent) : el.value, 60); if (value && value !== name) item.value = value }
    if (role === 'checkbox' || role === 'radio' || role === 'switch') item.value = (el.checked || el.getAttribute('aria-checked') === 'true') ? 'on' : 'off';
    if (el.getAttribute('aria-expanded') === 'true') item.state = 'open';
    else if (el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-current') === 'page') item.state = 'selected';
    else if (el.getAttribute('aria-pressed') === 'true') item.state = 'pressed';
    if (href) item.href = href;
    if (!inView(el)) item.below = true;
    items.push(item);
  }
  return { title: document.title, url: location.href.split('?')[0], items, more: Math.max(0, matched - items.length) };
})()`

/** One-shot token-efficient page snapshot: main-content text excerpt (including open Shadow DOM & same-origin iframes) +
 *  numbered in-view interactive elements (`data-hw-ref`), replacing separate `canvas read` + `canvas look` calls on dense dashboards. */
export const snapScript = (maxItems = 35, maxText = 2000) => `(() => {${HELPERS}
  queryAllDeep('[${REF}]').forEach(el => el.removeAttribute('${REF}'));
  const mainEl = queryOneDeep('main, [role="main"], article') || document.body;
  const rawText = textDeep(mainEl) || textDeep(document.body);
  const cleanText = String(rawText).replace(/\\n{3,}/g, '\\n\\n').trim();
  const text = cleanText.slice(0, ${maxText});
  const all = queryAllDeep(${JSON.stringify(ACTIONABLE)}).filter(el => visible(el) && !el.disabled);
  const inView = el => { const win = (el.ownerDocument && el.ownerDocument.defaultView) || window; const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < win.innerHeight };
  const ordered = all.filter(inView);
  const seen = new Set(); const items = []; let matched = 0;
  for (const el of ordered) {
    const role = roleOf(el); const name = nameOf(el);
    if (!name && role !== 'textbox' && role !== 'select') continue;
    const rawHref = role === 'link' ? (el.getAttribute('href') || '') : '';
    const key = role + '|' + name + '|' + rawHref;
    if (seen.has(key) && role === 'link') continue;
    seen.add(key);
    matched += 1;
    if (items.length >= ${maxItems}) continue;
    const n = items.length + 1; el.setAttribute('${REF}', String(n));
    const item = { n, role, name };
    if (role === 'password') { item.value = el.value ? '[redacted]' : '' }
    else if (role === 'textbox' || role === 'select') { const value = isSecretField(el) ? (el.value ? '[redacted]' : '') : short(el.isContentEditable ? (el.innerText || el.textContent) : el.value, 60); if (value && value !== name) item.value = value }
    if (role === 'checkbox' || role === 'radio' || role === 'switch') item.value = (el.checked || el.getAttribute('aria-checked') === 'true') ? 'on' : 'off';
    if (el.getAttribute('aria-expanded') === 'true') item.state = 'open';
    else if (el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-current') === 'page') item.state = 'selected';
    else if (el.getAttribute('aria-pressed') === 'true') item.state = 'pressed';
    items.push(item);
  }
  return { title: document.title, url: location.href.split('?')[0], text, textTruncated: cleanText.length > ${maxText}, textLength: cleanText.length, items, more: Math.max(0, matched - items.length) };
})()`

/** Finds one element by its number from `look`, by a CSS selector, or by the text a person would read on it (across open Shadow DOM & same-origin iframes). */
const FIND = `
  const find = target => {
    if (target.ref) return byRef(target.ref);
    if (target.selector) return queryAllDeep(target.selector).filter(visible)[0] || null;
    const wanted = String(target.text || '').trim().toLowerCase(); if (!wanted) return null;
    const pool = queryAllDeep(${JSON.stringify(ACTIONABLE + ',label,tr,li,div[aria-label]')}).filter(el => visible(el) && nameOf(el));
    return pool.find(el => nameOf(el).toLowerCase() === wanted) || pool.find(el => nameOf(el).toLowerCase().includes(wanted)) || null;
  };
  const sample = () => queryAllDeep(${JSON.stringify(ACTIONABLE)}).filter(el => visible(el) && nameOf(el)).slice(0, 14).map(el => nameOf(el));
`

type Target = { ref?: string; selector?: string; text?: string }

export const clickScript = (target: Target) => `(() => {${HELPERS}${FIND}
  const el = find(${JSON.stringify(target)});
  if (!el) return { done: false, why: 'nothing on the page matches', sample: sample() };
  const name = nameOf(el); press(el);
  return { done: true, clicked: name || roleOf(el) };
})()`

/** A field found by number, selector, or the words on or beside it (label, placeholder, aria-label). */
export const fillScript = (target: Target, text: string, submit: boolean) => `(() => {${HELPERS}${FIND}
  const target = ${JSON.stringify(target)};
  const fields = queryAllDeep('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button]),textarea,select,[contenteditable=""],[contenteditable=true],[role=textbox],[role=combobox]').filter(visible);
  let el = target.ref || target.selector ? find(target) : null;
  if (!el && target.text) { const wanted = String(target.text).trim().toLowerCase(); el = fields.find(f => nameOf(f).toLowerCase() === wanted) || fields.find(f => nameOf(f).toLowerCase().includes(wanted)) || null }
  if (!el && !target.ref && !target.selector && !target.text) el = fields.includes(document.activeElement) ? document.activeElement : fields[0] || null;
  if (!el) return { done: false, why: 'no field matches', sample: fields.slice(0, 14).map(f => nameOf(f) || roleOf(f)) };
  if (el.tagName === 'SELECT') {
    const wanted = ${JSON.stringify(text)}.trim().toLowerCase();
    const option = [...el.options].find(o => o.text.trim().toLowerCase() === wanted || o.value.toLowerCase() === wanted) || [...el.options].find(o => o.text.trim().toLowerCase().includes(wanted));
    if (!option) return { done: false, why: 'no such option', sample: [...el.options].slice(0, 20).map(o => o.text.trim()) };
    setValue(el, option.value); return { done: true, filled: nameOf(el) || 'select', value: option.text.trim() };
  }
  el.scrollIntoView({ block: 'center' }); setValue(el, ${JSON.stringify(text)});
  let submitted = false;
  if (${submit ? 'true' : 'false'}) {
    const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
    const key = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
    const go = el.dispatchEvent(new (win.KeyboardEvent || KeyboardEvent)('keydown', key)); el.dispatchEvent(new (win.KeyboardEvent || KeyboardEvent)('keypress', key)); el.dispatchEvent(new (win.KeyboardEvent || KeyboardEvent)('keyup', key));
    if (go && el.form) { if (el.form.requestSubmit) el.form.requestSubmit(); else el.form.submit() }
    submitted = true;
  }
  return { done: true, filled: nameOf(el) || roleOf(el), submitted };
})()`

export const scrollScript = (to: string) => `(() => {
  const to = ${JSON.stringify(to)};
  if (to === 'top') window.scrollTo(0, 0); else if (to === 'bottom') window.scrollTo(0, document.documentElement.scrollHeight); else window.scrollBy(0, Number(to) || Math.round(innerHeight * 0.85));
  return { done: true, y: Math.round(scrollY), of: Math.max(0, Math.round(document.documentElement.scrollHeight - innerHeight)) };
})()`

export const TEXT_SCRIPT = `(() => {${HELPERS} return textDeep(document.body); })()`
export const hasTextScript = (text: string) => `(() => {${HELPERS} return textDeep(document.body).toLowerCase().includes(${JSON.stringify(text.toLowerCase())}); })()`

/** Runs an expression Hermes wrote and returns what it gives back as JSON text, capped. Refuses execution whenever any secret input holds a non-empty value (including inside open Shadow DOM & same-origin iframes) so deferred timers can never exfiltrate a typed or DPAPI-filled secret (A9). */
export const evalScript = (code: string) => `(async () => {${HELPERS}
  if (queryAllDeep('input').some(el => isSecretField(el) && el.value)) {
    return { done: false, why: 'js is refused on a page with a filled password or secret field' };
  }
  try {
    const value = await (0, eval)(${JSON.stringify(code)});
    const text = typeof value === 'string' ? value : JSON.stringify(value === undefined ? null : value, null, 1);
    return { done: true, value: String(text).slice(0, 20000) };
  } catch (error) {
    return { done: false, why: String(error && error.message || error) };
  }
})()`

/** The same without `eval`, for a page whose own policy forbids it (GitHub, most dashboards): the code is part of the script
 *  text, read as one expression or as statements (which give a value only through `return`). Refused whenever any secret field holds a value. */
export const inlineEvalScript = (code: string, form: 'expression' | 'statements') => `(async () => {${HELPERS}
  if (queryAllDeep('input').some(el => isSecretField(el) && el.value)) {
    return { done: false, why: 'js is refused on a page with a filled password or secret field' };
  }
  try {
    const value = await (async () => ${form === 'expression' ? `(\n${code}\n)` : `{\n${code}\n}`})();
    const text = typeof value === 'string' ? value : JSON.stringify(value === undefined ? null : value, null, 1);
    return { done: true, value: String(text).slice(0, 20000) };
  } catch (error) {
    return { done: false, why: String(error && error.message || error) };
  }
})()`

/** Whether a page refused `eval` by its content security policy (the answer of `evalScript` or `consoleScript`). */
export const evalRefused = (why: unknown): boolean => /Content Security Policy|unsafe-eval/i.test(String(why ?? ''))

/** Runs Hermes's code in a page: with `eval` where the page allows it (a list of statements then gives its last value, as
 *  before), and as part of the script where the page's policy forbids `eval`. `run` executes one script in the page. */
export async function runPageCode(run: (script: string) => Promise<any>, code: string): Promise<Record<string, unknown>> {
  const first = await run(evalScript(code))
  if (first?.done !== false || !evalRefused(first.why)) return first
  try { return await run(inlineEvalScript(code, 'expression')) } catch { /* not one expression: read it as statements */ }
  try {
    const out = await run(inlineEvalScript(code, 'statements'))
    return out?.done && out.value === 'null' ? { ...out, value: 'null (this page forbids eval, so a list of statements gives a value only through `return`)' } : out
  } catch (error) { return { done: false, why: String((error as Error)?.message ?? error) } }
}

const KEY_VALUES: Record<string, string> = { Space: ' ', Up: 'ArrowUp', Down: 'ArrowDown', Left: 'ArrowLeft', Right: 'ArrowRight' }

/** A key press made in the page (a real key needs the keyboard, which belongs to the user). Pages that listen for keys hear it;
 *  Enter in a form field also submits the form, as the real key would. What a real key does by itself (typing a letter,
 *  moving to the next field) does not happen: `fill`, `insert` and `click` are for that. */
export const keyScript = (keyCode: string, modifiers: string[]) => `(() => {
  const el = document.activeElement || document.body;
  const init = { key: ${JSON.stringify(KEY_VALUES[keyCode] ?? (keyCode.length === 1 ? keyCode.toLowerCase() : keyCode))}, code: ${JSON.stringify(keyCode.length === 1 ? `Key${keyCode}` : keyCode)}, bubbles: true, cancelable: true, ctrlKey: ${modifiers.includes('control')}, shiftKey: ${modifiers.includes('shift')}, altKey: ${modifiers.includes('alt')} };
  const go = el.dispatchEvent(new KeyboardEvent('keydown', init)); el.dispatchEvent(new KeyboardEvent('keyup', init));
  if (go && init.key === 'Enter' && el.form) { if (el.form.requestSubmit) el.form.requestSubmit(); else el.form.submit() }
  return { done: true };
})()`

/** Text put in at the caret of the focused field by the page itself. */
export const insertScript = (text: string) => `(() => {${HELPERS}
  const el = document.activeElement;
  if (!el || !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el.isContentEditable)) return { done: false, why: 'no field holds the caret; fill a field instead (canvas fill)' };
  if (el.isContentEditable) typeInto(el, ${JSON.stringify(text)}, false);
  else { const at = el.selectionStart ?? el.value.length; setValue(el, el.value.slice(0, at) + ${JSON.stringify(text)} + el.value.slice(el.selectionEnd ?? at)); try { el.setSelectionRange(at + ${JSON.stringify(text)}.length, at + ${JSON.stringify(text)}.length) } catch (e) {} }
  return { done: true };
})()`

/** Paints numbered click badges beside the `[data-hw-ref]` elements tagged by `lookScript` inside a closed Shadow DOM overlay. */
export const showNumbersScript = (max = 48): string => `(() => {
  const existing = document.getElementById('hw-voice-numbers-host');
  if (existing) existing.remove();
  const list = [...document.querySelectorAll('[data-hw-ref]')]
    .map(el => ({ el, ref: Number(el.getAttribute('data-hw-ref')) }))
    .filter(item => Number.isFinite(item.ref) && item.ref > 0)
    .sort((a, b) => a.ref - b.ref);
  if (!list.length) return { shown: 0 };
  const host = document.createElement('div');
  host.id = 'hw-voice-numbers-host';
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;';
  const root = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = '.b{position:fixed;min-width:20px;height:20px;padding:0 5px;border-radius:6px;background:rgba(24,23,21,0.92);color:#e7ba73;border:1px solid rgba(231,186,115,0.75);font:600 12px/18px ui-monospace,Consolas,monospace;text-align:center;box-shadow:0 2px 6px rgba(0,0,0,0.45);transform:translate(-50%,-50%);}'; // design-check-ignore
  root.appendChild(style);
  let shown = 0;
  const placed = [];
  for (const { el, ref } of list) {
    if (shown >= ${max}) break;
    if (!el || !el.isConnected) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) continue;
    const x = Math.max(14, Math.min(innerWidth - 14, Math.round(r.left + Math.min(r.width / 2, 12))));
    const y = Math.max(14, Math.min(innerHeight - 14, Math.round(r.top + Math.min(r.height / 2, 10))));
    if (placed.some(p => Math.abs(p.x - x) < 22 && Math.abs(p.y - y) < 20)) continue;
    placed.push({ x, y });
    const badge = document.createElement('span');
    badge.className = 'b';
    badge.textContent = String(ref);
    badge.style.left = x + 'px';
    badge.style.top = y + 'px';
    root.appendChild(badge);
    shown++;
  }
  if (shown > 0) document.documentElement.appendChild(host);
  return { shown };
})()`

/** Removes the numbered click badge overlay painted by `showNumbersScript`. */
export const hideNumbersScript = (): string => `(() => {
  const host = document.getElementById('hw-voice-numbers-host');
  if (host) host.remove();
  return { hidden: true };
})()`

/** Types verbatim text into whichever editable non-secret element currently holds focus inside the guest page. */
export const typeFocusedScript = (value: string): string => `(() => {${HELPERS}
  const text = ${JSON.stringify(value)};
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
  if (!el || !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el.isContentEditable)) return { done: false, why: 'no editable field has focus' };
  if (el instanceof HTMLInputElement && isSecretField(el)) return { done: false, why: 'refused on secret field' };
  if (el.isContentEditable) typeInto(el, text, false);
  else {
    const at = el.selectionStart ?? el.value.length;
    setValue(el, el.value.slice(0, at) + text + el.value.slice(el.selectionEnd ?? at));
    try { el.setSelectionRange(at + text.length, at + text.length); } catch (e) {}
  }
  return { done: true, chars: text.length };
})()`
