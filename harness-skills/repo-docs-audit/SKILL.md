---
name: repo-docs-audit
description: "Use when auditing a repo's docs. Fix drift and artifacts."
version: 1.0.0
author: Hermes Workstation OS
license: LicenseRef-MITNC-1.0
platforms: [linux, macos, windows]
metadata:
  hermes:
    tags: [documentation, audit, agents-md, playbooks, process-docs]
    related_skills: [hermes-self-audit, lessons-learned]
---

# Repo docs audit

Make a repository's documentation accurate against the code, free of artifacts, and clear about every process.

## When to Use

- The user asks for a complete or full audit of a repo's docs, usually after a run of feature work.
- A large change (redesign, renamed routes, new pipeline stage) landed and the contracts, playbooks and maps must catch up.
- Not for writing one new feature doc (follow the repo's AGENTS.md) or for Hermes skill and memory audits (`hermes-self-audit`).

## The standard (always on)

- Accurate: every path, route, function, setting, number and command checked against the current repo. Unverifiable facts are reported, never invented.
- No artifacts: no superseded design presented as current, broken links, references to removed files or routes, duplicated sections, leftover working notes, TODO/TBD, stale counts, encoding damage.
- Processes as procedures: purpose, when to use, prerequisites, numbered steps with exact commands and paths, how to verify, what to do on failure, rollback.
- Style: direct declarative technical prose, punctuation as the repo's own style guide sets it (where it bans em dashes, run the script with `--no-em-dash` and rewrite each one with colon, comma, period or parentheses; never blind-replace), no marketing words, valid Markdown (one H1, ordered headings, fenced code with a language).
- Living docs (AGENTS.md contracts, playbooks, maps, specs, READMEs) describe the system as it is now. Dated records (CHANGELOG, lessons learned, dated reviews, history folders) keep their entries: fix real errors only and append `(Superseded YYYY-MM-DD: <what is true now>, see <doc>.)` where an old statement could mislead.

## Procedure

1. **Inventory.** List `*.md`/`*.mdc` with line counts, excluding `node_modules`, `.git`, `dist` and gitignored snapshot folders (check `.gitignore`; snapshots are out of scope). Classify each file: contract (AGENTS.md), living, dated record.
2. **Mechanical pass.** Run this skill's `scripts/audit-docs.mjs` with `--root <repo>`, or copy it into the repo as `scripts/docs/audit-docs.mjs` when the repo should keep it. Edit its `STALE` list to the repo's recent changes (old URLs, retired names, superseded formats), its `HISTORICAL` regex to the repo's dated records, and its `PATH_RE` roots to the repo's top-level folders, then run it. It reports broken links, backticked repo paths that do not exist, stale terms, encoding damage, placeholders, credential patterns and em dashes, and prints `DOCS AUDIT PASS` when clean (exit 0; findings exit 1).
3. **Untracked leftovers.** Completed gates ledgers and loop logs from other lanes are artifacts: check their date and content, move them to a gitignored archive folder (never delete), and say so in the report.
4. **Contract docs.** AGENTS.md files are binding and must stay current. When the environment requires the user's approval for each write to a contract file, subagents cannot obtain it, so never assign AGENTS.md files to workers: have workers return a verified change list for them instead. The main session asks once (one question listing every contract change), then applies the edits while the user is present to answer the per-write prompts. A timed-out prompt is a refusal: stop, do not route around it, and carry the remaining edits to the report.
5. **Fan out.** Write the worker brief OUTSIDE the repo (for example the Hermes scratch directory) so it does not become a new artifact. Assign every doc to exactly one worker, about 1.5k to 2.5k lines each, the changelog alone. The brief carries: the standard above, the living vs dated rule, a current-facts sheet of recent changes with their source paths, hard rules (own files only, scripted sweeps glob only owned files, no state-changing git, no hosted calls, redact any secret found), and the self-check (the audit script filtered to own files, `grep -c "—" <file>` = 0).
6. **Integrate.** Re-run the audit until it passes; spot-check a sample of each worker's edits against the code (paths exist, numbers match); read every AGENTS.md diff; stage explicit paths only and commit docs separately from code. Docs-only changes need no redeploy.

## Pitfalls

- **Exempt dated records from missing-path and stale-term checks.** Why: they legitimately name files and designs that were later removed, which floods the report with false findings. Fix: the script's `HISTORICAL` regex.
- **Skip fenced code and placeholder paths in the path check.** Why: example paths like `src/pages/<Feature>Page.tsx` and command snippets are not claims about the tree. Fix: the script ignores fences and paths containing `<`, `*`, `...` or `${`; playbooks should spell example paths as `<Name>` placeholders.
- **Check build configs before removing a "dead" dependency.** Why: workers who grep only `src/` call packages unused that a build config still reads (for example fonts pulled from `@fontsource/*` through a bundler virtual module), and the build breaks. Fix: grep the whole repo including configs, then run the build with its exit code printed; a redirected build whose OK line never printed is a failure.
- **Filter deleted and renamed paths out of `git add -- <list>`.** Why: one missing pathspec aborts the whole add, so the commit holds only what was already staged (a rename shipped alone with the old content). Fix: drop paths that no longer exist and check `git diff --cached --name-only | wc -l` against the expected count before committing.
- **Verify every vocabulary claim in the worker brief against the repo.** Why: a brief that asserts another project's term for a feature spreads it into several docs and search keywords. Fix: grep the repo for each term the facts sheet names before dispatch.
- **Let the stale-URL rule skip deliberate mentions.** Why: redirect notes and Superseded notes name old URLs on purpose. Fix: the script skips stale-term hits on lines containing old, redirect, legacy, formerly or Superseded (`DELIBERATE`).
- **Where the repo's style bans em dashes, expect them in the hundreds.** Why: agent-written docs use them as list separators; a sentence-level rewrite per file is the only safe fix, so budget it into each worker's slice rather than a final regex.
