# Shell change procedure, helpers and distribution checks

The hub's short procedure in full. Read it before the first change of a task.

## Procedure

1. Read the repo's full `AGENTS.md`, `AGENT_INSTALL.md`, and `docs/areas/design-system.md` before changing code, then the matching `docs/areas/<area>.md`. These are rules of record. For gateway changes use the topic index `docs/protocol-notes.md` and its `docs/protocol/` pages. For visuals read `docs/areas/surfaces.md` and `docs/areas/transcript.md`.
2. Trace callers, consumers, tests, and trust boundaries before edits. For a long task keep an exact brief and state notes in a working folder outside the repo and outside the Hermes home. Source code and live schemas outrank assumptions and historical lesson examples.
3. Reuse the existing module, IPC channel, and Zustand store. Do not add a second session store, alternate browser engine, or unnecessary dependency. Never render a control that does nothing: every UI control needs a working consumer. Never weaken caller, secret, focus, sandbox, or native-Desktop boundaries to make a test pass.
4. Test in the development copy (`scripts/dev-restart.ps1` with ports `9333`/`9229`, profile `hermes-workstation-os-dev`); never close the user's live packaged window for routine probes. Opening debug ports on the packaged app is an exception reserved for an explicitly approved live-state diagnosis; verify its ports closed afterwards. Use `CANVAS_PROFILE=dev` **per command** when testing `cli/canvas.mjs`, and the repo's `node cli/canvas.mjs` when CLI source changed (`PATH` usually prefers the released copy). Do not leave environment overrides exported. In isolated development-copy probes only, a caller without `HERMES_SESSION_ID` can exercise foreground rules; never remove it on the user's packaged app to get past a refusal. Always run `scripts/dev-restart.ps1 -Stop` afterward and confirm both ports closed.
5. Use the matching reference below. Drive the real UI/CLI, non-default flags, and harmless positive/negative controls. Inspect rendered screenshots via `vision_analyze` across Dark and Light modes whenever visuals change. For agent-knowledge changes, also send one fresh real UI turn (with the user's consent) and verify which skill, branch and tool it actually used. Keep probe turns explicitly synthetic and bounded, and delete their sessions; deletion does not erase observations a memory provider (for example Honcho) already derived from them.
6. Review each fix batch independently. Normalize only the changed repo files to LF (`\n`), then run `npm run verify` (`tsc --noEmit && vitest run && node scripts/design/check-design.mjs && eslint src --max-warnings 0 && electron-vite build`). Read warnings and errors as well as the exit status.
7. Commit on `main` only after the gates pass, preserving unrelated work: `AGENTS.md` assumes a clean tree, so stage explicit paths when other work is dirty. When `src/` or `cli/` changes, package via `npm run release` (`scripts/release.ps1 -Verify` when the app is closed), read its actual `RELEASED` / `RELEASE FAILED` / `RELEASE WAITING` / `RELEASE ROLLED BACK` line, and verify the packaged behavior. Do not restart the gateway during a live turn. Stop development and debug servers and verify both ports closed. Update the matching `docs/areas/<area>.md`.

For missing components or mixed installations, use `AGENT_INSTALL.md` sections 6 and 7 from the OS checkout. Do not copy another profile or overwrite custom skills.

## Helpers (`scripts/`)

`references/helper-index.md` describes this skill's `scripts/`; the repo's `scripts/` folder is separate. Read a script's actual arguments before running it, and run every probe against the development copy only.

- Read-only page audits, run with the repo's `node scripts/cdp-run.mjs <file>`: `dom-audit.js` (defines `window.__audit(scope)`: contrast, font floor, hard clipping, unlabeled inputs, broken images, duplicate IDs, junk text), `dom-sweep.js` (click sweep over every canvas tab, Capabilities section and Settings subpage after loading `dom-audit.js`), `clip-check.js` (controls clipped by non-scrolling overflow ancestors; best at the minimum window size `1100 x 640`), `tooltip-audit.js` (icon-only controls, tooltip wording, keyboard shortcut hints).
- Read-only Node probes: `idle-cost.mjs`, `leak-check.mjs`, `main-eval.mjs`, `hermes-http-probe.mjs` (GET unless a write is the test).
- `fake-turn.mjs` and `play-reply.mjs` plays synthetic gateway events from main without an agent turn.
- `chat-probe.mjs`, `queue-probe.mjs`, `split-probe.mjs`, `gateway-events-probe.mjs` and `voice-probe.mjs` (with `probe-lib.mjs`) **send real turns** to the user's backend and create real conversations that a configured memory provider may capture. Run them only with the user's consent, then delete the sessions they print.

Stop the development copy with repo `scripts/dev-restart.ps1 -Stop` and verify its `DEV STOPPED ... closed` output.

## Distribution checks

When publishing a fork or an export of this repository:

- Verify the export separately from the working tree it came from. Compare every tracked path and dependency resolution, then trace runtime features to their actual backend producers: a matching control can still lack live review events, voice SDK forwarding or Canvas-specific workflow instructions. Never copy a user's plugins, vaults, recordings or developer logs wholesale.
- Scan candidates for non-secret job IDs, job names, session identifiers and checkout paths as well as ordinary privacy patterns; generic secret scans miss job output, trace timing and gateway instance IDs. Replace captured fixtures with hand-authored events, require replay tests, check images and Git history, and treat an old reachable commit carrying private data as a publication blocker.
- Exercise `scripts/release.ps1` from a clean clone without `release/`, then an upgrade with `release/` present: `npm run dist` creates the `release/` parent and can hide a first-install swap failure. Use an isolated `HERMES_WORKSTATION_DATA_DIR` and an explicit vault scope. Test preservation of pre-existing skills, CLI ownership, plugin declines and a named profile with a separate runtime.

## Verification

Verify through the real consumer surface (live UI, `canvas` CLI, and `userData/main.log`) and current logs, not source or unit tests alone. Say exactly which live controls and packaged paths were exercised, which used stand-ins, and what remains untested. A good unit test does not prove the user can reach the feature.

## Maintaining these references

Search `search_files(pattern='<symptom or function>', path='<this skill>/references', file_glob='lessons-*.md')` before loading a part. When splitting or merging these references, inventory every section and verify recipes and helper descriptions as well as lesson bullets, links and on-disk sizes. Historical examples do not establish current configuration. Each reference must stay at or under 14,000 bytes and the hub at or under 6,000 (`skills/workstation-canvas/scripts/check-knowledge.py --self-test`); split a file at a section or lesson boundary instead of trimming rules.
