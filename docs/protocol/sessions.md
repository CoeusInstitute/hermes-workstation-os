# Sessions: create, list, attach, send, timing

Provenance and how to re-verify: `docs/protocol-notes.md`. Timings are from one install.

## Observed live

- **Session id on `session.create`:** `session_id` (also `stored_session_id`, same value). Form `local-<64 hex>`.
- **Events after create** arrive on the creating socket with no `session.resume`. The create result carries a `subscription_id`.
- **Join to `state.db`:** `sessions.id` in Hermes's `state.db` equals the gateway `session_id`. No mapping is needed for cost (`src/main/stats.ts` reads it per call and holds no handle).
- **Parity:** `scripts/parity_check.py` (read-only) compares the newest `hw-spike` session made by `scripts/spike.ts` with a native Desktop row in `state.db`; `source` and `platform` matched. `session.info` reports `source=gui` for a session this app creates, as native Desktop creates with `source: 'gui'`, and its system prompt carries Hermes's desktop-app platform paragraph.
- **`prompt.submit` needs a submission id.** Without `submission_id` the gateway answers `invalid_params`. Desktop stamps a UUID per submit; so does this app.
- **A title on `session.create` is an identity.** The same title returns the same session. The window never sends a title on create; `scripts/spike.ts` sends a unique, timestamped one on purpose.
- **The session list is two calls.** `session.list {limit:200, picker:true}` (scope `live`) returns the sessions the gateway owns now; `scope:"stored"` returns older local rows and scheduled runs. Neither contains the other. The sidebar merges both by `session_id`, live rows first.
- **Plugins and their hooks apply to sessions this app creates** exactly as to native Desktop's: same harness.
- A second client attaching to a session whose turn was started in native Desktop streams that turn and does not disturb it.
- After the socket drops, the client reconnects in about five seconds; a turn keeps running in the gateway meanwhile and a resume picks it up again.
- Sending: the gateway's IPC round trip is a few milliseconds in a quiet window. `session.create` takes seconds before it answers (3 to 5 s observed): the gateway log shows plugin discovery running again, then the tool registry and tool search, then the MCP servers, so it grows with what is installed. The next prompt in the same session is admitted in tens to hundreds of milliseconds. First token waited 10 to 15 s on provider reasoning, so this app's own overhead is small; what felt sluggish was the dead time before admission and a transcript refetch after `message.complete`.
- A freshly created session reports `running: false` until the prompt is admitted, so adopting its snapshot in the UI resets a busy indicator.
- `session.resume` twice on one connection answers with the same `subscription_id`: a connection has one subscription per session. A `session.detach` with that id therefore ends it for every part of the client that was listening.
- A resume snapshot says `running` and carries pending prompts, but not which tool is running; the first event after attaching does.
- `session.resume` fires the gateway's `on_session_open` plugin hooks, so browsing a session must not resume it (`src/renderer/chat/attachPolicy.ts`).
- An empty session made ahead of its first message appears in the live list with `message_count` 0; `session.mutate` `delete` with the create snapshot's `revision` and `execution_generation` removes it.
- `prompt.submit` during a running turn answered `{status: "queued"}` (`display.busy_input_mode: interrupt`, a text-only message); the running turn finished its tools and its reply, then the queued message ran as the next turn.

## Read in source

- `session.list` has no cursor and `limit` is 1 to 200 per scope, so a scope that returns 200 rows may lack older sessions: a client must not read "not listed" as "gone" then. The window treats a list with 200 rows in either scope as incomplete (`LIST_CAP` in `src/renderer/sessions/useSessions.ts`; `docs/areas/sessions.md`).
