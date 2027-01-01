---
name: cron-autopilot
description: "Use when creating or auditing cron jobs. Fold, then verify."
version: 1.1.0
author: Hermes Workstation OS
license: LicenseRef-MITNC-1.0
platforms: [linux, macos, windows]
metadata:
  hermes:
    tags: [cron, scheduling, automation, self-improvement, monitors, watchdogs]
    related_skills: [hermes-agent, hermes-self-audit, lessons-learned]
---

# Cron Autopilot

Turn a finding from the post-task audit into a durable scheduled job, and
refuse to create one when a skill patch, a memory entry, or the existing jobs
already cover it.

The bias is anti-sprawl. A suite of report jobs that nobody acts on gets
ignored within days, and then the one job that mattered is ignored with it.
A job is only worth its tick if it changes a decision.

## When to Use

Use this skill for a requested audit or repair of existing cron jobs; start with
Step 5 and its fleet-audit checklist rather than creating another job.

After a substantial task, use the four triage questions below once during
closeout. This does not authorize a new fleet audit or implementation project;
continue only when a concrete finding calls for it. Skip ordinary chat turns.

It also fires when the user says any of: "keep an eye on", "let me know if X
changes", "check every", "watch for", "nobody is tracking this", "this will
come back".

The audit itself is four questions:

1. Did this produce a durable fact I have not written down?
2. Did I work out a procedure that a future session will need again?
3. Is there a check I just performed that will be needed again on a schedule
   or a state change?
4. Is there something to watch that nobody is watching?

Question 1 feeds knowledge capture, 2 feeds a skill patch, 3 and 4 feed this
skill. Only 3 and 4 continue past step 0.

## Step 0: four way triage (most audits stop here)

| What the audit found | Where it goes |
|---|---|
| A durable fact | Knowledge capture: memory, notes, or the configured memory provider. Not a cron. |
| A procedure that had to be worked out | A skill patch. Not a cron. |
| A check that must happen again on a schedule or a state change | Cron. Continue. |
| Nothing durable | Nothing. Say so in one line and stop. |

If a single turn appears to justify more than two new jobs, the audit is
over-firing. Keep the highest value one, and fold the rest into existing jobs
or into the same job's prompt.

## Step 1: passive, active, or hybrid

**Passive** means no model runs on a normal tick.

- `no_agent: true` with a `script`. The scheduler runs the script and delivers
  its stdout verbatim. Empty stdout delivers nothing, which is the silence
  contract every watchdog needs. A non-zero exit is reported as a failure.
- `monitor` with a script path or an http(s) URL. It runs before the agent and
  hashes the output. Identical output suppresses the agent entirely; a change
  wakes the agent with a diff. The first tick always runs to set a baseline, so
  the monitor output must be deterministic (no timestamps, no counts that tick
  up on their own).

**Active** means a model runs every tick from a self-contained prompt.

**Hybrid** is the useful middle: a `script` gathers context that the prompt
reasons over every tick, or a `monitor` gates an active prompt so the model only
spends tokens when something actually changed.

| The need | Build |
|---|---|
| Shout when a number crosses a line | Passive, `no_agent` |
| Notice a page, file or API response changed, then reason about it | Hybrid, `monitor` + prompt |
| Recurring judgement work: triage, digest, review, follow-up sweep | Active |
| Deterministic collection that a model then interprets | Hybrid, `script` + prompt |

Prefer passive. A job that burns tokens every tick to discover that nothing
changed is a design error, not a monitor.

**Script location and language.** `script` (and a script `monitor`) must name a
file that resolves inside `<HERMES_HOME>/scripts/`; a path that escapes it is
refused at creation. It is always a file, never a command line. `.sh` and
`.bash` run through bash, and **every other extension is executed as Python**,
so a PowerShell or Node collector written straight into `script` dies as a
Python syntax error. Fix: keep the real collector versioned where it belongs (a
skill's `scripts/`), and put a three-line `.sh` in the scripts dir that `exec`s
it. On Windows with Git Bash, resolve the launcher's own directory through
`cygpath -w` so PowerShell receives a native path rather than an MSYS one.

## Step 2: schedule and wake condition

- Recurring interval: `30m`, `every 2h`, `every hour`.
- One shot from now: `in 30m`, `in 2h`. Use this for reminders instead of
  computing a timestamp.
- Day and time: `every monday 9am`, `weekdays at 9am`, `every day at 8am`.
- Cron syntax: `0 8 * * *`.
- Absolute one shot: an ISO timestamp, `YYYY-MM-DDTHH:MM:SS`.

Event-tied beats wall-clock. If the real trigger is "another job finished" or
"a value changed", use `monitor`, `context_from`, or extend the job that already
runs. Note that `context_from` reads the upstream job's most recent completed
output; it does not wait for an upstream run in the same tick.

Prefer event-driven or usage-tied triggers when the machine is not always on.
A job scheduled for an hour when the machine is usually off never fires on
time. Decide what a missed run should do with `--catch-up on|off` (and
`--grace-minutes` for cron schedules) instead of leaving it to chance.

Check `hermes cron doctor` before trusting a schedule that depends on the
machine being awake. Late and catch-up dispatches are reported as warnings, not
failures, and they hide a schedule that only ever fires late.

**"After job X finishes" without a second cron.** Have X's pre-run script start
a detached waiter (for example `Start-Process -WindowStyle Hidden` on Windows)
that finds X's in-flight row in `<HERMES_HOME>/cron/executions.db`
(`status in ('claimed','running')`), polls until it reaches a terminal status
(`completed`, `failed`, `cancelled`, `unknown`), then acts. Event-tied, survives
a late catch-up run, and reports a run that never finishes. Pass the trigger
flag only from the cron launcher so manual runs stay silent. The ledger schema
is internal; confirm the column and status names on the installed version.

## Step 3: the prompt contract

A cron prompt is executed in a fresh session with no chat context and no ability
to ask a question. Write it so a competent stranger could run it.

1. One line naming the account, system, or absolute path it touches.
2. What already ran, so it does not repeat work the script just did.
3. The procedure, pointing at a runbook or contract file rather than restating it.
4. Hard rules, especially the ones that were expensive to learn.
5. The report shape, decision first.
6. What silence means, if it is allowed to say nothing. An agent run is
   silenced by replying with only `[SILENT]`.
7. A failure response the actual scheduler recognizes. Inspect its parser before
   choosing a marker; when it requires `[CRON_FAILURE]` at the start, make that
   the exact first unformatted line. Script-only jobs signal failure with a
   non-zero exit instead. Catch unexpected collector exceptions at the entry
   point as well as expected failures, emitting a nonzero exit and the trusted
   failure instruction. Test both paths through the real script runner and
   prompt builder so a normal agent reply cannot turn failure green.
   Keep untrusted source text out of the scheduler's control position: when it
   parses the last stdout line for `wakeAgent`, end successful data output with
   a fixed terminator line the script controls. Only intentional skip branches
   may end with the control JSON. Test a snippet containing
   `{"wakeAgent": false}` and an intentional skip as opposite controls.
8. When the job must keep what it learned, an explicit capture step in the
   prompt. Cron runs skip the ordinary post-turn background memory and skill
   review, so that review is not a capture fallback. Admit the capture tools
   in `enabled_toolsets` as well as any skill that describes them. Keep a
   deterministic no-agent job model-free.

Reject any prompt containing "as we discussed", "the work from earlier",
"continue where I left off", or a fact that lives only in this conversation.

Bound the cost: set `enabled_toolsets` to what the job actually needs, set a
`repeat` count for finite work, and choose the delivery target explicitly.

- **Name the delivery target on purpose; never rely on the implicit origin target.** Why: an omitted `deliver` addresses the chat that created the job; once that chat is deleted or archived every delivery fails (`last_status: delivery_failed`) while the run itself succeeds, and nobody notices. Fix: `local` saves the output and sends nothing, so use `--deliver local` (at creation, or `hermes cron edit <id> --deliver local`) only for output that is read somewhere else; a job that has to reach the user gets a stable explicit target they chose, never the origin chat.
- **Settle the delivery target in the create call, including for a script-only job that has to report to the user.** Why: a later change raises a schedule card that saves nothing if it times out, `inbox` is refused for `no_agent` jobs and `origin` stops working once that chat is deleted or archived. Fix: choose a target that outlives the chat, and have the script also write its report to a durable file.

- **A cron `.sh` launcher must not trust bare `python`.** Why: the script subprocess inherits the scheduler's PATH and a sanitized environment, so the `python` it finds can lack packages that the same probe imported from a terminal, and the cron run reports a bogus failure. Fix: for a `.py` script or monitor, pin a venv with `--interpreter <path-to-python>`; in a `.sh` launcher, call an explicit interpreter path; then fire the job once (`cronjob_manage` action `run`) to prove it under the real environment.

- **Cron creation rejects any prompt that contains a gateway lifecycle command, even inside a "never run X" clause.** Why: a guard blocks the command-shaped text to prevent SIGTERM-respawn loops. Fix: say "never restart the gateway by any means" without the command string.

- **A `monitor` probe must print stable output.** Why: the hash covers the exact bytes, so a date or counter in a quiet report wakes the agent every tick. Fix: include volatile values only on findings.

`cronjob_manage` may be loaded on demand rather than listed; if it is not in the
tool list, find it through tool search before falling back to the CLI.

## Step 4: dedupe, name, budget

1. List jobs first (`cronjob_manage` action `list`, or `hermes cron list --all`).
   Never create a second job watching the same signal.
2. Fold before adding. If a job already runs at a workable time, extend its
   prompt or its script instead of scheduling a neighbour.
3. Name it `<Area> <Function> <When>`, for example `Disk Space Watch` or
   `Inbox Triage Weekdays 9am`. The name is the only label a human sees in a list.
4. Budget: at most two new jobs per session. When the profile passes roughly ten
   active jobs, retire one before adding one.

## Step 5: verify before claiming it works

1. `hermes cron list` shows the job, enabled, with the expected next run.
2. Fire it once now: `cronjob_manage` action `run` (asynchronous: the outcome
   re-enters the conversation when the run ends), or `hermes cron run <id>`.
   From the CLI the run falls back to synchronous execution and blocks until
   the job ends, so run it in the background or with a timeout longer than the
   job: a CLI killed by a short terminal timeout leaves the execution `unknown`
   ("owner exited before a durable terminal state") even when the script
   finished its work. Do not wait for the scheduled time to find out whether it
   works.
3. Read the run record: `hermes cron runs <id>`, or query
   `<HERMES_HOME>/cron/executions.db`, table `executions` (`status`,
   `delivery_outcome`, `error`, `started_at`, `finished_at`). A run that sends
   nothing is expected for a job with `deliver: local` or a silent tick.
4. Open the run artifact at
   `<HERMES_HOME>/cron/output/<job_id>/<timestamp>.md` and compare the
   actual response and available prompt/context with the stored definition.
   A completed row proves execution finished, not that collection, reasoning,
   delivery or capture fulfilled the job's contract. Inspect artifacts and
   downstream receipts for each required phase.
5. `hermes cron doctor` for late or catch-up warnings.
6. For a passive job, prove the silence path by running the script by hand and
   seeing empty output when there is genuinely nothing to report.

After any prompt update, parse `cron/jobs.json` natively and compare the full
stored string with the intended text; also assert untouched schedules, models,
scripts, delivery and other fields stayed unchanged. The tool's `prompt_preview`
is not a read-back of the complete prompt.

- **Parse the source file before diagnosing prompt truncation.** Why: a file
  reader can clip a long JSON line in its displayed response while the stored
  value remains intact. Fix: use `json.loads(Path(path).read_bytes())` in the
  native terminal and return lengths, equality checks and bounded excerpts,
  not the entire job store.

### Fleet-audit checklist

- **Freeze acceptance and publish the evidence matrix before dispatching repairs or expensive runs.** Why: serial reviews and adjacent hardening can consume hours while the requested deliverable remains unwritten. Fix: save one row per job at inventory, classify confirmed blockers versus advisory findings, and update those rows as receipts arrive. Identify activation or user-action gates immediately, not after the long runs. Batch confirmed repairs, ship their affected tests with them, and give reviewers the diff and existing receipts rather than a new test-development project. Reopen only the affected verification for a demonstrated blocker; preserve valid receipts instead of repeating whole suites or large backups. When the user challenges elapsed time or scope, suspend expansion and deliver verified outcomes, explicit unfinished work and a safe checkpoint. Resume only the confirmed unfinished blockers when requested; repeated rounds called final are not closeout.

1. Inventory every job and reconcile the count programmatically. Back up the
   exact definitions and affected scripts before changing them.
2. Trace each job's intent through its skill/runbook, pre-run collector,
   interpreter, agent toolsets, monitor/retry gates, output, delivery and
   downstream consumers. Build a per-job evidence matrix rather than trusting
   the same green scheduler badge for all of them.
3. Distinguish monitor `no_change`, a retry gate's no-op, actual agent work and
   failed collection. Repeatedly identical hashes can be correct. Inspect the
   probe's fresh report before calling a quiet monitor broken.
4. Exercise scheduled and explicit manual entry points separately. A weekly
   retry guard must not silently substitute an old result for a requested
   fresh probe. Check `manual_run_at` and `fire_claim.extra_slot` against the
   installed caller contracts rather than assigning either marker exclusively
   to queued or HTTP triggers. Preserve legitimate unchanged-output monitor
   suppression after the fresh probe.
5. Audit the real UI/API contract, including request method/body, preservation
   of untouched fields and run-history states. Cancelled, gated, script-only
   and deleted-session runs must remain distinguishable and visible.
6. Review each repair batch independently, then exercise the actual consumer
   path with deliberate failure controls and messy inputs. For jobs that
   send, delete or otherwise mutate, use supported dry-run/fixture paths;
   do not create duplicate notifications or live deletions just to test.
7. Report one verdict per inventoried job, separating source review, fixtures,
   live execution and untested outcomes. Pending review is not completion.
8. **Preserve disposable-job evidence before removal.** Why: removal deletes
   `cron/output/<id>` as well as the definition, while an extra manual fire can
   leave the original one-shot slot scheduled. Fix: save the bounded output,
   execution/session handles and downstream read-back first; for cancellation
   with no output, retain the ledger and subprocess-termination proof. Pause
   between phases if needed, remove the fixture promptly, then verify the
   original fleet count, fixture-script removal and any state the fixture
   touched. Recover already-deleted evidence from retained session/tool
   records, never recreate plausible output.

Require a durable terminal execution row plus the evidence appropriate to the
outcome: completed work needs its output and downstream read-back; a cancelled
script can legitimately have no output directory. For cancellation, preserve the
ledger reason, confirm the actual subprocess ended, and check the UI and unchanged
schedule. A creation receipt or a merely claimed execution is not proof.

## Step 6: lifecycle

Every job needs a kill condition, written in the prompt or the report line.
Typical conditions: the project ships, the queue drains, the contract renews,
the sender stops writing.

During a weekly review, check `last_status`, `last_run_at`, and whether the
output ever changed a decision. Pause rather than delete when unsure; a paused
job carries an auditable `paused_reason`. Retire a job that has fired ten or
more times without producing a decision or a change.

## Step 7: closeout line

One line per job, no ceremony:

`Cron: <name> (<id>) <passive|active|hybrid>, <schedule>, wakes on <condition>,
verified by run <status> at <time>.`

## Hard limits

- Unattended jobs do not send, publish, spend or delete without the user's
  per-action approval. Never create a job that sends mail or messages, publishes,
  spends or moves money, deletes data, applies a migration, deploys to
  production, or approves anything gated. Drafts, reports and read-only checks
  only. Those actions stay with the user, one approval per action.
- Never let a job open an interactive auth or consent flow. A scheduled run that
  stops for a prompt is a broken job.
- Never schedule work that depends on a credential stored in a chat message.
- Never schedule anything more often than every 15 minutes without stating why
  in the closeout line.
- Never create a job to do something a skill should do. If the work is a
  procedure, patch the skill and let the next relevant turn use it.

## Patterns

The best job is often not a cron at all. When the real trigger is "when that
other job runs", put the new step inside the job that already runs on that
cadence instead of giving it a clock of its own. Reach for that first.

See `references/patterns.md` for copy-ready skeletons of the passive watchdog,
the gated monitor, the active digest, and the folded-in refresh.
