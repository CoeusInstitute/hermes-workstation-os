# Cron patterns

Four skeletons. Copy the one that matches the wake condition, not the one that
looks most impressive. Script paths are relative to `<HERMES_HOME>/scripts/`.

## 1. Passive watchdog (`no_agent`)

Use when a number crosses a line and the message is already known. Zero tokens
per tick. Empty stdout means silence, so the script must print nothing when all
is well.

```python
# <HERMES_HOME>/scripts/queues/pending_watch.py
import json, os, sys
THRESHOLD = 5000

rows = json.load(open(os.path.join(os.path.dirname(__file__), "queue.json")))
pending = int(rows.get("pending", 0))
if pending < THRESHOLD:
    sys.exit(0)          # silent: nothing to say
print(f"QUEUE BACKLOG {pending} (threshold {THRESHOLD})")
```

```
cronjob_manage action=create
  name="Queue Backlog Watch"
  schedule="every 2h"
  script="queues/pending_watch.py"
  no_agent=true
  deliver="<the target the user chose>"   # "local" would save the alert and tell nobody
```

Empty stdout stays silent, including on the first no-agent run. A first-output
baseline belongs to monitor hashing, not to this script-only watchdog; see
pattern 2 for change detection.

## 2. Gated monitor (passive watch, active only on change)

Use when the signal is a page, file or API response that changes rarely and
needs reasoning when it does.

The monitor must be deterministic. Any timestamp or row count that moves on its
own will defeat the hash comparison and wake the agent every tick.

```python
# <HERMES_HOME>/scripts/deploy/schema_watch.py
import json, urllib.request
URL = "https://example.com/api/version"
with urllib.request.urlopen(URL, timeout=20) as r:
    body = json.load(r)
print(json.dumps(sorted(body.get("migrations", [])), separators=(",", ":")))
```

```
cronjob_manage action=create
  name="Schema Version Watch"
  schedule="every 6h"
  monitor="deploy/schema_watch.py"
  prompt="A MONITOR CHANGE DETECTED block is in your context. Compare the "
         "current migration list with the previous one, say in three lines what "
         "changed and whether the hosted copy is behind the repo. Read-only: do "
         "not apply or deploy anything."
  deliver="local"
```

## 3. Active digest (model every tick)

Use for judgement work: triage, review, prioritisation. Always pair it with a
`script` that gathers the facts, so the model spends its ticks reasoning rather
than collecting.

```
cronjob_manage action=create
  name="Weekly Review"
  schedule="every monday 9am"
  script="review/collect.py"
  prompt="The script output is the current list of open items. Read "
         "<absolute path to RUNBOOK.md> for the review procedure. Report only: "
         "what slipped, what is due this week, and what to drop. No restating "
         "the ledger. If the ledger is empty, reply with one line saying so."
  skills=["<review-skill>"]
  enabled_toolsets=["terminal", "file"]
  continuity=true
  deliver="local"
```

`continuity=true` lets each run see its own previous output, which is how the
job avoids repeating last week's findings.

## 4. Folded-in refresh (no cron at all)

Most "we should keep this fresh" findings do not deserve a job. If the work
already happens on a cadence, put the refresh inside that job's script and let
the agent read the result.

Example: a triage job whose collector depends on a derived profile (a cache, an
index, a learned summary). The collector re-builds the profile at most once
every seven days, before the agent runs, and prints one status line. No extra
job, no clock of its own, no tokens.

```python
def maybe_refresh_profile():
    if os.path.exists(PROFILE) and (time.time() - os.path.getmtime(PROFILE)) < 7 * 86400:
        print("PROFILE current")
        return
    subprocess.run([PY, REBUILD], capture_output=True, timeout=420, check=True)
    print("PROFILE refreshed")
```

Ask this question first: does the work I want already run somewhere? If yes,
fold it in.

## Anti-patterns

- A wall-clock job at an hour the machine is usually off. It never fires on
  time and the doctor fills with catch-up warnings.
- A daily report that nobody reads. If no decision follows, retire it.
- A monitor with a timestamp in its output. It wakes the agent every tick.
- A second job watching a signal an existing job already gathers.
- A prompt that says "as discussed" or refers to a conversation the fresh
  session cannot see.
