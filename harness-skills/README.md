# Optional harness skills

General Hermes Agent skills that are **not about Workstation**. They were refined while building this app and are
shared because they tend to make any Hermes setup more reliable. They are optional. `scripts/setup.ps1 -All`
never installs them, and Workstation works the same without them.

| Skill | What it gives the agent | Good fit when | Platforms |
|---|---|---|---|
| `lessons-learned` | A filing system for lessons from errors, plus ten topic files of distilled rules: Windows shell, verification and reporting, file edits, app debugging, delegation, Node and npm, web page reading, web UI layout, generated content pipelines, CI and scheduled automation | The agent repeats solved mistakes, or you have no single place for pitfalls | Windows, Linux, macOS (the shell topic is Windows-only) |
| `cron-autopilot` | A decision procedure for scheduled jobs: when not to create one, how to write the prompt contract, how to prove a job ran, how to audit and retire jobs | You use Hermes cron, or are about to | all |
| `hermes-self-audit` | A read-only method for testing whether memory, skills and plugins help or only add cost, and for reviewing whether the harness coheres | Your setup has grown and you want evidence before pruning | all |
| `repo-docs-audit` | A procedure and a small script for making a repository's docs match its code | You maintain repositories with agents | all |
| `local-binary-patch-verify` | A method for patching a compiled Windows tool you do not own: baseline first, A/B, rollback | You modify third-party desktop tools | Windows |

## Before installing any of them

1. **Every installed skill costs context.** Its name and description ride in the skill index of every session.
   Install the ones you will use, not the set.
2. **Your own skills win.** If you already have a skill with the same name, or one that does the same job under
   another name, do not install the bundled one beside it. Two skills for one job split recall. Merge the rules you
   lack into yours instead. `AGENT_INSTALL.md` section 5a is the procedure.
3. **Read before you trust.** These rules were distilled on one Windows machine with one configuration. Most are
   general. Some will not fit your shell, paths, provider or memory setup. Delete what is false for you.
4. **They change how your agent behaves.** `lessons-learned` asks the agent to file lessons after failures.
   `cron-autopilot` asks it to consider a scheduled job at the end of substantial tasks, and mostly to decline.
   If you do not want that behavior, skip that skill.

## Install

```powershell
# Every bundled skill that does not collide with one of yours. Nothing is overwritten.
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -InstallHarnessSkills
```

The script prints one line per skill: `present, added N` for a clean install, `KEPT the user's existing skill`
when you already have that name anywhere in the profile, or `KEPT local edits` when your installed copy differs.
The script refuses when your Hermes config lists external skill folders (`skills.external_dirs`), because it cannot check
them for the same names. For a subset, or in that case, copy only the folders you chose into
`<HERMES_HOME>\skills\harness\` (on Linux or macOS: `cp -r harness-skills/<name> "$HERMES_HOME/skills/harness/"`). Then open a fresh Hermes
session and confirm each skill appears once.

`node scripts/integrations.mjs "<HERMES_HOME>"` reports their state under `optional.harnessSkills`:
`absent`, `installed`, `installed-differs`, `user-copy-elsewhere` or `installed-and-duplicate`. None of these is
an error. They are optional.

## Remove

Delete the skill's folder under `<HERMES_HOME>\skills\harness\`. Nothing else was changed.

## License

[MITNC-1.0](../LICENSE) (`LicenseRef-MITNC-1.0`), like the rest of this repository. Personal data, accounts and private paths were removed. Some rules still describe the kind
of failure they came from, without names. If you find anything personal, report it as a bug.
