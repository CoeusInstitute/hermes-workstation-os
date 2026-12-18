# Third-Party Licenses and Attributions

Hermes Workstation OS incorporates or vendors the following open-source components:

## 1. Hermes Agent Shared Client & Settings Help (`vendor/hermes-shared/`, `vendor/hermes-help/`)

- **Upstream:** [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent)
- **License:** MIT License (see `vendor/hermes-shared/LICENSE`)
- **Notes:** `vendor/hermes-shared/` is synced read-only from the user's local `hermes-agent` checkout via `npm run sync`. `vendor/hermes-help/help.json` is generated from Hermes Agent's own configuration defaults and Desktop metadata so the Settings tab displays authoritative field descriptions.

## 2. Geist & Geist Mono Variable Fonts (`@fontsource-variable/geist`, `@fontsource-variable/geist-mono`)

- **Upstream:** Vercel Inc. / Fontsource
- **License:** SIL Open Font License 1.1 (OFL-1.1)
- **Notice:** These font files are bundled into the Electron renderer output (`out/renderer`) under the SIL Open Font License 1.1. The fonts may be freely used, studied, modified, and redistributed provided the license terms are preserved and no modified version uses the Reserved Font Names without permission. Full license text: https://openfontlicense.org/open-font-license-official-text/

## 3. Core Runtime & UI Dependencies

- **Electron** (MIT)
- **React & React DOM** (MIT)
- **Three.js / @react-three/fiber / @react-three/drei** (MIT)
- **CodeMirror 6 & @uiw/react-codemirror** (MIT)
- **xterm.js (`@xterm/xterm`, `@xterm/addon-fit`) & node-pty** (MIT)
- **Zustand, Tailwind CSS, Lucide React, react-markdown, remark-gfm, react-resizable-panels, js-yaml** (MIT / ISC)
