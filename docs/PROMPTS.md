# Ready-to-Paste Prompts for Your Hermes Agent

Copy any prompt below and paste it directly into your Hermes session after cloning the repository (replace `C:\Projects\hermes-workstation-os` if you cloned to another folder).

---

## 1. Full Guided Install & Personalization (Recommended)

```text
Read C:\Projects\hermes-workstation-os\AGENT_INSTALL.md completely and install Hermes Workstation OS on my Windows 11 machine.

Start with sections 0 and 1: record the baseline of my Hermes, then run preflight discovery (`scripts/setup.ps1 -PreflightJson`) and combine that with what you already know about me (my work vs. personal accounts, daily web apps, monitors, AI providers like OpenRouter/Nous, Obsidian vaults, and whether I have an NVIDIA GPU for local voice).

Present a short personalization plan first (browser profile hints, compact tab labels, starter tab loadout, vault discovery, and voice recommendation), then after I confirm, install dependencies, resolve version differences as described in section 3, apply my customizations, run `npm run verify`, package the app, install the `canvas` CLI, bundled skills, and the 5 pinned Hermes plugins (`hermes-pack.yaml`, installed disabled for me to enable), run the live end-to-end verification checklist, and finish with the section 6 step 4 comparison against the baseline.
```

---

## 2. Quick Install (Clean Defaults)

```text
Read C:\Projects\hermes-workstation-os\AGENT_INSTALL.md and perform a clean default installation of Hermes Workstation OS with neutral defaults and required consent prompts. Record the section 0 baseline before the first change and finish with the section 6 step 4 comparison. Run preflight first (stop immediately if elevated or missing Hermes CLI), install dependencies and verify Electron + node-pty binaries, compare revisions before syncing as described in section 3, run `npm run verify`, package with `scripts/setup.ps1 -Build -InstallCli -InstallSkills -InstallPlugins -CreateShortcut`, run `npm run doctor`, smoke-test `canvas tabs`, and report every verified result.
```

---

## 3. Sync & Repair After a `hermes update`

```text
I just updated Hermes Agent. Run `/hermes-workstation-doctor` (or read `skills/hermes-workstation-doctor/SKILL.md` inside `C:\Projects\hermes-workstation-os`) to audit gateway contract parity. Decide whether to sync as `AGENT_INSTALL.md` section 3 describes: review what changed upstream first, and sync `vendor/hermes-shared` and `vendor/hermes-help` only in a disposable copy. Then reconcile any changed OpenRPC methods or `/api/*` routes, run `npm run verify`, and rebuild the packaged app via `npm run release`. Report any upstream features worth adopting.
```

---

## 4. Personalize Browser Profiles, Compact Tabs & Starter Loadout

```text
Customize my Hermes Workstation OS clone at C:\Projects\hermes-workstation-os around my daily workflow:
1. Update `src/shared/browserProfiles.ts`, `src/renderer/viewport/mail.ts`, and `src/renderer/viewport/BrowserTab.tsx` with clean labels for my Work and Personal browser profiles.
2. Add my most-visited work and personal sites to `src/renderer/viewport/tabCompact.ts` so they show crisp single-word tab labels.
3. Update `DEFAULT_LOADOUTS` in `src/renderer/viewport/loadouts.ts` to match the tabs I open every day.
4. Keep every Vitest test and design-lint rule passing (`npm run verify`), then rebuild my packaged app with `npm run release`.
```

---

## 5. Configure My Voice Pipeline & 3D Matrix Sphere

```text
Inspect my machine (NVIDIA CUDA GPU status, installed Hermes Python speech packages, and which speech provider keys are present, from preflight's `envKeysPresent`, names only and never values) and recommend the fastest, cleanest 4-stage Voice Pipeline for Hermes Workstation OS (STT, Voice Chat LLM, Speech Tags LLM, and TTS). Walk me through enabling it in Settings -> Voice and verify microphone + TTS playback cleanly.
```

## 6. Recover an incomplete install or upgrade

```text
Read AGENT_INSTALL.md and AGENTS.md in this clone. Follow sections 0, 1, 6 and 7 even if the app opens. Derive an expected inventory from the actual Git tree, package and lock, plugin pack, full skill directories, source consumers and build resources. Compare it against my intended profile, not a default folder. Reproduce each missing feature through my ordinary launcher. Preserve existing edits and disabled choices. With my approval repair only missing or demonstrably broken layers, retest failure controls, rerun verify, package if needed, and repeat after a cold launch. Give me a row for every unresolved component with evidence and next action. Do not push, overwrite, share logs, or restart a gateway in use.
```

---

## 7. Add the Optional Harness Skills Without Disturbing My Own

```text
Read section 5a of AGENT_INSTALL.md and harness-skills/README.md in my Hermes Workstation OS clone. List the optional harness skills with one line each and compare them against every skill I already have, in my profile and in any external skill folders, by name and by purpose. Show me the overlaps first. Install only the ones I pick, never over an existing skill. Where I already have a skill for the same job, propose the specific rules worth merging into mine and wait for my approval. Afterwards open a fresh session and confirm each new skill appears once and none of my existing skills changed.
```

---

## 8. Decide on the Companion Plugin From Evidence

```text
Read plugins/workstation-companion/README.md and section 5b of AGENT_INSTALL.md in my Hermes Workstation OS clone. Run the plugin self-check, including the read-only report against my Hermes version, and tell me for each feature (live review status, ElevenLabs tuning and the three cost accounting seams) whether my Hermes already has it, whether the plugin can add it, or whether it would stay idle. Check whether any plugin I already use wraps the same functions. Do not copy or enable anything until I say yes, and never restart the gateway while a turn is running.
```

---

## 9. Remove Hermes Workstation OS Completely

```text
Read section 9 of AGENT_INSTALL.md in my Hermes Workstation OS clone and uninstall it. Use the install baseline if it exists to tell what the install added. Remove the shortcut, the canvas launchers, the Workstation skills and any optional skills or plugin it installed, asking me before deleting anything I edited and before removing each pinned plugin. Tell me what is in the app data folder and let me export bookmarks or logins before it is deleted. Do not touch my sessions, memory, config, other skills or native Hermes Desktop. Finish with a list of what was removed and what was left on purpose.
```
