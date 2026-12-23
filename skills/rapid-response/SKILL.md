---
name: rapid-response
description: "Use when checking Workstation Rapid Response Q&A threads."
version: 1.0.0
author: Coeus Institute
license: LicenseRef-MITNC-1.0
platforms: [windows]
metadata:
  hermes:
    tags: [hermes-workstation, rapid-response, quick-ask, reference]
    related_skills: [workstation-canvas, hermes-workstation-shell]
---

# Workstation Rapid Response Reference

Hermes Workstation includes a standalone floating **Rapid Response** window (the lightning button right of Prompt Library, or `Ctrl+Shift+Q`) for fast direct OpenRouter Q&A with its own saved multi-tab threads isolated from the main Hermes session cache and Sessions sidebar.

## Canonical Store

- File: `<HERMES_HOME>/workstation/rapid-ask.json` (on Windows default profiles, `%LOCALAPPDATA%\hermes\workstation\rapid-ask.json`).
- Schema:
  - `settings`: `{ model, effort, enforcePolicy, systemPrompt }`
  - `activeTabId`: currently selected tab id
  - `tabs[]`: `{ id, title, model, effort, createdAt, updatedAt, messages[] }`
  - `messages[]`: `{ id, role: "user" | "assistant", content, reasoning?, model?, effort?, ttftMs?, elapsedMs?, tokensPerSec?, promptTokens?, completionTokens?, costUsd?, createdAt }`

## When to Use

- The user references something they asked or received in Rapid Response / Quick Ask (for example: "check my Rapid Response thread", "use the answer from the side chat", or "what did I ask in Rapid Response earlier?").
- You need exact wording from a saved Rapid Response thread to continue the work in a full Hermes session.

## How to Read Cleanly (Without Bloating Context)

Resolve `<HERMES_HOME>` from `hermes config path` (parent folder) or `%LOCALAPPDATA%\hermes`, then list tab titles and message counts first with a compact read-only command instead of dumping the entire JSON file when many threads exist:

```powershell
$p = Join-Path (Split-Path (hermes config path) -Parent) 'workstation\rapid-ask.json'
if (Test-Path $p) {
  $d = Get-Content -Raw -Encoding UTF8 $p | ConvertFrom-Json
  $d.tabs | ForEach-Object { "{0} | {1} | {2} ({3} msgs, {4})" -f $_.id, ($(if ($_.id -eq $d.activeTabId) { '*' } else { ' ' })), $_.title, $_.messages.Count, $_.model }
}
```

Then read only the matching tab's `messages` (or read `rapid-ask.json` directly when the file is small).

## Rules

- **Read-only by default:** Never modify or delete `rapid-ask.json` unless the user explicitly asks you to clear, prune, or export threads; Workstation owns writes to this file.
- **Unverified model answers:** Rapid Response calls OpenRouter directly without Hermes tools, files, or web search. Treat assistant answers stored there as unverified model drafts until verified against primary sources or local files when accuracy matters.
- **Scope discipline:** Only pull Rapid Response content into a main Hermes session when the user asks or when it directly resolves the active task.
- **Send a Rapid Response question only on an explicit ask.** Why: each send is a paid model call, and a plain statement of intent is not a request to send. Fix: confirm the ask is explicit, then send; otherwise just read.
