# Local enhancements: optional files, switches and tools the app understands

Nothing here is installed by setup and nothing here is required. These are the seams where a user's own Hermes
setup can feed extra detail into Workstation. An installing agent should **look for what already exists**, tell
the user what each one would light up, and create nothing without being asked.

## Process switches (read once at launch)

| Variable | Effect | Notes |
|---|---|---|
| `HERMES_WORKSTATION_VAULTS` | Exact list of Obsidian vaults for the Knowledge Globe | `[]` shows none. `Notes=C:\Vaults\Notes;Lab=C:\Vaults\Lab` shows that subset. When set, nothing else is discovered. When unset, the Obsidian registry, `OBSIDIAN_VAULT_PATH`, and any created Notes-Vault folder are used. |
| `HERMES_WORKSTATION_NOTES_VAULT` | Target folder for right-click **Add to Notes-Vault** web and transcript clips | Defaults to `OneDrive\Documents\Notes-Vault` when OneDrive Documents exists, otherwise `Documents\Notes-Vault`. |
| `HERMES_WORKSTATION_MODEL_LAB_DIR` | Folder for saved Model Lab comparison runs, `results.csv`, and `SUMMARY.md` standings | Defaults to `OneDrive\Documents\Hermes-Workstation\Model-Lab` when OneDrive Documents exists, otherwise `Documents\Hermes-Workstation\Model-Lab`. |
| `OBSIDIAN_VAULT_PATH` | One more vault for the Globe when the list above is unset | The separate Obsidian plugin reads this too, with its own discovery rules. |
| `HERMES_WORKSTATION_DATA_DIR` | Absolute folder for this app's own data | Use a new folder. Never point it at another app's profile. Dev and packaged copies need different folders. |
| `HERMES_WORKSTATION_CHECKOUT` | Hermes source tree used for sync and contract checks | The checkout, not the data home. Process scope only. |
| `HERMES_WORKSTATION_REPO` | Clone location for `scripts/doctor.mjs` when run from the installed skill | Read-only use. |
| `HERMES_DESKTOP_EXE` | Path to native Hermes Desktop for the "Open Hermes Desktop" entry | Only needed when it is not in a standard location. |
| `HERMES_WORKSTATION_STREAMDECK=1` or `HERMES_STREAMDECK_URL` | Turns on the loopback Stream Deck client | Off by default. Needs a compatible companion service that this repository does not ship. |
| `CANVAS_PROFILE` | Which running copy the `canvas` CLI talks to (`packaged` or `dev`) | Set per command. Never export it. |

A Start Menu shortcut does not inherit a terminal's variables. If the user needs any of these, give them a small
local launcher that sets the same non-secret values, and launch the app and the CLI from the same environment.

## Optional local files (read-only; the app never writes them)

Both live under the selected Hermes home. Absent or malformed files are ignored.

**`<HERMES_HOME>\scripts\openrouter_policy\policy.json`** marks models in the model pickers as covered by the
user's own routing policy. The keys of `models` are read, plus three optional fields that only affect the price shown:

```json
{
  "models": {
    "vendor/model-a": {},
    "vendor/model-b": { "only": ["provider-tag"] },
    "vendor/alias-c": { "no_endpoint_listing": true }
  },
  "tier_suffixes": ["flex", "priority", "fast", "spot", "batch"]
}
```

`only` names the OpenRouter endpoint or endpoints the user's routing pins that model to, so the picker quotes that
endpoint's standard rate instead of the catalog headline. `no_endpoint_listing` marks a model OpenRouter lists no
endpoints for, such as an alias: its `only` is ignored and the picker keeps the catalog rate, labelled as such.
`tier_suffixes` lists endpoint tag parts that mark a
non-standard tier and are left out of the quote (the list above is the default). The file is a badge and a price
hint, not a selector. It never changes which model runs.

**`<HERMES_HOME>\scripts\memory_audit\last_report.json`** adds an audit line to the Globe's health card and can
override the displayed capacity of the two native memory files:

```json
{
  "when": "2030-01-01T12:00:00Z",
  "findings": [ { "code": "EXAMPLE", "detail": "one line shown as the first finding" } ],
  "measurements": { "MEMORY.md": { "cap": 25000 }, "USER.md": { "cap": 18000 } }
}
```

`when` must be a string or the audit line is hidden. Any job the user already runs may write this file; the
bundled `hermes-self-audit` skill (optional, in `harness-skills\`) describes the kind of review that produces one.

## Tools the Knowledge Globe recognizes

The Globe lights nodes when a turn reads or writes knowledge. It keys on tool names in the turn's events:

| Tool name | Shown as |
|---|---|
| `memory` | a write to `MEMORY.md` or `USER.md` |
| `skill_view`, `skill_manage` | a read or write of that skill |
| `honcho_*` | a read or write on the Honcho shell (needs the user's own Honcho setup) |
| `vault_capture` with `action: append` (`vault`, `note`) or `action: create` (`vault`, `folder`, `title`) | a write to that note in the named vault |
| file tools whose path is inside a discovered vault or skill folder | a read or write of that note or skill |

`vault_capture` is not a stock Hermes tool. Its `vault` value has to equal the Globe's id for that vault: the label
given in `HERMES_WORKSTATION_VAULTS`, or else the vault folder's name, in lower case with `-` in place of anything
that is not a letter or digit. If the user has their own note-writing tool and wants it on the Globe,
the mapping is in `src/renderer/graph/touches.ts` with tests in `tests/graph.touches.test.ts`: add their tool's
name and argument shape there, in this clone, and keep the tests green.

## Backend features that some Hermes versions lack

Live review start and end events, ElevenLabs tuning that reaches the SDK, and session costs recorded from the
charge OpenRouter reports rather than from list prices. See
[`plugins/workstation-companion/README.md`](../plugins/workstation-companion/README.md) for the opt-in plugin and
[`compat/README.md`](../compat/README.md) for the source patch of the first two, aimed at maintainers of a Hermes fork.

## Local Workstation state & optional peer discovery

- **`<HERMES_HOME>\workstation\rapid-ask.json`** stores saved standalone **Rapid Response** tabs, Q&As, and default model/thinking/system-prompt preferences (created automatically on first Rapid Response use; read-only for Hermes agents via the bundled `rapid-response` skill).
- **Connected Hermes Instances (`Instances` section above `Sessions`):** Auto-discovers **Nous Cloud** machines from the local gateway's `/api/cloud/machines` (plus optional `<HERMES_HOME>\peerlink\cloud_peers.json` fallback, validating `https://*.agents.nousresearch.com` without waking sleeping machines during discovery) and home-network LAN peers declared under `bot_peers:` in `config.yaml` (using main-only `HERMES_PEER_<NAME>_KEY` lookup when configured). Absent peers or unauthenticated cloud accounts simply keep `This device` listed with zero background errors.

## Peer jobs and answering LAN peers

Sessions sent by another Hermes instance (`source: api_server`) are listed with no setup. Two extras light up only
if the user already runs the separate `peerlink-control` plugin, which is not part of this repository: LAN peers that
have it can be answered from the window, and `<HERMES_HOME>/peerlink/control-audit.jsonl` (read-only) adds an
"Answered by" or "Steered by" line under a session. Without it, nothing changes.

## A habit worth offering: prompt cards for interviews

Workstation renders Hermes's `clarify` tool as clickable multi-question cards with a recommended choice. Skills
that interview the user in plain numbered text get much easier to answer when they call `clarify` instead. If the
user has such a skill and agrees, add one instruction to **their** copy: "when the `clarify` tool is available,
ask each round through it, up to five independent questions per call, recommended option first; fall back to
numbered text only when it is not available." Do not edit a third-party skill without the user's approval, and
note that a hub update may replace the edit.
