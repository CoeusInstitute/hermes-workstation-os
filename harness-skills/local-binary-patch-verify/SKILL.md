---
name: local-binary-patch-verify
description: "Use when patching a Windows app you don't own. A/B it first."
version: 1.0.0
author: Hermes Workstation OS
license: LicenseRef-MITNC-1.0
platforms: [windows]
metadata:
  hermes:
    tags: [Windows, Rust, Binary, Regression, Deployment]
    related_skills: [systematic-debugging, requesting-code-review]
---

# Patching and deploying a binary you do not own

For improving a third-party or open-source Windows tool that exists on the machine only as a
compiled `.exe` plus a config. The deliverable is a working binary with the fix in it, verified
against the unmodified baseline, and a rollback path.

## 1. Triage before touching anything

- Resolve shortcuts to find where state really lives:
  `powershell -Command "(New-Object -ComObject WScript.Shell).CreateShortcut('<path>').TargetPath"`.
- Read the PE version and hash: `(Get-Item x.exe).VersionInfo` + `Get-FileHash -Algorithm SHA256`.
- Check autostart: `HKCU:\Software\Microsoft\Windows\CurrentVersion\Run` and the HKLM equivalent.
- Check the live process: id, StartTime, thread count, working set, CPU. Thread count is a real
  signal for thread-per-window designs.
- **Census the log, do not read it.** Count lines by message type with a normalising `sed`/`uniq -c`
  pass. That is how an error storm or a burst of config reloads becomes visible.
- Always check the log's mtime against the process StartTime. A stale log is not current evidence.
- If the log's error line cites a logging helper rather than the call site, go read the source; the
  attribution will mislead you.

## 2. Fork from the tag that matches what is installed

When the user says the look and behaviour must not change, fork from the tag equal to the installed
version, not upstream HEAD or the latest release. Upstream refactors between releases frequently
change rendering. Record why, in the commit message.

## 3. Build the unmodified baseline FIRST

Build the untouched tag before editing anything (for a Rust project, `cargo build --release`). It validates the toolchain
(Rust, MSVC toolset, Windows SDK) separately from your changes, so a later failure is unambiguous.
Expect the binary not to be byte-identical to the release build; PE timestamps and codegen are not
reproducible. Compare version info, not hashes.

## 4. Regression discipline: A/B or it did not happen

A single test-suite run will lie to you. This is the step that matters most:

- Run the suite N times (>= 10) on the patched build and N times on the stashed baseline, and report
  pass/fail counts, not a single verdict. `git stash push -- <file>` then `git stash pop` swaps builds
  without losing work.
- A flaky pre-existing test is common. Establish whether it fails on the clean baseline before
  blaming your change.
- Ask what else is in the environment: a test that asserts a global property ("no window of class X")
  fails when the app itself is running. Stop the app and re-measure.
- Assertions inside `extern "system"` callbacks cannot unwind, so a failed assert aborts the process
  instead of reporting. A `STATUS_STACK_BUFFER_OVERRUN` (0xc0000409) exit is usually this, not a real
  memory error.

## 5. When you introduced a regression, build a controlled diagnostic

Do not guess and do not ship it. Write a throwaway test (not committed) that reproduces the
mechanism in one process, and make it report **identity**, not just counts, so you learn *which*
object misbehaved:

- Reuse the app's own resource enumeration (window classes, handles, titles) to name the culprit.
- Encode window titles or object names in the thing you are testing if the app does not already.
- Use a two-stage probe to separate mechanisms. Example: after the first cleanup call,
  leftovers surviving a second identical cleanup call means a worker refused to exit; leftovers
  cleared by the second call means a worker inserted its state after the first pass snapshotted it.
  That distinction changed the correct fix entirely.
- Then pick the fix the evidence points at, even if it differs from the design you already wrote.

## 6. Deploy with a rollback and an isolated verification run

1. `cp` the live binary to `<name>.v<version>.bak` and confirm the backup hash equals the live hash.
2. With the user's go-ahead, stop the running instance (an in-use `.exe` cannot be overwritten on Windows).
3. Copy the new build in, and verify installed version + hash.
4. Verify with the **live config untouched**: many tools support a config-home environment variable
   (for example `<APP>_CONFIG_HOME`). Point a copy of the config at a temp dir, tweak only
   the copy (e.g. turn logging on), and run the app against that. The user's real config keeps its
   original mtime - prove it with `Get-Item ... LastWriteTime` afterwards.
5. Capture evidence: the isolated log, and a screenshot via
   `[System.Windows.Forms.SystemInformation]::VirtualScreen` + `CopyFromScreen`, then actually look at
   it. Confirm the feature works, not just that the process started.
6. Exercise the fixed path on purpose (force a reload, count the new messages, confirm no growth while
   idle). A fix that only produces quiet logs is not proof; no-growth-over-time is.
7. Restart normally, confirm the end state, and leave the backup in place.

## Pitfalls

- **Do not run the exe with arguments** unless the installed version actually implements a CLI.
  Older builds start a second instance and throw a modal "already running, continue anyways?"
  dialog. Check the entry point (for a Rust app, `main.rs`) for argument parsing first.
- A named-mutex single-instance guard means only one instance at a time: stop the app before any
  verification run, or you will get that modal.
- Watch for config parsers using `deny_unknown_fields`: one unknown or duplicated key makes the whole
  config fail, and the app may then silently fall back to defaults (zeroed sizes, lost colours).
- Editing a config does not always reload: comments and whitespace often do not change the parsed
  value, and reload is gated on a before/after equality check. Change a real value when probing.
- Keep the source fork inside the app's own folder or another user-approved location; do not scatter
  it into temp. Build output (`target/` for Rust) must stay out of cloud-synced directories.
- Leave the untouched build available. If asked "is this a regression?", the baseline is the answer.
