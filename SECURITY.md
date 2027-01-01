# Security

## Reporting a vulnerability

Please report security problems privately through GitHub: open the repository's **Security** tab and choose
**Report a vulnerability**. Do not open a public issue for a suspected vulnerability, and do not include secrets,
session content, logs, cookies or screenshots of private data in any report. A short description, the affected
file or feature, and steps that reproduce the problem with harmless input are enough.

Fixes land on `main`. There are no maintained release branches.

## What this app touches on your machine

- It talks to the local Hermes gateway on loopback, using single-use tickets it obtains from the `hermes` CLI.
  It keeps no conversation database of its own.
- Everything you write in a session goes through Hermes to the provider you chose there. Rapid Response and Model Lab
  send the text you type in them straight to OpenRouter with your own key.
- When you message or search another Hermes machine from the Instances panel, your words go to that machine with its key.
  A machine on your home network may be reached over plain `http`, which is not encrypted.
- The app saves some text of its own: Rapid Response threads in your Hermes folder, Model Lab prompts and answers in
  your Documents folder (inside OneDrive when you have it), and pinned excerpts and queued messages in its data folder.
- Besides those and the pages you open in the browser, the app itself makes these outbound requests: OpenRouter's public
  model, price and comparison pages without your key, the list of models your account may use with it, the public Hermes
  plugin feed (`nousresearch.github.io`), plugin catalog artwork and the check for a new Workstation version from GitHub,
  and site icons for your tabs and bookmarks.
  If Honcho is configured in your Hermes, it also reads your Honcho workspace (`api.honcho.dev`) with your own
  key to draw the Knowledge Globe.
- Saved browser logins are encrypted with Windows DPAPI for the current user and stay in the app's data folder.
  Passwords are filled from the main process and are not returned to renderer state.
- The embedded browser uses separate cookie partitions for the Work and Personal profiles and a cookie-less
  partition for local files.
- The `canvas` CLI talks to the running window over an authenticated loopback bridge. Agent sessions can drive
  only tabs they own or tabs the foreground session is allowed to use.
- Setup never hand-edits your Hermes configuration, credentials, memory or checkout. Hermes itself records a
  plugin in its config when you enable one. See the merge contract at the top
  of [AGENT_INSTALL.md](AGENT_INSTALL.md).

Never run the app, the installer or Hermes elevated.

## Optional pieces with a wider reach

- `plugins/workstation-companion` wraps Hermes functions in memory when the user enables it. Read its README
  before enabling. It is off by default.
- The five plugins named in `hermes-pack.yaml` are third-party code pinned to exact commits. Review each before
  you consent to install it.

## Dependencies

`npm audit` reported nothing when v1.1.8 was released. Advisories found later are often in build-time tooling (the
Electron packaging chain), which is not shipped inside the packaged app. Install with the committed lockfile (`npm ci`)
and do not force major downgrades to silence them. Report anything that affects the packaged app itself.
