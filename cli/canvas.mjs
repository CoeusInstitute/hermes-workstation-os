#!/usr/bin/env node
// canvas: Hermes's direct line to the canvas of the Hermes Workstation (the tabs in the middle of the window).
// One command per step, plain text back. It talks to the window's tab bridge on 127.0.0.1; the window enforces who may
// do what (src/shared/canvasPilot.ts). No dependencies: Node's own fetch and fs.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const PROTOCOL = 2
const HELP = `canvas: drive the tabs of the Hermes Workstation canvas. One step per command; chain steps with &&.

  canvas                         what is open (same as: canvas tabs)
  canvas open <what> [--new] [--bg] [--profile work|personal]
                                 <what> is an address (github.com/x), a file path, outlook, gmail, gmail-work, terminal,
                                 artifacts, project, kanban[:board], capabilities, memory, memory-wiki, security, obsidian or graph.
                                 --bg opens it behind the tab in view; --new opens another tab even if it is open.
                                 --profile picks Work or Personal browser session.
  canvas show <tab>              bring a tab to the front        canvas close <tab>
  canvas snap [--max N] [--text N]   compact 1-call snapshot: URL, title, main text excerpt + numbered in-view controls
  canvas read [--max N] [--from N]   read page, editor, PPTX slides/notes, XLSX/CSV sheets, DOCX, ZIP or media/PDF metadata; terminal reads tail
  canvas look [--max N] [--filter text] [--view]   what can be clicked or filled on a page, numbered
  canvas click <number|text> [--css <selector>]
  canvas fill <number|label> <text> [--enter] [--css <selector>]     (a <select> takes the option's text)
  canvas key <Enter|Tab|Escape|Ctrl+A|...>      canvas insert <text>   (types at the caret)
  canvas scroll [pixels|top|bottom]
  canvas go <address>   canvas back   canvas forward   canvas reload
  canvas wait [text] [--ms N]    until the text is on the page, or the page has loaded
  canvas js <expression>         run JavaScript in the page and print what it returns
  canvas annotate <number|text> [label] [--css <selector>]   mark an element on the page (also: hold, remove, clear)
  canvas shot                    a picture of the page in view, as a PNG path (look at it with vision_analyze)
  canvas run <command> [--wait ms]   in the PowerShell tab       canvas type <text>   (raw keys, \\r is Enter)
  canvas save                    save a text file tab that has unsaved edits
  canvas sites                   sites used in this browser (cookies held, login saved)
  canvas login <site>            fill a saved login on the page (the password never comes to you)
  canvas bookmarks               how many bookmarks the browser holds, and its top level (--json: the whole tree)
  canvas bookmarks import <file> --replace | --add
                                 <file> is the HTML file a browser exports. --replace makes it the whole bookmark list, organised as
                                 in the file; --add keeps the existing bookmarks and puts these in a folder named Imported.
  canvas files                   files in this session's floating Session Files panel (user uploaded and generated)
  canvas explorer [state]        the file explorer window: its folder, rows and what the user has selected
  canvas explorer open [folder] [--new]      search <query> [--in <folder>]      select <name>...
                                 search looks through all subfolders: words, *.pdf, type:image, size:>10mb, modified:7d, -word
  canvas explorer propose <file.json>   changes to files for the user to approve, line by line, in the window:
                                 { "why": "...", "changes": [{ "kind": "move|copy|trash|folder", "from": "C:/a", "to": "C:/b/a" }] }
                                 Nothing changes until applied; explorer state says what the user answered
  canvas kanban <op> [args]      drive the live Kanban tab view: board <slug>, focus <task_id>|--clear,
                                 filter [--assignee X] [--tenant Y] [--search Z] [--active] [--archived] [--sort S] [--clear],
                                 refresh, or new [triage|todo|scheduled|ready]. It changes what is on screen; cards change
                                 through \`hermes kanban\`. A board, card, agent or sort that does not exist is an error

  -t <tab>   act on that tab: its number from "canvas tabs", or its id. Without it: the tab in view for the conversation
             open in the window; for any other session, the tab it last opened or used.
  --json     print the bridge's answer as JSON.       --plan   print the request instead of sending it.
  --         ends the options: what follows is text (canvas run -- ls -t). Put global flags BEFORE free text:
             canvas -t 2 --json fill "Search" "query" --enter; canvas -t 2 js 'document.title'.
             run, type, insert, js and fill read only their own options (--wait, --enter, --css) after text begins.

  UI only    Inspect & Annotate stages user comments plus crops; Record browser workflow saves JSON and stages /learn.
             Neither sends automatically. canvas annotate is separate agent highlighting; there is no canvas record verb.
  Tab kinds  web/mail and HTML page files accept page actions; text & CSV/TSV files read/save; PPTX, XLSX, DOCX, ZIP,
             image, video, audio & PDF open natively in canvas tabs and report content/metadata on read; terminals read/run/type.
             Built-in workspace/plugin tabs open/show only, with a status stub on read; Settings is hidden, chat not driven.
  Profiles   CANVAS_PROFILE=packaged or dev selects the app. Default tries live bridge files newest first.
             Keep HERMES_SESSION_ID intact; background callers use their own tabs. Scheduled runs cannot use canvas.
  Guidance   skill workstation-canvas routes to small task references; developer contracts: docs/areas/tabs-bridge.md.
`

const fail = (message, code = 1) => { process.stderr.write(`canvas: ${message}\n`); process.exit(code) }

/** Splits the command line into words and options. Options with a value: -t, --max, --from, --ms, --wait, --css.
 *  Commands that take free text (run, type, insert, js, fill) read only their own options once the text has begun, so
 *  `canvas run ls -t` types "ls -t" and `canvas js x -h` is not the help; `--` ends the options for any command. */
function parse(argv) {
  const words = []
  const options = {}
  const valued = { '-t': 'tab', '--tab': 'tab', '--max': 'max', '--from': 'from', '--ms': 'ms', '--wait': 'wait', '--css': 'css', '--profile': 'profile', '--filter': 'filter', '--text': 'textLimit', '--assignee': 'assignee', '--tenant': 'tenant', '--search': 'search', '--sort': 'sort', '--in': 'in' }
  const flags = { '--new': 'new', '--bg': 'bg', '--enter': 'enter', '--json': 'json', '--plan': 'plan', '--help': 'help', '-h': 'help', '--replace': 'replace', '--add': 'add', '--view': 'view', '--active': 'active', '--archived': 'archived', '--clear': 'clear' }
  const ownOptions = { run: ['--wait'], type: [], insert: [], js: [], fill: ['--enter', '--css'] }
  const has = (table, key) => Object.hasOwn(table, key)
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--') { words.push(...argv.slice(i + 1)); break }
    if (words.length > 1 && has(ownOptions, words[0]) && !ownOptions[words[0]].includes(arg)) words.push(arg)
    else if (has(valued, arg)) { if (i + 1 >= argv.length) fail(`${arg} needs a value`); options[valued[arg]] = argv[i += 1] }
    else if (has(flags, arg)) options[flags[arg]] = true
    else words.push(arg)
  }
  return { words, options }
}

/** What "open" was given: a mailbox, a terminal, a file on disk, or an address. */
function openBody(given, options) {
  // A bash path (/c/Users/...) is the same file as C:/Users/...; without this it would be taken for a path on the current drive.
  const what = given.replace(/^\/([A-Za-z])\//, '$1:/')
  const rawProf = typeof options.profile === 'string' ? options.profile.toLowerCase() : undefined
  if (rawProf && rawProf !== 'work' && rawProf !== 'personal') fail('--profile must be work or personal')
  const extra = { ...(options.new ? { new: true } : {}), ...(options.bg ? { background: true } : {}), ...(rawProf ? { profile: rawProf } : {}) }
  const low = what.toLowerCase()
  if (low === 'outlook' || low === 'gmail' || low === 'gmail-work') return { kind: 'mail', account: low, ...extra }
  if (low === 'terminal' || low === 'powershell') return { kind: 'terminal', ...extra }
  if (low === 'artifacts') return { kind: 'artifacts', ...extra }
  if (low === 'project') return { kind: 'project', ...extra }
  if (low === 'kanban' || low.startsWith('kanban:')) {
    const board = low.includes(':') ? what.slice(what.indexOf(':') + 1).trim() : undefined
    return { kind: 'kanban', ...(board ? { board } : {}), ...extra }
  }
  if (low === 'chat') fail('a conversation is opened beside the right column by the user, not over the bridge')
  if (low === 'capabilities' || low.startsWith('capabilities:')) {
    const section = low.includes(':') ? low.split(':')[1] : undefined
    return { kind: 'capabilities', ...(section ? { section } : {}), ...extra }
  }
  if (low === 'memory' || low === 'memory-wiki' || low === 'security' || low === 'obsidian') return { kind: 'plugin', pluginId: low, ...extra }
  if (low === 'graph') return { kind: 'graph', ...extra }
  if (/^[\\/]{2}/.test(what)) fail('only local files can be opened in the canvas (network UNC paths are not supported)')
  const looksLikePath = /^[A-Za-z]:[\\/]/.test(what) || /^[.~]?[\\/]/.test(what)
  if (looksLikePath || (!/^[a-z]+:\/\//i.test(what) && existsSync(what))) {
    const path = resolve(what.replace(/^~(?=[\\/])/, process.env.USERPROFILE ?? '~'))
    if (/^[\\/]{2}/.test(path)) fail('only local files can be opened in the canvas (network UNC paths are not supported)')
    if (!existsSync(path)) fail(`there is no file ${path}`)
    if (statSync(path).isDirectory()) fail(`${path} is a folder; canvas explorer open "${path}" shows it in the file explorer`)
    return { kind: 'file', path: path.replace(/\\/g, '/'), ...extra }
  }
  return { kind: 'web', url: /^[a-z]+:\/\//i.test(what) ? what : `https://${what}`, ...extra }
}

/** The request a command line means: which bridge action, and its body. */
function plan(words, options) {
  const [command = 'tabs', ...rest] = words
  const tab = options.tab !== undefined ? { tab: options.tab } : {}
  const need = (value, what) => { if (value === undefined || value === '') fail(`${command} needs ${what}; canvas --help`); return value }
  const numOpt = (raw, flag) => {
    const n = Number(raw)
    if (!Number.isFinite(n) || n < 0) fail(`--${flag} must be a non-negative number`)
    return n
  }
  const numbered = value => (/^\d{1,3}$/.test(value) ? { ref: value } : { text: value })
  const act = body => ({ action: 'act', body: { ...tab, ...body } })
  switch (command) {
    case 'tabs': case 'state': return { action: 'state', body: {} }
    case 'open': return { action: 'open', body: openBody(need(rest[0], 'an address, a file path, outlook, gmail or terminal'), options) }
    case 'show': return { action: 'activate', body: { tab: need(rest[0] ?? options.tab, 'a tab number') } }
    case 'close': return { action: 'close', body: { tab: need(rest[0] ?? options.tab, 'a tab number') } }
    case 'read': return { action: 'read', body: { ...tab, ...(options.max !== undefined ? { max: numOpt(options.max, 'max') } : {}), ...(options.from !== undefined ? { from: numOpt(options.from, 'from') } : {}) } }
    case 'snap': return act({ action: 'snap', ...(options.max !== undefined ? { max: numOpt(options.max, 'max') } : {}), ...(options.textLimit !== undefined ? { textLimit: numOpt(options.textLimit, 'text-limit') } : {}) })
    case 'look': return act({ action: 'look', ...(options.max !== undefined ? { max: numOpt(options.max, 'max') } : {}), ...(options.filter ? { filter: options.filter } : {}), ...(options.view ? { inViewOnly: true } : {}) })
    case 'click': return act({ action: 'click', ...(options.css ? { selector: options.css } : numbered(need(rest.join(' '), 'a number from canvas look, or the text on the thing'))) })
    case 'fill': {
      // With --css the field is the selector and every word is the text; otherwise the first word names the field.
      const field = options.css ? { selector: options.css } : (/^\d{1,3}$/.test(need(rest[0], 'a field (number or label) and the text')) ? { ref: rest[0] } : { field: rest[0] })
      const text = (options.css ? rest : rest.slice(1)).join(' ')
      return act({ action: 'fill', ...field, text, ...(options.enter ? { enter: true } : {}) })
    }
    case 'key': return act({ action: 'key', key: need(rest[0], 'a key, for example Enter or Ctrl+A') })
    case 'insert': return act({ action: 'insert', text: need(rest.join(' '), 'the text to type') })
    case 'scroll': return act({ action: 'scroll', to: rest[0] ?? '' })
    case 'go': { const url = need(rest[0], 'an address'); return act({ action: 'go', url: /^[a-z]+:\/\//i.test(url) ? url : `https://${url}` }) }
    case 'back': case 'forward': case 'reload': case 'shot': case 'save': return act({ action: command })
    case 'wait': return act({ action: 'wait', ...(rest.length ? { text: rest.join(' ') } : {}), ...(options.ms !== undefined ? { ms: numOpt(options.ms, 'ms') } : {}) })
    case 'js': return act({ action: 'js', code: need(rest.join(' '), 'an expression') })
    case 'annotate': {
      const sub = (rest[0] ?? '').toLowerCase()
      if (sub === 'clear' || sub === 'hold') return act({ action: 'annotate', op: sub })
      if (sub === 'remove') {
        const target = options.css ? { selector: options.css } : numbered(need(rest.slice(1).join(' '), 'a number from canvas look, text, or --css'))
        return act({ action: 'annotate', op: 'remove', ...target })
      }
      const addRest = sub === 'add' ? rest.slice(1) : rest
      if (options.css) {
        const label = addRest.join(' ')
        return act({ action: 'annotate', op: 'add', selector: options.css, ...(label ? { label } : {}) })
      }
      const head = need(addRest[0], 'a number from canvas look, hold, clear, remove, or --css')
      const target = /^\d{1,3}$/.test(head) ? { ref: head } : { text: head }
      const label = addRest.slice(1).join(' ')
      return act({ action: 'annotate', op: 'add', ...target, ...(label ? { label } : {}) })
    }
    case 'run': return act({ action: 'run', command: need(rest.join(' '), 'a command'), ...(options.wait !== undefined ? { wait_ms: numOpt(options.wait, 'wait') } : {}) })
    case 'type': return act({ action: 'type', text: need(rest.join(' '), 'the keys to send').replace(/\\r/g, '\r').replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\x03/g, '\u0003') })
    case 'sites': return { action: 'sites', body: {} }
    case 'logins': return { action: 'logins', body: {} }
    case 'bookmarks': {
      if (rest[0] === undefined) return { action: 'bookmarks', body: {} }
      if (rest[0] !== 'import') fail('bookmarks takes nothing (it lists them), or: import <file> --replace | --add')
      if (Boolean(options.replace) === Boolean(options.add)) fail('say how: --replace (the file becomes the whole bookmark list) or --add (they go in a folder named Imported)')
      const path = resolve(need(rest[1], 'the HTML file a browser exported').replace(/^\/([A-Za-z])\//, '$1:/').replace(/^~(?=[\\/])/, process.env.USERPROFILE ?? '~'))
      if (!existsSync(path)) fail(`there is no file ${path}`)
      return { action: 'bookmarks', body: { path, mode: options.replace ? 'replace' : 'add' } }
    }
    case 'login': return { action: 'loginFill', body: { ...tab, login: need(rest[0], 'a saved login: its site or id (canvas sites lists them)') } }
    case 'files': return { action: 'files', body: {} }
    case 'explorer': {
      const [op = 'state', ...more] = rest
      const folder = given => { const path = resolve(given.replace(/^\/([A-Za-z])\//, '$1:/').replace(/^~(?=[\\/]|$)/, process.env.USERPROFILE ?? '~')); if (!existsSync(path) || !statSync(path).isDirectory()) fail(`there is no folder ${path}`); return path }
      const max = options.max !== undefined ? { max: numOpt(options.max, 'max') } : {}
      if (op === 'state') return { action: 'explorer', body: { op, ...max } }
      if (op === 'open') return { action: 'explorer', body: { op, path: more.length ? folder(more.join(' ')) : '', ...(options.new ? { new: true } : {}), ...max } }
      if (op === 'search') return { action: 'explorer', body: { op, query: need(more.join(' '), 'what to search for'), ...(options.in !== undefined ? { path: folder(options.in) } : {}), ...max } }
      if (op === 'select') { need(more[0], 'one or more names'); return { action: 'explorer', body: { op, names: more } } }
      if (op === 'propose') {
        const file = need(more[0], 'a JSON file: { "why": "...", "changes": [{ "kind": "move|copy|trash|folder", "from": "C:/...", "to": "C:/..." }] }')
        let given
        try { given = JSON.parse(readFileSync(file, 'utf8')) } catch (error) { fail(`${file} could not be read as JSON: ${error.message}`) }
        const changes = Array.isArray(given) ? given : given?.changes
        if (!Array.isArray(changes) || !changes.length) fail('the file needs a list of changes')
        const body = { op, why: String(given?.why ?? ''), changes }
        if (JSON.stringify(body).length > 60_000) fail('this proposal is too long for one go (60 KB); split it')
        return { action: 'explorer', body }
      }
      fail('explorer takes: state, open [folder] [--new], search <query> [--in <folder>], select <name>..., or propose <file.json>')
    }
    case 'kanban': {
      const op = (rest[0] ?? '').toLowerCase()
      if (op === 'board') return { action: 'kanban', body: { op: 'board', slug: need(rest[1], 'a board slug') } }
      if (op === 'focus') return { action: 'kanban', body: { op: 'focus', taskId: options.clear ? '' : need(rest[1], 'a task id (or --clear)') } }
      if (op === 'filter') {
        return {
          action: 'kanban',
          body: {
            op: 'filter',
            ...(options.clear ? { clear: true } : {}),
            ...(options.assignee !== undefined ? { assignee: options.assignee } : {}),
            ...(options.tenant !== undefined ? { tenant: options.tenant } : {}),
            ...(options.search !== undefined ? { search: options.search } : {}),
            ...(options.sort !== undefined ? { sort: options.sort } : {}),
            ...(options.active ? { active: true } : {}),
            ...(options.archived ? { archived: true } : {}),
          }
        }
      }
      if (op === 'refresh') return { action: 'kanban', body: { op: 'refresh' } }
      if (op === 'new') return { action: 'kanban', body: { op: 'new', ...(rest[1] ? { lane: rest[1] } : {}) } }
      fail('kanban takes: board <slug>, focus <task_id>|--clear, filter [...], refresh, or new [lane]')
    }
    default: fail(`unknown command ${command}; canvas --help`)
  }
}

/** The running window's bridge: its address and token, from the files the apps write into their profile folders. The newest
 *  is tried first; a file left behind by an app that was closed (nothing listens) is passed over for the next. */
async function bridge() {
  const roaming = process.env.APPDATA
  if (!roaming) fail('APPDATA is not set; the canvas lives in the Hermes Workstation on Windows', 3)
  const names = process.env.CANVAS_PROFILE === 'dev'
    ? ['hermes-workstation-os-dev']
    : process.env.CANVAS_PROFILE === 'packaged'
      ? ['hermes-workstation-os']
      : ['hermes-workstation-os', 'hermes-workstation-os-dev']
  const customDir = process.env.HERMES_WORKSTATION_DATA_DIR?.trim()
  if (customDir && !/^[a-z]:[\\/]/i.test(customDir)) fail('Use an absolute local OS data directory', 3)
  const dirs = customDir ? [customDir] : names.map(name => join(roaming, name))
  const found = dirs.map(dir => { try { return JSON.parse(readFileSync(join(dir, 'tabs-bridge.json'), 'utf8')) } catch { return null } }).filter(Boolean)
  if (!found.length) fail('the Hermes Workstation is not running, so there is no canvas. Deliver files with MEDIA: and use your other tools.', 3)
  for (const candidate of found.sort((a, b) => String(b.started).localeCompare(String(a.started)))) {
    // The token goes only to this machine's bridge over loopback; anything else in the file is ignored.
    if (typeof candidate.url !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(candidate.url)) continue
    // The app removes its file only on a clean quit: a dead pid is a crash or a kill, and its port may now be another program's.
    if (Number.isInteger(candidate.pid)) { try { process.kill(candidate.pid, 0) } catch (error) { if (error?.code !== 'EPERM') continue } }
    let own = false
    try {
      // Asked without the token first: the bridge's own refusal is the proof that this is it, and no other program is handed the token.
      const hello = await fetch(`${candidate.url}/state`, { signal: AbortSignal.timeout(3_000) })
      if (hello.status !== 401 || (await hello.json().catch(() => null))?.error !== 'unauthorized') continue
      own = true
      const probe = await fetch(`${candidate.url}/state`, { headers: { Authorization: `Bearer ${candidate.token}` }, signal: AbortSignal.timeout(3_000) })
      if (probe.status !== 401) return candidate // a refused token is an app that has since restarted
    } catch (error) { if (own && error?.name === 'TimeoutError') return candidate } // slow, but listening: the call below says what it says
  }
  return fail('the Hermes Workstation is not answering (it was closed, or is starting); there is no canvas right now', 3)
}

async function call(target, action, body) {
  const session = process.env.HERMES_SESSION_ID
  let response
  try {
    response = await fetch(`${target.url}/${action}`, {
      method: 'POST', signal: AbortSignal.timeout(25_000),
      headers: { Authorization: `Bearer ${target.token}`, 'Content-Type': 'application/json', ...(session ? { 'X-Hermes-Session': session } : {}) },
      body: JSON.stringify(body)
    })
  } catch (error) {
    fail(error?.name === 'TimeoutError' ? `the window did not answer ${action} in 25 s` : 'the Hermes Workstation is not answering (it was closed, or is starting); there is no canvas right now', 3)
  }
  const reply = await response.json().catch(() => null)
  if (!reply) fail(`the window sent an answer that is not JSON (HTTP ${response.status})`)
  if (!reply.ok) fail(reply.error ?? `refused (HTTP ${response.status})`)
  return reply.result ?? {}
}

const at = r => (r.url || r.title ? `  →  ${r.url ?? ''}${r.title ? ` "${r.title}"` : ''}${r.loading ? ' (still loading)' : ''}` : '')
const refused = r => { const sample = Array.isArray(r.sample) && r.sample.length ? `\n  on the page: ${r.sample.map(s => `"${s}"`).join(', ')}` : '; canvas look lists what is on the page'; fail(`${r.why ?? 'not done'}${sample}`) }

/** The bridge's answer as the few lines Hermes needs. */
function print(command, r) {
  const out = text => process.stdout.write(`${text}\n`)
  switch (command) {
    case 'tabs': case 'state': {
      if (r.protocol !== PROTOCOL) out(`(the window speaks an ${r.protocol ? 'other' : 'older'} version of the bridge; restart the Hermes Workstation if commands fail)`)
      out((r.tabs ?? []).filter(t => t.line).map(t => t.line).join('\n'))
      if (!r.foreground) out('(you are not the conversation open in the window: your tabs open in the background, and you work in tabs you opened)')
      return
    }
    case 'open': return out(`${r.opened ? 'opened' : 'already open:'} ${r.line ?? r.n}${r.behind ? '  (behind the tab in view)' : ''}`)
    case 'show': return out(`in view: ${r.line ?? r.n}`)
    case 'close': return out('closed')
    case 'read': {
      const head = r.kind === 'file' ? `[${r.n} file ${r.path}${r.dirty ? ', unsaved edits included' : ''}; ${r.shown}]` : r.kind === 'terminal' ? `[${r.n} terminal]` : `[${r.n} ${r.kind} ${r.url ?? ''}${r.title ? ` "${r.title}"` : ''}]`
      out(head); out(r.text ?? '')
      if (r.truncated) out(r.next ? `[more: canvas read --from ${r.next}  (${r.length} characters in all)]` : '[earlier lines left out]')
      return
    }
    case 'look': {
      out(`${r.title ?? ''}  ${r.url ?? ''}`)
      for (const item of r.items ?? []) out(`[${item.n}] ${item.role} "${item.name}"${item.state ? ` [${item.state}]` : ''}${item.value !== undefined ? ` = ${item.value}` : ''}${item.href ? `  → ${item.href}` : ''}${item.below ? '  (below)' : ''}`)
      if (r.more) out(`(${r.more} more; canvas scroll, then look again, or canvas look --max 300)`)
      return
    }
    case 'snap': {
      out(`${r.title ?? ''}  ${r.url ?? ''}${r.profile === 'personal' ? '  (personal)' : ''}`)
      if (r.text) {
        out(r.text)
        if (r.textTruncated) out(`[text truncated at ${r.text.length}/${r.textLength} chars; canvas read for full text]`)
      }
      if ((r.items ?? []).length) {
        out('--- controls ---')
        for (const item of r.items ?? []) out(`[${item.n}] ${item.role} "${item.name}"${item.state ? ` [${item.state}]` : ''}${item.value !== undefined ? ` = ${item.value}` : ''}`)
        if (r.more) out(`(${r.more} more in view; canvas look --filter <text> or --max 120)`)
      }
      return
    }
    case 'click': return r.done === false ? refused(r) : out(`clicked "${r.clicked}"${at(r)}`)
    case 'fill': return r.done === false ? refused(r) : out(`filled "${r.filled}"${r.value ? ` with "${r.value}"` : ''}${r.submitted ? ' and pressed Enter' : ''}${at(r)}`)
    case 'key': return out(`pressed ${r.pressed}${at(r)}`)
    case 'insert': return out(`typed ${r.inserted} characters`)
    case 'scroll': return out(`at ${r.y} of ${r.of}`)
    case 'go': case 'back': case 'forward': case 'reload': return r.done === false ? refused(r) : out(`${command === 'go' ? 'went' : command}${at(r)}`)
    case 'wait': return r.done === false ? refused(r) : out(`there after ${r.waited} ms${at(r)}`)
    case 'js': return r.done === false ? refused(r) : out(r.value ?? 'null')
    case 'annotate': return r.done === false ? refused(r) : out(r.cleared ? 'cleared all annotations' : r.held !== undefined ? `annotated ${r.held} visible elements` : r.removed !== undefined ? `removed ${r.removed} annotation(s) (${r.count} remaining)` : `annotated "${r.annotated}" (${r.count} active)`)
    case 'shot': return out(`${r.shot}  (${r.width} x ${r.height})`)
    case 'run': out(r.output ?? ''); return out(r.finished ? '[finished]' : '[still running, or waiting for input: canvas read for the rest, do not run it again]')
    case 'type': return out('typed')
    case 'save': return out(r.note ?? 'saved')
    case 'sites': {
      const saved = new Set((r.logins ?? []).map(login => String(login.site ?? '').replace(/^www\./, '')))
      for (const site of r.sites ?? []) {
        const cookieLabel = site.cookies ? (Array.isArray(site.profiles) && site.profiles.length ? `  cookies held (${site.profiles.join(', ')})` : '  cookies held') : ''
        out(`${site.host}${cookieLabel}${saved.has(site.host) ? '  login saved' : ''}`)
      }
      for (const login of r.logins ?? []) out(`login ${login.id}  ${login.site}  ${login.username ?? ''}`)
      if (!(r.sites ?? []).length && !(r.logins ?? []).length) out('no sites yet: nothing has been opened in this browser')
      return
    }
    case 'logins': for (const login of Array.isArray(r) ? r : []) out(`login ${login.id}  ${login.site}  ${login.username ?? ''}`); return
    case 'bookmarks': {
      if (r.imported) out(`imported ${r.imported.links} bookmarks in ${r.imported.folders} folders: ${r.mode === 'replace' ? `they replaced ${r.before.links} bookmarks in ${r.before.folders} folders` : 'added in the folder Imported'}`)
      out(`${r.links} bookmarks in ${r.folders} folders`)
      if ((r.top ?? []).length) out(`top level: ${r.top.join(', ')}`)
      return
    }
    case 'login': return out(`filled the login for ${r.site} as ${r.username}: ${r.user ? 'user name field filled' : 'no user name field found'}, ${r.passwords} password field${r.passwords === 1 ? '' : 's'} filled`)
    case 'files': {
      const uploaded = Array.isArray(r.uploaded) ? r.uploaded : []
      const generated = Array.isArray(r.generated) ? r.generated : []
      if (!uploaded.length && !generated.length) return out("no files in this session's files panel")
      if (uploaded.length) {
        out(`Uploaded (${uploaded.length}):`)
        uploaded.forEach((f, i) => out(`  ${i + 1}. ${f.name}  ${f.path}`))
      }
      if (generated.length) {
        out(`Generated (${generated.length}):`)
        generated.forEach((f, i) => out(`  ${i + 1}. ${f.name}  ${f.path}`))
      }
      return
    }
    case 'explorer': {
      const p = r.proposal
      const said = p ? `proposal: ${p.state}, ${p.changes} changes${p.done !== undefined ? `, ${p.done} done` : ''}${p.failed?.length ? `, ${p.failed.length} failed: ${p.failed.map(f => `${f.path} (${f.why})`).join('; ')}` : ''}` : ''
      if (r.waiting) { out(`waiting for the user in the explorer: ${r.sound} changes`); for (const l of r.left_out) out(`  left out: ${l.from ?? l.to}: ${l.why}`); return }
      if (!r.open) return out(['no explorer window is open', said].filter(Boolean).join('\n'))
      out(`${r.path}${r.query ? `  search "${r.query}"` : ''}${r.subfolders ? `  all subfolders, ${r.looked_at ?? 0} looked at${r.complete ? '' : ', not complete'}` : ''}  ${r.total} items${r.error ? `  ${r.error}` : ''}`)
      if (r.selected.length) out(`selected: ${r.selected.join(', ')}`)
      for (const e of r.items) out(`  ${e.path ?? e.name}  ${e.type}${e.size ? `, ${e.size}` : ''}, ${e.modified}`)
      if (r.total > r.items.length) out(`  and ${r.total - r.items.length} more (--max N)`)
      if (said) out(said)
      return
    }
    case 'kanban': return out(r.message ?? 'done')
    default: return out(JSON.stringify(r))
  }
}

const { words, options } = parse(process.argv.slice(2))
if (options.help || words[0] === 'help') { process.stdout.write(HELP); process.exit(0) }
const command = words[0] ?? 'tabs'
const request = plan(words, options)
if (options.plan) { process.stdout.write(`${JSON.stringify(request)}\n`); process.exit(0) }
// The canvas is for a conversation the user is in or has running, never for an unattended run.
if (process.env.HERMES_CRON_SESSION || process.env.HERMES_CRON_SCRIPT) fail('the canvas is not for scheduled runs; use your other tools', 3)
const target = await bridge()
// A saved login is named by its site or its id: the window wants the id.
if (command === 'login') {
  const logins = await call(target, 'logins', {})
  const wanted = String(request.body.login).toLowerCase()
  const list = Array.isArray(logins) ? logins : []
  const match = list.find(login => String(login.id) === request.body.login)
    ?? list.find(login => { const s = String(login.site ?? '').toLowerCase(); return s === wanted || s === `www.${wanted}` })
    ?? list.find(login => String(login.site ?? '').toLowerCase().includes(wanted))
  if (!match) fail(list.length ? `no saved login for ${request.body.login}; saved: ${list.map(login => login.site).join(', ')}` : 'no logins are saved in the Workstation; the user signs in directly in the tab')
  request.body.login = match.id
}
const result = await call(target, request.action, request.body)
if (options.json) process.stdout.write(`${JSON.stringify(result, null, 1)}\n`)
else print(command, result)
