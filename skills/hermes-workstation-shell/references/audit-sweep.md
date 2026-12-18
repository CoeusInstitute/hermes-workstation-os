# Auditing the whole window

Use for a request to audit or broadly check the Workstation, and as the regression pass after a change that touched many surfaces. It is a read-only pass: findings with proposed fixes, no source change, nothing switched or saved in the app.

This reference is split to keep each load small:

- `audit-sweep.md`: An audit that also repairs; Order; Code-review lanes; Hooks lint from outside the repo
- `audit-sweep-2.md`: Selectors the sweep drives; What the helper reports; Window sizes and light mode; Reconnect and idle cost

## An audit that also repairs

When the user asks for an audit and repair, the sweep below is step two of six. Write the user's request word for word into the audit's notes file and re-read it at the start of each turn of such work.

1. Understand before judging: why the window exists and is shaped as it is (`AGENTS.md`, `docs/ARCHITECTURE.md`, the `docs/areas/*.md` doc of each area in scope), what it adds over native Desktop, how the user uses it. A fix that goes against that intent is a regression even when the code is cleaner.
2. Audit: the lanes and the live sweep below, plus two lanes this file does not otherwise cover: coexistence with native Desktop (every shared resource, both running) and what would break or leak for another user (personal paths, accounts, mailboxes, loadouts, Windows-only parts). Run `npm run sync` and commit before the lanes start when the vendored client is behind the live checkout, so they review against the current contract.
3. Triage: recheck each claim on both sides of the call; tag it reproduced, read by you, or reviewer-only.
4. Repair in batches by file ownership, never removing an enhanced capability to gain stability. Before the fan-out the parent adds and commits any surface several lanes need (a preload function, a shared type, a changed event payload) so no two lanes edit one file. A suspect that decides a lane's work is settled first with a harmless stand-in. A fix that would cost the user a capability or change their daily use is declined or put to them as a question, and written into the notes with its reason. After each batch commit it as a checkpoint (not a release) so the reviewers read one fixed diff (`git diff <base> <checkpoint> -- <their paths>`) while the parent drives the same build live without editing source; a reviewer sub-agent reads that batch's diff for soundness and for what it could break upstream, downstream and beside it (callers, consumers, tests that pin source text, docs, the packaged app), before the next batch and before the release. Fix what it finds.
5. Coexistence: native Desktop is never modified. A conflict is corrected on the Workstation side, and both apps are checked running together afterwards. Where the Workstation is the more robust of the two, leave Desktop as it is.
6. Keep a notes file outside scratch (Hermes prunes scratch entries idle for a day) with the lanes, the sweep's own findings, what is still to be driven live and the probe sessions to delete.

## Order

1. Gates, with their real output: `npm run verify` (type check, tests, design check, hooks lint, build). The out-of-tree lint below adds the `exhaustive-deps` leads.
2. Read the recent `git log` and the area docs in scope, so what a recent change already fixed is not reported again.
3. Start the development copy (`scripts/dev-restart.ps1`, about 12 s), confirm the app page target answers on 9333.
4. Load `skills/hermes-workstation-shell/scripts/dom-audit.js` into the page once, then sweep: Settings (every section and subpage), every canvas tab and its sub-tabs, the sidebar, the conversation column with a finished session open (reading never attaches). After each navigation: `#root` child count, exceptions since the last step, `window.__audit(scope)`, one capture. Write each sweep's results to a JSON file. `skills/hermes-workstation-shell/scripts/dom-sweep.js` does the walk in one run, about 60 pages in 90 s, navigation clicks only: run it through the repo's `scripts/cdp-run.mjs` right after `dom-audit.js`, redirect it to a file, print one line per page with its non-zero kinds, then the samples of the pages worth reading. The walk does not reach what needs a state, so run `window.__audit` on each of these by hand: a conversation beside the right column (a finished session's row menu, Open beside: reading never attaches; close its tab afterwards), the Filter menu with each fold open, both Listening menus (the right column's and a pane's), and the Project tab on a repository (it reads its recent folders at mount, and Change folder is a native dialog: set `hermes-workstation:v1:project-roots` in the page's `localStorage`, close the Project tab, open it again and pick the folder from Recent folders; remove the key afterwards).
5. Floating surfaces: open, measure (rect inside the window, `backdrop-filter`, focus inside, row heights, type styles), Escape, check it closed and where focus went.
6. Window sizes and light mode, restoring both.
7. Reconnect and idle cost.
8. Stop the development copy (`scripts/dev-restart.ps1 -Stop`); confirm 9333 and 9229 refuse.
9. Report each finding with how it was established (reproduced, measured, read in source) and end with what was not exercised.

A finding that a component crashed is reproduced once more in a freshly started copy with only the clicks that cause it, before it is reported.

- **Read the sweep's page count before its findings; open Settings first.** Why: `dom-sweep.js` walks only the canvas tabs that are open, and a development profile that had lost its Settings tab after a restart came back "no crash" on 16 pages instead of about 60, and nearly stood as the regression pass for a round of fixes that had changed Settings most. Fix: open Settings (the sidebar row titled `Open Settings in the canvas`, or Ctrl+,), confirm `[data-settings-tab]` exists, run the sweep, and expect about 60 rows with names starting `Settings/`; a count far below that is an incomplete sweep, not a clean one.

Every audit includes a parity pass over the window's own words: `grep -rn "Hermes Desktop" src/renderer --include=*.ts --include=*.tsx`. A message that sends the user to Desktop to do something is a parity gap (the Workstation aims to be as good as Desktop or better), and is usually where a missing call was covered with a sentence. Before accepting it as a limit, find the call Desktop makes for that action in the Hermes checkout's `apps/desktop/src` and in `vendor/hermes-shared/src/gateway-contract.generated.ts`; report the string with that call, or with the reason the window truly cannot make it.

- **Every audit includes a two-click pass over every control that deletes.** Why: after several audits, `src/renderer/viewport/BrowserDock.tsx` still deleted a bookmark, a folder with what it held and a saved login on one click (the row's hover button, the right-click menu's Delete, a login's Remove), and a reviewer reported four more in Settings (an API key, a vault credential, a custom endpoint, a sign-out). A hover button, a menu item and a row that needs a state are not on the sweep's path, and a lane only sees the deletes in its own files. Fix: grep the whole renderer for the delete icon and handlers (`Trash2` and `onRemove`; widen with the words the buttons show: Remove, Delete, Sign out), and for each hit check that the click goes through `useTwoClick` (`two.confirm(id)`, `src/renderer/ui/twoClick.ts`), with the armed control saying what the next click does.

## Code-review lanes

The sweep does not read the source. While it runs, give the code to parallel read-only sub-agents, one lane per area: main, preload and shared; conversation, sessions and shell; canvas; Settings; Capabilities, plugin tabs, cron and backend; context column, globe and styles; a feature comparison with native Desktop's source; and, when the docs are in scope, documentation accuracy (every file, symbol, size, route and command a doc names, checked against the code, with replacement text ready to paste). Each lane quotes file, line and snippet, and reads the Hermes handler behind every call the window makes.

- **Write each lane's instructions to a scratch file and give the child only its path.** Why: a lane needs four to five thousand characters (the read-only rules, what to read first, where Hermes's handlers are, what counts as a finding, the output format, its own file list), and eight of them typed into one dispatch is slow and easy to get wrong. Fix: one file per lane under the scratch folder (the shared rules followed by the lane's scope), and a context of two sentences: read that file first, change nothing.
- **Commit the tree the lanes will read, dispatch them before the live sweep, and end the turn when your own part is done.** Why: in a chat the lanes' reports arrive only between turns, so waiting inside the turn never ends, and a lane reading an uncommitted tree reviews a moving target. Fix: checkpoint commit, dispatch, run the gates, the hooks lint and the sweep, write what the sweep alone proves into the notes file without touching the source (the lanes read the working tree, not the commit, so an edit moves the lines under them), stop the development copy, then finish with a one-line status; fix the sweep's findings together with the lanes' in the next turn.
- **Have each lane write its own findings file, outside scratch.** Why: a lane's full report arrives once, in the conversation, and its live transcript log cuts the final message off, so a fixer, a later turn or a compaction has nothing to read; a lane stopped at its step cap returns only what it wrote. Fix: the shared brief names one file per lane in the audit's folder outside scratch, created at the start and rewritten after each group of files (id, severity, confidence, file and line with the snippet, what goes wrong, the smallest fix, the callers and test pins the fix touches, the one live check for a suspect); the final reply is only the table, the files not read and the calls checked against their handler. A fix lane's brief then points at those files and adds only the order, the owned files and the parent's decisions.
- **Treat what this skill and the repo's docs say is built as a claim to check.** Why: a pitfall can state a fix as the way things are while the source still does the old thing (scheduled-job runs were described as going through Hermes's HTTP API while the code still started a detached command-line process), so a live defect sits behind a sentence that reads as done. Fix: grep the source for the route, channel or symbol before skipping a finding as already fixed, and correct the sentence when it is ahead of the code.
- **Recheck a lane's claim against the file and the Hermes handler before ranking it.** Why: two confident claims were wrong. A "High" gap said typed skill commands fail, while the gateway's `slash.exec` handler dispatches them itself, and a "this class does not exist" claim was disproved by the menu's measured width. Fix: grep the cited lines on both sides of the call, evaluate a guard's own expression in a small script written with `write_file` (never send the request), and tag every finding as reproduced, read by you, or reviewer-only; a claim that fails the recheck is reported as unconfirmed, with the one test that would settle it.

## Hooks lint from outside the repo

The repo's own `npm run lint` (`eslint.config.mjs`) gates `rules-of-hooks` only. This wider one also lists `exhaustive-deps` warnings and writes nothing to the repo. In a scratch folder put `package.json` (`{ "type": "module" }`) and `eslint.config.mjs`:

```js
import tsParser from '@typescript-eslint/parser'
import reactHooks from 'eslint-plugin-react-hooks'
export default [
  { ignores: ['out/**', 'release/**', 'release-next/**', 'node_modules/**', 'vendor/**', 'src/renderer/vendor/**'] },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: { parser: tsParser, parserOptions: { ecmaVersion: 'latest', sourceType: 'module', ecmaFeatures: { jsx: true } } },
    plugins: { 'react-hooks': reactHooks },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'warn' }
  }
]
```

```bash
L="<scratch>/lint"
cd "$L" && npm install --no-audit --no-fund --silent eslint@9 @typescript-eslint/parser eslint-plugin-react-hooks
cd "<repo>" && node "$L/node_modules/eslint/bin/eslint.js" -c "$L/eslint.config.mjs" --no-config-lookup -f json src > "$L/out.json"
```

Run it from the repo root (the config's base path is the working directory), read `out.json`, and check `git status --short` is still empty. A `rules-of-hooks` error is a crash waiting for its branch to flip; an `exhaustive-deps` warning is a lead, not a finding.
