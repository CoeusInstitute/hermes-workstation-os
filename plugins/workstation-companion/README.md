# workstation-companion (optional Hermes plugin)

Three Workstation features need backend behavior that some stock Hermes releases do not have. This local plugin
supplies them without editing the Hermes checkout. **It is opt-in. Workstation runs without it.**

| Feature in the UI | What the plugin adds | Without it |
|---|---|---|
| Live "Self-improvement review active" indicator, review rail and banner | `status.update` events with kind `review_start` and `review_end` on the local session stream while the post-turn review runs | The final review summary still appears. The live indicator stays idle. |
| ElevenLabs sliders (Stability, Similarity Boost, Style, Speed, Speaker Boost) | Forwards `tts.elevenlabs.*` (and `tts.speed` as fallback) as `voice_settings` on file and streaming synthesis | Values save in Settings but do not change the voice. |
| Session metrics `Cost`, its Main / Aux / Sub-agents split and the sidebar's Cost order | Records the charge OpenRouter reports on a response (`usage.cost`, plus the provider's own bill on a bring-your-own-key request when both amounts are present) in place of a list-price estimate. Records session-scoped `llm.oneshot` inference, which the voice narrator uses, under its session | Costs stay Hermes's estimates from list prices, which can differ from the bill when OpenRouter serves another endpoint or tier. Narration inference is missing from the session total. |

## Read this before enabling

- **It wraps Hermes functions in memory** (`agent.background_review.spawn_background_review_thread`,
  `gateway.run_turn_runner.TurnRunner._make_bg_review_callbacks`,
  `speech.synthesis.providers._generate_elevenlabs`, `tools.tts_tool._generate_elevenlabs`,
  `speech.synthesis.streaming.ElevenLabsStreamer.stream`, `OpenRouterProfile.get_usage_cost`,
  `agent.usage_pricing.estimate_usage_cost`, `gateway.session_llm_oneshot.oneshot`). Hermes's curated-catalog validator rejects that on
  purpose (`hermes plugins validate` fails the "no core override" rule). `hermes plugins doctor` passes. This is a
  local plugin for people who accept in-process patching. Prefer native support when your Hermes has it.
- **It stands down on its own.** Each hook does nothing when the running Hermes already has the feature, when an
  expected attribute is missing, or when another plugin already wrapped the same function. One exception: the
  `url` cost seam cannot detect native support, so it always wraps and returns the same reported charge a native
  lookup would. A tuned synthesis call that fails before producing audio falls back to the stock function, and a
  cost lookup that fails falls back to the stock estimate.
- **It writes no config and keeps no data of its own.** The voice hook sends the same ElevenLabs request and
  writes the same audio file the stock function would, with the tuning values added. The cost hook makes no
  request: it reads fields already present in the response, changes which amount Hermes's own usage writer
  records, and lets that writer record session one-shots it would otherwise skip.
- **The cost hook changes what Hermes records from then on, for every client.** The CLI, Desktop and usage
  reports read the same records, so they show the reported charge too. Sessions recorded earlier keep their
  estimates. Other providers keep their own pricing; the one-shot seam records a session one-shot on any
  provider. A one-shot is recorded only after Hermes's own validation and authorization accepted it, and only
  for a caller allowed to submit to that session. A custom provider entry pointed at openrouter.ai keeps the
  estimate, and so does a bring-your-own-key response that lacks either amount.
- **Removal is complete:** `hermes plugins disable workstation-companion`, restart the gateway at a safe moment,
  then delete `<HERMES_HOME>\plugins\workstation-companion` if you want it gone.

## Check first, then install (agent or human)

1. See what your install supports. The first command needs only Python 3.10+. The second runs inside Hermes's own
   Python from the Hermes source folder: it imports modules and writes a few short-lived files in the temp folder,
   which it removes. Neither touches a running gateway.

   ```powershell
   python plugins\workstation-companion\selfcheck.py
   # optional, with Hermes's Python (path differs per install; see AGENT_INSTALL.md section 5b):
   # & '<hermes python>' -c "import hermes_bootstrap, runpy, sys; sys.argv=['selfcheck.py','--hermes']; runpy.run_path(r'<clone>\plugins\workstation-companion\selfcheck.py', run_name='__main__')"
   ```

   `SELFCHECK PASSED` is required. In the `--hermes` report, `native` means you do not need the plugin for that
   feature, `supported by plugin` means it can help, `unsupported` means it will stay idle on this version.
   The cost hook reports three seams (`reported`, `url`, `oneshot`). `not loaded in this process`
   marks a gateway module the report could not import outside the gateway.
2. Copy with the installer, which never overwrites and never enables:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -InstallCompanion
   hermes plugins doctor workstation-companion
   ```

3. The user decides: `hermes plugins enable workstation-companion`, then restart the gateway when no turn is
   running. Do not restart a gateway that is serving the installation conversation.
4. Verify live, with consent: after a normal turn that triggers a background review, the review indicator
   animates and stops. With an ElevenLabs key and permission to spend, `Test voice` at two different Stability
   values sounds different. For cost, finish one turn on an OpenRouter model and compare the session's `Cost`
   with the same request on OpenRouter's Activity page. Check `logs/agent.log` for lines starting
   `workstation-companion:`; they state `active`, `native`, `skipped` or `unsupported` per hook. A cost seam
   listed as `waiting` belongs to a module that process has not loaded yet and is tried again at the next
   session start.

If anything misbehaves, disable the plugin first, restart, and confirm stock behavior before investigating.
The review and voice changes are also available as a source patch for maintainers of a Hermes fork in
[`compat/`](../../compat/README.md). Use one mechanism, not both. The cost hook has no source patch.
