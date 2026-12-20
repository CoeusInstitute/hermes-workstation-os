---
name: lessons-learned
description: Use when a tool or method fails. File and reuse the fix.
version: 1.0.0
author: Hermes Workstation OS
license: LicenseRef-MITNC-1.0
platforms: [windows, linux, macos]
metadata:
  hermes:
    tags: [lessons, pitfalls, errors, troubleshooting]
    related_skills: [cron-autopilot, hermes-self-audit, repo-docs-audit]
---

# Lessons Learned

A filing system for lessons from errors and process failures, plus topic files of distilled rules. A lesson is filed ONCE, in the place a future session will already be looking when the same situation recurs. This skill is the index and the home for lessons no other skill owns.

## When to Use

- Before starting work in a domain covered by the topic table below, or whenever retrieving known pitfalls and fixes for a task: read the matching topic file (or the governing skill's Pitfalls section) so a solved problem is not solved twice.
- A tool call, command, script or workflow failed and you are about to retry: check the topic table first.
- An issue came up and you overcame it (a different method worked, a wrong assumption cost time, or the user corrected the method): file the distilled cause and the working fix.
- A background review is deciding where a lesson goes.

## Where a lesson goes (first match wins)

1. **The skill that governs the task.** Its Pitfalls section, as a rule attached to the step it affects. That skill loads exactly when the task recurs, which is the best recall there is.
2. **A topic file of this skill** (`references/<topic>.md`) when no skill governs the task class: shell and OS behaviour, verification habits, anything that bites across many kinds of work. Extend the matching file. Add a new topic only when none fits, and add its row to the table below in the same edit.
3. **Native memory (MEMORY.md)** only for a trap that bites on nearly every task, such as the shell type on a Windows host. Everything else stays out of always-on memory.

Never file the same lesson in two places. If it is already stated, sharpen the existing sentence instead of adding a second one.

## Lesson format

`- **Rule in imperative form.** Why: the mechanism, in one clause. Fix: the command or step that works.`

- A rule must stand without the incident behind it: no session narrative, names, dates, ticket numbers or quoted chat.
- Do not file unresolved failures, transient errors that a plain retry fixed, environment gaps the user can fix (missing binary, unset credential), or negative claims like "tool X is broken". File the working method only.
- Fix a lesson in place when it turns out wrong; delete it when it stops being true.

## Topic table

| Topic | File | Covers |
| --- | --- | --- |
| Windows shell (Windows hosts only) | `references/windows-shell.md` | git-bash and MSYS paths, quoting, `python -c`, PowerShell from bash, curl, deletes, junctions, process cleanup, poll loops, `subprocess` with `shell=True`, terminal command guards |
| Verification and reporting | `references/verification-and-reporting.md` | proving side effects, exit codes, counts and totals, access and security probes, vision-model claims, changes that only load in a new process, cached context, proving scheduled runs, what to say when unverified, auditing a system |
| File edits | `references/file-edits.md` | write_file vs patch on large rewrites, stale-read guards, escapes and control bytes, guarded words in command text, protected files, staging explicit paths, reading a build's real exit |
| App behaviour debugging | `references/app-debugging.md` | "the app does X by itself" reports, history tables with several writers, write-ownership contract tests, stale saved preferences, server error bodies |
| Delegation | `references/delegation.md` | sub-agent route choice, time boxes, incremental output for background lanes, step caps, shared briefs, disjoint file lists, survey fan-outs merged by script |
| Node and npm | `references/node-npm.md` | blocked install scripts (Electron binary), module type vs sandboxed preload, config file extensions, TypeScript `baseUrl`, electron-builder packaging, proving a packaged app, persisted UI state in tests, command lookup in the working folder |
| Web page reading | `references/web-page-reading.md` | extraction ladder, cross-origin iframe wrappers, a cleaner that strips `<form>`, duplicate carousel text, counting rendered entries, checking a list of source addresses, proving a published post, mobile viewport emulation, vision-model date false positives |
| Web UI layout and overlays | `references/web-ui-layout.md` | `overflow-hidden` breaking `position: sticky`, scroll containers in locked app shells, dark hero photography, 2D de-overlapping of 3D labels, floating launchers and docks, undefined CSS classes |
| Generated content pipelines | `references/generated-content-pipelines.md` | one-period jumps in growth rankings, source fields cut at a fixed width, model-written counts, drop-to-fit layout ladders and page fill, second-model checks of extracted answers, reviewer overrides, capping model spend, site terms, dedupe ledgers |
| CI and scheduled automation | `references/ci-and-scheduled-automation.md` | deferred tool calls in cron runs, GitHub Actions queued runs and stale checkouts, push retry loops, operator switches in tests, draft-state rehearsal of an outside post, failures before versus after the side effect, last-chance triggers, forced dispatch, staged source loads, watchdogs, interpreter pin, matching a CI run to its commit, per-call timeouts |

Lessons a specific skill governs live in that skill's Pitfalls section; look there first.

## Merging into an existing setup

- If the user already has a lessons, pitfalls or troubleshooting skill, do not install this one beside it: two filing systems split recall and file lessons twice.
- Offer a merge instead: compare each topic file here with theirs, show the rules theirs lacks, and add only the ones the user approves, in their format and file layout.
- Never overwrite or delete a local lesson. Where a rule here contradicts one of theirs, show both and let the user decide.
- Topic files are independent. A user who never works on Windows can leave out `references/windows-shell.md`.

## Maintenance

- Keep each topic file under about 150 lines. When one grows past that, split it by subtopic and update the table.
- During a periodic skill audit (for example with `hermes-self-audit`), read each topic file, delete lessons that stopped being true and merge near-duplicates.
- This skill holds rules, not stories. Keep incident narratives wherever you keep notes, and link a rule to one only when it holds evidence a future session needs.
- Optional readable copy: `scripts/vault_mirror.py` (Python standard library only) copies the topic files and other skills' Pitfalls sections into a notes folder, such as an Obsidian vault folder, as generated notes plus a hub note. It is a dry run unless given `--apply`, overwrites only notes carrying its own marker, and refuses to write outside `--vault-dir`. Run `python scripts/vault_mirror.py --self-test` first, then `python scripts/vault_mirror.py --skills-dir <HERMES_HOME>/skills --vault-dir "<notes folder>"`. From the Hermes terminal on Windows, prefix `env -u PYTHONPATH` only if a stray `PYTHONPATH` breaks the imports.
