---
name: hermes-self-audit
description: Use when auditing Hermes memory/skills. Measure, report.
version: 1.0.0
author: Hermes Workstation OS
license: LicenseRef-MITNC-1.0
platforms: [windows, linux, macos]
metadata:
  hermes:
    tags: [Hermes, audit, memory, skills, evaluation]
    related_skills: [lessons-learned, cron-autopilot, repo-docs-audit]
---

# Hermes Self-Audit

Measure whether accumulated skills, memory, persona and plugins help, hurt, or only add cost, and review whether the pieces of the harness work and cohere.

## When to Use

- The user asks to audit Hermes, or to test whether memory and skills are worth their overhead.
- A published Hermes audit kit or guide (task suite, verifiers, scoring) is handed over.
- A before/after comparison is needed after a large harness change.
- The user asks whether memory, skills, plugins and routing work and cohere: a health review (section 5, no A/B).
- The user asks about skill and plugin selection, hooks, sub-agent routing, bloat or update fragility (section 5, step 9).

Not for ordinary configuration troubleshooting (`hermes doctor`) or a quick memory size check.

## Safety

- The audit is read-only by default. An audit request is not a repair request: report findings and apply nothing until the user approves a specific batch.
- Never delete skills, memory entries, sessions or plugins without the user's explicit approval. Prefer recoverable actions (`hermes curator archive`, `hermes plugins disable`) over removal.
- Back up before any pruning or config change: `hermes backup` (or `hermes backup --quick` for config, state.db, .env, auth and cron), plus `hermes curator backup` before touching skills.
- Never print secrets. `hermes config get` masks credential-shaped values; never pass `--raw`. Read API keys into variables, never echo them. When redacting a config dump by key name, match `key|secret|password` and whole-word `token` only: a bare `token` pattern also hides numeric knobs such as `contextTokens`.
- Never change the measured profile's settings during a comparison, keep all artifacts local, and label an adapted harness as adapted.
- Do not run proposed follow-up tests automatically; they change the measured state or spend quota.

## 1. Pick the route before building anything

- **Kit runner:** use the kit's own runner only if its own preflight passes for this profile's provider. Do not bypass that gate and do not switch the user's provider to make it pass.
- **Adapted comparison:** everything else. Reuse the kit's task suite, verifiers and scoring unchanged; adapt only execution (section 2).
- **Read-only review:** if there is no way to isolate execution, say plainly that no controlled comparison was run.

## 2. Isolated comparison on stock Hermes

- **Run every arm in a throwaway profile, never the measured one.** `hermes profile create <audit-name> --clone` copies config.yaml, .env, SOUL.md, skills, `memories/MEMORY.md` and `memories/USER.md`, installed plugins and the external memory provider's config; sessions, state.db and cron jobs start empty. Make a fresh clone per arm and per rerun. List the clones in the closeout; delete them (`hermes profile delete <name>`) only on the user's go.
- **Run attempts headless.** `hermes -p <audit-name> -z "<task>" --usage-file <attempt-dir>/usage.json` prints only the final answer and writes estimated cost, token counts, model and API-call count even when the run fails. One-shot mode auto-bypasses approvals, so attempts must run in the throwaway profile and, ideally, a container terminal (below).
- **Start each attempt in its own empty workspace directory.** One-shot mode loads AGENTS.md and other context files from the working directory, so a stray rules file there contaminates one arm.
- **Baseline arm:** `--ignore-rules` skips AGENTS.md, SOUL.md, .cursorrules, memory and preloaded skills for that run. It does not remove the skills index; if skills are under test, build the baseline as a separate throwaway profile without them and record exactly what differs between arms.
- **External memory:** if the user runs an external memory provider (`hermes memory status`), a clone carries its config and may still point at the user's real store, so attempts would write into it. Run `hermes -p <audit-name> memory off` in every arm unless the provider itself is under test, and record that external memory was excluded.
- **Terminal isolation:** if Docker is available, set `terminal.backend` to `docker` in the throwaway profile (`hermes -p <audit-name> config set terminal.backend docker`). Prefer this over swapping the terminal handler yourself (pitfalls 1 to 3).

## 3. Pitfalls that invalidate a run

1. Only for a custom harness around `AIAgent`: tool handlers are called as `handler(args, **kwargs)` with a dict first. A wrapper that expects a string first raises `TypeError` and silently degrades attempts to file-tool fallbacks.
2. If you route only the terminal into a container, file tools (`read_file`, `write_file`, `patch`, `search_files`) still run on the host. Map the suite's container prefix (for example `/workspace`) to the attempt directory for them.
3. `build_environment_hints()` describes the host unless `terminal.backend` names a remote or container backend. A hand-swapped handler therefore tells both arms they run on the host; override the hints so both arms describe the container, or use the built-in backend.
4. Hand-built container isolation: `docker run --rm --network none --read-only --cap-drop ALL --memory 512m --pids-limit 128 -v <attempt-dir>:/workspace:rw -w /workspace <image> bash -lc <cmd>`. No provider keys, no profile mount, no network.
5. Kill stale runs by process command line, not by shell PID. A surviving runner keeps spawning workers; filter the interpreter processes for the runner script and the audit directory.
6. When the adapter changes, discard the partial run: mark it interrupted with a note, start a new tag, and never mix attempts across adapter versions.
7. Freeze the measured profile before the run (hash config.yaml, `memories/`, the skills tree and SOUL.md) and re-hash after. Report `source_unchanged` and the config SHA-256. Any change means the comparison is invalid.

## 4. Reading the result and closeout

- The verdict is per distinct task, not per attempt. Ties plus one loss is inconclusive; do not turn that into a claim.
- Token totals include cached input. Report cost separately and label it an estimate (`--usage-file` costs are estimates).
- Report the always-on cost as characters or bytes: `hermes prompt-size --json` (offline) breaks the fresh-session prompt into system prompt, skills index, memory, user profile and tool-schema JSON per toolset and per skill. Report measured prompt tokens per model call where the run recorded them; never report guessed token savings.
- Zero `skill_view` calls on generic coding tasks is normal. It does not prove skills are useless for the user's real work.
- Treat one failure as one failure. Read the transcript before blaming memory, and check whether the task wording itself was ambiguous.
- Write `assessment.md` in the audit directory: finding, measurements, evidence with local paths, confidence and limits, next useful test, and a method header (route, kit revision, suite hash, `hermes --version`, model, repetitions, run ID). If the user keeps a notes vault, record the durable result there; keep MEMORY.md to a one-line pointer at most, and only with the user's OK.

## 5. Whole-harness health review (no A/B)

No controlled comparison is run; say so. Read first, log every command, and report before repairing anything. Session data lives in `<HERMES_HOME>/state.db`; open it read-only (`sqlite3.connect("file:<path>?mode=ro", uri=True)` in Python). Useful columns: `sessions.source` (`cron`, `subagent`, interactive sources), `sessions.model`, `sessions.title`, `sessions.actual_cost_usd`, `sessions.estimated_cost_usd`, `sessions.system_prompt_hash` -> `system_prompts.prompt`, and `messages.role`, `content`, `api_content`, `tool_calls`.

1. **Baseline:** `hermes status`, `hermes doctor` (no `--fix`), `hermes cron list`, `hermes cron doctor`, `hermes mcp test <name>` per enabled server, `hermes plugins list --plain --no-bundled`, `hermes skills list-modified`, `hermes curator status`, `hermes hooks list`, `hermes memory status`. `hermes skills check` contacts the hub and is slow; run it in the background.
2. **Prompt leakage and cost:** `hermes prompt-size` for the fresh-session budget. Then read the stored prompt of the newest interactive session (`sessions.system_prompt_hash` joined to `system_prompts.hash`) and split it by section headers. Anything foreign in the project-context section, such as another tool's rules file picked up from the working directory, is a finding. To check for a plugin's section, match the header `## Plugin Context: <name>`, never the bare plugin name: memory often mentions plugins by name, so a bare match reports a disabled plugin as still present.
3. **Built-in memory:** `memories/MEMORY.md` and `memories/USER.md` stay under `memory.memory_char_limit` and `memory.user_char_limit`; no duplicate or near-duplicate entries (facts re-added in new words); every pointer (path, skill name, cron job, profile) resolves; every claim about routes, cron jobs, profiles and caps matches `hermes config get <key>` and `hermes cron list`.
4. **External memory (only if the user runs an external memory provider):** with that provider's own tools or SDK, count entries per view, find duplicates by normalized text and junk by pattern (command output, process ids, commit hashes, background-process chatter), check its queue, and compare any stored user profile against reality. Prove a write -> read round trip only with the user's OK, because it writes to their store. Keys come from the environment and are never printed.
5. **Notes vault (only if memory or skills point into one):** every pointer resolves; scan for broken links and orphans with your own read-only pass. Fix only unambiguous breaks, and only on the user's go.
6. **Skill use:** `hermes curator usage` shows activity and idle days with provenance. From state.db, list per-session `skill_view` and `skill_manage` calls and `[IMPORTANT: The user has invoked ` preloads beside the first user prompt, and judge each match by hand; cron preloads are by design. The curator archives curator-managed skills idle for `curator.archive_after_days` (default 30) and never touches bundled or hub skills; propose `hermes curator pin <name>` for rarely used but critical skills.
7. **Stale doctrine:** grep skills and their references for facts that stopped being true (cron jobs, profiles, versions, caps, scheduled tasks) and report the owning skill.
8. **Lessons and background review:** if the `lessons-learned` skill is installed, read its topic files and flag lessons that stopped being true. Check `memory.nudge_interval` and `auxiliary.background_review.extra_tools`; grep `agent.log` for `Background review complete` (how often reviews fire, calls and tokens) and `Background review denied non-whitelisted tool:`. `extra_tools` can only admit tools already in the parent's schema, and the review fork runs with `skip_memory=True`, so an external memory provider's tool listed there may be admitted yet fail; confirm successful calls in the logs before trusting it.
9. **Selection, hooks and routing** ("what loads every session and every turn, and is it used"). Measure, then compare against about 14 days of use:
   - **Tool block:** the toolset table from `hermes prompt-size`. A toolset with a large share and zero calls is the finding; check kanban boards and other profiles' state.db before calling a lane dead.
   - **Per-turn injection:** for user rows in `messages`, `len(api_content) - len(content)` is what the external memory provider and plugin user context added to that turn; tag it by marker (`<memory-context>` for provider recall). The injected block stays on that row and is replayed on every later request while the row is in context, so it multiplies with session length. Cap it with the provider's own budget knob (for Honcho, `contextTokens`). "Once per session" is not cheap by itself: every cron run is its own session, so repeat the measurement on `source='cron'` sessions before calling a hook healthy.
   - **Use:** parse `messages.tool_calls` JSON for the window and count by function name. Unwrap deferred calls (`tool_call` -> `calls[].name`) and read `skill_view` -> `name`. Sessions with `source='subagent'` record the model each child actually ran on.
   - **Plugin hooks:** per plugin, grep its source for `register_hook(`, `register_system_prompt_section(` and `register_middleware(`, and read `hermes plugins show <name>`. A plugin whose settings are all off can still bind every hook and a prompt section in `register()`; judge it by what `register()` does, not by its settings.
   - **Enable state against memory:** compare `hermes config get plugins.enabled` with what memory says is disabled or removed. Installs and toggles from other surfaces may re-enable a plugin; report it as a question, not a fault.
   - **Duplicates across sources:** a plugin-shipped skill (`<plugin>:<skill>` in the index) beside an older top-level copy of the same skill, and a plugin MCP server beside an `mcp_servers` entry of the same name (logged as `Portable MCP server '<name>' conflicts with native config`).
   - **Cron cost after a main-model change:** a job's model resolves per-job pin, then `cron.model`, then `model.default`, so an unpinned fleet silently follows a premium chat model. Group `source='cron'` sessions by `title` and `model` with average `actual_cost_usd` (fall back to `estimated_cost_usd`) for the last 10 days; a step change on the date `model.default` changed is the finding. `hermes insights --days 10 --source cron` gives a quick total. The knobs are user-owned (`cron.model` plus `cron.model_provider`, or `hermes cron edit <id> --model <model> --provider <provider>`): report the numbers and apply only on the user's go.
   - **Sub-agent routing:** `hermes config get delegation` is the truth (empty `model` and `provider` inherit the parent). Check routing claims in memory and notes against it and against `sessions.model` for `source='subagent'`.
   - **Warnings:** read `errors.log` and `gateway.log` (`hermes logs errors`, `hermes logs gateway`; `hermes logs list` lists the files). Group ALL warning lines by message with the timestamp and session id stripped, and keep each class's LAST timestamp; never pre-filter by keyword, which misses classes logged by other components (an MCP config conflict logs from the MCP transport, not from plugins). Compare with the newest `Starting Hermes Gateway` line in `gateway.log`: a class that stopped before the last start is resolved, not a finding.
   - **Update fragility:** `hermes skills list-modified` lists bundled skills edited locally, which `hermes update` skips. Plugin auto-update (`hermes plugins auto-update`, on by default) applies catalog updates unattended, so a local patch to a catalog plugin does not survive; flag any such patch. Note SKILL.md files that are very large, because they load in full on every use.
   - **Applying an approved batch:** back up first (Safety), apply, then diff old against new config with `yaml.safe_load` and explain every changed path. `hermes tools disable <toolset>` and `hermes plugins disable <name>` change config for new sessions; prove the result in a fresh process (`hermes prompt-size`, one `hermes -z` turn that exercises the change). A running gateway keeps what it loaded; ask before `hermes gateway restart`.
   - **Report:** a ranked table with evidence, the user's decisions kept separate from housekeeping, and nothing applied without the user's go.
