---
name: kanban
description: "Use when managing Kanban boards, tasks, or agent queues."
version: 1.1.0
author: Hermes Workstation OS
license: LicenseRef-MITNC-1.0
platforms: [windows, linux, macos]
metadata:
  hermes:
    tags: [kanban, tasks, boards, orchestration, workstation-ui, dispatcher, multi-agent]
---

# Kanban: durable work that agents carry out

A board is a queue in SQLite. The gateway's dispatcher looks at every board once a minute and starts a real agent, in its own workspace and session, on each card that is ready. The user watches and steers it in the Workstation's Kanban tab.

## When to use it

| Need | Use |
|---|---|
| A checklist inside this turn | `todo_list` |
| Parallel help whose answer you wait for now | `delegate_task` |
| Something on a clock, again and again | `cronjob` |
| Work that outlives this session, runs without you, has steps that wait on each other, or that the user wants to see and steer | **Kanban** |

Offer it when a request has several independent parts or will run for longer than a single turn. Do not make cards for what you can finish in this turn.

## What starts work, and what does not

This is the part that goes wrong. A card starts by itself in more lanes than its name suggests.

| Lane | What happens to the card |
|---|---|
| `triage` | **Starts.** `auto_decompose` is on: within a minute Hermes writes the plan, splits it if needed, gives it an agent and moves it on. |
| `todo` | **Starts** as soon as every card it waits on is done. With no parent that is the next pass. |
| `ready` | **Starts** within a minute when it has an agent. Without one it sits there: `default_assignee` is empty here. |
| `scheduled` | Held. Starts at `--until`, or never on its own when no time was given. |
| `blocked` | Held until someone unblocks it. |
| `running`, `review` | Set by the dispatcher and by `request-review`; never by hand. |

**To show the user a plan before anything runs, create every card with `--initial-status blocked`**, show the board, and `unblock` cards on approval. Never stage with `--triage` or in Todo.

## Commands

`--board <slug>` belongs to `kanban`, before the command: `hermes kanban --board roadmap list`. After the command it is an error. Each call takes about 3 s; put several in one `terminal` call.

```bash
hermes kanban boards list                       # also: create <slug> --name "...", rename, rm, export, import
hermes kanban --board <b> list [--status blocked] [--json]
hermes kanban --board <b> show <id>             # body, notes, events, runs
hermes kanban --board <b> diagnostics           # what is stuck and why

# create (prints the id; --json for scripts)
hermes kanban --board <b> create "Outcome in one line" --body "..." --assignee default --initial-status blocked
hermes kanban --board <b> create "Second step" --body "..." --assignee default --parent <id>   # waits for <id>
#   --body-file PATH for long text; --priority 0-3 (higher first); --tenant <label>; --skill <name>; --goal
#   --workspace scratch|worktree:<repo>|dir:<path>   scratch is DELETED when the card is done

# release, hold, steer
hermes kanban --board <b> unblock <id>          # blocked or scheduled -> goes on
hermes kanban --board <b> schedule <id> --until 2027-01-04T09:00     # hold until then
hermes kanban --board <b> schedule <id> "waiting for approval"         # hold with no time
hermes kanban --board <b> comment <id> "..."    # a running agent reads it within moments
hermes kanban --board <b> block <id> "The question, in full" --kind needs_input
hermes kanban --board <b> assign <id> <profile|none>
hermes kanban --board <b> reclaim <id>          # stop its agent; the card goes back to ready and STARTS AGAIN
hermes kanban --board <b> complete <id> --summary "What was done and how it was checked"
hermes kanban --board <b> dispatch              # do the next pass now
```

Also: `specify` (write the plan), `decompose` (split), `link <parent> <child>`, `set-model <id> <model>`, `request-review <id> --summary`, `promote` (todo or blocked only), `archive`. Check `--help` before using a flag that is not here.

## Showing the board

Writes go through `hermes kanban`; `canvas kanban` only changes what is on screen. Changes appear in the open tab in under half a second, so do not refresh after a write.

```bash
canvas open kanban:<slug>            # an unknown board is refused, with the list of boards
canvas read -t <n>                   # lanes, each card with what is happening to it, active filters, selected cards, the open card in full
canvas kanban focus <id>             # open one card on screen; --clear closes it
canvas kanban filter --search X | --assignee P | --tenant L | --active | --sort priority;  --clear when done
canvas kanban board <slug>           # another board in the same tab
canvas kanban new [triage|todo|scheduled|ready]   # opens the New card window; nothing exists until confirmed
```

- The prompt tag names what is open: `17 kanban (card t_ab12cd34, board roadmap)`. "This card" is that id; `canvas read` gives its text.
- Every answer says what is on screen afterwards. An error means nothing changed.
- Only the open conversation, or the session that opened the tab, may change the view. Everyone may read it.
- A filter you set hides cards on screen. Clear it when you are done.
- It is not a web page: no clicks, no `canvas js`.
- **Discuss with Hermes** on a card puts its brief in the message field. Treat the ids in it as exact.

## Writing a card that succeeds

The agent starts in a fresh session and knows nothing of this conversation. Give it the outcome, exact paths, what must not change, and how to check that it is done. Name the skill to load when there is one. Put output that must survive outside a scratch workspace.

When a card blocks, its reason is the text the user reads on the board and answers there: write the whole question, with the choices.

## Pitfalls

- **A completion without `--summary` or `--result` is refused.** The summary is what the card shows as its result, so write the outcome, not "done".
- **Removing the last link of a card in Todo starts it.** Hold it first if that is not meant.
- **The dashboard's `/tasks/{id}/reassign` answers 403 `profile_scope_mismatch` for any agent but the active one** when called with a native ticket, because Hermes reads a body field named `profile` as the caller's home. PATCH the card's `assignee` instead.
- **`boards rm` fails with WinError 5 while a Kanban tab shows that board** or a dispatcher pass has it open. Show another board, then retry after a second or two.
- **`boards rm` archives, it does not delete.** The board moves to `kanban/boards/_archived/` and a tombstone `board.json` stays in `kanban/boards/<slug>/`. For a throwaway board of your own, remove both folders afterwards; never do that to a user board.
- **Deleting a card takes two steps:** `archive <id>`, then `archive --rm <id>`.
- **`schedule` refuses a card that is already scheduled** (`cannot schedule`), so give `--until` when you first hold it. To change the time later, right-click the card in the tab and pick Change start time; an `unblock` first could let it start in between.
- **Routing reads each profile's description**, not its SOUL.md: `hermes profile describe <name> "..."`, or Agents > Automation in the tab.
- **If `kanban_*` tools are disabled in conversation config** to save context while workers keep them, the `hermes kanban` command line performs all the same operations.
