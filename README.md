<p align="center"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/images/loops/banner.jpg"><img src="docs/images/loops/banner.webp" width="100%" alt="The Hermes Workstation window: sessions on the left, a turning globe of notes in the middle and a working conversation on the right, while its colours sweep from brass to blue to light"></picture></p>
<h1 align="center">Hermes Workstation</h1>
<p align="center">A widescreen desk for <a href="https://hermes-agent.nousresearch.com/docs">Hermes Agent</a> on Windows 11: your files, your browser and your agent in one window.</p>
<p align="center">
<a href="https://hermes-workstation.app"><b>hermes-workstation.app</b></a> &nbsp;·&nbsp; <a href="https://hermes-workstation.app/#walkthrough">Watch the 20 minute walkthrough</a> &nbsp;·&nbsp; <a href="#easy-install">Install</a>
</p>
<p align="center">
<a href="CHANGELOG.md"><img src="https://img.shields.io/badge/version-1.1.8-8f6b2c?labelColor=1c1a19" alt="Version 1.1.8"></a>
<a href="#what-it-needs"><img src="https://img.shields.io/badge/Windows%2011-x64-8f6b2c?labelColor=1c1a19" alt="Windows 11, x64"></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MITNC--1.0-8f6b2c?labelColor=1c1a19" alt="License: MITNC-1.0"></a>
</p>

Hermes Workstation is an alternative to the chat window of Hermes Desktop, built for wide screens. Sessions sit on the left,
the thing you are working on sits in the middle, and the conversation stays open on the right. It connects to the Hermes you
already have and shares its sessions, skills and settings.

> **Hermes Desktop stays exactly as it is.** Both apps can be installed side by side, so you always have your fallback.

## What it does

### The file explorer

<p align="center"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/images/loops/explorer.jpg"><img src="docs/images/loops/explorer.webp" width="100%" alt="The file explorer: browsing photographs with a preview, searching by size, cropping a picture, then applying a list of changes that Hermes proposed"></picture></p>

**Everything you open a folder for** is in one floating window: tabs, two panes, thumbnails drawn from what is
in the file, and a preview that can edit. Crop, resize or convert a picture and the original stays as it was.

**Search takes plain rules.** Type `type:image size:>10mb modified:7d` to find the large pictures from this week, or `*.pdf` for every PDF.

**Hermes can suggest a tidy up here, and you decide.** It puts a list of changes in the window, and nothing on it happens until
you press *Apply*. Deleted files go to the Recycle Bin. Copies, moves and renames can be undone with <kbd>Ctrl</kbd>+<kbd>Z</kbd>
until you close the app.

**It is also the file picker.** Attachments, most website uploads and most saves open here, with a button for the Windows dialog.

### The canvas

The middle of the window holds whatever you are working on, in tabs.

<p align="center"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/images/loops/browser.jpg"><img src="docs/images/loops/browser.webp" width="100%" alt="The browser: switching between sites, pinning two comments on a page, the comments arriving in the message with pictures, then a tab pulled out into its own window"></picture></p>

**A real browser** with separate Work and Personal profiles, bookmarks and saved logins. Hermes can use the page you are
looking at, and *Take over* gives it back to you.

**Annotate** lets you point instead of explaining. Click any part of a page, type what you want, and your comments land in the
message with a picture of each place.

**Pull a tab out** and it becomes its own window on any monitor. Up to eight can be open, still connected to Hermes.

<p align="center"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/images/loops/files.jpg"><img src="docs/images/loops/files.webp" width="100%" alt="Files in the canvas: paging through slides, changing a number in a spreadsheet and saving it, reading a Word document, rotating a picture"></picture></p>

**Files open where you are.** Slides, spreadsheets, Word documents, PDFs, pictures, video, code and zip files each come with the
tools they need. Spreadsheets and Word documents can be edited too. Keep heavily formatted Word text for Word: a paragraph you
edit here takes on a single text style and loses its links.

<p align="center"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/images/loops/model-lab.jpg"><img src="docs/images/loops/model-lab.webp" width="100%" alt="Model Lab: one prompt sent to three models, their answers streaming side by side, then charts of speed, cost and quality with a judge's scores"></picture></p>

**Model Lab** sends one prompt to as many as four models and shows speed, cost and quality on one page. A judge model scores the
answers without knowing who wrote them, and every result is saved.

### The conversation

<p align="center"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/images/loops/chat.jpg"><img src="docs/images/loops/chat.webp" width="100%" alt="The conversation panel: switching session tabs, the thinking orb changing shape as Hermes works, the cost of the session split by model, and a sub-agent's window"></picture></p>

**Session tabs** keep several conversations open, each with its draft and its place on the page.

**The thinking orb** shows what Hermes is doing now: thinking, searching, computing or writing.

**Live metrics** sit beside it. You see how full the context is, how much came from cache, the speed, and the cost split between
the main model, its helpers and its sub-agents.

**Sub-agents** appear as small orbs of their own. Open one to read its task, its steps and what it handed back, send it a note
while it works, or stop it alone.

**Background work stays in sight.** Commands that keep going after a reply are listed above the message field, each with a Stop.
A turn that fails says why and offers to try again.

<p align="center"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/images/loops/composer.jpg"><img src="docs/images/loops/composer.webp" width="100%" alt="The message field: fixing every misspelling with one click, choosing a saved prompt, switching model and thinking level, and asking a side question in Rapid Response"></picture></p>

**Spell check all** fixes a whole draft in one click, and one more click undoes it. Links and code between backticks are left alone.

**The prompt library** keeps the prompts you use again.

**Model and thinking level** are one click away, with the price of each model beside its name.

**Rapid Response** answers a quick question on the side. It stays out of your main session unless you send it there or ask
Hermes to read it.

### The knowledge globe

<p align="center"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/images/loops/globe.jpg"><img src="docs/images/loops/globe.webp" width="100%" alt="The knowledge globe: turning it by hand, notes lighting up as Hermes reads and writes them, then searching for a note and opening its card"></picture></p>

**Your notes, skills and memory** are drawn as one globe. Obsidian vaults on your computer are found on their own.

**It lights up as Hermes works,** amber for what it reads and blue for what it writes, so you can see which notes an answer
came from. Click a note to open it, follow its links or ask Hermes about it.

### Voice

<p align="center"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/images/loops/voice.jpg"><img src="docs/images/loops/voice.webp" width="100%" alt="Voice: a reply is read aloud and a sphere of dots moves with the sound"></picture></p>

**Any reply can be read aloud,** in a local voice or a cloud one, while a sphere follows the sound.

**You can talk back.** Hold <kbd>Left Alt</kbd> to dictate, switch tabs, open an app or move a window to another monitor.

### And the rest of the desk

A Kanban board that you and your agents share, PowerShell tabs, scheduled jobs with an inbox, Hermes projects, messaging and
webhooks, your other Hermes machines, clipboard history, and four looks: warm or cool, dark or light. The [feature catalog](docs/FEATURES.md) lists all of it, next to what Hermes Desktop does.

| Keys | |
|---|---|
| <kbd>Ctrl</kbd>+<kbd>K</kbd> | find any command |
| <kbd>Ctrl</kbd>+<kbd>N</kbd> | new session |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>E</kbd> | file explorer |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Q</kbd> | Rapid Response |
| <kbd>Ctrl</kbd>+<kbd>B</kbd> | show or hide the left column; with <kbd>Alt</kbd>, the right one |
| <kbd>Left Alt</kbd> | hold to talk |

## Easy Install

*Paste this directly into your Hermes Agent session:*

> "Please review and assess the repo https://github.com/CoeusInstitute/hermes-workstation-os . Develop an understanding of what it is, what it can solve for me, and how it works. Check for potential security risks and then carefully install it locally on my workstation. Patch any issues you discover during the installation. The objective is to use this new UI as my daily driver instead of the native Hermes-Desktop app'. Do not replace or remove the Hermes-desktop app - leave it as is - as my primary fallback and reference. Ensure hermes-workstation merges perfectly with my existing harness (hermes backend , gateway, and hermes-desktop). Use caution to not corrupt or override my existing configurations, plugins, skills, or knowledge pipeline. When complete and tested, create a shortcut on my desktop."

### Why your agent installs it, and not a setup file

A setup file does the same thing on every computer. No two Hermes setups are the same: yours has its own skills, plugins, models,
notes and version. A setup file can check a few of those things, but it cannot judge them or
adapt the app to how you work. Your agent can, because it already knows your setup.

- **It reads before it runs.** You get the source code, not a sealed program. The prompt asks your agent to check it for risks
  first, and you can ask to see what it found before it goes on.
- **It fits the app to your Hermes.** It compares versions, finds your notes and accounts, and suggests settings that suit
  how you work.
- **It writes down what you had.** Before the first change it lists your skills, plugins and jobs, and takes a fingerprint of your
  settings file. Afterwards it compares again, and it is told to reverse anything you did not approve.
- **It asks first.** The five optional plugins arrive switched off, and the instructions forbid overwriting what is yours.
- **It can fix what goes wrong.** A setup file stops at an error code. Your agent can read the error, suggest a repair and test
  again.
- **Updates work the same way.** *Settings → About → Update Hermes-Workstation* writes the instructions for your agent. It is
  told to back up any changes you made and fit them to the new version.

The honest cost: it takes longer than a double click, it uses some of your model credit, and a stronger model does it
better. The rules it must follow are in [AGENT_INSTALL.md](AGENT_INSTALL.md), and you can read them too.

<details>
<summary><b>Prefer to clone it first, or to run a script yourself?</b></summary>

<br>

Clone it to a folder that OneDrive does not sync:

```powershell
git clone https://github.com/CoeusInstitute/hermes-workstation-os.git C:\Projects\hermes-workstation-os
```

Then paste this into your Hermes:

```text
Read C:\Projects\hermes-workstation-os\AGENT_INSTALL.md from top to bottom and follow every section to install, personalize, verify, package, and wire Hermes Workstation OS for my setup (including the pinned Hermes plugins in hermes-pack.yaml, installed disabled for me to enable, and the bundled skills). Start with the merge contract and record the section 0 baseline of my Hermes before changing anything. Use what you already know about my environment, accounts, monitors, AI providers, and Obsidian vaults to propose sensible customizations before building, then reconcile all tracked components against my actual profile and launcher using sections 6 and 7 and prove the baseline is unchanged apart from what I approved. Offer the optional harness skills and companion plugin (sections 5a and 5b) but install none without my yes. Preserve my local changes and consent choices. Report missing, untested and blocked features separately.
```

Or read [the runbook](AGENT_INSTALL.md) and run the script from a normal PowerShell window, never as administrator:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -All
```

</details>

## What it needs

| | |
|---|---|
| Windows | 11, on x64. It does not run on macOS or Linux |
| Hermes Agent | installed and working, so that `hermes --version` answers. Tested on the official 1.1.2, and it works with newer builds |
| Screen | 1920 × 1080 or larger. It is at its best from 2560 wide |
| Models | made with OpenRouter and Nous Portal in mind. Other Hermes providers and local models work too. Rapid Response and Model Lab need an OpenRouter key |
| Tools | Node.js and Git. Setup can install them |
| Account | your normal Windows user. Never run it as administrator |

## Privacy

Your session history stays in Hermes. The app itself saves Rapid Response threads, short excerpts of turns you pin, messages
waiting to be sent, and Model Lab results. Model Lab results go to your Documents folder, which OneDrive may sync. Saved browser
logins are encrypted by Windows for your user only.

Your prompts go to the model provider you chose in Hermes. Rapid Response and Model Lab send what you type there straight to
OpenRouter, and messages to your other Hermes machines go to those machines. The app also fetches model prices, plugin listings,
site icons and its own version number, and reads Honcho if you use it. [SECURITY.md](SECURITY.md) has the details.

## For your agent

Technical detail and version history live in their own files, so your agent can read what it needs.

| | |
|---|---|
| [`AGENT_INSTALL.md`](AGENT_INSTALL.md) | install, update, repair and remove. **Start here to set it up** |
| [`AGENTS.md`](AGENTS.md) | rules for changing the code |
| [`docs/REFERENCE.md`](docs/REFERENCE.md) | layout, requirements, skills and plugins, and an index of every document |
| [`docs/FEATURES.md`](docs/FEATURES.md) | every feature, the version that added it, and how Hermes Desktop compares |
| [`CHANGELOG.md`](CHANGELOG.md) | what changed in each release |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | how it is built, and its security boundaries |
| [`docs/PROMPTS.md`](docs/PROMPTS.md) | prompts to paste for setup, repair and personal touches |
| [`docs/TOUR.md`](docs/TOUR.md) | full size screenshots |

The loops above were recorded from the app itself, with invented data.

## License

[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE): free to use, change and share for everyone except Anthropic, PBC. Parts made by others
keep their own licenses, listed in [THIRD-PARTY.md](THIRD-PARTY.md).

Hermes Workstation is an independent community project, not affiliated with or endorsed by Nous Research. "Hermes Agent" and other
product names belong to their owners.
