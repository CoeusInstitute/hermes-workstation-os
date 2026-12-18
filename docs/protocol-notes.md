# Protocol notes

How this app talks to the Hermes gateway (JSON-RPC over WebSocket, events, server requests, ticketed loopback HTTP routes, prompts, sessions, voice, cron) and what was proven about the libraries it stands on, filed by topic in `docs/protocol/`. Read the file for the topic a change touches.

| Topic | File |
|---|---|
| Frames, methods and events in use | `docs/protocol/wire.md` |
| Sessions: create, list, attach, send, timing | `docs/protocol/sessions.md` |
| Events of a turn: tools, usage, sub-agents | `docs/protocol/turn-events.md` |
| Prompts: clarify, approval, server requests | `docs/protocol/prompts.md` |
| Models and platforms | `docs/protocol/models.md` |
| Configuration, the command runner and keys | `docs/protocol/config-and-keys.md` |
| Voice, dictation tickets and cron | `docs/protocol/voice-and-cron.md` |
| The tab channel, delivered files and saved logins | `docs/protocol/canvas-and-bridge.md` |
| Electron, Chromium, xterm and Node (not the gateway) | `docs/protocol/platform.md` |

## Where these facts come from

The facts were observed against a running gateway while this app was built, or read in Hermes's source where a fact says so. Every method, event, route and file name kept here was checked against this checkout: the gateway contract vendored in `vendor/hermes-shared/` (the Hermes revision it was synced from is the `sha` in `vendor/hermes-shared/UPSTREAM.json`) and this app's own source. Frame evidence is in `fixtures/turn-*.jsonl` (scrubbed synthetic traces) unless a command is named. `scripts/spike.ts` is an optional live diagnostic: it costs one turn, creates a real session titled `hw-spike ...` and writes no fixture.

Hermes changes. Before relying on a fact, re-verify it against `vendor/hermes-shared/src/gateway-contract.openrpc.json`, `src/shared/used-contract.ts` and `tests/contract.test.ts` (after `npm run sync`, `npm test` fails when Hermes drops a method or event this app lists). When a fact turns out wrong: fix the code to reality, then correct the fact in its topic file in the same change.

Counts and timings are from one Windows install and only show orders of magnitude.
