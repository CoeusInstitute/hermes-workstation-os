---
name: hermes-workstation-doctor
description: "Use when checking Workstation health. Sync, fix, align."
version: 1.1.0
author: Hermes Workstation OS
license: LicenseRef-MITNC-1.0
platforms: [windows]
metadata:
  hermes:
    tags: [hermes-workstation, doctor, sync, audit, repair, parity, gateway]
    related_skills: [hermes-workstation-shell, workstation-canvas]
---

# Hermes Workstation Doctor (`/hermes-workstation-doctor`)

End-to-end health check, upstream Hermes gateway alignment, repair, and upgrade workflow for Hermes Workstation OS. Keeps the Workstation synced with every Hermes Agent backend update, at parity with or ahead of native Hermes Desktop, and free of regressions in Workstation-unique capabilities.

## When to Use

- The user invokes `/hermes-workstation-doctor`.
- After a `hermes update`, gateway protocol change or native Hermes Desktop update, to re-sync vendored contracts and adopt upstream improvements.
- When asked to review, check, audit, repair or harden the Workstation, or when diagnosing crashes, blank browser pages, stale builds or gateway compatibility errors.
- **Do not use for:** driving open canvas tabs (`workstation-canvas`), modifying native Hermes Desktop (keep it untouched as fallback), or a single-feature change with no health or alignment pass requested (`hermes-workstation-shell`).

## Hard Rules

1. **Read context first:** the repo's `AGENTS.md`, `AGENT_INSTALL.md` and `docs/CHECKLIST.md`.
2. **Preserve Workstation capabilities:** never strip or degrade a Workstation feature (graphite + brass design system, Work/Personal browser profiles, full popout loadouts, canvas piloting, voice narrator and 3D Matrix Sphere visualizer, movable modals, 3D Knowledge Globe, review indicator, opt-in Stream Deck bridge) to gain stability or match Desktop.
3. **Boundaries:** never modify native Hermes Desktop or write directly inside `%LOCALAPPDATA%/hermes` config/state files; use Hermes's own gateway/HTTP APIs. Load `hermes-workstation-shell` references before editing browser UA/passkeys, popouts, voice or the gateway protocol.
4. **Live verification and release:** test changes in the dev copy (`scripts/dev-restart.ps1`), stop it (`-Stop`) and confirm ports `9333`/`9229` closed, run `npm run verify`, commit only with the user's authorization (never push user customizations upstream), and rebuild via `npm run release`. Never restart the live gateway mid-turn.

## Procedure

Follow `references/workflow.md` for the full steps, bucket rules, completion criteria and pitfalls of each phase.

1. **Triage (read-only):** read `AGENT_INSTALL.md` sections 0, 1, 6 and 7, then `npm run doctor` from the OS clone root with the intended profile (`--repo <path> --json`; `--verify` also runs the checks and a build, which writes `out/`). Read every section including `skillDifferences` and `pluginStates`; exit 0 is not complete. Preserve user edits and declined plugins. Classify findings P0 (broken/crash/security), P1 (upstream drift, Desktop parity), P2 (Workstation defects), P3 (improvements), each with file, SHA or log evidence.
2. **Upstream sync:** on `upstream.commitsBehind > 0` or contract/route drift, review upstream commits, follow `AGENT_INSTALL.md` section 3, sync in a disposable checkout (`scripts/setup.ps1 -Sync`, both `SYNC OK` and `HELP OK`), run `npx vitest run tests/contract.test.ts`, reconcile methods, events and `/api/*` routes, and re-check the backend features in `compat/README.md`.
3. **Subsystem inspection:** walk `references/workstation-checklist.md` against the code and recent `%APPDATA%/hermes-workstation-os/main.log`.
4. **Repair:** with authorization, fix P0 to P2 at root cause with minimal diffs and adopt low-risk P3 wins; add Vitest tests with a positive control proving each guard can fail.
5. **Verify and release:** `npm run verify`, live check in the dev copy with `vision_analyze` screenshots, stop dev and confirm ports closed, `npm run release` with a `RELEASED` line, update owning docs and skill references.

If the user asked only to check or review, stop after step 3 and present the P0 to P3 report.

## Pitfalls

- **Never assume `npm run sync` alone aligns everything.** Check new loopback routes under `hermes_cli/web_routers/` and new Desktop features under `apps/desktop/src/`.
- **Scope CDP browser probes to `[role="tabpanel"]:not([hidden])`.** Hidden tabs keep `<webview>` elements in the DOM.
- **Always stop the dev copy after probing.** Open debug ports `9333` and `9229` are a local security risk.
- **Never strip `Electron/x` globally.** Cloudflare Turnstile needs it, Google auth needs unmodified `nativeUa`, and Microsoft auth/Teams strip it only on verified Microsoft hosts.

## Verification

A doctor run is complete only when:
1. The doctor reports zero P0 findings and `upstream.commitsBehind` is 0, or the blocker is documented.
2. `npm run verify` passes all 5 gates with zero warnings.
3. Every repaired UI or browser path was exercised live in the dev copy and ports `9333`/`9229` are closed.
4. Any `src` change is released via `npm run release` with a verified `RELEASED` line.
