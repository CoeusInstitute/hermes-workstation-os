# Events of a turn: tools, usage, sub-agents

Observed on a live gateway. The shipped `fixtures/turn-*.jsonl` are short synthetic turns that replay the core events only; unit tests cover the rest. Provenance and how to re-verify: `docs/protocol-notes.md`.

- **Events seen beyond the ones this app was first designed around:** `agent.step {iteration}`, `platforms.changed`, `projects.changed`, `clarify.request`, `clarify.settled`.
  `clarify.request` and `clarify.settled` are client-local names in the vendored type map and `agent.step` is not in the generated contract either, so none of the three is in `USED_EVENTS`.
- **`session.info` events carry the full system prompt** (tens of KB, the user's memory and profile included). Public fixtures carry no system prompt,
  and main strips it before events reach the renderer (`scrubSystemPrompt` in `src/main/gateway.ts`).
- **`thinking.delta` is the wait line** (a status such as `mulling...`), not reasoning and not a retry. Only text matching `reconnect|retry` means retrying.
- **`tool.complete` has no `summary`.** Fields: `tool_id, name, context, args, is_error, result, duration_s, inline_diff, image_path`.
- **`session.usage` nests a ready-made block:** `payload.usage {context_used, context_max, context_percent, calls, input, output, avg_tps, compressions, active_subagents}`.
- **Background delegation:** the parent replies first; when the child finishes, `subagent.complete` arrives and the result re-enters
  as a new turn whose `message.start` has `display_kind:"async_delegation_complete"` and a `display_text`.
- **A tool run through the `tool_call` wrapper** is reported in `tool.start` under its own name with its own args, so no unwrapping is needed.
