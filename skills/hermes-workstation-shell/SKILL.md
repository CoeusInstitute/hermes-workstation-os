---
name: hermes-workstation-shell
description: "Use when changing the Hermes Workstation shell."
version: 3.0.0
author: Hermes Workstation OS
license: LicenseRef-MITNC-1.0
platforms: [windows]
metadata:
  hermes:
    tags: [hermes-workstation, electron, react, ui, release]
---

# Change the Workstation shell

Hermes Workstation OS is an alternative Electron client for the Hermes gateway on Windows 11. Native Hermes Desktop stays untouched as fallback. To **use** the canvas, load `workstation-canvas` instead. This hub routes development, customization and patching knowledge. Do not load every branch.

## When to Use

Any feature, customization, bug fix, audit, patch or release inside the `hermes-workstation-os` repository. The user's request must authorize work in this repository.

## Procedure

Read `references/procedure.md` in full before the first change of a task. In short:

1. Read the repo's `AGENTS.md`, then the contract for the area in `docs/areas/`, and `docs/protocol-notes.md` for gateway work. These are rules of record.
2. Trace callers, consumers, tests and trust boundaries before editing. Source and live schemas outrank lesson examples.
3. Reuse the existing module, IPC channel and store. Never render a control that does nothing. Never weaken a caller, secret, focus, sandbox or native-Desktop boundary.
4. Test in the development copy only (`scripts/dev-restart.ps1`, ports `9333` and `9229`), with `CANVAS_PROFILE=dev` per command. Stop it with `-Stop` and confirm both ports closed.
5. Load the matching branch below. Drive the real UI or CLI. Inspect screenshots in dark and light when visuals change.
6. `npm run verify` must pass. When `src/` or `cli/` changed, run `npm run release` and read its `RELEASED` line.
7. Update the matching area contract.

For missing components or a mixed installation, use `AGENT_INSTALL.md` sections 6 and 7. Do not copy another profile or overwrite custom skills.

## Load only the matching branch

Search the lesson files for the symptom or function name first, then load only the file that matches.

| Work | Reference |
|---|---|
| Full procedure, helper rules, distribution checks | `references/procedure.md` |
| Module map, adding a Canvas plugin tab | `references/architecture-map.md` |
| Helper purpose and entry points | `references/helper-index.md` |
| Dev copy, CDP, main inspector, tab bridge | `references/probing.md` |
| Guest pages, cron Run now, fake gateway events | `references/probing-2.md` |
| Synthetic input, DOM/clip/tooltip audits, cleanup | `references/probing-3.md` |
| Approval cards, renderer crashes, LAN peers, CSS animations | `references/probing-4.md` |
| Whole-window audit | `references/audit-sweep.md`, `references/audit-sweep-2.md` |
| Plugin install, update, consent, remove | `references/plugin-lifecycle-contract.md` |
| Browser, tab and popup windows of their own; corners, drags, xterm moves | `references/second-window-lessons.md`, `references/second-window-lessons-2.md` |
| Browser, canvas, guest navigation, login, focus | `references/lessons-canvas-browser-1.md` |
| User agent, passkeys, bot checks, engine swap, page menus, favicons, frames, window moves, webview sleep & load hardening | `references/lessons-canvas-browser-2.md`, `references/lessons-canvas-browser-3.md`, `references/lessons-canvas-browser-4.md` |
| Build, packaging, line endings, test runner | `references/lessons-release.md`, `references/lessons-release-2.md` |
| IPC, gateway, settings, capabilities, protected paths, clipboard & RAM budgets | `references/lessons-backend-capabilities-1.md`, `references/lessons-backend-capabilities-2.md`, `references/lessons-backend-capabilities-3.md`, `references/lessons-backend-capabilities-4.md` |
| Session metrics and cost, model picker freshness, session stores, queues, globe, microphone, speech, Left Alt voice control | `references/lessons-conversation-voice.md`, `references/lessons-conversation-voice-2.md`, `references/lessons-conversation-voice-3.md`, `references/lessons-conversation-voice-4.md`, `references/lessons-conversation-voice-5.md` |
| Layout, pixel checks, glass, menus, tooltips, charts, floats, drags | `references/lessons-ui-visual-1.md` to `references/lessons-ui-visual-5.md` |
| Probe discipline, review lanes | `references/lessons-verification-workflow-1.md`, `references/lessons-verification-workflow-2.md`, `references/lessons-verification-workflow-3.md` |
| Electron, browser, voice, gateway pitfalls in brief | `references/technical-pitfalls.md` |

## Helpers (`scripts/`)

`references/helper-index.md` describes this skill's `scripts/`. The repo's own `scripts/` folder is separate. Run every probe against the development copy only. `chat-probe.mjs`, `queue-probe.mjs`, `split-probe.mjs`, `gateway-events-probe.mjs` and `voice-probe.mjs` **send real turns** to the user's backend: run them only with the user's consent, then delete the sessions they print.

## Delivery and browser expectations

- **Release each `src` change in the same turn and tell the user the app restarts.** Only `npm run release` installs a build. If it did not finish, say first that the changes are not in their app and that reopening it will not load them. Confirm `RELEASED` before pointing them at features.
- **A website that refuses the built-in browser is a defect to fix.** Find the cause in fresh sessions (`references/lessons-canvas-browser-1.md`), keep working sites unchanged, and say that no browser can guarantee all.
- **A new part of the app needs its agent route in the same change:** `cli/canvas.mjs`, `bridgeHost.ts`, `canvasPilot.ts`, and the surface map in skill `workstation-canvas`.

## Verification

Verify through the real consumer surface (live UI, `canvas` CLI, `userData/main.log`), not source or unit tests alone. Say which live controls and packaged paths were exercised, which used stand-ins, and what remains untested.
