# Development helpers

Check current repo contracts and source before changing a module or running a helper. Helper paths here are relative to this skill unless explicitly called repo paths. Repo helpers (`scripts/dev-restart.ps1`, `scripts/cdp.mjs`, `scripts/cdp-run.mjs`, `scripts/watch-console.mjs`, `scripts/doctor.mjs`) are separate and live in the checkout.

Every probe below drives the development copy (`scripts/dev-restart.ps1`, CDP 9333, main inspector 9229), never the packaged app. Read a script's header for its actual arguments before running it. Probes that write logs or captures put them in `PROBE_OUT` (default: the system temp folder), never beside the script: an installed copy of this skill lives inside the Hermes home, which the app must not write to.

**Real turns:** `chat-probe.mjs`, `queue-probe.mjs`, `split-probe.mjs`, `gateway-events-probe.mjs`, `voice-probe.mjs` and probe-lib's `say` send real turns to the user's Hermes backend (model calls, cost, capture by any configured memory provider such as Honcho). Run them only with the user's consent, against the development copy; they refuse a page loaded from `app.asar` (the packaged app). Delete the sessions they print: `hermes sessions delete --yes <id>`. Deletion does not erase memory-provider observations.

## References

- `references/probing.md`, `references/probing-2.md`, `references/probing-3.md` - CDP, Node inspector and tab-bridge probes; guest pages and fake gateway events; the synthetic-interaction recipes and the DOM, clip and tooltip audits.
- `references/second-window-lessons.md`, `references/second-window-lessons-2.md` - a second app window (browser windows of their own): what tests and probes missed and reviewers found.
- `references/audit-sweep.md`, `references/audit-sweep-2.md` - auditing the whole window: the order, the hooks lint, the selectors a sweep drives, window sizes, light mode, reconnect and idle cost.
- `references/plugin-lifecycle-contract.md` - what Hermes accepts and answers for the plugin hub, catalog, install, enable, disable, update, update-all and remove, with the rules the window must follow; also the answer shapes of the calls beside them (action status, MCP servers and catalog install, hub skill trust level, `cron.manage`).

## Scripts

- `scripts/hermes-http-probe.mjs` - ticketed probe of the gateway's loopback HTTP API (status, timing, body to a file), the way `src/main/hermesHttp.ts` calls it, for checking a route and its JSON shape before wiring it. Use GET unless a write is the test itself.
- `scripts/dom-audit.js` - page helper for a sweep: `window.__audit(scope)` counts small text, low contrast, clipped and few-word-wrapped text, unnamed controls and unlabeled inputs. Load it with repo `node scripts/cdp-run.mjs`.
- `scripts/dom-sweep.js` - runs that helper over every canvas tab, Capabilities section and Settings subpage in one pass (navigation clicks only) and returns one compact row per page.
- `scripts/clip-check.js` - lists every control of the page in view that is cut off by, or lies outside, an `overflow: hidden` ancestor; run it at each window size of an audit.
- `scripts/tooltip-audit.js` - stands in for `dom-audit.js` during a sweep to list what tooltips say: a control with none, a bare one or two word name, excluded wording, and every key hint to check against its handler.
- `scripts/idle-cost.mjs` - task, script, style-recalculation and layout cost per second of the page in view, for the idle-cost step of an audit.
- `scripts/leak-check.mjs` - listeners, nodes and heap after forced garbage collections over rounds of tab switches and menus.
- `scripts/main-eval.mjs` - one function body in the development copy's main process over the Node inspector (stand-in handlers, timing a block); end it with `return`.
- `scripts/fake-turn.mjs` - plays one turn through its phases with fake gateway events sent from main (wait line, titled and untitled thoughts, one and several actions, a failed action, an approval, the reply), reading the conversation column and saving a capture after each step; no agent turn, nothing for a memory provider.
- `scripts/chat-probe.mjs` - a real probe conversation typed over CDP with the screen logged after each step: hover toolbar, Retry, queue (Ctrl+Enter), edit and remove a waiting message, steer, Edit, Rewind, `@` references, Compress.
- `scripts/gateway-events-probe.mjs` - a real probe turn with a second listener on `window.gw.onEvent` that prints each gateway event's type, payload keys and pending list around a queued message and its cancel.
- `scripts/queue-probe.mjs`, `scripts/split-probe.mjs` - real probe conversations for the queue (Stop holds, Resume, Send next) and for a conversation beside the right column (both working at once, `hw:compose` targeting, Esc in the pane, Swap with a reply running, a pane closed while it works).
- `scripts/voice-probe.mjs` - reading aloud while a reply is written (`stream`, `long`) and the hands-free conversation interrupted by speaking (`barge`), with Chromium's fake microphone and a stand-in clip for `voice:speak`; needs `sentence.wav` and `long-clip.wav` in `PROBE_OUT` and a copy started by hand with the fake-microphone switches (see its header).
- `scripts/probe-lib.mjs` - helpers for a probe conversation with a second conversation open beside: state, typing and clicks scoped to the right column or the pane, a session row's menu, a drag carried by one `DataTransfer`, captures, and a wait that accepts an async test.
