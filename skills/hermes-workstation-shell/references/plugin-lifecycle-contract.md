# Plugin lifecycle: what Hermes accepts and answers

Read before changing install, enable, disable, update, remove or the catalog in Capabilities (`src/renderer/plugins/CapabilitiesTab.tsx`, `cap:plugin*` handlers in `src/main/hermesApi.ts`). Every row was read in the Hermes handler or probed against a live gateway; re-read after a Hermes update (`npm run sync`), because these shapes move. A guessed field reads as empty with no error.

## Where the truth is

- Hermes Agent source (the `hermes-agent` checkout or the upstream repository, not this repo): HTTP routes in `hermes_cli/web_routers/dashboard_ui.py`, bodies in `hermes_cli/web_models.py`, logic in `hermes_cli/plugins_cmd.py`, `plugins_cmd_install.py`, `plugins_cmd_update.py`, `plugins_cmd_remove.py`, `plugins_auto_update.py`, `plugins_activation.py`. File names move between Hermes releases: search for the route string if one is gone.
- RPC twin: `plugins.manage` in `tui_gateway/methods_tools.py` (same core functions).
- Types in this repo: `vendor/hermes-shared/src/gateway-contract.generated.ts` (`PluginsManageResult`, `AgentPluginRow`, `PluginActivation`, `PluginUpdateAllRow`, `PluginScanFinding`). The HTTP routes return the same dicts.

## Reads

| Call | Answer | Notes |
|---|---|---|
| `GET /api/dashboard/plugins/hub` | `{plugins: [{name, version, description, source, runtime_status, has_dashboard_manifest, dashboard_manifest, path, can_remove, can_update_git, auth_required, auth_command, user_hidden, removed_reason}], orphan_dashboard_plugins, providers}` | `runtime_status` is `enabled`, `disabled` or `inactive`. No `key` field: the key is the part of `path` after `/plugins/`. Cached 5 s and dropped by every mutation, so each open rebuilds it. |
| `plugins.manage {action: 'list'}` | `{plugins: AgentPluginRow[], user_count, bundled_count}` | Row: `name`, `key`, `status` (`enabled`, `disabled`, `not enabled`), `source`, `tools[]`, `update_available`, `catalog_name`, `catalog_tier`, `installed_sha`, `settings_schema`, `servers`. There is no `provides_tools` or `provides_hooks`. |
| `GET /api/dashboard/plugins/catalog` | `{entries, removed, generated_at}` | Large (thousands of entries, about 10 MB, several seconds). Entry: `name`, `title`, `description`, `maintainer`, `tier` (`official`, `verified`, `community`), `category`, `repo`, `docs_url`, `version`, `image` (an https GitHub address on some entries, else empty), `screenshots`, `capabilities` (`provides_tools`, `provides_hooks`, `provides_middleware`, `requires_env`), `installed`, `installed_sha`, `update_available`, `runtime_status`, plus long prose fields. No `stars`, `featured` or dates: those are only in the published snapshot native Desktop reads (`https://nousresearch.github.io/hermes-agent/docs/api/plugins.json`, camelCase fields; `PUBLIC_PLUGIN_FEED` in `src/main/hermesApi.ts`), and the curated picks are in `vendor/hermes-shared/src/catalog-curation.json`. Use `installed`: a catalog name can differ from the installed folder (`hermes-memory-wiki` installs as `plugins/memory-wiki`). |
| `GET /api/dashboard/plugins/auto-update` | `{auto_apply, check_hours}` | |
| `GET /api/dashboard/plugins/rescan` | `{ok, count}` | Rescans dashboard manifests only, not agent plugin discovery. |
| `GET /api/plugins/<name>/<route>` | the plugin's own answer, or 404 `{detail: "Plugin not found"}` | The 404 means Hermes serves no such plugin: removed or switched off. Hermes mounts a plugin's routes on the first request after it is installed or enabled, so no gateway restart is needed and the window must never ask for one; an open tab only has to ask again (`PLUGINS_CHANGED`). `plugins:status` counts only that 404 as no backend; a slow or failing route is still a mounted one, and its tab shows the error. |

## Changes

| Call | Request | Answer |
|---|---|---|
| `POST /api/dashboard/agent-plugins/install` | `{identifier, catalog_name?, force = false, enable = true, ref?}` (`identifier` may be `''` with a `catalog_name`) | `{ok, plugin_name, warnings[], python_dependencies[], missing_env[], enabled, known_issues[], gateway_reloaded, activation, restart_required}`. Any refusal is HTTP 400 with the text in `detail`: a scan block starts `Security scan blocked plugin install:`, an existing tree says `already exists`. `force` replaces an existing copy and accepts a `caution` scan, never a `dangerous` one. |
| `POST .../agent-plugins/{key}/enable` and `/disable` | empty body; address by canonical key (`image_gen/fal`) | `{ok, name, unchanged, restart_required, gateway_reloaded?, activation?}`. Disable is a config change only: Hermes cannot unload a plugin, so the running gateway keeps it until restart (`restart_required: true`). Enable loads it now. |
| `POST .../agent-plugins/{name}/update` | optional `{accept_capabilities: true}` or `{force: true}` | `{ok, name, sha?, unchanged, warnings[], ...activation fields}`. Two answers arrive as HTTP 200 with `ok: false` and change nothing: `{consent_required, error, delta, delta_lines}` (the new pin adds capabilities; retry with `accept_capabilities`) and `{scan_blocked, scan_verdict, scan_findings: [{severity, description, file, line, ...}]}` (retry with `force` for `caution` only). A retry with an empty body gets the same answer again. |
| `POST .../agent-plugins/update-all` | empty body | `{results: [{name, status, detail}], skipped: [{name, reason}], current}`; `status` is `updated`, `current`, `failed` or `needs_review`. A `needs_review` row changed nothing: that plugin's own Update walks the consent or scan review. |
| `DELETE .../agent-plugins/{name}` | none | `{ok, name, cleared_memory_provider?}`. Removes the tree, its entries in `plugins.enabled`, `plugins.disabled` and `plugins.entries`, and its grants; a bundled plugin is refused. The running gateway keeps what it loaded until restart. |
| `PUT /api/dashboard/plugins/auto-update` | `{enabled: bool}` | `{auto_apply, check_hours}` |
| `plugins.manage {action: 'settings', key, values}` | non-secret keys of the row's `settings_schema` | `{ok, name, written[], plugin}` |

`activation` (after enable, install, update): `activated_now` (kinds live in the running gateway: `gateway_commands`, `gateway_transforms`, `hooks`, `callbacks`, `locales`, `provider`), `live_now.mcp_servers` (each `connected` or with `error`) and `live_now.skills`, `deferred` (`tools`, `prompt`: from the next session), `missing_dependencies` with `missing_in` (`gateway`, `backend`: only a restart of that process loads them), `load_error`. `restart_required` is true when no gateway answered or dependencies are missing.

## Neighbouring calls the Capabilities tab and the cron panel make

Read in the Hermes handler and checked against live answers; the same warning applies: a guessed field reads as empty with no error.

| Call | Answer | Notes |
|---|---|---|
| `GET /api/actions/{name}/status` (`hermes_cli/web_routers/actions.py`) | `{name, running, exit_code, pid, lines[]}`, plus `action_id` and `receipt` for `hermes-update` | The log tail is `lines`. There is no `tail`, `status`, `error` or `output`: a reader of those shows "failed: check log" for every failure and no last line for a success. |
| `GET /api/mcp/servers` | rows `{name, transport, url, command, args, env, auth, enabled, tools, source, plugin}` | `env` values Hermes holds secret arrive as `***`. `auth` is `oauth` or null: offer Auth only for `oauth`. `source` is `config` or `plugin`; a row with `plugin` set comes with that plugin, and toggle, auth and remove answer 409 "provided by plugin ... cannot be modified", so draw no such control for it (Test still works). |
| MCP catalog install (`install_mcp_catalog_entry` in `hermes_cli/web_routers/mcp.py`) | `{ok, name, background: true, action}` for an entry with a git step, otherwise a synchronous install | `name` is always the entry's name and says nothing about a background job: branch on `background`, then poll `/api/actions/{action}/status`. A catalog entry carries `required_env: [{name, prompt, required}]`, `transport`, `auth_type`, `source`: name the keys it reads after a synchronous install. |
| Skills hub search and official list (`hermes_cli/web_routers/skills.py`) | rows with `name`, `identifier`, `description`, `source`, `trust_level` | `trust_level` is `builtin`, `trusted` or `community`. A community skill is unreviewed text Hermes will follow: two clicks, like a community plugin. |
| `cron.manage {action, name}` (`tui_gateway/methods_tools.py`) | the job, or the list | `name` is handed on as the job id: send `job_id` for pause, resume and remove, never the display name (`src/renderer/cron/CronPanel.tsx`). Read a job's runs by id (`cron:runs` in `src/main/ops.ts`). If you ever match runs by session title instead: a scheduled run's session has source `cron` and the title `<job name> · <Mon DD HH:MM>`, so match on `name + ' · '`; a bare prefix gives "Backup" the runs of "Backup logs". |
- **An update that fails with `[WinError 32]` on the plugin folder, or demands a terminal to review new Python dependencies, is a Hermes-side defect, not the window's.** Why: a portable plugin's MCP server runs with the plugin folder as its cwd, which blocks the publish rename on Windows, and core's `plugin_surface` reads dependencies from the manifest but not `pyproject.toml`. Fix: close what runs from that plugin's folder and update again, or review the dependencies in a terminal; do not change the window for it.
- **The per-plugin `/update` route does not run unattended.** Why: a sequential batch built on it skips the extra holds `update-all` applies to git installs (capability widening, `--ref` pins). Keep that gap stated when changing the batch run.

## Rules that follow

- Catalog installs re-pin and have no `.git`, so `can_update_git` is false for them: offer Update from the row's `update_available` as well, or they can never be updated from the window.
- Show the catalog through a search over trimmed fields (`trimCatalog` in `src/shared/pluginOutcome.ts`), reviewed tiers first; never a slice of the first rows.
- Timeouts above Hermes's worst case: a clone may run for `plugins.clone_timeout_seconds` (300 s), so install and update get 330 s; update-all runs one plugin after another for minutes, so 900 s (`src/main/hermesApi.ts`). An abort in the window does not stop Hermes.
- After every change say what the answer says: live now, from the next session, or after a gateway restart.
- A canvas tab outlives its plugin: `PluginGate` shows the missing state and leads to Capabilities, whose card offers Install (by the registry's `catalogName`) or Enable.
- Installing a community entry takes a second click, like an outside address: it is unreviewed code that runs inside Hermes, and community entries outnumber official and verified ones by far.
- A plugin list that takes 10 s or more is a Hermes core lookup (`plugins.manage` rebuilds every row), not the window: look in Hermes, not in this repo.
- Address update and remove by the row's key (its folder under `plugins`), like the switch; the display name is only what is shown. Both routes also resolve a manifest name, but a name shared with a bundled plugin is refused as bundled.
- The install box takes a Git URL or `owner/repo[/subfolder]`. Hermes reads a bare local path as a GitHub `owner/repo`, so never offer one.
- Build each notice with `src/shared/pluginOutcome.ts` (`describeToggle`, `describeInstall`, `describeUpdate`, `describeUpdateAll`, `describeRemove`, `reviewOf`); a new answer field gets its case there and in `tests/pluginOutcome.test.ts`.

## Typical timings against a live gateway

Measured on one Windows machine; re-measure after a Hermes update before changing a timeout. Enable about 6.5 s (the switch flips at once, Hermes rediscovers every plugin twice), disable about 2 s, install of an official catalog plugin about 16 s, removal about 8 s, one catalog update with a new Python dependency about 110 s, update-all with nothing to apply about 60 s, a `plugins.manage settings` write 7 to 8 s (it rebuilds every row), catalog fetch 6.5 to 9 s, hub about 2 s. The memory-wiki backend takes from about 18 s to over a minute for its first read after an install or a gateway restart, so its tab waits 60 s (`src/renderer/plugins/MemoryWikiTab.tsx`).

## Exercising it for real without leaving a trace
- **The dev copy talks to the live Hermes install.** Why: only the Electron profile is separate, so Update, Update all, Install and Remove clicked there change the real plugins, and Update all applies every consent-free update. Click them only when that change is wanted; otherwise stub the bridge in a jsdom test.

- Switch: a bundled provider plugin that is already disabled (for example `web/brave_free`): enable, then disable. Read the notice after each.
- Install and remove: an official catalog plugin with no tools, hooks or keys (`hermes-memory-wiki`, through its canvas card), then its bin with a pause between the two clicks; a double click must not delete it.
- Settings: flip a boolean of a plugin with a `config_schema` and flip it back; the write leaves the default stored under `plugins.entries.<plugin>`, which `hermes config unset -- plugins.entries.<plugin>` removes.
- Before the first change copy `config.yaml`; afterwards compare the two with `yaml.safe_load` in Hermes's own Python, never by bytes: the enable and disable writer leaves LF line endings until the next ordinary config write. Also check the plugins folder for leftovers.
