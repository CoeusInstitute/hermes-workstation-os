# Kanban canvas tab

The live view of Hermes's Kanban boards. Skill `kanban` holds the lanes, the commands that change cards and the traps; this file is only the view.

## What is on screen

Five columns: **Plan** (triage, todo, scheduled), **Ready**, **In progress** (running, review), **Needs you** (blocked), **Done**. The lanes keep Hermes's own names, so `blocked` in the CLI is the card under Needs you. A list view shows the same cards. Right-click works on cards, lanes, boards and pinned boards.

## Commands

| Command | Effect |
|---|---|
| `canvas open kanban[:<slug>]` | Opens the tab, on that board. An unknown board is refused with the list of boards, and no tab opens |
| `canvas read -t <n>` | Fresh from Hermes, whether or not the tab is in front: lanes, up to 15 cards per lane with what is happening to each, active filters, selected cards, and the open card in full |
| `canvas kanban board <slug>` | Another board in the same tab |
| `canvas kanban focus <id>` / `focus --clear` | Opens or closes one card |
| `canvas kanban filter [--search X] [--assignee P] [--tenant L] [--active] [--archived] [--sort dispatch\|priority\|newest\|oldest]` / `filter --clear` | The filter stays visible above the board and can remove it. Clear it when you are done |
| `canvas kanban refresh` | Rarely needed: changes arrive by themselves in under half a second |
| `canvas kanban new [triage\|todo\|scheduled\|ready]` | Opens the New card window. Nothing is created until confirmed |

Every answer states what is on screen afterwards (`Filtered: 3 of 21 cards in view`). A board, card, agent, label or sort that does not exist is an error, and nothing changed.

## Rules

- The prompt tag carries what is open: `17 kanban (card t_ab12cd34, board roadmap)`. "This card" is that id.
- Change cards with `hermes kanban`, never through the view. No clicks and no `canvas js`: it is not a web page.
- Only the open conversation or the session that opened the tab may change the view; any session may read it. A second session is refused for a minute after another used it.
