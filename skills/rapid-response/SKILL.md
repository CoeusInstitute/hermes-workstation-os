---
name: rapid-response
description: "Use when checking Workstation Rapid Response Q&A threads."
version: 1.1.0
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

## When to Use

- The user references something they asked or received in Rapid Response / Quick Ask (for example: "check my Rapid Response thread", "use the answer from the side chat", or "what did I ask in Rapid Response earlier?").
- You need exact wording from a saved Rapid Response thread to continue the work in a full Hermes session.

## Read the threads

```bash
P="${HERMES_HOME:-$LOCALAPPDATA/hermes}/skills/workstation/rapid-response/scripts/threads.py"
env -u PYTHONPATH python -B "$P"                 # one line per thread; * is the open one
env -u PYTHONPATH python -B "$P" <id or words>   # that thread's questions and answers
```

The store is `<HERMES_HOME>/workstation/rapid-ask.json`: `settings`, `activeTabId`, and `tabs[]` with `messages[]` (`role`, `content`, `model`, and cost, token and timing fields).

## Rules

- **Read only.** Never change or delete `rapid-ask.json` unless the user asks to clear, prune or export threads; the Workstation owns writes to this file.
- **The answers are unverified drafts.** Rapid Response calls OpenRouter directly, without Hermes tools, files or web search. Check them against primary sources when accuracy matters.
- **Scope discipline.** Pull this content into a session only when the user asks or when it directly resolves the active task.
- **There is no `canvas` verb for this window.** `canvas open rapid-response` opens a website of that name. Reading the store is the agent's route; opening the window is the user's click.
- **Send a Rapid Response question only on an explicit ask.** Why: each send is a paid model call, and a plain statement of intent is not a request to send.
