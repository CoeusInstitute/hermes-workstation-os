# Models and platforms

Provenance and how to re-verify: `docs/protocol-notes.md`. What this app does with these facts: `docs/areas/models.md`.

- `model.options {}` returns the platforms (for example `nous`, `openrouter`, `moa`) with their model ids and capabilities but no prices; `model.options {refresh: true}` adds `pricing` (strings such as `$8.00` per million). The order of `providers` is not a preference; `provider` and `model` at the top level are the configured default.
- A session's current platform is `info.provider` in a create or resume snapshot and in `session.info` events. For a stored session it is `model_config.gateway_runtime.provider` in `state.db` (`src/main/stats.ts`); `billing_provider` keeps the platform the session started on and is not updated by a later switch.
- `session.mutate` operation `model` accepts an OpenRouter model id that is not in Hermes's own list, and a platform switch on a session that already has turns.
- A session whose history holds thinking from two platforms stops answering: every later turn fails with HTTP 400, "Your request contains encrypted reasoning or compaction content from multiple providers" (gateway log). A platform change in a session that already has turns is how it gets there, which is why the platform menu warns before one (`src/renderer/chat/ModelMenus.tsx`).
- An OpenRouter model with no provider pin (OpenRouter's provider routing `only`) can be served by several hosts in one session (one model was served by three different cloud hosts in one session). Their encrypted thinking cannot be mixed, so the session fails every later turn with HTTP 400 exactly as after a platform change. A model used for long sessions needs a first-party provider pin.
