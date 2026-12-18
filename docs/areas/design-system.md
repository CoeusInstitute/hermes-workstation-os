# Design system

Rules for colour, type, corners, motion, icons and what markdown may render: the Workstation design system (graphite + brass, cool slate + cobalt). `AGENTS.md` holds the rules that apply to every change; this file binds the same way for its area. Where `docs/areas/surfaces.md` or `docs/areas/transcript.md` is more specific (what floats is glass, tab labels in the UI font, 11 px tool lines), they win.

## Four appearances

`<html data-mode="dark|light" data-tone="warm|cool">` switches the whole application across four appearances (`src/renderer/ui/appearance.ts`; `src/renderer/public/prepaint.js` applies the saved one before React loads):

- **Dark-Warm (default):** low-chroma warm graphite surfaces with a burnished brass accent (`--ac`).
- **Dark-Cool:** low-chroma slate graphite surfaces with a steel cobalt accent.
- **Light-Warm:** warm ivory paper surfaces with a deep bronze accent and darkened text ink for readability.
- **Light-Cool:** clean neutral light surfaces with a deep cobalt accent.

Every semantic colour is declared as an OKLCH channel triplet (`--x-c`) and the usable colour (`--x`) is derived once in `tokens.css`, so Tailwind opacity modifiers (`bg-bg/70`, `border-ln/50`) work natively.

## Rules

1. The only colour sources are `src/renderer/styles/tokens.css` and `src/renderer/styles/shell-tokens.css`. `shell-tokens.css` derives what it can with `var()` and `color-mix()` (surface ladder steps, vault slots, sidebar text) and states as OKLCH literals only the colours that no token holds: the globe's trace colours, which are fixed in both tones, two terminal hues and the Matrix Sphere visualizer palettes. The Tailwind palette is replaced, not extended (`tailwind.config.js`), so `bg-purple-500` does not exist. `npm run check:design` (`scripts/design/check-design.mjs`) must pass before every commit (it is part of `npm run verify`). Light-mode `--ps-c` and `--ng-c` in `tokens.css` sit at 0.430 and 0.450 lightness so that status text reaches 4.5:1 on its own chip; keep them there when retuning.
2. One accent (`ac`). Use it only for: the active tab underline, focus, the active or selected graph node, a running indicator, and the structure of rendered markdown (`.prose-hw` in `base.css`: title colour and rule, section heading bar, list markers, table heads, quote edges). A markdown sub-heading (`h3`) takes `--md-sub` (`shell-tokens.css`), the hue the accent does not have in that tone, so two heading levels never share a colour; body text stays one colour. Never use the accent for the window's own borders, icons, headings or decoration. Never purple or indigo.
3. Status colours carry meaning only: `rk` needs attention or failed or removed lines, `ps` succeeded or added lines, `ng` caution, `nu` neutral data. A markdown callout wears the colour of what it says (note `nu`, tip `ps`, important the accent, warning `ng`, caution `rk`). The globe's brass as text is `--g-active-ink` (`shell-tokens.css`), which the light mode deepens; the bright `--g-active` does not read on a light page.
4. Surfaces carry structure, as a ladder (`sunk` < `sb` < `bg` < `bg2` < `bg3` < `sf` < `sf2` < `sf3` < `sf4` < `pop`, see `docs/areas/surfaces.md`): page `bg`; docked sidebar `sb`; cards `sf` with `shadow-card`; hover `sf3` on a control and `--plate` on a row; selected `sf2`; popovers `pop`. Dividers inside a column are `ln` at 55 percent, 1px. The two column drag bars are the one place a visible bar is wanted.
5. Type: bundled variable Geist (`--font-sans`) for UI prose, Geist Mono (`--font-mono`) for labels, tabular numbers, code, paths, metrics and log lines. Do not import other font stacks. Weights 400, 500, 600 only (`font-medium`, `font-semibold`; never `font-bold`). Nothing under 12px (`text-xs`), except the 11px `.tool-line`, `.sb-label` and `.sb-meta`. Uppercase mono labels at 0.08em, never wider. No decorative gradient text (`bg-clip-text text-transparent`).
6. Corners: chip 3, control 4, card 6, modal 8 (`--r-chip`, `--r-control`, `--r-card`, `--r-modal`).
7. Never leave a column mostly empty beside a full one. Every column and every pane scrolls inside itself.
8. Motion: 120 to 260ms (`--dur-xs` to `--dur-md`), colour or opacity only on hover. Looping motion is limited to orbs, running dots and graph activity. CSS loops and the globe rest when the window is not focused; every loop rests when the thing is out of sight (a collapsed column, a tab behind another); the running dots and graph activity stop when the agent is idle, and an idle orb in view drifts slowly (`orbMap.ts`). Honour `prefers-reduced-motion`.
9. A control that does nothing must not be rendered. Hide what is not built.
10. Markdown never renders raw HTML (no `rehype-raw`), never loads remote images (CSP `img-src 'self' data: file: hw-file:`, where `hw-file:` is the read-only media protocol served by main; a remote image renders as its link), and opens links in the default browser. A remote image URL is a data-exfiltration channel for injected instructions. Catalog artwork in Capabilities is not an exception to the CSP: main serves it by entry name (`docs/areas/settings.md`). A reply also renders titled GitHub-style callouts (`[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`) and ```` ```mermaid ```` diagrams (`chat/richMarkdown.tsx`, `chat/Diagram.tsx`) via Pele with links and images disabled, shown as an isolated `<img>` of a `data:` SVG (never inline SVG in the host DOM). Its source is shown while streaming and on parse error.
11. Icons: `lucide-react`, 16px, stroke 1.5, colour `currentColor`. No emoji as icons.
12. Accessible contrast: primary text (`--tx`) and secondary text (`--tx2`, `--tx3`, `--sb-meta`) keep readable contrast on every surface step in all four appearances. Measure it; the design check does not.

## How the rules are kept

- `scripts/design/check-design.mjs` scans `src/` (tests excluded) and fails on: a colour literal (`#hex`, `rgb()`, `rgba()`, `hsl()`, `oklch()` with numbers) outside its explicit allowlist (`tokens.css`, `shell-tokens.css` and two vendored or picker files named in the script), retired brand fonts, `font-bold`/`font-extrabold`/`font-black`, Tailwind text sizes under 12px, CSS font sizes under 12px outside `.tool-line`, `.sb-label` and `.sb-meta`, tracking above 0.08em, and gradient text. It prints `DESIGN CHECK PASS` on success.
- A colour utility needs a colour in `tailwind.config.js`. One whose name is not there (`border-ln-soft`, `bg-plate`) generates no rule and draws nothing, or draws the text colour (dock borders did): `ln-soft`, `rks`, `plate` and `well` are mapped to the variables of the same name in `tokens.css`, and `tests/audit48-F.test.ts` fails when a colour utility (`bg-`, `text-`, `border-`, `ring-`, `outline-` and the like) in `src/renderer` names a colour the config lacks. Add the colour to the config before using the name.
- Focus is always visible: the global ring is a 2 px accent outline (`:focus-visible` in `base.css`). A search field is a wrapper around an input with no outline of its own, so the ring goes on the wrapper (`.input:has(input:focus-visible)`, `label.row:has(...)`: a hairline `--lnh`). A menu item reached by keyboard is filled like a hovered one and also ringed, because the fill alone is the hover's and sits at about 1.2:1 against the pane.
- The page's content security policy (`src/renderer/index.html`) has no inline script: the pre-paint script that applies the saved appearance before React loads is the file `src/renderer/public/prepaint.js`, a classic script from the page's own origin (`script-src 'self'`), with the same key and shape as `ui/appearance.ts`. It sets `base-uri` and `form-action` to `'none'` and names no loopback wildcard. Do not add an inline `<script>` or `'unsafe-inline'` for scripts; put the code in a file.
- Rule 8 in code: `main.tsx` sets `data-focus` on `<html>` from the real window focus (`docs/areas/surfaces.md`), and CSS looping animations pause while it is `false`. An orb (`Orb.tsx`) is a still disc (`.orb-still`) while the window is hidden or minimized, while the orb is off-screen, under reduced motion, or when its canvas fails; it keeps animating in a visible window that lacks focus.

## Knowledge globe data tokens

Graph node and trace colours live in `src/renderer/styles/shell-tokens.css`:

- Vault slots: `--g-vault-1` (warm ivory), `--g-vault-2` (teal), `--g-vault-3` (sage), `--g-vault-4` (soft amber), derived with `var()` and `color-mix()`; a discovered vault takes one by a hash of its key (`docs/areas/globe.md`).
- Built-in sources: `--g-skill`, `--g-memory`, `--g-honcho`, `--g-edge`.
- Live turn trace: `--g-active` / `--g-active-path` (brass for reads) and `--g-new` / `--g-new-path` (cobalt for writes and newly linked nodes), stated as literals because they are fixed in both tones, with deeper values in light mode.
