# Contributing

Thanks for helping. This project is a Windows 11 Electron client for a local Hermes Agent. Changes are welcome
when they keep the contracts below.

1. Read [AGENTS.md](AGENTS.md) first. It is binding for people and for agents. For the area you are changing, read
   its contract in `docs/areas/` and, for anything that crosses the gateway, `docs/protocol-notes.md`.
2. Work in a normal, non-elevated shell: `npm ci`, make the change, then `npm run verify`. All five gates must
   pass (types, tests, design lint, ESLint with zero warnings, build). Add or update a test for new logic.
3. Test UI changes in the development copy (`scripts/dev-restart.ps1`), then stop it with `-Stop`.
4. **No personal data, ever.** No real names, emails, accounts, hostnames, user paths, session or job
   identifiers, transcripts, vault content, logs or keys in code, tests, fixtures, docs, images or commit
   messages. Use `example.com`, `C:\Users\user` and hand-written synthetic events. Screenshots must come from
   synthetic demo data.
5. Do not hand-edit `vendor/`. Do not add a dependency for a few lines. Keep text files in LF.
6. Never weaken a caller, secret, sandbox, focus or native-Desktop boundary to make something work.
7. Open a pull request that says what changed, how you verified it through the real UI or CLI, and what you did
   not test.

By contributing you agree that your contribution is licensed under the [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE).

Security problems go through the private channel in [SECURITY.md](SECURITY.md), not public issues.
