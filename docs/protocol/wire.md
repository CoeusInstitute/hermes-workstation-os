# Wire facts

The frames, methods and events this app uses, as observed on a live gateway unless marked. Provenance and how to re-verify: `docs/protocol-notes.md`. When a fixture (`fixtures/turn-*.jsonl`) and this file disagree, the fixture wins: fix the code to the fixture, then fix this file.

The authoritative list of what the app may call or handle is `src/shared/used-contract.ts` (`USED_METHODS`, `MAIN_METHODS`, `USED_EVENTS`); this file holds frame shapes only. `runtime.describe`, `cli.exec` and `llm.oneshot` are main-only.

```
frame out   {"jsonrpc":"2.0","id":"<string>","method":"session.list","params":{...}}
frame in    {"jsonrpc":"2.0","id":"<same>","result":{...}}  or  {"error":{"code":4001,"message":"invalid_params","data":{...}}}
event in    {"jsonrpc":"2.0","method":"event","params":{"type":"message.delta","session_id":"...","seq":12,"execution_generation":3,"payload":{...}}}
Params are strict: an unknown key is refused with invalid_params.

session.list   {limit: 1..200, picker: true}                  -> scope "live": sessions the gateway owns now
               {limit: 1..200, scope: "stored", picker: true} -> older local rows and scheduled runs
               row {session_id, title, source ("local"|"cron"), started_at, last_active_at, message_count, model,
                    running, preview, cwd, workspace, pinned, last_reply}   times are epoch seconds
               Merge both by session_id, live rows first. No cursor; 200 rows each.

session.create {}            -> {session_id, subscription_id, execution_generation, revision, info{model, reasoning_effort, usage, ...}, prompts[], running}
                                The creating socket is subscribed. NEVER send `title` (it is an identity).
session.resume {session_id, omit_messages: true} -> same snapshot shape; attaches this socket. Fires on_session_open.
session.detach {session_id, subscription_id}     -> {detached: true}
session.transcript {session_id, limit, order: "oldest"|"latest", cursor?} -> {rows, next_cursor, reset}
               "latest" returns the newest window in ascending time order.
               rows: {role:"user"|"assistant"|"tool", text, name, context, args, labels[], reasoning, row_id, timestamp,
                      row_kind:"message"|"compaction", display_kind?, display_metadata?{display_text}}
               A row with display_kind is a turn the gateway started (a finished sub-agent): render a marker, not a user bubble.
session.stats  {session_id}  -> token counts, api_calls, context_tokens, model. No cost.   (contract; the window does not call it)
session.info   {session_id}  -> {model, provider, source, enabled_toolsets, ...}. Read-only. (contract; the window reads the event)
prompt.submit  {session_id, text, submission_id: <uuid>} -> {admission_id, status:"queued"|...}
               While a turn runs, prompt.submit always answers queued. The window applies display.busy_input_mode itself:
               Enter calls session.redirect, session.steer or queues, per config.get {key:'busy'} (src/renderer/chat/busySend.ts).
session.interrupt {session_id, execution_generation}          (seen live: with messages waiting, Hermes starts the next one within 1.5 s)
clarify.respond {session_id, execution_generation, prompt_id, answer} -> {status:"resolved"}
approval.respond {session_id, execution_generation, prompt_id, choice} (contract; not exercised live)
session.mutate {session_id, request_id:<uuid>, expected_revision, operation, payload, expected_generation?} -> {revision}
               operations: rename, archive, sidebar, delete, branch, rewind, reset, compress, model, reasoning, workspace
               model payload {model, provider?, reasoning?, confirm?}; reasoning payload {effort}. Policy operations need expected_generation.
model.options  -> {model, provider, providers:[{slug, name, models[], pricing{}, capabilities{<model>:{reasoning, fast}}}]}
config.get {key:"reasoning"} -> {value:<effort>}      cron.manage {action:"list"} -> {jobs:[{job_id, name, next_run_at, last_status, enabled}]}

events   message.start {display_kind?, display_text?} | message.delta {text} | message.complete {text, usage}
         reasoning.delta {text} | thinking.delta {text}  (the wait line) | agent.step {iteration}
         tool.generating {name} | tool.start {tool_id, name, context, args} | tool.complete {tool_id, is_error, result, duration_s, inline_diff}
         session.usage {usage{context_used, context_max, context_percent, calls, cache_hit_pct, active_subagents}}
         session.info {model, reasoning_effort, usage, system_prompt (stripped in main)} | sessions.changed | cron.changed
         subagent.spawn_requested|start|thinking|tool|progress|complete {subagent_id, goal, task_index, model, tool_name?, status?}
         clarify.request {prompt_id, execution_generation, question, choices[], multi_select, timeout_s} | clarify.settled {prompt_id}
         (clarify.request, clarify.settled and approval.request are client-local names in vendor/hermes-shared/src/gateway-events.ts,
          not notifications of the generated contract; agent.step arrives live but is in neither, so none of them is in USED_EVENTS)
server requests: the vendored client emits 'request' {id, method, params, respond(), fail(), decline?()}; main handles them
         in src/main/gateway.ts. Clarify arrives as one only when prompt.submit carries clarify_batch (docs/protocol/prompts.md).
```

Read in the vendored contract (`vendor/hermes-shared/src/gateway-contract.generated.ts`) and this app's use of it, not run against a live gateway:

- `image.detach {session_id, path}` -> `{detached, count}`: takes an image staged by `image.attach_bytes` out of what the next turn will carry. The window calls it when an attached image's chip is removed.
- `plugin.card {plugin_id, card_id, text, directive?}` (event): a plugin's card, already stored by Hermes as a row with `display_kind: 'plugin_card'`. The window draws `text` and ignores `directive`.
- `session.info` (event) also carries `revision` and `execution_generation` (observed live; the shipped synthetic fixtures do not carry them): the fences the next `session.mutate` is made with. An event whose `revision` is older than the one known is stale.
